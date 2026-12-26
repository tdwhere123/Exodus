import { SecretProviderId } from "@exodus/contracts/access";
import { expect, it } from "@effect/vitest";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import { ScopedObservationSubscription } from "@exodus/observation-core/collector";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { makeCalendarCollectorDriver, type CalendarReadExchange } from "../src/collector.ts";
import {
  calendarSourceDefinition,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
  type CalendarSubscriptionConfig,
} from "../src/definition.ts";
import { parseIcsDocument } from "../src/ics.ts";
import { parseCalDavReport } from "../src/caldav.ts";

const encode = (value: string) => new TextEncoder().encode(value);
const budget = { maxFacts: PositiveInt.make(64), timeoutMs: PositiveInt.make(30_000) };
const at = "2026-12-07T08:00:00.000Z";
const fixtureEvent = (
  uid: string,
  start = "20261208T090000Z",
  end = "20261208T100000Z",
  repeat = "",
) =>
  [
    "BEGIN:VEVENT",
    "UID:" + uid,
    "DTSTART:" + start,
    "DTEND:" + end,
    "SUMMARY:Fixture",
    repeat,
    "END:VEVENT",
  ]
    .filter(Boolean)
    .join("\r\n");
const ics = (...events: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR", ""].join("\r\n");
const xml = (token: string, ctag: string, entries: string[]) =>
  '<d:multistatus xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/">' +
  "<cs:getctag>" +
  ctag +
  "</cs:getctag>" +
  entries.join("") +
  "<d:sync-token>" +
  token +
  "</d:sync-token></d:multistatus>";
const response = (path: string, status = 200) =>
  "<d:response><d:href>" +
  path +
  "</d:href><d:status>HTTP/1.1 " +
  status +
  " status</d:status></d:response>";
const decodeScope = Schema.decodeSync(ScopedObservationSubscription);
const scopeFor = (config: CalendarSubscriptionConfig) =>
  decodeScope({
    subscriptionId: "calendar-incomplete-test",
    sourceKind: calendarSourceDefinition.kind,
    trustTier: "external_untrusted",
    configVersion: 1,
    config,
    normalizedTarget: normalizeCalendarTarget(config),
    normalizedFilter: normalizeCalendarFilterDigest(config),
    version: 1,
    audience: { kind: "user_private" },
    cursor: null,
    hostScope: {
      owner: { kind: "user_private" },
      credentialScopeKey: "synthetic",
      projectId: null,
      exclusiveBotId: null,
    },
  });

it.effect("keeps a due ICS reminder until the first live read after a missing checkpoint", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(at));
    const scope = scopeFor({
      access: "ics",
      feedUrl: "https://fixture.invalid/feed.ics",
      reminderLeadMinutes: 15,
    });
    const driver = makeCalendarCollectorDriver({
      perform: () =>
        Effect.succeed({
          status: 200,
          headers: {},
          body: encode(ics(fixtureEvent("due", "20261207T083000Z", "20261207T090000Z"))),
        }),
    });
    const seed = yield* driver.collectCheckpoint(scope, null, budget, null);
    yield* TestClock.adjust("20 minutes");
    const rebuild = yield* driver.collectCheckpoint(scope, seed.batch.nextCursor, budget, null);
    expect(rebuild.batch.historyGap?.reason).toBe("calendar_checkpoint_missing");
    expect(rebuild.batch.facts).toEqual([]);
    expect(rebuild.continueCollection).toBe(true);
    const live = yield* driver.collectCheckpoint(
      scope,
      rebuild.batch.nextCursor,
      budget,
      rebuild.checkpoint,
    );
    expect(live.batch.facts.map((fact) => fact.dedupeKey)).toEqual([
      expect.stringContaining("upcoming_reminder"),
    ]);
    const repeat = yield* driver.collectCheckpoint(
      scope,
      live.batch.nextCursor,
      budget,
      live.checkpoint,
    );
    expect(repeat.batch.facts).toEqual([]);
  }),
);

it.effect(
  "does not publish an ICS snapshot or accept its validators if a previously known event is past the bound",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      let stage = 0;
      const headers: Array<Readonly<Record<string, string>>> = [];
      const exchange: CalendarReadExchange = {
        perform: (request) =>
          Effect.sync(() => {
            if (request.kind !== "ics") throw new Error("Unexpected protocol");
            headers.push(request.headers);
            const fillers = Array.from({ length: 64 }, (_, i) => fixtureEvent("fixture-" + i));
            const body =
              stage === 1
                ? ics(...fillers, fixtureEvent("victim"))
                : ics(...fillers.slice(0, 63), fixtureEvent("victim"));
            return {
              status: 200,
              headers: {
                etag: '"fixture-' + stage + '"',
                "last-modified": "Mon, 0" + (6 + stage) + " Dec 2026 10:00:00 GMT",
              },
              body: encode(body),
            };
          }),
      };
      const scope = scopeFor({
        access: "ics",
        feedUrl: "https://fixture.invalid/feed.ics",
        reminderLeadMinutes: 0,
      });
      const driver = makeCalendarCollectorDriver(exchange);
      const seed = yield* driver.collectCheckpoint(scope, null, budget, null);
      stage = 1;
      for (let retry = 0; retry < 2; retry++) {
        const overflow = yield* driver
          .collectCheckpoint(scope, seed.batch.nextCursor, budget, seed.checkpoint)
          .pipe(Effect.result);
        expect(overflow._tag).toBe("Failure");
        if (overflow._tag === "Failure")
          expect(overflow.failure._tag).toBe("transient_unavailable");
      }
      stage = 2;
      const recovered = yield* driver.collectCheckpoint(
        scope,
        seed.batch.nextCursor,
        budget,
        seed.checkpoint,
      );
      expect(headers.slice(1).map((h) => h["if-none-match"])).toEqual([
        '"fixture-0"',
        '"fixture-0"',
        '"fixture-0"',
      ]);
      expect(headers[3]?.["if-modified-since"]).toBe(headers[1]?.["if-modified-since"]);
      expect(recovered.batch.facts).toEqual([]);
      expect(recovered.checkpoint).toContain("fixture-2");
    }),
);

it.effect(
  "does not persist an incomplete CalDAV collection sync or turn missing resources into deletions",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      let stage = 0;
      const tokens: (string | undefined)[] = [];
      const gets: string[] = [];
      const path = "/calendar/victim.ics";
      const exchange: CalendarReadExchange = {
        perform: (request) =>
          Effect.sync(() => {
            if (request.kind !== "webdav") throw new Error("Unexpected protocol");
            if (request.method === "PROPFIND")
              return {
                status: 207,
                headers: {},
                body: encode(xml("", stage === 0 ? "seed" : "changed", [])),
              };
            if (request.method === "REPORT") {
              tokens.push(request.body?.match(/<d:sync-token>(.*?)<\/d:sync-token>/)?.[1]);
              const entries =
                stage === 0
                  ? [response(path)]
                  : stage === 1
                    ? [
                        ...Array.from({ length: 64 }, (_, i) =>
                          response("/calendar/item-" + i + ".ics"),
                        ),
                        response(path, 404),
                      ]
                    : [response(path, 404)];
              return {
                status: 207,
                headers: {},
                body: encode(xml(stage === 0 ? "base-token" : "changed-token", "", entries)),
              };
            }
            gets.push(request.url);
            return { status: 200, headers: {}, body: encode(ics(fixtureEvent("victim"))) };
          }),
      };
      const scope = scopeFor({
        access: "caldav",
        calendarUrl: "https://fixture.invalid/calendar/",
        username: "fixture",
        credential: { provider: SecretProviderId.make("fixture"), reference: "caldav/fixture" },
        reminderLeadMinutes: 0,
      });
      const driver = makeCalendarCollectorDriver(exchange);
      const seed = yield* driver.collectCheckpoint(scope, null, budget, null);
      stage = 1;
      for (let retry = 0; retry < 2; retry++) {
        const overflow = yield* driver
          .collectCheckpoint(scope, seed.batch.nextCursor, budget, seed.checkpoint)
          .pipe(Effect.result);
        expect(overflow._tag).toBe("Failure");
        if (overflow._tag === "Failure")
          expect(overflow.failure._tag).toBe("transient_unavailable");
      }
      expect(gets).toEqual(["https://fixture.invalid/calendar/victim.ics"]);
      stage = 2;
      const recovered = yield* driver.collectCheckpoint(
        scope,
        seed.batch.nextCursor,
        budget,
        seed.checkpoint,
      );
      expect(tokens).toEqual([undefined, "base-token", "base-token", "base-token"]);
      expect(recovered.batch.facts.map((f) => f.payload)).toMatchObject([
        { factKind: "event_cancelled", uid: "victim" },
      ]);
    }),
);

it.effect(
  "rebuilds a stale DAV sync token once, never on a plain denial or an incomplete replacement",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const scope = scopeFor({
        access: "caldav",
        calendarUrl: "https://fixture.invalid/calendar/",
        username: "reader",
        credential: { provider: SecretProviderId.make("fixture"), reference: "caldav/fixture" },
      });
      const failure = '<error xmlns="DAV:"><valid-sync-token/></error>';
      const replies: [number, string][] = [
        [207, xml("opaque&amp;one", "", [])],
        [403, '<error xmlns="DAV:"><need-privileges/></error>'],
        [403, '<error xmlns="DAV:"><valid-sync-token xmlns="urn:example"/></error>'],
        [403, failure],
        [207, xml("", "", [])],
        [409, failure],
        [207, xml("fresh", "", [])],
      ];
      const tokens: string[] = [];
      const driver = makeCalendarCollectorDriver({
        perform: (request) =>
          Effect.sync(() => {
            if (request.kind !== "webdav") throw new Error("Unexpected protocol");
            if (request.method === "PROPFIND")
              return { status: 207, headers: {}, body: encode(xml("", "", [])) };
            expect(request.method).toBe("REPORT");
            expect(request.headers.depth).toBe("0");
            expect(request.body).toContain("<d:sync-level>1</d:sync-level>");
            tokens.push(
              request.body?.includes("<d:sync-token/>")
                ? ""
                : (request.body?.match(/<d:sync-token>(.*?)<\/d:sync-token>/)?.[1] ?? "missing"),
            );
            const reply = replies.shift();
            if (!reply) throw new Error("Unexpected retry");
            return { status: reply[0], headers: {}, body: encode(reply[1]) };
          }),
      });
      const seed = yield* driver.collectCheckpoint(scope, null, budget, null);
      const next = driver.collectCheckpoint(scope, seed.batch.nextCursor, budget, seed.checkpoint);
      for (const reason of ["auth_failed", "auth_failed", "transient_unavailable"]) {
        expect((yield* Effect.flip(next))._tag).toBe(reason);
      }
      const recovered = yield* next;
      expect(recovered.checkpoint).toContain("fresh");
      expect(recovered.batch.facts).toEqual([]);
      expect(tokens).toEqual([
        "",
        "opaque&amp;one",
        "opaque&amp;one",
        "opaque&amp;one",
        "",
        "opaque&amp;one",
        "",
      ]);
    }),
);

it("accepts exact-sized reports but rejects explicit provider-limited WebDAV results", () => {
  const entries = Array.from({ length: 64 }, (_, i) => response("/calendar/item-" + i + ".ics"));
  const full = parseCalDavReport(encode(xml("valid", "", entries)));
  expect(full?.incomplete).toBe(false);
  expect(full?.incomplete === false && full.entries.length).toBe(64);
  expect(
    parseCalDavReport(encode(xml("partial", "", [response("/calendar/", 507), entries[0]!]))),
  ).toEqual({ incomplete: true });
});

it("distinguishes exact-sized ICS events from raw, orphan-override and recurrence bounds", () => {
  const day = 86_400_000;
  const start = Date.parse("2026-12-08T00:00:00.000Z");
  const window = { startMs: start, endMs: start + 80 * day, nowMs: start, reminderLeadMs: 0 };
  const exact = Array.from({ length: 64 }, (_, i) => fixtureEvent("exact-" + i));
  const full = parseIcsDocument(ics(...exact), window);
  expect(full._tag === "events" && full.events.length).toBe(64);
  expect(parseIcsDocument(ics(...exact, fixtureEvent("over-limit")), window)).toEqual({
    _tag: "incomplete",
  });
  const rawOverflow = Array.from({ length: 129 }, (_, i) =>
    fixtureEvent("raw-" + i, "20200101T000000Z", "20200101T010000Z"),
  );
  expect(parseIcsDocument(ics(...rawOverflow), window)).toEqual({ _tag: "incomplete" });
  const orphan = Array.from({ length: 65 }, (_, i) =>
    fixtureEvent(
      "orphan-" + i,
      "20261208T090000Z",
      "20261208T100000Z",
      "RECURRENCE-ID:20261208T090000Z",
    ),
  );
  expect(parseIcsDocument(ics(...orphan), window)).toEqual({ _tag: "incomplete" });
  expect(
    parseIcsDocument(
      ics(
        fixtureEvent("recur", "20261208T090000Z", "20261208T100000Z", "RRULE:FREQ=DAILY;COUNT=65"),
      ),
      window,
    ),
  ).toEqual({ _tag: "incomplete" });
  const exactRecurrence = parseIcsDocument(
    ics(
      fixtureEvent(
        "bounded-series",
        "20261208T090000Z",
        "20261208T100000Z",
        "RRULE:FREQ=DAILY;COUNT=64",
      ),
    ),
    window,
  );
  expect(exactRecurrence._tag === "events" && exactRecurrence.events.length).toBe(64);
  for (const oldEvent of [
    fixtureEvent(
      "old-series",
      "20200101T090000Z",
      "20200101T100000Z",
      "RRULE:FREQ=DAILY;COUNT=3000",
    ),
    fixtureEvent(
      "old-zoned-series",
      "20200101T090000Z",
      "20200101T100000Z",
      "RRULE:FREQ=DAILY;COUNT=3000",
    )
      .replace("DTSTART:20200101", "DTSTART;TZID=Etc/UTC:20200101")
      .replace("DTEND:20200101", "DTEND;TZID=Etc/UTC:20200101")
      .replaceAll("0000Z", "0000"),
  ]) {
    expect(parseIcsDocument(ics(oldEvent), window)).toEqual({ _tag: "incomplete" });
  }
});

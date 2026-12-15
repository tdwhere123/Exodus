// @effect-diagnostics globalDate:off globalDateInEffect:off -- Synthetic events use fixed UTC dates.
import { expect, it } from "@effect/vitest";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import {
  ScopedObservationSubscription,
  type ObservationFactBatch,
} from "@exodus/observation-core/collector";
import type { ObservationCursor } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { makeCalendarCollectorDriver, type CalendarReadExchange } from "../src/collector.ts";
import {
  calendarSourceDefinition,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
} from "../src/definition.ts";

const config = { access: "google", accountId: "synthetic-only", reminderLeadMinutes: 0 } as const;
const scope = Schema.decodeSync(ScopedObservationSubscription)({
  subscriptionId: "synthetic-google-pagination",
  sourceKind: calendarSourceDefinition.kind,
  configVersion: 1,
  trustTier: "external_untrusted",
  config,
  normalizedTarget: normalizeCalendarTarget(config),
  normalizedFilter: normalizeCalendarFilterDigest(config),
  audience: { kind: "user_private" },
  cursor: null,
  version: 1,
  hostScope: {
    owner: { kind: "user_private" },
    credentialScopeKey: "fixture-only",
    projectId: null,
    exclusiveBotId: null,
  },
});
const at = Date.parse("2026-12-07T08:00:00.000Z");
const mk = (id: string) => ({
  id,
  iCalUID: id,
  summary: "Synthetic",
  status: "confirmed",
  start: { dateTime: "2026-12-08T09:00:00.000Z" },
  end: { dateTime: "2026-12-08T10:00:00.000Z" },
});
const okay = (data: unknown) => ({
  status: 200,
  headers: {},
  body: new TextEncoder().encode(JSON.stringify(data)),
});
const budget = { maxFacts: PositiveInt.make(1), timeoutMs: PositiveInt.make(30_000) };

it.effect(
  "drains a five-page Google snapshot after restarts without extending coverage early",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(at);
      const events = Array.from({ length: 205 }, (_, i) => mk("initial-" + i));
      const requests: Readonly<Record<string, string>>[] = [];
      const exchange: CalendarReadExchange = {
        perform: (request) =>
          Effect.sync(() => {
            if (request.kind !== "google") throw new Error("expected Google query");
            requests.push(request.query);
            const page = Number(request.query.pageToken ?? "0");
            return okay({
              items: events.slice(page * 50, (page + 1) * 50),
              ...(page < 4 ? { nextPageToken: String(page + 1) } : { nextSyncToken: "terminal" }),
            });
          }),
      };
      let checkpoint: string | null = null;
      let cursor: ObservationCursor | null = null;
      const created: string[] = [];
      let complete = false;
      for (let i = 0; i < 230 && !complete; i++) {
        const result: Published = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
          scope,
          cursor,
          budget,
          checkpoint,
        );
        expect(result.calendarDelta).toBe(false);
        complete = result.batch.coverageInterval.coveredThroughAt !== null;
        for (const f of result.batch.facts) created.push((f.payload as { uid: string }).uid);
        expect(result.batch.facts.length).toBeLessThanOrEqual(1);
        if (!complete) {
          expect(result.batch.baselineSnapshot).toBeUndefined();
          expect(result.batch.coverageInterval.coverageMode).toBe("latest_snapshot");
        }
        cursor = result.batch.nextCursor;
        checkpoint = result.checkpoint;
        yield* TestClock.adjust("5 minutes");
      }
      expect(complete).toBe(true);
      expect(created.sort()).toEqual(events.map((e) => e.id).sort());
      expect(requests.map((x) => x.pageToken)).toEqual([undefined, "1", "2", "3", "4"]);
      expect(new Set(requests.map((x) => x.timeMin)).size).toBe(1);
      expect(new Set(requests.map((x) => x.timeMax)).size).toBe(1);
      expect(requests.every((x) => x.syncToken === undefined && x.maxResults === "50")).toBe(true);
    }),
);

const wide = { ...budget, maxFacts: PositiveInt.make(64) };
type Published = {
  readonly batch: ObservationFactBatch;
  readonly checkpoint: string | null;
  readonly calendarDelta: boolean;
};
const fact = (value: ObservationFactBatch["facts"][number]) =>
  value.payload as { uid: string; factKind: string };

it.effect(
  "keeps the original incremental anchor through an unconsumed page and explicit cancel",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(at);
      const queries: Readonly<Record<string, string>>[] = [];
      const exchange: CalendarReadExchange = {
        perform: (request) =>
          Effect.sync(() => {
            if (request.kind !== "google") throw new Error("expected Google query");
            const q = request.query;
            queries.push(q);
            if (q.syncToken === undefined)
              return okay({ items: [mk("retired")], nextSyncToken: "start" });
            if (q.syncToken === "next") return okay({ items: [], nextSyncToken: "next" });
            if (q.pageToken === undefined)
              return okay({
                items: [mk("add-a"), mk("add-b"), { id: "retired", status: "cancelled" }],
                nextPageToken: "more",
              });
            return okay({ items: [mk("add-c")], nextSyncToken: "next" });
          }),
      };
      const opened = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
        scope,
        null,
        wide,
        null,
        7,
      );
      let state: Published = opened;
      const all: string[] = [];
      for (let i = 0; i < 4; i++) {
        state = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
          scope,
          state.batch.nextCursor,
          budget,
          state.checkpoint,
          7,
        );
        expect(state.calendarDelta).toBe(true);
        all.push(...state.batch.facts.map((f) => fact(f).factKind + ":" + fact(f).uid));
        expect(state.batch.baselineSnapshot).toBeUndefined();
        if (i < 3) expect(state.batch.coverageInterval.coveredThroughAt).toBeNull();
      }
      expect(all).toEqual([
        "event_created:add-a",
        "event_created:add-b",
        "event_cancelled:retired",
        "event_created:add-c",
      ]);
      expect(state.batch.coverageInterval.coverageMode).toBe("full_catchup");
      expect(state.batch.coverageInterval.coveredThroughAt).not.toBeNull();
      yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
        scope,
        state.batch.nextCursor,
        budget,
        state.checkpoint,
        7,
      );
      expect(queries.map((q) => [q.syncToken, q.pageToken])).toEqual([
        [undefined, undefined],
        ["start", undefined],
        ["start", "more"],
        ["next", undefined],
      ]);
      expect(
        queries.slice(1).every((q) => q.timeMin === undefined && q.timeMax === undefined),
      ).toBe(true);
    }),
);

it.effect(
  "reports one history gap and defers snapshot absence until the terminal page is read",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(at);
      let rebuilding = false;
      const queries: Readonly<Record<string, string>>[] = [];
      const exchange: CalendarReadExchange = {
        perform: (request) =>
          Effect.sync(() => {
            if (request.kind !== "google") throw new Error("expected Google query");
            const q = request.query;
            queries.push(q);
            if (!rebuilding)
              return okay({
                items: [mk("keep"), mk("missing-a"), mk("missing-b")],
                nextSyncToken: "old",
              });
            if (q.syncToken === "old") return { status: 410, headers: {}, body: new Uint8Array() };
            if (q.syncToken === "rebuilt") return okay({ items: [], nextSyncToken: "rebuilt" });
            if (!q.pageToken) return okay({ items: [mk("new")], nextPageToken: "tail" });
            return okay({ items: [mk("keep")], nextSyncToken: "rebuilt" });
          }),
      };
      const opened = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
        scope,
        null,
        wide,
        null,
        7,
      );
      rebuilding = true;
      yield* TestClock.adjust("5 minutes");
      const starting = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
        scope,
        opened.batch.nextCursor,
        budget,
        opened.checkpoint,
        7,
      );
      expect(starting.calendarDelta).toBe(false);
      expect(starting.batch.historyGap?.reason).toBe("calendar_sync_token_gone");
      expect(starting.batch.historyGap?.gapFromAt).toBe(opened.batch.nextCursor.coveredThroughAt);
      expect(starting.batch.facts.map((f) => fact(f).uid)).toEqual(["new"]);
      expect(starting.batch.baselineSnapshot).toBeUndefined();
      expect(starting.batch.nextCursor.coveredThroughAt).toBeNull();
      yield* TestClock.adjust("5 minutes");
      const firstSweep = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
        scope,
        starting.batch.nextCursor,
        budget,
        starting.checkpoint,
        7,
      );
      expect(firstSweep.calendarDelta).toBe(false);
      expect(firstSweep.batch.facts.map((f) => fact(f).uid)).toEqual(["missing-a"]);
      expect(firstSweep.batch.historyGap).toBeUndefined();
      expect(firstSweep.batch.baselineSnapshot).toBeUndefined();
      expect(firstSweep.batch.nextCursor.coveredThroughAt).toBeNull();
      expect(queries.at(-1)?.pageToken).toBe("tail");
      const complete = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
        scope,
        firstSweep.batch.nextCursor,
        budget,
        firstSweep.checkpoint,
        7,
      );
      expect(complete.calendarDelta).toBe(false);
      expect(complete.batch.facts.map((f) => fact(f))).toMatchObject([
        { uid: "missing-b", factKind: "event_cancelled" },
      ]);
      expect(complete.batch.baselineSnapshot?.replacesPriorBaseline).toBe(false);
      expect(complete.batch.baselineSnapshot?.entities).toHaveLength(2);
      expect(complete.batch.historyGap).toBeUndefined();
      expect(complete.batch.nextCursor.historyGap?.reason).toBe("calendar_sync_token_gone");
      expect(queries.slice(2).map((q) => q.timeMin)).toEqual([
        queries[2]?.timeMin,
        queries[2]?.timeMin,
      ]);
      expect(queries.slice(2).map((q) => q.timeMax)).toEqual([
        queries[2]?.timeMax,
        queries[2]?.timeMax,
      ]);
    }),
);

it.effect("caps provider polls and refuses malformed or unauthoritative staged pages", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    const queries: Readonly<Record<string, string>>[] = [];
    let replacing = false;
    const exchange: CalendarReadExchange = {
      perform: (request) =>
        Effect.sync(() => {
          if (request.kind !== "google") throw new Error("expected Google query");
          const q = request.query;
          queries.push(q);
          if (replacing)
            return okay({
              items: [mk("first"), mk("authorized-after-refresh")],
              nextSyncToken: "new",
            });
          return okay({ items: [mk("first"), mk("old-unpublished")], nextPageToken: "tail" });
        }),
    };
    const before = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
      scope,
      null,
      budget,
      null,
      7,
    );
    const missing = yield* makeCalendarCollectorDriver(exchange)
      .collectCheckpoint(scope, before.batch.nextCursor, budget, before.checkpoint)
      .pipe(Effect.flip);
    expect(missing._tag).toBe("auth_failed");
    const corrupt = (before.checkpoint ?? "").replace('"offset":1', '"offset":99');
    const malformed = yield* makeCalendarCollectorDriver(exchange)
      .collectCheckpoint(scope, before.batch.nextCursor, budget, corrupt, 7)
      .pipe(Effect.flip);
    expect(malformed._tag).toBe("transient_unavailable");
    expect(queries).toHaveLength(1);
    replacing = true;
    const renewed = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
      scope,
      before.batch.nextCursor,
      wide,
      before.checkpoint,
      8,
    );
    expect(renewed.batch.facts.map((f) => fact(f).uid)).toEqual(["authorized-after-refresh"]);
    expect(queries[1]?.pageToken).toBeUndefined();
    expect(queries[1]?.syncToken).toBeUndefined();
    let pages = 0;
    const empty: CalendarReadExchange = {
      perform: () =>
        Effect.sync(() => {
          pages++;
          return okay({ items: [], nextPageToken: String(pages) });
        }),
    };
    const capped = yield* makeCalendarCollectorDriver(empty).collectCheckpoint(
      scope,
      null,
      wide,
      null,
      8,
    );
    expect(pages).toBe(4);
    expect(capped.batch.nextCursor.coveredThroughAt).toBeNull();
  }),
);

it.effect(
  "restarts an expired initial page token without blessing sightings from the abandoned sweep",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(at);
      let stage = 0;
      const queries: Readonly<Record<string, string>>[] = [];
      const exchange: CalendarReadExchange = {
        perform: (request) =>
          Effect.sync(() => {
            if (request.kind !== "google") throw new Error("expected Google query");
            queries.push(request.query);
            if (stage === 0)
              return okay({
                items: [mk("abandoned-page-sighting")],
                nextPageToken: "expired-tail",
              });
            if (stage === 1) return { status: 410, headers: {}, body: new Uint8Array() };
            return okay({ items: [mk("current")], nextSyncToken: "final" });
          }),
      };
      const partial = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
        scope,
        null,
        budget,
        null,
        7,
      );
      stage = 1;
      yield* TestClock.adjust("5 minutes");
      const reset = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
        scope,
        partial.batch.nextCursor,
        wide,
        partial.checkpoint,
        7,
      );
      expect(reset.batch.coverageInterval.coveredThroughAt).toBeNull();
      expect(reset.batch.baselineSnapshot).toBeUndefined();
      expect(reset.batch.historyGap).toBeUndefined();
      expect(reset.batch.facts).toEqual([]);
      stage = 2;
      yield* TestClock.adjust("5 minutes");
      const finish = yield* makeCalendarCollectorDriver(exchange).collectCheckpoint(
        scope,
        reset.batch.nextCursor,
        wide,
        reset.checkpoint,
        7,
      );
      expect(finish.batch.facts.map((f) => fact(f).factKind + ":" + fact(f).uid)).toEqual([
        "event_created:current",
        "event_cancelled:abandoned-page-sighting",
      ]);
      expect(finish.batch.baselineSnapshot?.replacesPriorBaseline).toBe(false);
      expect(finish.batch.coverageInterval.coveredThroughAt).not.toBeNull();
      expect(queries.map((q) => q.pageToken)).toEqual([undefined, "expired-tail", undefined]);
      expect(new Set(queries.map((q) => q.timeMin)).size).toBe(1);
      expect(new Set(queries.map((q) => q.timeMax)).size).toBe(1);
    }),
);

it.effect("never promotes a malformed terminal response or repeated continuation", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    for (const body of [
      { items: [mk("never-publish")] },
      { items: [mk("never-publish")], nextPageToken: "page", nextSyncToken: "illegal-both" },
      { items: [{}], nextSyncToken: "illegal-item" },
      {
        items: Array.from({ length: 51 }, (_, i) => mk("too-many-" + i)),
        nextSyncToken: "illegal-size",
      },
    ]) {
      const bad = makeCalendarCollectorDriver({ perform: () => Effect.succeed(okay(body)) });
      const error = yield* bad.collectCheckpoint(scope, null, budget, null, 7).pipe(Effect.flip);
      expect(error._tag).toBe("transient_unavailable");
    }
    let called = 0;
    const duplicate = makeCalendarCollectorDriver({
      perform: () =>
        Effect.sync(() => {
          called++;
          return okay({ items: [], nextPageToken: "repeated" });
        }),
    });
    const refused = yield* duplicate
      .collectCheckpoint(scope, null, wide, null, 7)
      .pipe(Effect.flip);
    expect(refused._tag).toBe("transient_unavailable");
    expect(called).toBe(2);
  }),
);

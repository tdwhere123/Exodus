import {
  EntityVersion,
  NonNegativeInt,
  PositiveInt,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  ObservationFactBatch,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Schema from "effect/Schema";
import { expect, it } from "@effect/vitest";

import { makeGmailObservationCollector } from "../src/collector.ts";
import { normalizeMailFilter, mailSourceDefinition } from "../src/definition.ts";
import { encodeGmailProgress } from "../src/gmailProgress.ts";
import type { GmailExchange } from "../src/gmailSync.ts";

const config = { accountId: "synthetic-mail", label: "INBOX" };
const decodeFactBatch = Schema.decodeSync(ObservationFactBatch);
const now = ObservationInstant.make("2025-01-01T00:00:00.000Z");
const scope = Schema.decodeSync(ScopedObservationSubscription)({
  subscriptionId: "mail-synthetic",
  hostScope: {
    owner: { kind: "user_private" },
    credentialScopeKey: "fake-scope",
    projectId: null,
    exclusiveBotId: null,
  },
  audience: { kind: "user_private" },
  sourceKind: mailSourceDefinition.kind,
  trustTier: mailSourceDefinition.trustTier,
  configVersion: mailSourceDefinition.configVersion,
  config,
  normalizedTarget: "gmail:synthetic-mail",
  normalizedFilter: normalizeMailFilter(config),
  version: 1,
  cursor: null,
});
const budget = { maxFacts: PositiveInt.make(64), timeoutMs: PositiveInt.make(30_000) };
const synced = {
  subscriptionId: scope.subscriptionId,
  cursorToken: encodeGmailProgress({ start: "100", page: null, partial: null }),
  coverageMode: "full_catchup" as const,
  coveredFromAt: now,
  coveredThroughAt: now,
  historyGap: { reason: "prior gap", gapFromAt: null, gapThroughAt: now, detectedAt: now },
  syncedAt: now,
  version: EntityVersion.make(7),
};
const gone = { status: 404 } as const;
const ok = (body: unknown) => ({ status: 200, body }) as const;
const matched = { id: "old", threadId: "t", labelIds: ["INBOX"], payload: { headers: [] } };

it.effect("checks all labels and MIME headers before bounding the stored preview", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(now) + 1_000);
    const labels = Array.from({ length: 100 }, (_, i) => "Label_" + i);
    const headers = Array.from({ length: 100 }, () => ({ name: "X-Test", value: "test" }));
    const collector = makeGmailObservationCollector(
      (_config, _scope, op) => {
        if (op.kind === "history")
          return Effect.succeed(
            ok({
              historyId: "101",
              history: [
                { id: "101", messagesAdded: ["live", "trash"].map((id) => ({ message: { id } })) },
              ],
            }),
          );
        if (op.kind !== "message") return Effect.die("Unexpected Gmail operation");
        return Effect.succeed(
          ok({
            ...matched,
            id: op.id,
            labelIds: op.id === "live" ? [...labels, "INBOX"] : ["INBOX", ...labels, "TRASH"],
            payload: {
              mimeType: "text/plain",
              headers: [
                ...headers,
                { name: "From", value: "a@example.invalid" },
                { name: "Content-Disposition", value: "attachment" },
              ],
              body: { data: "c2VjcmV0" },
            },
          }),
        );
      },
      () => Effect.succeed(new Set(["gmail:live"])),
    );
    const batch = decodeFactBatch(yield* collector.collect(scope, synced, budget));
    expect(batch.facts.map((fact) => fact.entityKey)).toEqual(["gmail:live", "gmail:trash"]);
    expect(batch.facts[0]?.payload).toMatchObject({
      messageAdded: true,
      message: { sender: "a@example.invalid", text: "", attachments: [{ mimeType: "text/plain" }] },
    });
    expect(batch.facts[0]?.payload).toHaveProperty("message.labels.length", 100);
    expect(batch.facts[1]?.payload).not.toHaveProperty("messageAdded");
  }),
);

it.effect("freezes the recovery boundary across partial pages without absorbing later mail", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(now) + 1_000);
    const added = (id: string) => ({ id, messagesAdded: [{ message: { id: "m" + id } }] });
    const seen: string[] = [];
    const collector = makeGmailObservationCollector(
      (_config, _scope, op) => {
        if (op.kind === "profile") return Effect.succeed(ok({ historyId: "100" }));
        if (op.kind === "list") return Effect.succeed(ok({ messages: [{ id: "old" }] }));
        if (op.kind === "history") {
          if (op.start === "104")
            return Effect.succeed(ok({ historyId: "105", history: [added("105")] }));
          return Effect.succeed(
            ok(
              op.page === null
                ? {
                    historyId: "104",
                    nextPageToken: "second",
                    history: ["101", "102", "103"].map(added),
                  }
                : { historyId: "105", history: [added("104"), added("105")] },
            ),
          );
        }
        seen.push(op.id);
        return Effect.succeed(ok({ ...matched, id: op.id }));
      },
      () => Effect.succeed(new Set<string>()),
    );
    const first = yield* collector.collect({ ...scope, processGeneration: "before" }, null, budget);
    expect(first.facts).toEqual([]);
    const resumed = { ...scope, processGeneration: "after" };
    const page1 = decodeFactBatch(yield* collector.collect(resumed, first.nextCursor, budget));
    expect(page1.offlineWindowState).toBe("open");
    expect(page1.offlineBatch).toBeDefined();
    const partial = decodeFactBatch(yield* collector.collect(resumed, page1.nextCursor, budget));
    expect(partial.offlineBatch).toBe(page1.offlineBatch);
    expect(partial.offlineWindowState).toBe("open");
    const page2 = decodeFactBatch(yield* collector.collect(resumed, partial.nextCursor, budget));
    expect(page2.offlineBatch).toBe(page1.offlineBatch);
    expect(page2.offlineWindowState).toBe("closed");
    expect(page2.observedAfterCursorVersion).toBe(first.nextCursor.version);
    expect(page2.nextCursor.coveredThroughAt).toBeNull();
    expect(seen).toEqual(["old", "m101", "m102", "m103", "m104"]);
    const live = decodeFactBatch(yield* collector.collect(resumed, page2.nextCursor, budget));
    expect(live.offlineBatch).toBeUndefined();
    expect(live.facts.map((fact) => fact.entityKey)).toEqual(["gmail:m105"]);
    expect(live.nextCursor.coverageMode).toBe("full_catchup");
  }),
);

it.effect("invalidates an unfinished offline batch when History expires before the next page", () =>
  Effect.gen(function* () {
    const collector = makeGmailObservationCollector(
      (_config, _scope, op) =>
        Effect.succeed(
          op.kind === "history"
            ? op.page === null
              ? ok({
                  historyId: "109",
                  nextPageToken: "second",
                  history: [{ id: "101", messagesAdded: [{ message: { id: "old" } }] }],
                })
              : gone
            : op.kind === "profile"
              ? ok({ historyId: "110" })
              : op.kind === "list"
                ? ok({})
                : ok(matched),
        ),
      () => Effect.succeed(new Set<string>()),
    );
    const first = yield* collector.collect(scope, synced, budget);
    expect(first.offlineWindowState).toBe("open");
    const expired = decodeFactBatch(yield* collector.collect(scope, first.nextCursor, budget));
    expect(expired.offlineBatch).toBe(first.offlineBatch);
    expect(expired.offlineWindowState).toBe("invalidated");
    expect(expired.historyGap?.reason).toContain("expired");
    expect(expired.facts).toEqual([]);
  }),
);

it.effect("rejects non-private owners or mismatched scope before any provider read", () =>
  Effect.gen(function* () {
    let reads = 0;
    const exchange: GmailExchange = () => {
      reads += 1;
      return Effect.succeed(gone);
    };
    const collector = makeGmailObservationCollector(exchange, () =>
      Effect.succeed(new Set<string>()),
    );
    const denied = yield* Effect.flip(
      collector.collect(
        {
          ...scope,
          audience: { kind: "restricted_work" },
        },
        null,
        budget,
      ),
    );
    expect(denied._tag).toBe("auth_failed");
    expect(reads).toBe(0);
  }),
);

it.effect(
  "uses provider and ledger cursor versions independently, and only tombstones known entities",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(now) + 1_000);
      const collector = makeGmailObservationCollector(
        (_config, _scope, op) => {
          expect(op).toEqual({ kind: "history", start: "100", page: null });
          return Effect.succeed(
            ok({
              historyId: "101",
              history: [
                {
                  id: "101",
                  messagesDeleted: [{ message: { id: "old" } }, { message: { id: "unknown" } }],
                },
              ],
            }),
          );
        },
        (id, keys) => {
          expect(id).toBe(scope.subscriptionId);
          expect(keys).toEqual(["gmail:old", "gmail:unknown"]);
          return Effect.succeed(new Set(["gmail:old"]));
        },
      );
      const batch = decodeFactBatch(yield* collector.collect(scope, synced, budget));
      expect(batch.nextCursor.version).toBe(EntityVersion.make(8));
      expect(batch.coverageInterval.cursorVersion).toBe(Revision.make(8));
      expect(batch.coverageInterval.intervalOrdinal).toBe(NonNegativeInt.make(0));
      expect(batch.nextCursor.historyGap).toEqual(synced.historyGap);
      expect(batch.facts.map((f) => f.dedupeKey)).toEqual(["gmail-history:101:old"]);
      expect(batch.facts[0]?.stateSnapshot).toEqual({ status: "removed" });
      expect(JSON.stringify(batch)).not.toContain("unknown");
    }),
);

it.effect(
  "recovers expired history as a bounded baseline and records an explicit gap, not synthetic arrivals or deletions",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(now) + 1_000);
      const collector = makeGmailObservationCollector(
        (_config, _scope, op) =>
          Effect.succeed(
            op.kind === "history"
              ? gone
              : op.kind === "profile"
                ? ok({ historyId: "110" })
                : op.kind === "list"
                  ? ok({ messages: [{ id: "old" }], nextPageToken: "more" })
                  : ok(matched),
          ),
        () => Effect.die("Snapshot must not look up or delete missing members"),
      );
      const batch = decodeFactBatch(yield* collector.collect(scope, synced, budget));
      expect(batch.facts).toEqual([]);
      expect(batch.historyGap?.reason).toContain("expired");
      expect(batch.nextCursor.coverageMode).toBe("latest_snapshot");
      expect(batch.baselineSnapshot).toMatchObject({
        baselineId: "gmail:110",
        replacesPriorBaseline: false,
        entities: [{ entityKey: "gmail:old", state: { status: "present" } }],
      });
    }),
);

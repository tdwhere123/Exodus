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

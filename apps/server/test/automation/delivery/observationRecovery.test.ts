import { assert, it } from "@effect/vitest";
import { EntityVersion, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { BUILTIN_OBSERVATION_SOURCE_KINDS as builtins } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  createSubscriptionInTx,
  readCursorInTx,
  upsertCursorInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { reconcileObservationSubscriptionsOnStartup } from "../../../src/automation/delivery/observationRecovery.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

const at = "2026-11-26T00:00:00.000Z";

it.effect("applies the same startup coverage policy to legacy and namespaced source kinds", () =>
  Effect.gen(function* () {
    const cases = [
      ["schedule", "latest_snapshot"],
      [builtins.schedule, "latest_snapshot"],
      ["pull_request", "latest_snapshot"],
      [builtins.pullRequest, "latest_snapshot"],
      ["issue", "latest_snapshot"],
      [builtins.issue, "latest_snapshot"],
      ["webhook", "history_gap"],
      [builtins.webhook, "history_gap"],
      ["workflow", "history_gap"],
      [builtins.workflow, "history_gap"],
      ["host_perception", "history_gap"],
      [builtins.hostPerception, "history_gap"],
      ["connector.retired-feed", "history_gap"],
    ] as const;
    for (const [sourceKind] of cases) {
      const subscription = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make(sourceKind),
        sourceKind,
        targetKey: "target",
        credentialScopeKey: "credentials",
        filterDigest: "all",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule:
          sourceKind === "schedule" || sourceKind === builtins.schedule
            ? { type: "interval", everyMs: 60_000 }
            : null,
        nextDueAt: null,
        status: "active",
        createdAt: at,
        updatedAt: at,
      });
      yield* upsertCursorInTx({
        subscriptionId: subscription.subscriptionId,
        cursorValue: "snapshot",
        coverageMode: "latest_snapshot",
        coveredFromAt: at,
        coveredThroughAt: at,
        gapReason: null,
        lastSyncAt: at,
        expectedVersion: null,
        expectedSubscriptionVersion: subscription.version,
      });
    }

    const startedAt = "2026-11-26T00:00:05.000Z";
    yield* TestClock.setTime(Date.parse(startedAt));
    yield* reconcileObservationSubscriptionsOnStartup(startedAt);
    for (const [sourceKind, coverageMode] of cases) {
      const cursor = yield* readCursorInTx(ObservationSubscriptionId.make(sourceKind));
      assert.include(cursor, {
        coverageMode,
        version: EntityVersion.make(coverageMode === "history_gap" ? 2 : 1),
      });
      if (sourceKind === "connector.retired-feed") {
        assert.equal(cursor?.gapReason, "Source continuity across process loss is unverified.");
      }
    }
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

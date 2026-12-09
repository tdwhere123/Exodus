import { assert, it } from "@effect/vitest";
import {
  EntityVersion,
  ObservationSubscriptionId,
  PositiveInt,
} from "@exodus/contracts/protocol/identity";
import {
  defineEnvironmentSource,
  layerFromDefinitions,
  ObservationSourceKind,
} from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { reconcileObservationSubscriptionsOnStartup } from "../../src/automation/delivery/observationRecovery.ts";
import { selectObservationCollector } from "../../src/observation/collectorDriverRegistry.ts";
import type {
  PollObservationCollector,
  PushObservationCollector,
} from "../../src/observation/collectorDriverRegistry.ts";
import { sourceTrustTier } from "../../src/observation/truth/observationLedgerCodec.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  upsertCursorInTx,
} from "../../src/observation/truth/observationStore.ts";
import * as SqlitePersistence from "../../src/platform/sqlite/Sqlite.ts";

const at = "2026-11-26T00:00:00.000Z";
const hostKind = ObservationSourceKind.make("virtual.host-feed");
const pollKind = ObservationSourceKind.make("virtual.poll-feed");
const pushKind = ObservationSourceKind.make("virtual.push-feed");

const definition = (
  kind: ObservationSourceKind,
  trustTier: "host_local" | "external_untrusted",
  modes: ReadonlyArray<"full_catchup" | "latest_snapshot" | "push_stream">,
) =>
  defineEnvironmentSource({
    kind,
    trustTier,
    configVersion: PositiveInt.make(1),
    configSchema: Schema.Struct({ room: Schema.String }),
    supportedCoverageModes: modes,
    normalizeTarget: () => "target",
    normalizeFilter: () => "all",
  });

const host = definition(hostKind, "host_local", ["full_catchup"]);
const poll = definition(pollKind, "external_untrusted", ["latest_snapshot", "full_catchup"]);
const push = definition(pushKind, "external_untrusted", ["push_stream"]);

const collectors = [
  {
    lifecycle: "poll",
    definition: host,
    intervalMs: () => 1000,
    pace: "due",
    collect: () => Effect.void,
  },
  {
    lifecycle: "poll",
    definition: poll,
    intervalMs: () => 1000,
    pace: "interval",
    collect: () => Effect.void,
  },
  {
    lifecycle: "push",
    definition: push,
    start: () => Effect.void,
    stop: () => Effect.void,
  },
] as const satisfies ReadonlyArray<PollObservationCollector | PushObservationCollector>;

it.effect("dispatches and labels virtual drivers from registry metadata", () =>
  Effect.sync(() => {
    assert.equal(
      selectObservationCollector(hostKind, collectors)?.definition.trustTier,
      "host_local",
    );
    assert.equal(selectObservationCollector(pollKind, collectors)?.lifecycle, "poll");
    assert.equal(selectObservationCollector(pushKind, collectors)?.lifecycle, "push");
    assert.equal(selectObservationCollector("virtual.missing", collectors), undefined);
    assert.equal(sourceTrustTier(hostKind, [host, poll, push]), "host_local");
    assert.equal(sourceTrustTier(pollKind, [host, poll, push]), "external_untrusted");
    assert.equal(
      sourceTrustTier(ObservationSourceKind.make("builtin.schedule"), [poll]),
      "host_local",
    );
    assert.equal(
      sourceTrustTier(ObservationSourceKind.make("acme.unknown"), [poll]),
      "external_untrusted",
    );
  }),
);

it.effect("recovers restart coverage from virtual source metadata", () =>
  Effect.gen(function* () {
    const cases = [
      [hostKind, "latest_snapshot"],
      [pollKind, "latest_snapshot"],
      [pushKind, "history_gap"],
      [ObservationSourceKind.make("virtual.unknown"), "history_gap"],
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
        schedule: null,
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
    }
  }).pipe(
    Effect.provide(
      layerFromDefinitions([host, poll, push]).pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  ),
);

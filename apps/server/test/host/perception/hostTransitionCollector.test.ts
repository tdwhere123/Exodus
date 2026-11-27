import { assert, it } from "@effect/vitest";
import { PositiveInt, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type {
  HostResourcesSnapshot,
  PhysicalResourceOperationalNotice,
} from "@exodus/contracts/host";
import { ObservationFactBatch } from "@exodus/observation-core/collector";
import { ObservationChangeFeed, ObservationTruthQuery } from "@exodus/observation-core/feed";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  buildHostTransitionBatch,
  hostPerceptionSourceDefinition,
  makeHostTransitionCollector,
} from "../../../src/host/perception/hostTransitionCollector.ts";
import {
  memoryLedger,
  readCounts,
  seedSubscription,
} from "../../exodus/observation/core/observationLedger.testkit.ts";

const subscriptionId = ObservationSubscriptionId.make("local-host");
const observedAt = DateTime.makeUnsafe("2026-11-26T01:00:00.000Z");
const sourceKind = hostPerceptionSourceDefinition.kind;
const decodeBatch = Schema.decodeUnknownSync(ObservationFactBatch);
const noticeKinds = [
  "pressure_threshold",
  "oom_confirmed",
  "wait_entered",
  "wait_recovered",
  "workspace_conflict",
  "cleanup_unknown_quarantined",
] as const;
const notices: ReadonlyArray<PhysicalResourceOperationalNotice> = noticeKinds.map((kind, i) => ({
  noticeId: `host-epoch:${i + 1}`,
  kind,
  epoch: "host-epoch",
  revision: i + 1,
  operationId: kind === "pressure_threshold" ? null : "local-operation",
  summary: kind.replaceAll("_", " "),
  occurredAt: DateTime.makeUnsafe(DateTime.toEpochMillis(observedAt) - 6_000 + i * 1_000),
}));

const hostResources: HostResourcesSnapshot = {
  epoch: "metrics",
  revision: 1,
  sampledAt: DateTime.toEpochMillis(observedAt),
  freshness: { status: "fresh", maxStalenessMs: 5_000 },
  measurementScope: {
    containment: "cgroup_and_host",
    cgroupPath: "/cgroup/host",
    memoryDomain: "cgroup_clamped_host",
  },
  provenance: {
    cpuUtilization: "os_sysinfo",
    cpuCount: "os_sysinfo",
    availableMemoryBytes: "proc_meminfo",
    totalMemoryBytes: "os_sysinfo",
    cgroupHeadroom: "cgroup_v2",
  },
  cpuUtilization: 0.8,
  cpuCount: 4,
  availableMemoryBytes: 1024,
  totalMemoryBytes: 4096,
};

it("maps every notice and deduplicates retention replays by producer identity", () => {
  assert.equal(hostPerceptionSourceDefinition.trustTier, "host_local");
  assert.deepEqual(hostPerceptionSourceDefinition.supportedCoverageModes, [
    "latest_snapshot",
    "push_stream",
  ]);
  const delivery = { subscriptionId, cursor: null, observedAt, notices };
  const batch = buildHostTransitionBatch(delivery);
  const repeated = { ...notices[0]!, occurredAt: observedAt };
  assert.deepEqual(
    buildHostTransitionBatch({ ...delivery, notices: [repeated, ...notices.toReversed()] }),
    batch,
  );
  const decoded = decodeBatch(batch);
  assert.deepEqual(
    decoded.facts.map((fact) => fact.dedupeKey),
    notices.map((notice) => notice.noticeId),
  );
  assert.deepEqual(
    decoded.facts.map((fact) => fact.payload),
    notices.map((notice) => ({
      kind: notice.kind,
      epoch: notice.epoch,
      revision: notice.revision,
      operationId: notice.operationId,
    })),
  );
});

it.effect("skips host samples and writes only notices and the explicit baseline to SQLite", () =>
  Effect.gen(function* () {
    yield* seedSubscription(subscriptionId, sourceKind);
    const collector = makeHostTransitionCollector();
    const feed = yield* ObservationChangeFeed;
    const truth = yield* ObservationTruthQuery;
    const delivery = { subscriptionId, cursor: null, observedAt, notices: [] };
    const before = yield* readCounts;
    for (const cpuUtilization of [0.1, 0.8, 0.9]) {
      const sample = { ...delivery, hostResources: { ...hostResources, cpuUtilization } };
      assert.isNull(yield* collector.push(sample));
    }
    assert.deepEqual(yield* readCounts, before);

    const input = { ...delivery, notices, baseline: hostResources };
    const first = yield* collector.push(input);
    assert.isNotNull(first);
    assert.equal(first.recordedCount, noticeKinds.length);
    assert.isTrue(first.baselineUpdated);
    assert.equal((yield* Effect.flip(collector.push(input)))._tag, "cursor_version_conflict");
    const replay = yield* collector.push({ ...delivery, notices, cursor: first.cursor });
    assert.isNotNull(replay);
    assert.equal(replay.recordedCount, 0);
    assert.equal(replay.duplicateCount, noticeKinds.length);
    assert.deepEqual(
      replay.recordedFacts.map((fact) => fact.sourceRef),
      first.recordedFacts.map((fact) => fact.sourceRef),
    );

    const page = yield* feed.readAfter(
      { consumer: "awareness", consumerId: "host-test-reader", subscriptionId, sourceKind },
      null,
      PositiveInt.make(20),
    );
    assert.deepEqual(
      page.facts.map((fact) => fact.dedupeKey),
      notices.map((notice) => notice.noticeId),
    );
    assert.isTrue(page.facts.every((fact) => fact.trustTier === "host_local"));
    const snapshot = yield* truth.readTruthSnapshot({ subscriptionId });
    assert.deepEqual(
      snapshot.entities.map((entity) => entity.state),
      [{ freshness: "fresh", containment: "cgroup_and_host", memoryDomain: "cgroup_clamped_host" }],
    );
    assert.equal((yield* readCounts)?.events, noticeKinds.length + 1);
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect("preserves the ledger's inactive subscription denial", () =>
  Effect.gen(function* () {
    yield* seedSubscription(subscriptionId, sourceKind, "revoked");
    const delivery = { subscriptionId, cursor: null, observedAt, notices };
    const before = yield* readCounts;
    assert.equal(
      (yield* Effect.flip(makeHostTransitionCollector().push(delivery)))._tag,
      "subscription_inactive",
    );
    assert.deepEqual(yield* readCounts, before);
  }).pipe(Effect.provide(memoryLedger)),
);

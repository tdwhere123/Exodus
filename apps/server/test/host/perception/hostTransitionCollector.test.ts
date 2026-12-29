import { assert, it } from "@effect/vitest";
import { PositiveInt, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type {
  HostResourcesSnapshot,
  PhysicalResourceOperationalNotice,
} from "@exodus/contracts/host";
import { ObservationFactBatch } from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { ObservationChangeFeed, ObservationTruthQuery } from "@exodus/observation-core/feed";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  buildHostMemoryBatch,
  buildHostTransitionBatch,
  hostObservationConfig,
  hostPerceptionSourceDefinition,
  makeHostTransitionCollector,
} from "../../../src/host/perception/hostTransitionCollector.ts";
import {
  memoryLedger,
  readCounts,
  seedSubscription,
} from "../../observation/truth/observationLedger.testkit.ts";

const subscriptionId = ObservationSubscriptionId.make("local-host");
const observedAt = DateTime.makeUnsafe("2026-11-26T01:00:00.000Z");
const activeSince = "2026-11-26T00:00:00.000Z";
const admissionEpoch = "host-epoch";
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

const condition = { belowBytes: 2048, belowSeconds: 10, recoverBytes: 3072, recoverSeconds: 5 };
const start = DateTime.toEpochMillis(observedAt);
const sample = (seconds: number, availableMemoryBytes = 1024): HostResourcesSnapshot => ({
  ...hostResources,
  availableMemoryBytes,
  revision: seconds + 1,
  sampledAt: start + seconds * 1000,
});
const memory = {
  subscriptionId,
  condition,
  subscriptionVersion: 1,
  activeSince: DateTime.formatIso(observedAt),
  previous: null,
  cursor: null,
  history: [sample(0)],
  observedAt,
};

it("round trips only canonical local memory thresholds and keeps notice subscriptions separate", () => {
  const sub = {
    targetKey: hostPerceptionSourceDefinition.normalizeTarget(condition),
    filterDigest: hostPerceptionSourceDefinition.normalizeFilter(condition),
    credentialScopeKey: "host:local",
    ownerKind: "user_private",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
  } as const;
  assert.deepEqual(hostObservationConfig(sub), condition);
  assert.strictEqual(
    hostObservationConfig({
      ...sub,
      filterDigest: hostPerceptionSourceDefinition.normalizeFilter({}),
    }),
    "notices",
  );
  assert.isUndefined(hostObservationConfig({ ...sub, credentialScopeKey: "default" }));
  assert.isUndefined(hostObservationConfig({ ...sub, ownerKind: "room" }));
  assert.isUndefined(hostObservationConfig({ ...sub, targetKey: "remote" }));
  const decodeConfig = Schema.decodeUnknownOption(hostPerceptionSourceDefinition.configSchema, {
    onExcessProperty: "error",
  });
  assert.equal(decodeConfig(condition)._tag, "Some");
  assert.equal(decodeConfig({ ...condition, belowSeconds: 0 })._tag, "None");
  assert.equal(decodeConfig({ ...condition, unknown: true })._tag, "None");
  for (const filterDigest of [
    "default",
    "memory:v1:2048:0:3072:5",
    "memory:v1:2048:10:2048:5",
    "memory:v1:2048:96:3072:5",
    "memory:v1:02048:10:3072:5",
  ]) {
    assert.isUndefined(hostObservationConfig({ ...sub, filterDigest }));
  }
});

it.effect(
  "persists a quiet baseline then one sustained low and one sustained recovery through SQLite",
  () =>
    Effect.gen(function* () {
      yield* seedSubscription(subscriptionId, sourceKind);
      const sink = yield* ObservationFactSink;
      const truth = yield* ObservationTruthQuery;
      const history: HostResourcesSnapshot[] = [];
      const collect = Effect.fn("test.collectMemory")(function* (
        seconds: number,
        available?: number,
      ) {
        const value = sample(seconds, available);
        history.push(value);
        const { cursor, entities } = yield* truth.readTruthSnapshot({ subscriptionId });
        const batch = buildHostMemoryBatch({
          ...memory,
          history,
          cursor,
          previous: entities[0] ?? null,
          observedAt: DateTime.makeUnsafe(value.sampledAt),
        });
        if (batch === null) return null;
        return yield* sink.commit(decodeBatch(batch), cursor?.version ?? null);
      });
      const baseline = yield* collect(0);
      assert.isTrue(baseline?.baselineUpdated);
      assert.equal(baseline?.recordedCount, 0);
      assert.isNull(yield* collect(5));
      assert.equal((yield* collect(10))?.recordedCount, 1);
      assert.isNull(yield* collect(15));
      assert.isNull(yield* collect(20, 3072));
      assert.isNull(yield* collect(25, 3071));
      assert.isNull(yield* collect(30, 3072));
      assert.equal((yield* collect(35, 3072))?.recordedCount, 1);
      assert.isNull(yield* collect(40, 4096));
      const feed = yield* ObservationChangeFeed;
      const page = yield* feed.readAfter(
        { consumer: "awareness", consumerId: "memory", subscriptionId, sourceKind },
        null,
        PositiveInt.make(20),
      );
      assert.deepEqual(
        page.facts.map((fact) => fact.dedupeKey),
        ["memory_low:metrics:11", "memory_recovered:metrics:36"],
      );
    }).pipe(Effect.provide(memoryLedger)),
);

it("requires continuous time across fresh distinct measurements in the same scope and subscription", () => {
  const initial = decodeBatch(buildHostMemoryBatch(memory));
  const input = {
    ...memory,
    cursor: initial.nextCursor,
    previous: initial.baselineSnapshot!.entities[0]!,
    observedAt: DateTime.makeUnsafe(start + 10000),
  };
  const end = sample(10);
  const changedScope = { ...hostResources.measurementScope, cgroupPath: "/new" };
  for (const history of [
    [sample(0), end],
    [sample(0), sample(5, 2048), end],
    [sample(0), { ...sample(5), revision: 1 }, end],
    [sample(0), sample(5), sample(4), end],
    [sample(0), { ...sample(5), epoch: "restart" }, end],
    [sample(0), { ...sample(5), measurementScope: changedScope }, end],
    [sample(0), sample(5), { ...end, freshness: { ...end.freshness, status: "stale" as const } }],
  ]) {
    assert.isNull(buildHostMemoryBatch({ ...input, history }));
  }
  const history = [sample(0), sample(5), end];
  assert.isNull(
    buildHostMemoryBatch({ ...input, history, observedAt: DateTime.makeUnsafe(start + 16000) }),
  );
  assert.isNull(
    buildHostMemoryBatch({
      ...input,
      history,
      activeSince: DateTime.formatIso(DateTime.makeUnsafe(start + 5000)),
    }),
  );
  const resumed = decodeBatch(buildHostMemoryBatch({ ...input, history, subscriptionVersion: 2 }));
  assert.lengthOf(resumed.facts, 0);
  assert.isDefined(resumed.baselineSnapshot);
});

it("reports unknown notice coverage only when the retention window moved past the checkpoint", () => {
  const cursor = decodeBatch(
    buildHostTransitionBatch({
      subscriptionId,
      activeSince,
      admissionEpoch,
      cursor: null,
      observedAt,
      notices: [],
      baseline: hostResources,
    }),
  ).nextCursor;
  const next = DateTime.makeUnsafe(start + 10000);
  const delivery = {
    subscriptionId,
    activeSince,
    admissionEpoch,
    cursor,
    observedAt: next,
    notices: [{ ...notices[0]!, noticeId: "host-epoch:80", revision: 80, occurredAt: next }],
  };
  const gap = decodeBatch(
    buildHostTransitionBatch({
      ...delivery,
      retainedFromAt: DateTime.makeUnsafe(start + 5000),
    }),
  );
  assert.equal(gap.coverageInterval.historyGap?.gapFromAt, cursor.syncedAt);
  assert.equal(
    gap.coverageInterval.historyGap?.gapThroughAt,
    DateTime.formatIso(DateTime.makeUnsafe(start + 5000)),
  );
  const complete = decodeBatch(
    buildHostTransitionBatch({ ...delivery, retainedFromAt: observedAt }),
  );
  assert.isNull(complete.nextCursor.historyGap);
});

it("keeps uncollected notices from previous admission epochs offline after restart", () => {
  const prior = { ...notices[0]!, epoch: "previous", noticeId: "previous:1" };
  const batch = decodeBatch(
    buildHostTransitionBatch({
      subscriptionId,
      activeSince,
      admissionEpoch,
      cursor: null,
      observedAt,
      notices: [prior, notices[1]!],
      baseline: hostResources,
    }),
  );
  assert.isDefined(batch.facts[0]!.offlineBatch);
  assert.isUndefined(batch.facts[1]!.offlineBatch);
});

it("maps every notice and deduplicates retention replays by producer identity", () => {
  assert.equal(hostPerceptionSourceDefinition.trustTier, "host_local");
  assert.deepEqual(hostPerceptionSourceDefinition.supportedCoverageModes, [
    "latest_snapshot",
    "push_stream",
  ]);
  const delivery = {
    subscriptionId,
    activeSince,
    admissionEpoch,
    cursor: null,
    observedAt,
    notices,
  };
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
    const delivery = {
      subscriptionId,
      activeSince,
      admissionEpoch,
      cursor: null,
      observedAt,
      notices: [],
    };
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
    const delivery = {
      subscriptionId,
      activeSince,
      admissionEpoch,
      cursor: null,
      observedAt,
      notices,
    };
    const before = yield* readCounts;
    assert.equal(
      (yield* Effect.flip(makeHostTransitionCollector().push(delivery)))._tag,
      "subscription_inactive",
    );
    assert.deepEqual(yield* readCounts, before);
  }).pipe(Effect.provide(memoryLedger)),
);

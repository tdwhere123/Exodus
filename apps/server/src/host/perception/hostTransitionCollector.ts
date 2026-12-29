import type {
  HostResourcesSnapshot,
  PhysicalResourceOperationalNotice,
} from "@exodus/contracts/host";
import {
  HostMemoryCondition,
  isHostMemoryCondition,
  decodeHostObservationRecord,
  hostObservationRecord,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import {
  EntityVersion,
  PositiveInt,
  Revision,
  type ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import type {
  NormalizedObservationFactInput,
  ObservationFactBatch,
} from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
  type ObservationCursor,
} from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const { targetKey: localHost } = hostObservationRecord("notices");

export function hostObservationConfig(
  sub: Pick<
    ObservationSubscription,
    | "targetKey"
    | "filterDigest"
    | "credentialScopeKey"
    | "ownerKind"
    | "projectId"
    | "exclusiveBotId"
    | "schedule"
  >,
): HostMemoryCondition | "notices" | undefined {
  if (sub.schedule !== null) return undefined;
  const condition = decodeHostObservationRecord(sub);
  if (condition === undefined || condition === "notices") return condition;
  if (sub.ownerKind !== "user_private" || sub.projectId !== null || sub.exclusiveBotId !== null)
    return undefined;
  return condition;
}

export const hostPerceptionSourceDefinition = defineEnvironmentSource({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.hostPerception,
  trustTier: "host_local",
  configVersion: 1,
  // An empty struct would also decode a malformed memory condition as notices.
  configSchema: Schema.Union([HostMemoryCondition, Schema.Record(Schema.String, Schema.Never)]),
  supportedCoverageModes: ["latest_snapshot", "push_stream"],
  normalizeTarget: () => localHost,
  normalizeFilter: (config) =>
    hostObservationRecord(isHostMemoryCondition(config) ? config : "notices").filterDigest,
  admitSubscription: (sub) => hostObservationConfig(sub) !== undefined,
});

interface HostTransitionDelivery {
  readonly subscriptionId: ObservationSubscriptionId;
  readonly activeSince: string;
  readonly admissionEpoch: string;
  readonly cursor: ObservationCursor | null;
  readonly notices: ReadonlyArray<PhysicalResourceOperationalNotice>;
  readonly observedAt: DateTime.Utc;
  readonly retainedFromAt?: DateTime.Utc;
  readonly baseline?: Pick<HostResourcesSnapshot, "freshness" | "measurementScope">;
}

function toTransitionFact(
  notice: PhysicalResourceOperationalNotice,
  activeSince: string,
  admissionEpoch: string,
): NormalizedObservationFactInput {
  const occurredAt = DateTime.formatIso(notice.occurredAt);
  return {
    dedupeKey: notice.noticeId,
    occurredAt,
    // Old admission epochs survive restart. A same-millisecond notice cannot prove
    // it followed activation either, even when collected by the current process.
    ...(notice.epoch !== admissionEpoch || occurredAt <= activeSince
      ? { offlineBatch: `host:${activeSince}` }
      : {}),
    summary: notice.summary,
    payload: {
      kind: notice.kind,
      epoch: notice.epoch,
      revision: notice.revision,
      operationId: notice.operationId,
    },
  };
}

export function buildHostTransitionBatch({
  subscriptionId,
  activeSince,
  admissionEpoch,
  cursor,
  notices,
  observedAt,
  baseline,
  retainedFromAt,
}: HostTransitionDelivery): ObservationFactBatch | null {
  if (notices.length === 0 && baseline === undefined) return null;

  const factsById = new Map<string, NormalizedObservationFactInput>();
  for (const notice of notices.toSorted(
    (a, b) =>
      DateTime.toEpochMillis(a.occurredAt) - DateTime.toEpochMillis(b.occurredAt) ||
      a.revision - b.revision ||
      a.noticeId.localeCompare(b.noticeId),
  )) {
    if (!factsById.has(notice.noticeId))
      factsById.set(notice.noticeId, toTransitionFact(notice, activeSince, admissionEpoch));
  }
  return hostBatch(
    { subscriptionId, cursor, observedAt },
    {
      facts: [...factsById.values()],
      retainedFromAt,
      baseline:
        baseline === undefined
          ? undefined
          : {
              freshness: baseline.freshness.status,
              containment: baseline.measurementScope.containment,
              memoryDomain: baseline.measurementScope.memoryDomain,
            },
    },
  );
}

type HostDelivery = Pick<HostTransitionDelivery, "subscriptionId" | "cursor" | "observedAt">;

interface HostMemoryDelivery extends HostDelivery {
  readonly condition: HostMemoryCondition;
  readonly history: ReadonlyArray<HostResourcesSnapshot>;
  readonly subscriptionVersion: number;
  readonly activeSince: string;
  readonly previous: { readonly observedAt: string; readonly state: unknown } | null;
}

const isMemoryState = Schema.is(
  Schema.Struct({ subscriptionVersion: PositiveInt, low: Schema.Boolean }),
);

function measurable(sample: HostResourcesSnapshot) {
  return (
    sample.freshness.status === "fresh" &&
    sample.provenance.availableMemoryBytes !== "unknown" &&
    sample.measurementScope.memoryDomain !== "unknown"
  );
}

export function buildHostMemoryBatch(input: HostMemoryDelivery): ObservationFactBatch | null {
  const { history, previous, condition, subscriptionVersion } = input;
  const latest = history.at(-1);
  if (!latest || !measurable(latest)) return null;
  const now = DateTime.toEpochMillis(input.observedAt);
  const since = DateTime.toEpochMillis(DateTime.makeUnsafe(input.activeSince));
  if (
    latest.sampledAt < since ||
    latest.sampledAt > now ||
    now - latest.sampledAt > latest.freshness.maxStalenessMs
  )
    return null;
  const sampledAt = DateTime.formatIso(DateTime.makeUnsafe(latest.sampledAt));
  const { containment, memoryDomain, cgroupPath } = latest.measurementScope;
  const measurement = {
    host: localHost,
    epoch: latest.epoch,
    revision: latest.revision,
    sampledAt,
    containment,
    memoryDomain,
    availableMemoryBytes: latest.availableMemoryBytes,
  };
  if (
    !input.cursor ||
    !previous ||
    !isMemoryState(previous.state) ||
    previous.state.subscriptionVersion !== subscriptionVersion
  ) {
    return hostBatch(input, {
      facts: [],
      baseline: {
        ...measurement,
        subscriptionVersion,
        low: false,
        belowThreshold: latest.availableMemoryBytes < condition.belowBytes,
      },
      sampledAt,
    });
  }

  // A confirmed alarm survives restart; only the duration evidence starts over.
  const recovering = previous.state.low;
  const seconds = recovering ? condition.recoverSeconds : condition.belowSeconds;
  const thresholdBytes = recovering ? condition.recoverBytes : condition.belowBytes;
  const from = Math.max(since, DateTime.toEpochMillis(DateTime.makeUnsafe(previous.observedAt)));
  let next = latest;
  for (let i = history.length - 1; i >= 0; i--) {
    const sample = history[i]!;
    if (
      !measurable(sample) ||
      sample.sampledAt < from ||
      sample.epoch !== latest.epoch ||
      sample.measurementScope.containment !== containment ||
      sample.measurementScope.memoryDomain !== memoryDomain ||
      sample.measurementScope.cgroupPath !== cgroupPath ||
      (i < history.length - 1 &&
        (next.revision <= sample.revision ||
          next.sampledAt <= sample.sampledAt ||
          next.sampledAt - sample.sampledAt > sample.freshness.maxStalenessMs)) ||
      (recovering
        ? sample.availableMemoryBytes < thresholdBytes
        : sample.availableMemoryBytes >= thresholdBytes)
    )
      return null;
    if (latest.sampledAt - sample.sampledAt >= seconds * 1000) {
      const kind = recovering ? "memory_recovered" : "memory_low";
      return hostBatch(input, {
        facts: [
          {
            entityKey: localHost,
            dedupeKey: `${kind}:${latest.epoch}:${latest.revision}`,
            occurredAt: sampledAt,
            summary: recovering ? "Available memory recovered" : "Available memory is low",
            payload: { ...measurement, kind, thresholdBytes, seconds },
            stateSnapshot: { ...measurement, subscriptionVersion, low: !recovering },
          },
        ],
        sampledAt,
      });
    }
    next = sample;
  }
  return null;
}

function hostBatch(
  { subscriptionId, cursor, observedAt }: HostDelivery,
  {
    facts,
    baseline,
    sampledAt,
    retainedFromAt,
  }: {
    readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
    readonly baseline?: Schema.Json | undefined;
    readonly sampledAt?: string;
    readonly retainedFromAt?: DateTime.Utc | undefined;
  },
): ObservationFactBatch {
  const recordedAt = DateTime.formatIso(observedAt);
  const coverageMode =
    sampledAt !== undefined || facts.length === 0 ? "latest_snapshot" : "push_stream";
  const coveredFromAt = facts[0]?.occurredAt ?? sampledAt ?? recordedAt;
  const coveredThroughAt = facts.at(-1)?.occurredAt ?? sampledAt ?? recordedAt;
  const version = (cursor?.version ?? 0) + 1;
  const retained = retainedFromAt === undefined ? undefined : DateTime.formatIso(retainedFromAt);
  const historyGap =
    cursor && retained && cursor.syncedAt < retained
      ? {
          reason: "host_notice_retention",
          gapFromAt: cursor.syncedAt,
          gapThroughAt: retained,
          detectedAt: recordedAt,
        }
      : null;

  return {
    subscriptionId,
    sourceKind: hostPerceptionSourceDefinition.kind,
    facts,
    nextCursor: {
      subscriptionId,
      cursorToken: null,
      coverageMode,
      coveredFromAt,
      coveredThroughAt,
      historyGap: historyGap ?? cursor?.historyGap ?? null,
      syncedAt: recordedAt,
      version: EntityVersion.make(version),
    },
    coverageInterval: {
      subscriptionId,
      cursorVersion: Revision.make(version),
      intervalOrdinal: 0,
      coverageMode,
      coveredFromAt,
      coveredThroughAt,
      historyGap,
      recordedAt,
    },
    ...(baseline === undefined
      ? {}
      : {
          baselineSnapshot: {
            baselineId: `${localHost}:${recordedAt}`,
            capturedAt: sampledAt ?? recordedAt,
            replacesPriorBaseline: true,
            entities: [
              {
                entityKey: localHost,
                observedAt: sampledAt ?? recordedAt,
                state: baseline,
              },
            ],
          },
        }),
  };
}

export function makeHostTransitionCollector() {
  return {
    push: Effect.fn("HostTransitionCollector.push")(function* (delivery: HostTransitionDelivery) {
      const batch = buildHostTransitionBatch(delivery);
      if (batch === null) return null;
      const sink = yield* ObservationFactSink;
      return yield* sink.commit(batch, delivery.cursor?.version ?? null);
    }),
  };
}

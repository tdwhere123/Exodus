import type {
  HostResourcesSnapshot,
  PhysicalResourceOperationalNotice,
} from "@exodus/contracts/host";
import {
  EntityVersion,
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

const localHost = "local-host";

export const hostPerceptionSourceDefinition = defineEnvironmentSource({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.hostPerception,
  trustTier: "host_local",
  configVersion: 1,
  configSchema: Schema.Struct({}).annotate({ parseOptions: { onExcessProperty: "error" } }),
  supportedCoverageModes: ["latest_snapshot", "push_stream"],
  normalizeTarget: () => localHost,
  normalizeFilter: () => "",
});

interface HostTransitionDelivery {
  readonly subscriptionId: ObservationSubscriptionId;
  readonly cursor: ObservationCursor | null;
  readonly notices: ReadonlyArray<PhysicalResourceOperationalNotice>;
  readonly observedAt: DateTime.Utc;
  readonly baseline?: Pick<HostResourcesSnapshot, "freshness" | "measurementScope">;
}

function toTransitionFact(
  notice: PhysicalResourceOperationalNotice,
): NormalizedObservationFactInput {
  return {
    dedupeKey: notice.noticeId,
    occurredAt: DateTime.formatIso(notice.occurredAt),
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
  cursor,
  notices,
  observedAt,
  baseline,
}: HostTransitionDelivery): ObservationFactBatch | null {
  if (notices.length === 0 && baseline === undefined) return null;

  const recordedAt = DateTime.formatIso(observedAt);
  const factsById = new Map<string, NormalizedObservationFactInput>();
  for (const notice of notices.toSorted(
    (a, b) =>
      DateTime.toEpochMillis(a.occurredAt) - DateTime.toEpochMillis(b.occurredAt) ||
      a.revision - b.revision ||
      a.noticeId.localeCompare(b.noticeId),
  )) {
    if (!factsById.has(notice.noticeId)) factsById.set(notice.noticeId, toTransitionFact(notice));
  }
  const facts = [...factsById.values()];
  const coverageMode = facts.length === 0 ? "latest_snapshot" : "push_stream";
  const coveredFromAt = facts[0]?.occurredAt ?? recordedAt;
  const coveredThroughAt = facts.at(-1)?.occurredAt ?? recordedAt;
  const version = (cursor?.version ?? 0) + 1;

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
      historyGap: null,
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
      historyGap: null,
      recordedAt,
    },
    ...(baseline === undefined
      ? {}
      : {
          baselineSnapshot: {
            baselineId: `${localHost}:${recordedAt}`,
            capturedAt: recordedAt,
            replacesPriorBaseline: true,
            entities: [
              {
                entityKey: localHost,
                observedAt: recordedAt,
                state: {
                  freshness: baseline.freshness.status,
                  containment: baseline.measurementScope.containment,
                  memoryDomain: baseline.measurementScope.memoryDomain,
                },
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

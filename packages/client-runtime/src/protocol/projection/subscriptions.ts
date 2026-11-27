import {
  WS_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_WS_METHODS,
  type PhysicalResourceAdmissionProjectionSnapshotSchema,
} from "@exodus/contracts/protocol/rpc";
import type { HostResourcesSnapshot, ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import type { BotId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import * as EnvironmentSupervisor from "../../host/connection/supervisor/supervisor.ts";
import { isRpcClientError, subscribeDynamicMapped, subscriptionRetryDelay } from "../../transport/rpc/client.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "../../transport/rpc/runtime.ts";
import { createExodusDispatchCommand } from "../command/command.ts";
import {
  applyObservationProjectionStreamItem,
  emptyObservationProjectionState,
  observationProjectionSubscribeRequest,
  type ObservationProjectionState,
  type ObservationProjectionStreamItem,
} from "../../observation/truth/state.ts";
import { subscribeDomainProjection } from "./projectionSubscription.ts";

const OBSERVATION_RETRY_DELAY = "250 millis";
const PHYSICAL_RESOURCE_RETRY_DELAY = "250 millis";

function isOnlyRpcClientError(cause: {
  readonly reasons: ReadonlyArray<{ readonly _tag: string; readonly error?: unknown }>;
}): boolean {
  return (
    cause.reasons.length > 0 &&
    cause.reasons.every((reason) => reason._tag === "Fail" && isRpcClientError(reason.error))
  );
}

function observationFollower(filter?: {
  readonly subscriptionId?: ObservationSubscriptionId;
  readonly botId?: BotId;
}) {
  let current = emptyObservationProjectionState;
  let retries = 0;
  return {
    request: () => observationProjectionSubscribeRequest(current, filter),
    apply: <E, R>(stream: Stream.Stream<ObservationProjectionStreamItem, E, R>) =>
      stream.pipe(
        Stream.map((update) => {
          const next = applyObservationProjectionStreamItem(current, update);
          if (
            next.pendingSnapshot === null &&
            next.resync === null &&
            (next.cursor !== current.cursor ||
              update.kind === "snapshot" ||
              (update.kind === "snapshotPage" && update.isLastPage))
          ) {
            retries = 0;
          }
          current = next;
          return current;
        }),
        Stream.takeUntil((state) => state.resync !== null && state.pendingSnapshot === null),
      ),
    waitBeforeRetry: Effect.suspend(() =>
      Effect.sleep(subscriptionRetryDelay(OBSERVATION_RETRY_DELAY, retries++)),
    ),
  };
}

const visibleObservationStates = <E, R>(
  stream: Stream.Stream<ObservationProjectionState, E, R>,
) =>
  stream.pipe(
    Stream.filter((state) => state.pendingSnapshot === null),
    Stream.changesWith(Object.is),
  );

export function followObservationProjection<E, R>(
  open: (
    request: ReturnType<typeof observationProjectionSubscribeRequest>,
  ) => Stream.Stream<ObservationProjectionStreamItem, E, R>,
  filter?: {
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly botId?: BotId;
  },
): Stream.Stream<ObservationProjectionState, E, R> {
  return Stream.suspend(() => {
    const follower = observationFollower(filter);
    const attempt = Stream.suspend(() =>
      follower.apply(open(follower.request())).pipe(
        Stream.catchCause((cause) =>
          isOnlyRpcClientError(cause) ? Stream.empty : Stream.failCause(cause),
        ),
        Stream.concat(Stream.fromEffect(follower.waitBeforeRetry).pipe(Stream.drain)),
      ),
    );
    return attempt.pipe(Stream.forever, visibleObservationStates);
  });
}

function subscribeObservationProjection(filter?: {
  readonly subscriptionId?: ObservationSubscriptionId;
  readonly botId?: BotId;
}) {
  return Stream.suspend(() => {
    const follower = observationFollower(filter);
    return subscribeDynamicMapped(
      EXODUS_OBSERVATION_QUERY_METHODS.subscribe,
      () => Effect.sync(follower.request),
      (_session, _input, stream) => follower.apply(stream),
      { waitBeforeRetryOnEnd: follower.waitBeforeRetry },
    ).pipe(visibleObservationStates);
  });
}

export function followPhysicalResourceAdmission<E, R>(
  open: () => Stream.Stream<PhysicalResourceAdmissionProjectionSnapshotSchema, E, R>,
): Stream.Stream<PhysicalResourceAdmissionProjectionSnapshotSchema, E, R> {
  return Stream.suspend(() => {
    let latest: { readonly epoch: string; readonly revision: number } | null = null;
    let retries = 0;
    const waitBeforeRetry = Effect.suspend(() =>
      Effect.sleep(subscriptionRetryDelay(PHYSICAL_RESOURCE_RETRY_DELAY, retries++)),
    );
    const attempt = Stream.suspend(() =>
      open().pipe(
        Stream.filter((snapshot) => {
          if (
            latest !== null &&
            snapshot.epoch === latest.epoch &&
            snapshot.revision <= latest.revision
          ) {
            return false;
          }
          latest = { epoch: snapshot.epoch, revision: snapshot.revision };
          retries = 0;
          return true;
        }),
        Stream.catchCause((cause) =>
          isOnlyRpcClientError(cause) ? Stream.empty : Stream.failCause(cause),
        ),
        Stream.concat(Stream.fromEffect(waitBeforeRetry).pipe(Stream.drain)),
      ),
    );
    return attempt.pipe(Stream.forever);
  });
}

export function subscribePhysicalResourceAdmission() {
  return Stream.unwrap(
    Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      return SubscriptionRef.changes(supervisor.session).pipe(
        Stream.switchMap(
          Option.match({
            onNone: () => Stream.empty,
            onSome: (session) =>
              followPhysicalResourceAdmission(() =>
                session.client[EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe]({}),
              ),
          }),
        ),
      );
    }),
  );
}

export interface PhysicalResourceWaitSummary {
  readonly status: "healthy" | "constrained" | "stale" | "unavailable";
  readonly containment: HostResourcesSnapshot["measurementScope"]["containment"] | "unknown";
  readonly memoryDomain: HostResourcesSnapshot["measurementScope"]["memoryDomain"] | "unknown";
  readonly freshnessStatus: HostResourcesSnapshot["freshness"]["status"];
  readonly availableBytes: number | null;
  readonly totalBytes: number | null;
  readonly limitingHeadroomBytes: number | null;
  readonly cpuUtilization: number | null;
  readonly cpuQuotaPercent: number | null;
  readonly trackedProcessCount: number;
}

export function selectPhysicalResourceWaitSummary(
  hostResources: HostResourcesSnapshot | null,
  telemetry: ResourceTelemetrySnapshot | null,
): PhysicalResourceWaitSummary {
  const trackedProcessCount = telemetry?.groups.allT3.processCount ?? 0;
  if (hostResources === null) {
    return {
      status: "unavailable",
      containment: "unknown",
      memoryDomain: "unknown",
      freshnessStatus: "unknown",
      availableBytes: null,
      totalBytes: null,
      limitingHeadroomBytes: null,
      cpuUtilization: null,
      cpuQuotaPercent: null,
      trackedProcessCount,
    };
  }
  const headroom = hostResources.limitingHeadroomBytes ?? hostResources.availableMemoryBytes;
  const lowHeadroom =
    hostResources.totalMemoryBytes > 0 &&
    headroom / hostResources.totalMemoryBytes <= 0.1;
  const highCpu =
    hostResources.cpuUtilization !== null && hostResources.cpuUtilization >= 0.9;
  const status: PhysicalResourceWaitSummary["status"] =
    hostResources.freshness.status !== "fresh"
      ? "stale"
      : hostResources.measurementScope.containment === "unknown" || lowHeadroom || highCpu
        ? "constrained"
        : "healthy";
  return {
    status,
    containment: hostResources.measurementScope.containment,
    memoryDomain: hostResources.measurementScope.memoryDomain,
    freshnessStatus: hostResources.freshness.status,
    availableBytes: hostResources.availableMemoryBytes,
    totalBytes: hostResources.totalMemoryBytes,
    limitingHeadroomBytes: headroom,
    cpuUtilization: hostResources.cpuUtilization,
    cpuQuotaPercent: hostResources.cpuQuotaPercent ?? null,
    trackedProcessCount,
  };
}

export interface ExodusEnvironmentStreamsOptions {
  /** Defaults to `0` so last viewer unmounting drops WS subscriptions without stopping server collection. */
  readonly idleTtlMs?: number;
}

export function createExodusEnvironmentStreams<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options?: ExodusEnvironmentStreamsOptions,
) {
  const idleTtlMs = options?.idleTtlMs ?? 0;

  return {
    domainProjection: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:exodus:projection",
      idleTtlMs,
      subscribe: (_input: Record<string, never>) => subscribeDomainProjection(),
    }),
    observationProjection: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:exodus:observation-subscribe",
      idleTtlMs,
      subscribe: (input: {
        readonly subscriptionId?: ObservationSubscriptionId;
        readonly botId?: BotId;
      }) => subscribeObservationProjection(input),
    }),
    physicalResource: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:exodus:physical-resource-subscribe",
      idleTtlMs,
      subscribe: (_input: Record<string, never>) => subscribePhysicalResourceAdmission(),
    }),
    physicalResourceSnapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:physical-resource-snapshot",
      tag: EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot,
    }),
    hostResources: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exodus:host-resources",
      tag: WS_METHODS.serverGetHostResources,
      staleTimeMs: 5_000,
      idleTtlMs,
    }),
    resourceTelemetry: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:exodus:resource-telemetry",
      tag: WS_METHODS.subscribeResourceTelemetry,
      idleTtlMs,
    }),
    dispatchCommand: createExodusDispatchCommand(runtime),
    observationSnapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:observation-snapshot",
      tag: EXODUS_OBSERVATION_QUERY_METHODS.snapshot,
    }),
    observationSummary: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:observation-summary",
      tag: EXODUS_OBSERVATION_QUERY_METHODS.summary,
    }),
    observationHistory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:observation-history",
      tag: EXODUS_OBSERVATION_QUERY_METHODS.history,
    }),
    richContentList: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:rich-content-list",
      tag: EXODUS_RICH_CONTENT_QUERY_METHODS.list,
    }),
    richContentReplay: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:rich-content-replay",
      tag: EXODUS_RICH_CONTENT_QUERY_METHODS.replay,
    }),
    usageQuery: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:usage-query",
      tag: EXODUS_USAGE_QUERY_METHODS.query,
    }),
    lifecycleArchiveImpact: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:lifecycle-archive-impact",
      tag: EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact,
    }),
    lifecycleDeletionJob: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:lifecycle-deletion-job",
      tag: EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob,
    }),
    evidenceQuery: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:evidence-query",
      tag: EXODUS_WS_METHODS.queryEvidence,
    }),
    personaCurrent: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:persona-current",
      tag: EXODUS_PERSONA_QUERY_METHODS.current,
    }),
    personaHistory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:persona-history",
      tag: EXODUS_PERSONA_QUERY_METHODS.history,
    }),
    openDeepLink: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:deep-link-open",
      tag: EXODUS_MILESTONE_DEEP_LINK_METHODS.open,
    }),
  } as const;
}

export type ExodusEnvironmentStreams<R = never, E = never> = ReturnType<
  typeof createExodusEnvironmentStreams<R, E>
>;

const sharedStreamsCache = new WeakMap<Atom.AtomRuntime<any, any>, unknown>();

export function getExodusEnvironmentStreams<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
): ExodusEnvironmentStreams<R, E> {
  let cached = sharedStreamsCache.get(runtime);
  if (cached === undefined) {
    cached = createExodusEnvironmentStreams(runtime);
    sharedStreamsCache.set(runtime, cached);
  }
  return cached as ExodusEnvironmentStreams<R, E>;
}

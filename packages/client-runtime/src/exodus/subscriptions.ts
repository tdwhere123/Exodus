import {
  WS_METHODS,
  type HostResourcesSnapshot,
  type ResourceTelemetrySnapshot,
} from "@exodus/contracts";
import {
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_WS_METHODS,
  type BotId,
  type ObservationSubscriptionId,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import * as Stream from "effect/Stream";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { isRpcClientError, subscribeDynamicMapped, subscriptionRetryDelay } from "../rpc/client.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "../state/runtime.ts";
import { createExodusDispatchCommand } from "./command.ts";
import {
  applyObservationProjectionStreamItem,
  emptyObservationProjectionState,
  observationProjectionSubscribeRequest,
  type ObservationProjectionState,
  type ObservationProjectionStreamItem,
} from "./observation/state.ts";
import { subscribeDomainProjection } from "./projectionSubscription.ts";

const OBSERVATION_RETRY_DELAY = "250 millis";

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
          if (next.cursor !== current.cursor || update.kind === "snapshot") {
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
          cause.reasons.length > 0 &&
          cause.reasons.every((reason) => reason._tag === "Fail" && isRpcClientError(reason.error))
            ? Stream.empty
            : Stream.failCause(cause),
        ),
        Stream.concat(Stream.fromEffect(follower.waitBeforeRetry).pipe(Stream.drain)),
      ),
    );
    return attempt.pipe(Stream.forever, visibleObservationStates);
  });
}

export function subscribeObservationProjection(filter?: {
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

import {
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  type PhysicalResourceAdmissionProjectionSnapshotSchema,
} from "@exodus/contracts/protocol/rpc";
import type { HostResourcesSnapshot, ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentSupervisor from "../connection/supervisor/supervisor.ts";
import { isRpcClientError, subscriptionRetryDelay } from "../../transport/rpc/client.ts";

const PHYSICAL_RESOURCE_RETRY_DELAY = "250 millis";

function isOnlyRpcClientError(cause: {
  readonly reasons: ReadonlyArray<{ readonly _tag: string; readonly error?: unknown }>;
}): boolean {
  return (
    cause.reasons.length > 0 &&
    cause.reasons.every((reason) => reason._tag === "Fail" && isRpcClientError(reason.error))
  );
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

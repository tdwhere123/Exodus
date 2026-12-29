import {
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  type PhysicalResourceAdmissionProjectionSnapshotSchema,
} from "@exodus/contracts/protocol/rpc";
import type { HostResourcesSnapshot, ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  isAuthorizationFailure,
  isRpcClientError,
  subscribeDynamicMapped,
  subscriptionRetryDelay,
} from "../../transport/rpc/client.ts";

const PHYSICAL_RESOURCE_RETRY_DELAY = "250 millis";

function isTransientStreamCause(cause: Cause.Cause<unknown>): boolean {
  if (cause.reasons.length === 0 || isAuthorizationFailure(cause)) {
    return false;
  }
  return (
    cause.reasons.every((reason) => reason._tag === "Fail") ||
    cause.reasons.every((reason) => reason._tag === "Die" && Schema.isSchemaError(reason.defect))
  );
}

function isNonTransportTransientFailure(cause: Cause.Cause<unknown>): boolean {
  return (
    isTransientStreamCause(cause) &&
    cause.reasons.every((reason) => reason._tag === "Fail" && !isRpcClientError(reason.error))
  );
}

function physicalResourceFollower() {
  let latest: Pick<
    PhysicalResourceAdmissionProjectionSnapshotSchema,
    "epoch" | "revision" | "hostResources"
  > | null = null;
  let retries = 0;
  return {
    apply: <E, R>(stream: Stream.Stream<PhysicalResourceAdmissionProjectionSnapshotSchema, E, R>) =>
      stream.pipe(
        Stream.filter(({ epoch, revision, hostResources }) => {
          if (latest !== null && epoch === latest.epoch) {
            if (revision < latest.revision) return false;
            // Sampling advances independently while admission is idle. A repeated
            // reading can also become stale without a new measurement.
            const previous = latest.hostResources;
            if (revision === latest.revision && hostResources.epoch === previous.epoch) {
              if (hostResources.revision < previous.revision) return false;
              if (
                hostResources.revision === previous.revision &&
                (previous.freshness.status !== "fresh" ||
                  hostResources.freshness.status === "fresh")
              )
                return false;
            }
          }
          latest = { epoch, revision, hostResources };
          retries = 0;
          return true;
        }),
      ),
    waitBeforeRetry: Effect.suspend(() =>
      Effect.sleep(subscriptionRetryDelay(PHYSICAL_RESOURCE_RETRY_DELAY, retries++)),
    ),
  };
}

export function followPhysicalResourceAdmission<E, R>(
  open: () => Stream.Stream<PhysicalResourceAdmissionProjectionSnapshotSchema, E, R>,
): Stream.Stream<PhysicalResourceAdmissionProjectionSnapshotSchema, E, R> {
  return Stream.suspend(() => {
    const follower = physicalResourceFollower();
    const attempt = Stream.suspend(() =>
      follower.apply(open()).pipe(
        Stream.catchCause((cause) =>
          isTransientStreamCause(cause) ? Stream.empty : Stream.failCause(cause),
        ),
        Stream.concat(Stream.fromEffect(follower.waitBeforeRetry).pipe(Stream.drain)),
      ),
    );
    return attempt.pipe(Stream.forever);
  });
}

export function subscribePhysicalResourceAdmission() {
  return Stream.suspend(() => {
    const follower = physicalResourceFollower();
    return subscribeDynamicMapped(
      EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe,
      () => Effect.succeed({}),
      (_session, _input, stream) =>
        follower
          .apply(stream)
          .pipe(
            Stream.catchCause((cause) =>
              isNonTransportTransientFailure(cause)
                ? Stream.fromEffect(
                    Effect.logWarning(
                      "Physical resource admission stream failed transiently; resubscribing.",
                      { cause: Cause.pretty(cause) },
                    ),
                  ).pipe(Stream.drain)
                : Stream.failCause(cause),
            ),
          ),
      {
        retryExpectedFailureAfter: PHYSICAL_RESOURCE_RETRY_DELAY,
        waitBeforeRetryOnEnd: follower.waitBeforeRetry,
      },
    );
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
    hostResources.totalMemoryBytes > 0 && headroom / hostResources.totalMemoryBytes <= 0.1;
  const highCpu = hostResources.cpuUtilization !== null && hostResources.cpuUtilization >= 0.9;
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

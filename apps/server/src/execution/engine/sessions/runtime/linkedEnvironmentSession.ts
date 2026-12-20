import * as Effect from "effect/Effect";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeProviderSessionReclamation } from "./providerSessionReclamation.ts";
import type { makeProviderSessionRelease } from "./providerSessionRelease.ts";

export const makeLinkedEnvironmentSession = ({
  projectionStore,
  hasAgentListener,
  readLinkedEnvironments,
  releaseEntry,
  awaitsChildDelivery,
  logReleaseFailure,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  "projectionStore" | "hasAgentListener" | "readLinkedEnvironments"
> &
  Pick<ReturnType<typeof makeProviderSessionRelease>, "releaseEntry" | "logReleaseFailure"> &
  Pick<
    Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>,
    "awaitsChildDelivery"
  >) => {
  /** An exclusive runtime configures MCP at open, so it reopens once nothing would be lost. */
  const releaseForLinkedEnvironments = Effect.fn(
    "ProviderSessionManager.releaseForLinkedEnvironments",
  )(function* (entry: LiveSessionEntry) {
    if (entry.openedWithLinkedEnvironments === undefined || entry.busyTurns.size > 0) {
      return;
    }
    const linkedEnvironments = yield* readLinkedEnvironments;
    if (
      typeof linkedEnvironments !== "boolean" ||
      linkedEnvironments === entry.openedWithLinkedEnvironments
    ) {
      return;
    }
    const providerSessionId = entry.runtime.providerSessionId;
    // Any activity during these reads bumps the generation and keeps the runtime.
    const generation = entry.idleGeneration;
    if ((yield* hasAgentListener(entry.threadId)) || (yield* awaitsChildDelivery(entry))) return;
    // Checked under the request permit so a runless request mid-persist is not cancelled.
    const hasUnfinishedRecords = projectionStore
      .getThreadRecords(entry.threadId, ["runtimeRequests", "providerThreads"], {
        runtimeRequestStatuses: ["pending"],
      })
      .pipe(
        Effect.map(
          (p) =>
            p.runtimeRequests.some(
              (r) =>
                r.responseCapability.type === "live" &&
                r.responseCapability.providerSessionId === providerSessionId,
            ) ||
            p.providerThreads.some(
              (pt) =>
                pt.providerSessionId === providerSessionId &&
                (pt.pendingBackgroundTasks?.length ?? 0) > 0,
            ),
        ),
        Effect.orElseSucceed(() => true),
      );
    yield* releaseEntry({
      providerSessionId,
      reason: "idle_timeout",
      detail: "Linked environments changed; reopening the provider session.",
      onlyIfIdleGeneration: generation,
      onlyRuntime: entry.runtime,
      keepIf: hasUnfinishedRecords,
    }).pipe(logReleaseFailure(providerSessionId));
  });

  return { releaseForLinkedEnvironments };
};

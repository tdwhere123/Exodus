import type { ProviderSessionManagerV2LayerOptions } from "./providerSessionTypes.ts";
import type { ProviderSessionId } from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Pool from "../idleSessionPool.ts";
import {
  cancelIdleFiber,
  makeIdleCompactionSession,
  observeSessionActivity as observeActivity,
  sessionKey,
  type CompactIdleThread,
} from "../IdleCompactionSession.ts";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";
import {
  type ProviderSessionManagerV2Shape,
  ProviderSessionActivityError,
} from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionMcpCredentials } from "./sessionMcpCredentials.ts";
import type { makeProviderSessionRelease } from "./providerSessionRelease.ts";
import type { makeIdleThreadUnload } from "./idleThreadUnload.ts";

import { probeProviderWork } from "./idleReleaseProtection.ts";

// Releasing a session would skip archival once this child result is delivered.
const awaitsIdleChildDelivery = (
  entry: LiveSessionEntry,
  status: ReturnType<typeof makeIdleThreadUnload>["delegatedChildArchive"],
) =>
  Effect.findFirst(entry.idleThreadUnloads.values(), ({ threadId }) =>
    status(threadId).pipe(Effect.map((child) => child === "awaiting_delivery")),
  ).pipe(Effect.map(Option.isSome));

export const makeProviderSessionReclamation = Effect.fnUntraced(function* ({
  sessions,
  hasAgentListener,
  idlePoolPolicy,
  skippedCompactionRuns,
  reclaimSemaphore,
  readHostMemory,
  layerScope,
  maxIdlePinMs,
  nextIdleSeq,
  registry,
  mcpCredentials,
  mcpSessions,
  idAllocator,
  installationGate,
  sessionOpen,
  clearSkippedCompaction,
  updateSessionEntry,
  clearMcpSession,
  logReleaseFailure,
  releaseEntry,
  unloadIdleThread,
  delegatedChildArchive,
  options,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  | "sessions"
  | "hasAgentListener"
  | "idlePoolPolicy"
  | "skippedCompactionRuns"
  | "reclaimSemaphore"
  | "readHostMemory"
  | "layerScope"
  | "maxIdlePinMs"
  | "nextIdleSeq"
  | "registry"
  | "mcpCredentials"
  | "mcpSessions"
  | "idAllocator"
  | "installationGate"
  | "sessionOpen"
  | "clearSkippedCompaction"
  | "updateSessionEntry"
> &
  Pick<Effect.Success<ReturnType<typeof makeSessionMcpCredentials>>, "clearMcpSession"> &
  Pick<ReturnType<typeof makeProviderSessionRelease>, "logReleaseFailure" | "releaseEntry"> &
  Pick<ReturnType<typeof makeIdleThreadUnload>, "unloadIdleThread" | "delegatedChildArchive"> & {
    readonly options: ProviderSessionManagerV2LayerOptions;
  }) {
  const archiveEntryIdleThreads = (id: ProviderSessionId, entry: LiveSessionEntry) =>
    Effect.forEach(
      entry.idleThreadUnloads,
      ([providerThreadId, pending]) =>
        unloadIdleThread({
          providerSessionId: id,
          threadId: pending.threadId,
          providerThreadId,
          generation: pending.generation,
          archiveOnly: true,
        }),
      { discard: true },
    );

  const reclaimIdleSessions: NonNullable<ProviderSessionManagerV2Shape["reclaimIdleSessions"]> = (
    input,
  ) =>
    reclaimSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const candidates = Pool.buildIdleSessionCandidates((yield* Ref.get(sessions)).values());
        const preserveId = input?.preserveProviderSessionId;
        if (!Pool.hasEvictableIdleCandidate(candidates, preserveId)) return [];
        const plan = Pool.planIdleSessionEvictions(candidates, {
          ...idlePoolPolicy,
          memory: yield* readHostMemory,
          ...(preserveId === undefined ? {} : { preserveProviderSessionId: preserveId }),
        });
        const executed: Array<Pool.IdleSessionEvictionPlanItem> = [];
        for (const item of plan) {
          const mem = executed.length > 0 ? yield* readHostMemory : null;
          if (Pool.shouldStopCriticalEviction(item.reason, executed.length, mem, idlePoolPolicy))
            break;
          const key = sessionKey(item.providerSessionId);
          const before = (yield* Ref.get(sessions)).get(key);
          if (before === undefined || !Pool.isEntryIdleEvictable(before)) continue;
          if (yield* hasAgentListener(before.attachedThreadIds)) continue;
          yield* archiveEntryIdleThreads(item.providerSessionId, before);
          yield* releaseEntry({
            providerSessionId: item.providerSessionId,
            reason: "idle_timeout",
            detail: Pool.evictionDetailForReason(item.reason),
            onlyIfIdle: true,
            onlyIfIdleGeneration: before.idleGeneration,
          }).pipe(logReleaseFailure(item.providerSessionId));
          const after = (yield* Ref.get(sessions)).get(key);
          if (after === undefined || after.scope !== before.scope) {
            executed.push(item);
            if (item.skipOptionalCompaction) {
              const runId = before.execution?.runId ?? null;
              yield* Ref.update(skippedCompactionRuns, (c) =>
                Pool.withSkippedCompaction(c, before.attachedThreadIds, runId),
              );
            }
          }
        }
        return executed;
      }),
    );

  const releaseIfStillIdle = Effect.fn("ProviderSessionManager.releaseIfStillIdle")(
    function* (input: {
      readonly providerSessionId: ProviderSessionId;
      readonly generation: number;
    }): Effect.fn.Return<void> {
      const key = sessionKey(input.providerSessionId);
      const entry = (yield* Ref.get(sessions)).get(key);
      if (!Pool.isEntryIdleEvictable(entry) || entry?.idleGeneration !== input.generation) return;
      const entryTimeoutMs = Pool.resolveEntryIdleTimeout(entry, idlePoolPolicy);
      // Capture runtime identity before yielding; replacements can reuse the session id.
      const probedRuntime = entry.runtime;
      const hasRuntimeWork = yield* probeProviderWork(
        probedRuntime.hasPendingBackgroundWork,
        false,
      );
      const ownsListener = yield* hasAgentListener(entry.attachedThreadIds);
      const hasPendingWork =
        hasRuntimeWork ||
        ownsListener ||
        (yield* awaitsIdleChildDelivery(entry, delegatedChildArchive));
      if (hasPendingWork) {
        const nowMs = Number((yield* Clock.monotonicTimeNanos) / 1_000_000n);
        const pinnedSinceMs = entry.pinnedSinceMs ?? nowMs;
        const pinnedForMs = Math.max(0, nowMs - pinnedSinceMs);
        // A live server is useful even without progress events; stale provider pins still expire.
        if (ownsListener || pinnedForMs < maxIdlePinMs) {
          const shouldContinuePin = yield* Ref.modify(sessions, (latest) => {
            const latestEntry = latest.get(key);
            if (
              latestEntry === undefined ||
              !Pool.isEntryIdleEvictable(latestEntry) ||
              latestEntry.idleGeneration !== input.generation ||
              latestEntry.runtime !== probedRuntime
            )
              return [false, latest] as const;
            return [true, new Map(latest).set(key, { ...latestEntry, pinnedSinceMs })] as const;
          });
          if (!shouldContinuePin) return;
          yield* Effect.logInfo("orchestration-v2.driver-session.idle-release-deferred", {
            providerSessionId: input.providerSessionId,
            pinnedForMs,
          });
          // Recheck on this fiber; scheduleIdleReleaseInternal would interrupt it and self-deadlock.
          yield* Effect.sleep(Duration.millis(entryTimeoutMs));
          return yield* releaseIfStillIdle(input);
        }
        yield* Effect.logWarning("orchestration-v2.driver-session.idle-release-pin-expired", {
          providerSessionId: input.providerSessionId,
          pinnedForMs,
        });
      }
      // Closing skips the threads' own idle unloads, so archive delivered children first.
      yield* archiveEntryIdleThreads(input.providerSessionId, entry);
      // Adapter probes yield; guard busyTurns and idleGeneration atomically when removing the entry.
      yield* releaseEntry({
        providerSessionId: input.providerSessionId,
        reason: "idle_timeout",
        cancelIdleFiber: false,
        onlyIfIdleGeneration: input.generation,
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
            providerSessionId: input.providerSessionId,
            cause,
          }),
        ),
      );
    },
  );

  const withActivityError = <A, E, R>(
    providerSessionId: ProviderSessionId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, ProviderSessionActivityError, R> =>
    Effect.catchCause(effect, (cause) =>
      Effect.fail(new ProviderSessionActivityError({ providerSessionId, cause })),
    );

  // Provider activity restarts the pin budget, so background work that keeps
  // reporting progress (a long Claude workflow) is never cut off; only work
  // that went silent for maxIdlePinMs is released. Progress events can be
  // frequent, so keep this untraced.
  const scheduleIdleReleaseInternal = Effect.fnUntraced(function* (
    providerSessionId: ProviderSessionId,
    options?: { readonly providerActivity?: boolean },
  ) {
    const key = sessionKey(providerSessionId);
    const entry = (yield* Ref.get(sessions)).get(key);
    if (entry === undefined || entry.busyTurns.size > 0) return;
    yield* cancelIdleFiber(entry.idleFiber);
    const generation = entry.idleGeneration + 1;
    const entryTimeoutMs = Pool.resolveEntryIdleTimeout(entry, idlePoolPolicy);
    const nowMs = yield* Clock.currentTimeMillis;
    const seq = nextIdleSeq();
    const idleFiber = yield* Effect.sleep(Duration.millis(entryTimeoutMs)).pipe(
      Effect.andThen(releaseIfStillIdle({ providerSessionId, generation })),
      Effect.forkIn(layerScope),
    );
    yield* Ref.update(sessions, (latest) => {
      const latestEntry = latest.get(key);
      if (latestEntry === undefined || latestEntry.busyTurns.size > 0) return latest;
      return new Map(latest).set(key, {
        ...Pool.markEntryIdleState(latestEntry, nowMs, seq),
        idleGeneration: generation,
        idleFiber,
        ...(options?.providerActivity === true ? { pinnedSinceMs: null } : {}),
      });
    });
  });

  const scheduleIdleRelease = (providerSessionId: ProviderSessionId) =>
    withActivityError(providerSessionId, scheduleIdleReleaseInternal(providerSessionId));

  const touchActivity = (
    providerSessionId: ProviderSessionId,
    options?: { readonly providerActivity?: boolean },
  ) =>
    withActivityError(providerSessionId, scheduleIdleReleaseInternal(providerSessionId, options));

  const compactIdleBase = yield* makeIdleCompactionSession({
    registry,
    mcpSessionRegistry: {
      ...mcpCredentials,
      issue: (request) => mcpCredentials.issue(request).pipe(Effect.map((config) => ({ config }))),
    },
    mcpSessions,
    clearMcpSession,
    idAllocator,
    installationGate,
    sessionOpen,
    configureMcp: options.configureMcp !== false,
    liveSessions: Ref.get(sessions),
    touch: (id) => observeActivity(id, touchActivity(id)),
  });
  const compactIdleThread: CompactIdleThread = Effect.fn(
    "ProviderSessionManager.compactIdleThread",
  )(function* (candidate) {
    const { appThreadId: threadId, providerSessionId } = candidate.providerThread;
    if (
      Pool.shouldSkipMemoryCompaction(
        yield* Ref.get(skippedCompactionRuns),
        threadId,
        candidate.settledRunId,
      )
    ) {
      return {
        status: "skipped",
        reason: "Optional idle compaction was skipped due to critical host memory pressure.",
      } as const;
    }
    if (providerSessionId === null) return yield* compactIdleBase(candidate);
    const key = sessionKey(providerSessionId);
    return yield* Effect.acquireUseRelease(
      Ref.modify(sessions, (c) => Pool.beginIdleCompactionMap(c, key)),
      () => compactIdleBase(candidate),
      (marked) =>
        marked === undefined
          ? Effect.void
          : updateSessionEntry(providerSessionId, (e) =>
              Pool.finishIdleCompactionEntry(e, marked),
            ).pipe(Effect.andThen(scheduleIdleRelease(providerSessionId).pipe(Effect.ignore))),
    );
  });

  const setCompactionState = Effect.fn("ProviderSessionManager.setCompactionState")(function* (
    input: { readonly providerSessionId: ProviderSessionId } & Pool.CompactionStatePatch,
  ) {
    const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
    if (entry === undefined) return;
    if (input.compactionPending === true) {
      yield* clearSkippedCompaction(entry.attachedThreadIds);
    }
    yield* updateSessionEntry(input.providerSessionId, (c) =>
      Pool.applyCompactionStatePatch(c, input),
    );
  });

  return {
    reclaimIdleSessions,
    withActivityError,
    scheduleIdleReleaseInternal,
    scheduleIdleRelease,
    touchActivity,
    compactIdleThread,
    setCompactionState,
  };
});

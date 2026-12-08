import type { OrchestrationV2ProviderThread } from "@exodus/contracts/execution";
import type {
  ProviderSessionId,
  ThreadId,
  ProviderThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import * as Pool from "../idleSessionPool.ts";
import { cancelIdleFiber, sessionKey } from "../IdleCompactionSession.ts";
import { type LiveSessionEntry, type IdleThreadUnload, isLoadKeyFor } from "../liveSessionEntry.ts";
import { UNLOAD_THREAD_TIMEOUT_MS, withoutMapKey } from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeProviderSessionRelease } from "./providerSessionRelease.ts";
import { hasBusyTurn } from "./providerSessionTypes.ts";

export const makeIdleThreadUnload = ({
  projectionStore,
  hasAgentListener,
  readLinkedEnvironments,
  layerScope,
  sessions,
  threadAttachment,
  threadAttachmentKey,
  idlePoolPolicy,
  updateSessionEntry,
  logReleaseFailure,
  releaseEntry,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  | "projectionStore"
  | "hasAgentListener"
  | "readLinkedEnvironments"
  | "layerScope"
  | "sessions"
  | "threadAttachment"
  | "threadAttachmentKey"
  | "idlePoolPolicy"
  | "updateSessionEntry"
> &
  Pick<ReturnType<typeof makeProviderSessionRelease>, "logReleaseFailure" | "releaseEntry">) => {
  const updateIdleThreadUnload = (
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    update: (current: IdleThreadUnload | undefined) => IdleThreadUnload | undefined,
  ) =>
    Ref.modify(sessions, (current) => {
      const key = sessionKey(providerSessionId);
      const entry = current.get(key);
      if (entry === undefined) return [undefined, current] as const;
      const previous = entry.idleThreadUnloads.get(providerThreadId);
      const next = update(previous);
      const idleThreadUnloads = new Map(entry.idleThreadUnloads);
      if (next === undefined) idleThreadUnloads.delete(providerThreadId);
      else idleThreadUnloads.set(providerThreadId, next);
      const updated = new Map(current);
      updated.set(key, { ...entry, idleThreadUnloads });
      return [previous, updated] as const;
    });

  /**
   * Called before the thread is resumed or given a turn, so an unload
   * cannot land between a resume that found the thread loaded and the turn
   * that relies on it.
   */
  const holdThreadLoaded = Effect.fn("ProviderSessionManager.holdThreadLoaded")(function* (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThread: OrchestrationV2ProviderThread;
  }) {
    const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
    if (
      entry === undefined ||
      !entry.supportsMultipleProviderThreads ||
      entry.exposedRuntime.unloadThread === undefined ||
      input.providerThread.nativeThreadRef === null
    ) {
      return;
    }
    const previous = yield* updateIdleThreadUnload(
      input.providerSessionId,
      input.providerThread.id,
      (current) => ({
        threadId: input.threadId,
        providerThread: input.providerThread,
        generation: (current?.generation ?? 0) + 1,
        fiber: null,
      }),
    );
    yield* cancelIdleFiber(previous?.fiber ?? null);
  });

  const scheduleThreadUnload = Effect.fn("ProviderSessionManager.scheduleThreadUnload")(function* (
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
  ) {
    const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
    if (entry === undefined || hasBusyTurn(entry, providerThreadId)) return;
    const pending = entry.idleThreadUnloads.get(providerThreadId);
    if (pending === undefined) return;
    const generation = pending.generation + 1;
    const timeoutMs = Pool.resolveThreadEntryIdleTimeout(entry, pending.threadId, idlePoolPolicy);
    const fiber = yield* Effect.sleep(Duration.millis(timeoutMs)).pipe(
      Effect.andThen(
        unloadIdleThread({
          providerSessionId,
          threadId: pending.threadId,
          providerThreadId,
          generation,
        }),
      ),
      Effect.forkIn(layerScope),
    );
    const previous = yield* updateIdleThreadUnload(
      providerSessionId,
      providerThreadId,
      (current) =>
        current?.generation === pending.generation ? { ...current, generation, fiber } : current,
    );
    yield* cancelIdleFiber(previous?.generation === pending.generation ? previous.fiber : fiber);
  });

  // Provider clients list a delegated child as an ordinary conversation, so a
  // finished one is archived once its parent has the result.
  const delegatedChildArchive = Effect.fn("ProviderSessionManager.delegatedChildArchive")(
    function* (threadId: ThreadId) {
      const { thread, runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runStatuses: [],
        includeLatestRun: true,
      });
      // Follow-up tasks name their run; the initial task is the node the child forked from.
      const taskId =
        runs.at(-1)?.delegatedTaskId ??
        (thread.forkedFrom?.type === "node" ? thread.forkedFrom.nodeId : undefined);
      const parentThreadId = thread.lineage.parentThreadId;
      if (parentThreadId === null || taskId === undefined) return undefined;
      const task = (yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
        subagentIds: [taskId],
      })).subagents[0];
      if (
        task?.origin !== "app_owned" ||
        task.childThreadId !== threadId ||
        task.status !== "completed"
      ) {
        return undefined;
      }
      const delivery = task.completionDelivery?.state;
      if (delivery === "pending" || delivery === "claimed") return "awaiting_delivery";
      return delivery === "delivered" || delivery === "acknowledged" ? "ready" : undefined;
    },
    (effect) => effect.pipe(Effect.orElseSucceed(() => undefined)),
  );

  const clearThreadLinkedEnvironment = (
    providerSessionId: ProviderSessionId,
    runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
    threadId: ThreadId,
  ) =>
    updateSessionEntry(providerSessionId, (latest) =>
      latest.runtime !== runtime || !latest.linkedEnvironmentsByThread.has(threadId)
        ? latest
        : {
            ...latest,
            linkedEnvironmentsByThread: withoutMapKey(latest.linkedEnvironmentsByThread, threadId),
          },
    );

  const unloadWithTimeout = (
    unloadThread: NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["unloadThread"]>,
    meta: {
      readonly providerSessionId: ProviderSessionId;
      readonly threadId: ThreadId;
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly logEvent: string;
    },
    archive?: boolean,
  ) =>
    unloadThread({
      providerThread: meta.providerThread,
      ...(archive === undefined ? {} : { archive }),
    }).pipe(
      Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS),
      Effect.catchCause((cause) =>
        Effect.logWarning(meta.logEvent, {
          providerSessionId: meta.providerSessionId,
          threadId: meta.threadId,
          providerThreadId: meta.providerThread.id,
          cause,
        }),
      ),
    );

  const unloadIdleThread = Effect.fn("ProviderSessionManager.unloadIdleThread")(function* (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThreadId: ProviderThreadId;
    readonly generation: number;
    /** Session release unloads only the threads it would archive, and never waits. */
    readonly archiveOnly?: boolean;
  }): Effect.fn.Return<void> {
    const deferredMs = yield* threadAttachment.withLock(
      threadAttachmentKey(input),
      Effect.gen(function* (): Effect.fn.Return<number | undefined> {
        const key = sessionKey(input.providerSessionId);
        const entry = (yield* Ref.get(sessions)).get(key);
        const pending = entry?.idleThreadUnloads.get(input.providerThreadId);
        const unloadThread = entry?.exposedRuntime.unloadThread;
        if (
          !entry ||
          !pending ||
          pending.generation !== input.generation ||
          !unloadThread ||
          !entry.attachedThreadIds.has(input.threadId) ||
          hasBusyTurn(entry, pending.providerThread.id)
        ) {
          return undefined;
        }
        const retryMs = Pool.resolveThreadEntryIdleTimeout(entry, input.threadId, idlePoolPolicy);
        const pendingWork = entry.runtime.hasPendingBackgroundWorkForThread
          ? yield* entry.runtime
              .hasPendingBackgroundWorkForThread(pending.providerThread)
              .pipe(Effect.catchCause(() => Effect.succeed(false)))
          : false;
        if (
          pendingWork ||
          (input.archiveOnly !== true && (yield* hasAgentListener(new Set([input.threadId]))))
        )
          return retryMs;
        const child = yield* delegatedChildArchive(input.threadId);
        if (child === "awaiting_delivery") return retryMs;
        const archive = child === "ready";
        if (input.archiveOnly === true && !archive) return undefined;
        const unloadsLoaded = yield* Ref.modify(
          sessions,
          (current): readonly [boolean | null, Map<string, LiveSessionEntry>] => {
            const latest = current.get(key);
            if (
              latest?.runtime !== entry.runtime ||
              latest.idleThreadUnloads.get(input.providerThreadId)?.generation !== input.generation
            ) {
              return [null, current];
            }
            const isCurrent = isLoadKeyFor(
              latest.loadedProviderThreadKeyByThread.get(input.threadId),
              pending.providerThread,
            );
            return [
              isCurrent,
              new Map(current).set(key, {
                ...latest,
                loadedProviderThreadKeyByThread: isCurrent
                  ? withoutMapKey(latest.loadedProviderThreadKeyByThread, input.threadId)
                  : latest.loadedProviderThreadKeyByThread,
                idleThreadUnloads: withoutMapKey(latest.idleThreadUnloads, input.providerThreadId),
              }),
            ];
          },
        );
        if (unloadsLoaded === null) return undefined;
        const logUnloadWarn = (logEvent: string, cause: unknown) =>
          Effect.logWarning(logEvent, {
            providerSessionId: input.providerSessionId,
            threadId: input.threadId,
            providerThreadId: pending.providerThread.id,
            cause,
          });
        const run = (archiveThread: boolean) =>
          unloadThread({
            providerThread: pending.providerThread,
            archive: archiveThread,
          }).pipe(Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS));
        yield* run(archive).pipe(
          Effect.catch((cause) =>
            archive
              ? logUnloadWarn("orchestration-v2.driver-session.idle-archive-failed", cause).pipe(
                  Effect.andThen(run(false)),
                )
              : Effect.fail(cause),
          ),
          Effect.tap(() =>
            unloadsLoaded
              ? clearThreadLinkedEnvironment(input.providerSessionId, entry.runtime, input.threadId)
              : Effect.void,
          ),
          Effect.catchCause((cause) =>
            logUnloadWarn("orchestration-v2.driver-session.idle-unload-failed", cause),
          ),
        );
        return undefined;
      }),
    );
    if (deferredMs !== undefined && input.archiveOnly !== true) {
      yield* Effect.sleep(Duration.millis(deferredMs));
      return yield* unloadIdleThread(input);
    }
  });

  /** A shared runtime reloads only this idle thread so the others keep their processes. */
  const unloadForLinkedEnvironments = Effect.fn(
    "ProviderSessionManager.unloadForLinkedEnvironments",
  )(function* (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThread: OrchestrationV2ProviderThread;
  }) {
    const key = sessionKey(input.providerSessionId);
    const entry = (yield* Ref.get(sessions)).get(key);
    const loadedWith = entry?.linkedEnvironmentsByThread.get(input.threadId);
    const unloadThread = entry?.runtime.unloadThread;
    if (
      entry === undefined ||
      !entry.supportsMultipleProviderThreads ||
      unloadThread === undefined ||
      loadedWith === undefined ||
      input.providerThread.nativeThreadRef === null
    ) {
      return;
    }
    const linkedEnvironments = yield* readLinkedEnvironments;
    if (typeof linkedEnvironments !== "boolean" || linkedEnvironments === loadedWith) return;
    yield* threadAttachment.withLock(
      threadAttachmentKey(input),
      Effect.gen(function* () {
        if (hasBusyTurn(entry, input.providerThread.id)) return;
        // Unloading ends the thread's background work; a failed probe keeps it loaded too.
        const hasPendingWork =
          entry.runtime.hasPendingBackgroundWorkForThread === undefined
            ? false
            : yield* entry.runtime
                .hasPendingBackgroundWorkForThread(input.providerThread, {
                  includeSubagents: true,
                })
                .pipe(Effect.catchCause(() => Effect.succeed(true)));
        if (hasPendingWork || (yield* hasAgentListener(new Set([input.threadId])))) return;
        // Forget the load first so a timed-out unload still resumes natively next turn.
        const unloading = yield* Ref.modify(sessions, (current) => {
          const latest = current.get(key);
          if (
            latest?.runtime !== entry.runtime ||
            latest.linkedEnvironmentsByThread.get(input.threadId) !== loadedWith ||
            hasBusyTurn(latest, input.providerThread.id)
          ) {
            return [false, current] as const;
          }
          return [
            true,
            new Map(current).set(key, {
              ...latest,
              loadedProviderThreadKeyByThread: withoutMapKey(
                latest.loadedProviderThreadKeyByThread,
                input.threadId,
              ),
            }),
          ] as const;
        });
        if (!unloading) return;
        yield* unloadWithTimeout(unloadThread, {
          ...input,
          logEvent: "orchestration-v2.driver-session.links-unload-failed",
        }).pipe(
          Effect.andThen(
            clearThreadLinkedEnvironment(input.providerSessionId, entry.runtime, input.threadId),
          ),
        );
      }),
    );
  });

  /** An exclusive runtime configures MCP at open, so it reopens once nothing would be lost. */
  const releaseForLinkedEnvironments = Effect.fn(
    "ProviderSessionManager.releaseForLinkedEnvironments",
  )(function* (entry: LiveSessionEntry) {
    if (
      entry.supportsMultipleProviderThreads ||
      entry.runtime.canResumeAfterRestart === false ||
      entry.openedWithLinkedEnvironments === undefined ||
      entry.busyTurns.size > 0
    ) {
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
    const hasPendingWork =
      entry.runtime.hasPendingBackgroundWork === undefined
        ? false
        : yield* entry.runtime.hasPendingBackgroundWork.pipe(
            Effect.catchCause(() => Effect.succeed(true)),
          );
    if (hasPendingWork || (yield* hasAgentListener(entry.attachedThreadIds))) return;
    // Checked under the request permit so a runless request mid-persist is not cancelled.
    const hasUnfinishedRecords = Effect.forEach(entry.attachedThreadIds, (threadId) =>
      projectionStore.getThreadRecords(threadId, ["runtimeRequests", "providerThreads"], {
        runtimeRequestStatuses: ["pending"],
      }),
    ).pipe(
      Effect.map((projections) =>
        projections.some(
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
      ),
      Effect.orElseSucceed(() => true),
    );
    yield* releaseEntry({
      providerSessionId,
      reason: "idle_timeout",
      detail: "Linked environments changed; reopening the provider session.",
      onlyIfIdleGeneration: generation,
      keepIf: hasUnfinishedRecords,
    }).pipe(logReleaseFailure(providerSessionId));
  });

  return {
    holdThreadLoaded,
    scheduleThreadUnload,
    delegatedChildArchive,
    unloadWithTimeout,
    unloadIdleThread,
    unloadForLinkedEnvironments,
    releaseForLinkedEnvironments,
  };
};

import type { ProviderSessionManagerV2LayerOptions } from "./providerSessionTypes.ts";
import type { ProviderSessionId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Pool from "../idleSessionPool.ts";
import {
  cancelIdleFiber,
  makeIdleCompactionSession,
  observeSessionActivity as observeActivity,
  sessionKey,
  type CompactIdleThread,
} from "../IdleCompactionSession.ts";
import type { ProviderAdapterV2SessionRuntime } from "../../policy/runtime/providerRuntimeTypes.ts";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";
import {
  type ProviderSessionManagerV2Shape,
  ProviderSessionActivityError,
} from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionMcpCredentials } from "./sessionMcpCredentials.ts";
import type { makeProviderSessionRelease } from "./providerSessionRelease.ts";

const withActivityError = <A, E, R>(
  providerSessionId: ProviderSessionId,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, ProviderSessionActivityError, R> =>
  Effect.catchCause(effect, (cause) =>
    Effect.fail(new ProviderSessionActivityError({ providerSessionId, cause })),
  );

// A completed child must stay available until its parent receives the result.
const awaitsThreadChildDelivery = Effect.fn("ProviderSessionManager.awaitsThreadChildDelivery")(
  function* (
    projectionStore: Effect.Success<
      ReturnType<typeof captureProviderSessionState>
    >["projectionStore"],
    threadId: ThreadId,
  ) {
    const { thread, runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
      runStatuses: [],
      includeLatestRun: true,
    });
    // Follow-up tasks name their run; the initial task is the node the child forked from.
    const taskId =
      runs.at(-1)?.delegatedTaskId ??
      (thread.forkedFrom?.type === "node" ? thread.forkedFrom.nodeId : undefined);
    const parentThreadId = thread.lineage.parentThreadId;
    if (parentThreadId === null || taskId === undefined) return false;
    const task = (yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
      subagentIds: [taskId],
    })).subagents[0];
    if (
      task?.origin !== "app_owned" ||
      task.childThreadId !== threadId ||
      task.status !== "completed"
    ) {
      return false;
    }
    const delivery = task.completionDelivery?.state;
    return delivery === "pending" || delivery === "claimed";
  },
  (effect) => effect.pipe(Effect.orElseSucceed(() => true)),
);

type ReclamationDeps = Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  | "projectionStore"
  | "sessions"
  | "hasAgentListener"
  | "idlePoolPolicy"
  | "skippedCompactionRuns"
  | "reclaimSemaphore"
  | "readHostMemory"
  | "recordPressureRelease"
  | "layerScope"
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
  Pick<ReturnType<typeof makeProviderSessionRelease>, "logReleaseFailure" | "releaseEntry"> & {
    readonly options: ProviderSessionManagerV2LayerOptions;
  };

// Called under reclaimSemaphore from reclaimIdleSessions.
const reclaimIdleSessionsPass = Effect.fnUntraced(function* (
  deps: ReclamationDeps,
  awaitsChildDelivery: (entry: LiveSessionEntry) => Effect.Effect<boolean>,
  input: Parameters<NonNullable<ProviderSessionManagerV2Shape["reclaimIdleSessions"]>>[0],
) {
  const candidates = Pool.buildIdleSessionCandidates((yield* Ref.get(deps.sessions)).values());
  const preserveId = input?.preserveProviderSessionId;
  if (!Pool.hasEvictableIdleCandidate(candidates, preserveId)) return [];
  let memory = yield* deps.readHostMemory;
  const attempted = new Set<ProviderSessionId>();
  const remainingPlan = () =>
    Pool.planIdleSessionEvictions(
      candidates.filter((candidate) => !attempted.has(candidate.providerSessionId)),
      {
        ...deps.idlePoolPolicy,
        memory,
        ...(preserveId === undefined ? {} : { preserveProviderSessionId: preserveId }),
      },
    ).toReversed();
  let plan = remainingPlan();
  const executed: Array<Pool.IdleSessionEvictionPlanItem> = [];
  while (plan.length > 0) {
    const item = plan.pop()!;
    attempted.add(item.providerSessionId);
    const key = sessionKey(item.providerSessionId);
    const before = (yield* Ref.get(deps.sessions)).get(key);
    if (before === undefined || !Pool.isEntryIdleEvictable(before)) continue;
    if (yield* deps.hasAgentListener(before.threadId)) continue;
    if (yield* awaitsChildDelivery(before)) continue;
    yield* deps
      .releaseEntry({
        providerSessionId: item.providerSessionId,
        reason: "idle_timeout",
        detail: Pool.evictionDetailForReason(item.reason),
        onlyIfIdle: true,
        onlyIfIdleGeneration: before.idleGeneration,
        onlyRuntime: before.runtime,
      })
      .pipe(deps.logReleaseFailure(item.providerSessionId));
    const after = (yield* Ref.get(deps.sessions)).get(key);
    if (after === undefined || after.scope !== before.scope) {
      executed.push(item);
      if (item.skipOptionalCompaction) {
        const runId = before.execution?.runId ?? null;
        yield* Ref.update(deps.skippedCompactionRuns, (c) =>
          Pool.withSkippedCompaction(c, [before.threadId], runId),
        );
      }
      if (memory && item.reason !== "pool_cap") {
        deps.recordPressureRelease(memory);
        if (plan.length === 0) break;
        const pressure = Pool.classifyMemoryPressure(memory, deps.idlePoolPolicy);
        memory = yield* deps.readHostMemory;
        // Re-plan under the ordinary pool cap if there is no newer pressure evidence.
        if (Pool.classifyMemoryPressure(memory, deps.idlePoolPolicy) !== pressure)
          plan = remainingPlan();
      }
    }
  }
  return executed;
});

const releaseIfStillIdleEntry = Effect.fn("ProviderSessionManager.releaseIfStillIdle")(function* (
  deps: ReclamationDeps,
  awaitsChildDelivery: (entry: LiveSessionEntry) => Effect.Effect<boolean>,
  input: {
    readonly providerSessionId: ProviderSessionId;
    readonly generation: number;
    readonly runtime: ProviderAdapterV2SessionRuntime;
  },
): Effect.fn.Return<void> {
  const key = sessionKey(input.providerSessionId);
  const entry = (yield* Ref.get(deps.sessions)).get(key);
  if (
    !Pool.isEntryIdleEvictable(entry) ||
    entry?.runtime !== input.runtime ||
    entry.idleGeneration !== input.generation
  )
    return;
  const entryTimeoutMs = Pool.resolveEntryIdleTimeout(entry, deps.idlePoolPolicy);
  const ownsListener = yield* deps.hasAgentListener(entry.threadId);
  if (ownsListener || (yield* awaitsChildDelivery(entry))) {
    yield* Effect.sleep(Duration.millis(entryTimeoutMs));
    return yield* releaseIfStillIdleEntry(deps, awaitsChildDelivery, input);
  }
  // Retention checks yield; guard busyTurns and idleGeneration atomically when removing the entry.
  yield* deps
    .releaseEntry({
      providerSessionId: input.providerSessionId,
      reason: "idle_timeout",
      cancelIdleFiber: false,
      onlyIfIdleGeneration: input.generation,
      onlyRuntime: entry.runtime,
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
          providerSessionId: input.providerSessionId,
          cause,
        }),
      ),
    );
});

// Provider events can be frequent; keep timer refreshes untraced.
const scheduleIdleReleaseFor = Effect.fnUntraced(function* (
  deps: ReclamationDeps,
  awaitsChildDelivery: (entry: LiveSessionEntry) => Effect.Effect<boolean>,
  providerSessionId: ProviderSessionId,
  runtime?: ProviderAdapterV2SessionRuntime,
) {
  const key = sessionKey(providerSessionId);
  const entry = (yield* Ref.get(deps.sessions)).get(key);
  if (
    entry === undefined ||
    entry.busyTurns.size > 0 ||
    (runtime !== undefined && entry.runtime !== runtime)
  )
    return;
  const generation = entry.idleGeneration + 1;
  const nowMs = yield* Clock.currentTimeMillis;
  const seq = deps.nextIdleSeq();
  const reserved = yield* Ref.modify(deps.sessions, (latest) => {
    const current = latest.get(key);
    if (
      current?.runtime !== entry.runtime ||
      current.busyTurns.size > 0 ||
      current.idleGeneration !== entry.idleGeneration
    )
      return [false, latest] as const;
    return [
      true,
      new Map(latest).set(key, {
        ...Pool.markEntryIdleState(current, nowMs, seq),
        idleGeneration: generation,
        idleFiber: null,
      }),
    ] as const;
  });
  if (!reserved) return;
  yield* cancelIdleFiber(entry.idleFiber);
  const idleFiber = yield* Effect.sleep(
    Duration.millis(Pool.resolveEntryIdleTimeout(entry, deps.idlePoolPolicy)),
  ).pipe(
    Effect.andThen(
      releaseIfStillIdleEntry(deps, awaitsChildDelivery, {
        providerSessionId,
        generation,
        runtime: entry.runtime,
      }),
    ),
    Effect.forkIn(deps.layerScope),
  );
  const installed = yield* Ref.modify(deps.sessions, (latest) => {
    const current = latest.get(key);
    if (
      current?.runtime !== entry.runtime ||
      current.busyTurns.size > 0 ||
      current.idleGeneration !== generation
    )
      return [false, latest] as const;
    return [true, new Map(latest).set(key, { ...current, idleFiber })] as const;
  });
  if (!installed) yield* cancelIdleFiber(idleFiber);
});

const compactIdleThreadEntry = Effect.fn("ProviderSessionManager.compactIdleThread")(function* (
  deps: ReclamationDeps,
  compactIdleBase: CompactIdleThread,
  touchActivity: (
    providerSessionId: ProviderSessionId,
    runtime?: ProviderAdapterV2SessionRuntime,
  ) => Effect.Effect<void, ProviderSessionActivityError>,
  candidate: Parameters<CompactIdleThread>[0],
) {
  const { appThreadId: threadId, providerSessionId } = candidate.providerThread;
  if (
    Pool.shouldSkipMemoryCompaction(
      yield* Ref.get(deps.skippedCompactionRuns),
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
    Ref.modify(deps.sessions, (c) => Pool.beginIdleCompactionMap(c, key)),
    () => compactIdleBase(candidate),
    (marked) =>
      marked === undefined
        ? Effect.void
        : deps
            .updateSessionEntry(providerSessionId, (e) => Pool.finishIdleCompactionEntry(e, marked))
            .pipe(Effect.andThen(touchActivity(providerSessionId).pipe(Effect.ignore))),
  );
});

const setCompactionStateFor = Effect.fn("ProviderSessionManager.setCompactionState")(function* (
  deps: ReclamationDeps,
  input: { readonly providerSessionId: ProviderSessionId } & Pool.CompactionStatePatch,
) {
  const entry = (yield* Ref.get(deps.sessions)).get(sessionKey(input.providerSessionId));
  if (entry === undefined) return;
  if (input.compactionPending === true) {
    yield* deps.clearSkippedCompaction([entry.threadId]);
  }
  yield* deps.updateSessionEntry(input.providerSessionId, (c) =>
    Pool.applyCompactionStatePatch(c, input),
  );
});

export const makeProviderSessionReclamation = Effect.fnUntraced(function* (deps: ReclamationDeps) {
  const awaitsChildDelivery = (entry: LiveSessionEntry) =>
    awaitsThreadChildDelivery(deps.projectionStore, entry.threadId);

  const reclaimIdleSessions: NonNullable<ProviderSessionManagerV2Shape["reclaimIdleSessions"]> = (
    input,
  ) =>
    deps.reclaimSemaphore.withPermits(1)(reclaimIdleSessionsPass(deps, awaitsChildDelivery, input));

  const scheduleIdleReleaseInternal = (
    providerSessionId: ProviderSessionId,
    runtime?: ProviderAdapterV2SessionRuntime,
  ) => scheduleIdleReleaseFor(deps, awaitsChildDelivery, providerSessionId, runtime);

  const touchActivity = (
    providerSessionId: ProviderSessionId,
    runtime?: ProviderAdapterV2SessionRuntime,
  ) =>
    withActivityError(providerSessionId, scheduleIdleReleaseInternal(providerSessionId, runtime));

  const compactIdleBase = yield* makeIdleCompactionSession({
    registry: deps.registry,
    mcpSessionRegistry: {
      ...deps.mcpCredentials,
      issue: (request) =>
        deps.mcpCredentials.issue(request).pipe(Effect.map((config) => ({ config }))),
    },
    mcpSessions: deps.mcpSessions,
    clearMcpSession: deps.clearMcpSession,
    idAllocator: deps.idAllocator,
    installationGate: deps.installationGate,
    sessionOpen: deps.sessionOpen,
    configureMcp: deps.options.configureMcp !== false,
    liveSessions: Ref.get(deps.sessions),
    touch: (id) => observeActivity(id, touchActivity(id)),
  });

  const compactIdleThread: CompactIdleThread = (candidate) =>
    compactIdleThreadEntry(deps, compactIdleBase, touchActivity, candidate);

  return {
    reclaimIdleSessions,
    awaitsChildDelivery,
    withActivityError,
    scheduleIdleReleaseInternal,
    scheduleIdleRelease: touchActivity,
    touchActivity,
    compactIdleThread,
    setCompactionState: (
      input: { readonly providerSessionId: ProviderSessionId } & Pool.CompactionStatePatch,
    ) => setCompactionStateFor(deps, input),
  };
});

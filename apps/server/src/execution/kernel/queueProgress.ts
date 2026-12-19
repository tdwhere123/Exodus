import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@exodus/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { bindingQueueBarrier, queuedRunCandidates } from "./queuePolicy.ts";
import {
  isActiveRun,
  isBufferedProviderNotification,
  queuedRunsInDeliveryOrder,
} from "./queueOrder.ts";

import { readQueuedRunClaim } from "./queueClaim.ts";

interface QueuePorts<E> {
  readonly canStartQueuedRun: (
    threadId: ThreadId,
    releasedPauseVersion?: number,
  ) => Effect.Effect<boolean, E>;
  readonly readProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, E>;
  readonly isStaleWake: (
    projection: OrchestrationV2ThreadProjection,
    message: OrchestrationV2ConversationMessage,
  ) => Effect.Effect<boolean | undefined, E>;
  readonly providerEnabled: (
    projection: OrchestrationV2ThreadProjection,
    run: OrchestrationV2Run,
  ) => Effect.Effect<boolean, E>;
  readonly hold: (
    runs: ReadonlyArray<OrchestrationV2Run>,
    now: DateTime.Utc,
  ) => Effect.Effect<void, E>;
  readonly cancelStale: (
    projection: OrchestrationV2ThreadProjection,
    stale: ReadonlySet<RunId>,
    now: DateTime.Utc,
  ) => Effect.Effect<void, E>;
  readonly start: (
    projection: OrchestrationV2ThreadProjection,
    run: OrchestrationV2Run,
    claim: NonNullable<ReturnType<typeof readQueuedRunClaim>>,
    endedRunId: RunId | undefined,
    replayingReceipt: boolean,
    stale: ReadonlySet<RunId>,
  ) => Effect.Effect<"started" | "blocked" | "failed", E>;
  readonly releaseUnattendedHolds: (threadId: ThreadId, runId: RunId) => Effect.Effect<void, E>;
  readonly requeueUnreadSteers: (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId>,
  ) => Effect.Effect<void, E>;
}

interface QueuedRunTargets {
  readonly queuedRunId?: RunId | undefined;
  readonly allowedRunIds?: ReadonlySet<RunId> | undefined;
}

interface QueueStartOptions extends QueuedRunTargets {
  readonly failedRunId?: RunId;
  readonly endedRunId?: RunId;
  /** Treat the latest executed run as the one that just ended, as its run-end handler would. */
  readonly latestRunEnded?: boolean;
  readonly userStarted?: boolean;
  readonly replayingReceipt?: boolean;
  readonly releasedPauseVersion?: number | undefined;
}

function matchesQueuedRunTarget(runId: RunId, targets: QueuedRunTargets = {}): boolean {
  return (
    (targets.queuedRunId === undefined || runId === targets.queuedRunId) &&
    (targets.allowedRunIds?.has(runId) ?? true)
  );
}

function continueAfterProviderHold(options: QueueStartOptions): QueueStartOptions {
  // Recheck other providers without inheriting the failure of the one just held.
  return {
    queuedRunId: options.queuedRunId,
    allowedRunIds: options.allowedRunIds,
    releasedPauseVersion: options.releasedPauseVersion,
    ...(options.userStarted === true ? { userStarted: true } : {}),
  };
}

function makeQueueProgress<E>(
  ports: QueuePorts<E>,
  startNextQueuedRun: (threadId: ThreadId, options: QueueStartOptions) => Effect.Effect<void, E>,
) {
  const { releaseUnattendedHolds, requeueUnreadSteers } = ports;
  // Live terminal advancement and accepted commands reach the same claim under the caller's lock.
  const advanceAfterTerminal = Effect.fn("BindingQueue.advanceAfterTerminal")(function* (
    threadId: ThreadId,
    run: Pick<OrchestrationV2Run, "id" | "status">,
  ) {
    if (run.status === "completed") yield* releaseUnattendedHolds(threadId, run.id);
    yield* requeueUnreadSteers(threadId, [run.id]).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to read unread steers", { threadId, cause }),
      ),
    );
    yield* startNextQueuedRun(threadId, {
      endedRunId: run.id,
      ...(run.status === "failed" ? { failedRunId: run.id } : {}),
    });
  });

  const advanceAfterLatestTerminal = Effect.fn("BindingQueue.advanceAfterLatestTerminal")(
    function* (threadId: ThreadId) {
      const projection = yield* ports.readProjection(threadId);
      const latest = latestExecutedRun(projection.runs);
      if (latest !== null && !isActiveRun(latest)) {
        yield* advanceAfterTerminal(threadId, latest);
      } else {
        yield* startNextQueuedRun(threadId, { latestRunEnded: true });
      }
    },
  );

  return {
    advanceAfterTerminal,
    advanceAfterSteer: advanceAfterLatestTerminal,
    catchUpBeforeSend: Effect.fn("BindingQueue.catchUpBeforeSend")((threadId: ThreadId) =>
      requeueUnreadSteers(threadId).pipe(Effect.andThen(advanceAfterLatestTerminal(threadId))),
    ),
    startSelected: Effect.fn("BindingQueue.startSelected")(
      (threadId: ThreadId, runId: RunId, replayingReceipt: boolean) =>
        startNextQueuedRun(threadId, { userStarted: true, queuedRunId: runId, replayingReceipt }),
    ),
    startReleased: Effect.fn("BindingQueue.startReleased")(
      (
        threadId: ThreadId,
        allowedRunIds: ReadonlySet<RunId>,
        replayingReceipt: boolean,
        releasedPauseVersion?: number,
      ) =>
        startNextQueuedRun(threadId, {
          userStarted: true,
          allowedRunIds,
          replayingReceipt,
          releasedPauseVersion,
        }),
    ),
  };
}

function providerHoldCandidates(
  projection: OrchestrationV2ThreadProjection,
  providerId: OrchestrationV2Run["providerInstanceId"],
  providerEnabled: boolean,
  staleWakes: ReadonlySet<RunId>,
) {
  return queuedRunsInDeliveryOrder(projection).filter((candidate) => {
    if (
      candidate.providerInstanceId !== providerId ||
      candidate.queueHeld === true ||
      staleWakes.has(candidate.id)
    )
      return false;
    // A buffered wake replays output the CLI already produced.
    const message = projection.messages.find((entry) => entry.id === candidate.userMessageId);
    return !providerEnabled || message === undefined || !isBufferedProviderNotification(message);
  });
}

// The caller holds the kernel writer across reads, planning, commits and this drain.
// These ports borrow that writer; queue advancement never acquires a second lock.
export function makeBindingQueue<E>(ports: QueuePorts<E>) {
  const startNextQueuedRunOnce = Effect.fn("ExecutionKernel.startNextQueuedRun")(function* (
    threadId: ThreadId,
    options?: QueueStartOptions,
  ) {
    // Stop and release use the same writer lock as the claim, including while provider planning awaits.
    if (!(yield* ports.canStartQueuedRun(threadId, options?.releasedPauseVersion))) {
      return;
    }
    const projection = yield* ports.readProjection(threadId);
    const now = yield* DateTime.now;
    const replayingReceipt = options?.replayingReceipt === true;
    const barrier = bindingQueueBarrier(projection);
    if (barrier !== undefined) {
      if (barrier.reason === "worktree" && !replayingReceipt) {
        const unheld = queuedRunsInDeliveryOrder(projection).filter(
          (candidate) => candidate.queueHeld !== true,
        );
        if (unheld.length > 0) {
          yield* ports.hold(unheld, now);
        }
      }
      return;
    }

    const limitTime = options?.userStarted ? undefined : now;
    const firstReplayTarget = replayingReceipt
      ? queuedRunsInDeliveryOrder(projection).find(
          (run) => run.queueHeld !== true && matchesQueuedRunTarget(run.id, options),
        )
      : undefined;

    // Discover stale wakes without writing: skipping one can expose a different provider.
    const staleWakes = new Set<RunId>();
    let run: OrchestrationV2Run | undefined;
    for (const candidate of queuedRunCandidates(projection, limitTime)) {
      if (!candidate.executable || !matchesQueuedRunTarget(candidate.run.id, options)) break;
      // A replay cannot substitute a later row for a rate-limited accepted target.
      if (replayingReceipt && staleWakes.size === 0 && candidate.run.id !== firstReplayTarget?.id) {
        break;
      }
      const message = projection.messages.find((entry) => entry.id === candidate.run.userMessageId);
      if (message === undefined) break;
      const questionStale = yield* ports.isStaleWake(projection, message);
      if (questionStale === undefined) break;
      if (questionStale) {
        staleWakes.add(candidate.run.id);
        continue;
      }
      run = candidate.run;
      break;
    }
    if (run === undefined) {
      if (!replayingReceipt) yield* ports.cancelStale(projection, staleWakes, now);
      return;
    }
    const latest = latestExecutedRun(projection.runs);
    const endedRunId = options?.latestRunEnded === true ? latest?.id : options?.endedRunId;
    const failedRunId =
      options?.latestRunEnded === true && latest?.status === "failed"
        ? latest.id
        : options?.failedRunId;
    const failureClass =
      latest !== null && latest.id === failedRunId
        ? latestRootProviderFailure(latest, projection.turnItems)?.class
        : undefined;
    const providerId = run.modelSelection.instanceId;
    const providerEnabled = yield* ports.providerEnabled(projection, run);
    const providerFailed =
      failureClass !== undefined &&
      failureClass !== "usage_limit" &&
      failureClass !== "validation_error" &&
      latest?.providerInstanceId === providerId;
    if (!providerEnabled || providerFailed) {
      if (replayingReceipt) return;
      const held = providerHoldCandidates(projection, providerId, providerEnabled, staleWakes);
      if (held.length > 0) {
        yield* ports.cancelStale(projection, staleWakes, now);
        yield* ports.hold(held, now);
        return true as const;
      }
    }

    const message = projection.messages.find((entry) => entry.id === run.userMessageId);
    const claim = readQueuedRunClaim(projection, run, message);
    if (claim === undefined) return;
    const outcome = yield* ports.start(
      projection,
      run,
      claim,
      endedRunId,
      replayingReceipt,
      staleWakes,
    );
    return outcome === "failed" && !replayingReceipt ? run.id : undefined;
  });

  const startNextQueuedRun = Effect.fn("ExecutionKernel.drainQueueHead")(function* (
    threadId: ThreadId,
    options: QueueStartOptions,
  ) {
    let newlyHeld = yield* startNextQueuedRunOnce(threadId, options);
    while (newlyHeld !== undefined) {
      newlyHeld = yield* startNextQueuedRunOnce(
        threadId,
        newlyHeld === true
          ? continueAfterProviderHold(options)
          : {
              ...continueAfterProviderHold(options),
              endedRunId: newlyHeld,
              failedRunId: newlyHeld,
            },
      );
    }
  });

  return makeQueueProgress(ports, startNextQueuedRun);
}

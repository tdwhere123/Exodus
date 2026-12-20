import type { NodeId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { delegatedTaskProgress } from "@exodus/provider-core/server/subagentProjection";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import {
  delegatedTaskAwaitsWork,
  delegatedTaskResultRun,
  delegatedTaskRuns,
} from "../../policy/messages/RestartBackgroundNote.ts";
import type { ThreadCommandExecutor } from "../../../kernel/ThreadCommandExecutor.ts";
import type { makeCommandRouter } from "../router/commandRouter.ts";
import { OrchestratorProjectionError } from "../../../kernel/commandErrors.ts";
import { appOwnedSubagentParentThreadId } from "./delegationRequests.ts";
import { delegatedTaskTerminalStatus } from "./subagentFinalization.ts";
import { localWorkerResultPending, readWorkerCompletions } from "./workerCompletionEvidence.ts";
import { isWorkerDelegationId } from "../../../binding/workerCausality.ts";

// Online settlement limits the lookup to one child. Startup also covers a
// crash after committing a result and before reserving its parent notification.
const makeWorkerRecovery = (
  sql: SqlClient.SqlClient | undefined,
  locks: ThreadCommandExecutor["Service"],
  reserve: ReturnType<typeof makeCommandRouter>["reserveWorkerCompletions"],
) =>
  Effect.fn("Execution.recoverWorkers")(function* (childThreadId?: ThreadId) {
    const pending = yield* readWorkerCompletions(
      sql,
      childThreadId === undefined ? {} : { childThreadId },
    );
    for (const parent of new Set(pending.map((row) => row.parentThreadId))) {
      yield* locks.withLock(parent, reserve(parent));
    }
  });

interface RecoveryDependencies {
  readonly executionSql?: SqlClient.SqlClient;
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly threadDispatch: ThreadCommandExecutor["Service"];
  readonly router: Pick<
    ReturnType<typeof makeCommandRouter>,
    | "finalizeAppOwnedSubagent"
    | "finalizeDelegatedCompletionDelivery"
    | "offerDelegatedCompletionDelivery"
    | "offerChildTaskDeliveries"
    | "childAwaitsRestartContinuation"
    | "requeueUnreadSteers"
    | "reserveWorkerCompletions"
  >;
}

export function makeDelegationRecovery({
  executionSql,
  projectionStore,
  threadDispatch,
  router: {
    finalizeAppOwnedSubagent,
    finalizeDelegatedCompletionDelivery,
    offerDelegatedCompletionDelivery,
    offerChildTaskDeliveries,
    childAwaitsRestartContinuation,
    requeueUnreadSteers,
    reserveWorkerCompletions,
  },
}: RecoveryDependencies) {
  const recoverWorkers = makeWorkerRecovery(executionSql, threadDispatch, reserveWorkerCompletions);
  const recoverDelegatedTasks = Effect.gen(function* () {
    yield* recoverWorkers().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to recover Worker completions", { cause }),
      ),
    );
    yield* projectionStore.getRecoveryThreadIds("subagent-results").pipe(
      Effect.tap((threadIds) =>
        Effect.annotateCurrentSpan("recovery.subagentResultThreads", threadIds.length),
      ),
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            Effect.gen(function* () {
              const thread = yield* projectionStore.getThreadShell(threadId);
              if (
                thread?.forkedFrom?.type === "node" &&
                isWorkerDelegationId(thread.forkedFrom.nodeId)
              )
                return;
              const parentThreadId = thread?.lineage.parentThreadId;
              if (parentThreadId === undefined || parentThreadId === null) return;
              yield* threadDispatch.withLock(parentThreadId, finalizeAppOwnedSubagent(threadId));
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to recover terminal app-owned subagent", {
                  childThreadId: threadId,
                  cause,
                }),
              ),
            ),
          { concurrency: 8, discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect app-owned subagents during recovery", {
          cause,
        }),
      ),
    );
    yield* projectionStore.getRecoveryThreadIds("delegated-completions").pipe(
      Effect.tap((threadIds) =>
        Effect.annotateCurrentSpan("recovery.delegatedCompletionThreads", threadIds.length),
      ),
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            threadDispatch
              .withLock(
                threadId,
                Effect.gen(function* () {
                  const projection = yield* projectionStore.getThreadRecords(threadId, ["runs"]);
                  // Only the current delivery's run can settle its cohort; revisiting historical delivery runs repeatedly reloads the thread.
                  const openDeliveryMessageIds = new Set(
                    projection.runs.flatMap((run) =>
                      run.delegatedCompletion?.delivery == null
                        ? []
                        : [run.delegatedCompletion.delivery.messageId],
                    ),
                  );
                  const terminalDeliveryRunIds = projection.runs
                    .filter(
                      (run) =>
                        delegatedTaskTerminalStatus(run.status) !== null &&
                        openDeliveryMessageIds.has(run.userMessageId),
                    )
                    .map((run) => run.id);
                  for (const runId of terminalDeliveryRunIds) {
                    yield* finalizeDelegatedCompletionDelivery(threadId, runId);
                  }
                  const refreshed =
                    terminalDeliveryRunIds.length === 0
                      ? projection
                      : yield* projectionStore.getThreadRecords(threadId, ["runs"]);
                  for (const run of refreshed.runs) {
                    if (
                      run.delegatedCompletion?.delivery !== null &&
                      run.delegatedCompletion !== undefined
                    ) {
                      yield* offerDelegatedCompletionDelivery(threadId, run.id, "startup");
                    }
                  }
                }),
              )
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Failed to recover delegated completion delivery", {
                    threadId,
                    cause,
                  }),
                ),
              ),
          { concurrency: 8, discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect delegated completion delivery during recovery", {
          cause,
        }),
      ),
    );
    // Recovery leaves a steer the provider had not read pending, and no run update follows it.
    yield* projectionStore.getRecoveryThreadIds("unread-steers").pipe(
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            threadDispatch.withLock(threadId, requeueUnreadSteers(threadId)).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to requeue an unread steer during recovery", {
                  threadId,
                  cause,
                }),
              ),
            ),
          { discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect unread steers during recovery", { cause }),
      ),
    );
  });

  const delegatedTaskResultPending = Effect.fn("Orchestrator.delegatedTaskResultPending")(
    function* (childThreadId: ThreadId, taskId?: NodeId) {
      const workerPending = yield* localWorkerResultPending(executionSql, childThreadId, taskId);
      if (workerPending !== undefined) return workerPending;
      const thread = yield* projectionStore.getThread(childThreadId);
      // Missing durable ownership is unknown, never permission to reconstruct a Worker from cards.
      if (thread.forkedFrom?.type === "node" && isWorkerDelegationId(thread.forkedFrom.nodeId))
        return true;
      const child = yield* projectionStore.getThreadRecords(
        childThreadId,
        ["runs", "messages", "subagents", "providerThreads", "providerTurns", "attempts"],
        { messageRoles: ["user"] },
      );
      if (taskId !== undefined) {
        const runs = delegatedTaskRuns(child, taskId);
        const run = delegatedTaskResultRun(runs);
        if (
          run === undefined ||
          delegatedTaskTerminalStatus(run.status) === null ||
          delegatedTaskAwaitsWork(runs, child)
        )
          return true;
        return yield* childAwaitsRestartContinuation(runs, run);
      }
      const progress = delegatedTaskProgress(child);
      if (progress.state !== "result_available") return true;
      if (progress.resultRun === undefined) return false;
      return yield* childAwaitsRestartContinuation(child.runs, progress.resultRun);
    },
    (effect, childThreadId, _taskId?) =>
      effect.pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
        ),
      ),
  );

  const recoverDelegatedTask = Effect.fn("Orchestrator.recoverDelegatedTask")(
    function* (
      threadId: ThreadId,
      options?: { readonly sourceRunId?: RunId; readonly completedRunId?: RunId },
    ) {
      const completedRunId = options?.completedRunId;
      if (completedRunId !== undefined) {
        yield* threadDispatch.withLock(
          threadId,
          Effect.gen(function* () {
            const message = yield* projectionStore.getRunMessage(threadId, completedRunId);
            if (message?.delegatedCompletion === undefined) return;
            // A prior attempt may have committed the next generation before offering its wake.
            yield* offerDelegatedCompletionDelivery(
              threadId,
              message.delegatedCompletion.parentRunId,
            );
            yield* finalizeDelegatedCompletionDelivery(threadId, completedRunId);
          }),
        );
      }
      const sourceRunId = options?.sourceRunId;
      const thread = yield* projectionStore.getThread(threadId);
      if (thread.forkedFrom?.type === "node" && isWorkerDelegationId(thread.forkedFrom.nodeId)) {
        yield* recoverWorkers(threadId);
        return;
      }
      const parentThreadId = yield* appOwnedSubagentParentThreadId(projectionStore, threadId);
      if (parentThreadId === undefined) return;
      if (
        sourceRunId === undefined &&
        !(yield* projectionStore.hasPendingDelegatedCompletion(threadId))
      )
        return;
      yield* threadDispatch.withLock(
        parentThreadId,
        offerChildTaskDeliveries(parentThreadId, threadId).pipe(
          Effect.andThen(
            finalizeAppOwnedSubagent(
              threadId,
              sourceRunId === undefined ? undefined : { settledContinuationOf: sourceRunId },
            ),
          ),
        ),
      );
    },
    (effect, threadId, _options) =>
      effect.pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
  );

  return {
    reconcileWorkerCompletion: recoverWorkers,
    recoverDelegatedTasks,
    delegatedTaskResultPending,
    recoverDelegatedTask,
  };
}

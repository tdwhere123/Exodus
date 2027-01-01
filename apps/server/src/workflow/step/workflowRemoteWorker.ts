// Formal read-only remote Worker receipt and result; the existing Work service
// owns the actual lifecycle, reconciling the same receipt after reconnect.
import { RequestId, WorkAttemptId } from "@exodus/contracts/protocol/identity";
import { StartWorkerResult } from "@exodus/contracts/work";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import type { WorkService } from "../../work/item/workService.ts";
import { readWorkAttemptInTx, readWorkItemInTx } from "../../work/item/workStore.ts";
import {
  readReviewedRemoteScopeInTx,
  reviewedRemoteScopeIsCurrentInTx,
  readBoundReviewedRemoteScopeInTx,
  remoteReadToolIds,
  matchesReviewedRemoteScope,
} from "../../work/remote/reviewedRemoteScope.ts";
import {
  type AgentTurn,
  type AgentRemoteWorkAttempt,
  type AgentResult,
  WorkflowAgentError,
  type WorkflowAgents,
} from "./WorkflowAgents.ts";

type StartInput = Parameters<WorkflowAgents["Service"]["start"]>[0];
const decodeWorker = Schema.decodeUnknownEffect(StartWorkerResult);
const WAIT_SLICE = Duration.minutes(10);
const unavailable = () =>
  new WorkflowAgentError({
    reason: "The reviewed remote Work receipt or authorization is unavailable.",
  });

export const startReviewedRemoteWorker = Effect.fn("WorkflowRemoteWorker.start")(function* (
  sql: SqlClient.SqlClient,
  work: WorkService["Service"],
  input: StartInput,
  id: string,
): Effect.fn.Return<AgentTurn, WorkflowAgentError> {
  const target = input.remoteReadTarget;
  const botId = input.botId;
  if (
    target === undefined ||
    botId === undefined ||
    input.remoteReadPlanDigest === undefined ||
    input.assignedProjectId !== null ||
    input.project !== undefined ||
    input.environment !== undefined ||
    input.thread !== undefined ||
    input.launch !== undefined ||
    input.outputSchema !== undefined ||
    input.model !== undefined ||
    input.issue !== undefined ||
    (input.ancestorBotIds?.length ?? 0) > 0
  )
    return yield* unavailable();
  const { runId, step: stepName } = input.origin;
  const current = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const scope = yield* readReviewedRemoteScopeInTx(runId);
        return (
          scope &&
          scope.planDigest === input.remoteReadPlanDigest &&
          matchesReviewedRemoteScope(scope, { ...target, botId }) &&
          (yield* reviewedRemoteScopeIsCurrentInTx(scope))
        );
      }),
    )
    .pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.mapError(unavailable),
    );
  if (!current) return yield* unavailable();

  const initiator = { kind: "workflow_step", runId, stepName } as const;
  const receipt = yield* work
    .startWorker(
      {
        requestId: RequestId.make(id),
        payload: {
          origin: {
            conversationId: null,
            bindingId: null,
            messageId: null,
            initiator,
            audience: { kind: "bot_private", botId },
          },
          responsibleBotId: botId,
          projectId: null,
          targetEnvironmentId: target.environmentId,
          remoteProjectId: target.remoteProjectId,
          workspaceStrategy: "project_root",
          allowedToolIds: remoteReadToolIds,
          goal: input.title,
          title: input.title,
          completionCondition: "Read the reviewed project and report the result.",
          prompt: input.prompt,
          parentRunId: null,
        },
      },
      initiator,
    )
    .pipe(Effect.mapError(unavailable));
  if (receipt.outcome.kind !== "success")
    return yield* new WorkflowAgentError({
      reason: `Reviewed remote Worker admission failed: ${receipt.outcome.error._tag}.`,
    });
  const worker = yield* decodeWorker(receipt.outcome.value).pipe(Effect.mapError(unavailable));
  const { attempt, workItem } = worker;
  const origin = workItem.origin.initiator;
  if (
    attempt.workItemId !== workItem.workItemId ||
    workItem.currentAttemptId !== attempt.attemptId ||
    attempt.executionSnapshotId !== null ||
    attempt.dispatchReceiptKey == null ||
    attempt.childThreadId !== worker.childThreadId ||
    attempt.bindingId !== worker.workerBindingId ||
    attempt.targetEnvironmentId !== target.environmentId ||
    attempt.remoteProjectId !== target.remoteProjectId ||
    workItem.responsibleBotId !== botId ||
    origin.kind !== "workflow_step" ||
    origin.runId !== runId ||
    origin.stepName !== stepName
  )
    return yield* unavailable();

  // The controller child identity is for the Work lifecycle, not a fabricated
  // native thread/run in the peer. Step metadata comes only from its lease.
  return {
    threadId: worker.childThreadId,
    turnId: "",
    remoteWorkAttempt: {
      workItemId: workItem.workItemId,
      attemptId: attempt.attemptId,
      bindingId: attempt.bindingId,
      dispatchReceiptKey: attempt.dispatchReceiptKey,
      workflowRunId: runId,
      workflowStepName: stepName,
      responsibleBotId: botId,
      environmentId: target.environmentId,
      remoteProjectId: target.remoteProjectId,
    },
  };
});

const unconfirmed = (detail: string): AgentResult => ({ ending: "stopped", detail, reply: "" });

const inspectReviewedRemoteResult = Effect.fn("WorkflowRemoteWorker.inspect")(function* (
  turn: AgentTurn,
  bound: AgentRemoteWorkAttempt,
) {
  const sql = yield* SqlClient.SqlClient;
  const attempt = yield* readWorkAttemptInTx(WorkAttemptId.make(bound.attemptId));
  const work = attempt === undefined ? undefined : yield* readWorkItemInTx(attempt.workItemId);
  if (
    !attempt ||
    !work ||
    attempt.workItemId !== bound.workItemId ||
    attempt.bindingId !== bound.bindingId ||
    attempt.childThreadId !== turn.threadId ||
    attempt.dispatchReceiptKey !== bound.dispatchReceiptKey ||
    attempt.targetEnvironmentId !== bound.environmentId ||
    attempt.remoteProjectId !== bound.remoteProjectId ||
    work.responsibleBotId !== bound.responsibleBotId ||
    work.origin.initiator.kind !== "workflow_step" ||
    work.origin.initiator.runId !== bound.workflowRunId ||
    work.origin.initiator.stepName !== bound.workflowStepName
  )
    return unconfirmed("The exact remote Work receipt is unavailable; its result is unconfirmed.");
  const scope = yield* readBoundReviewedRemoteScopeInTx(attempt, work);
  if (!scope || !(yield* reviewedRemoteScopeIsCurrentInTx(scope)))
    return unconfirmed("The reviewed remote scope is no longer authorized.");
  if (attempt.phase !== "result_committed") return undefined;
  if (attempt.terminalOutcome !== "completed" || attempt.isArchivedLateResult)
    return unconfirmed("The remote Work did not report a usable completed result.");
  const locator = attempt.remoteRun;
  if (
    !locator ||
    locator.environmentId !== scope.environmentId ||
    locator.remoteProjectId !== scope.remoteProjectId ||
    locator.runId === null ||
    locator.runId !== attempt.runId ||
    locator.threadId === null ||
    locator.bindingId === null ||
    locator.resultText === null
  )
    return unconfirmed("The remote Work completed without a confirmed result.");
  const [ledger] = yield* sql`
    SELECT 1 FROM exodus_usage_cost_ledger
    WHERE run_id = ${`remote:${bound.dispatchReceiptKey}`}
      AND attempt_id = ${attempt.attemptId} AND bot_id = ${scope.botId}
      AND provider_instance_id = ${`remote:${scope.environmentId}`}
  `;
  if (!ledger) return unconfirmed("The terminal remote Work receipt has not settled.");
  // Only the verified peer locator is written into native thread/run metadata.
  yield* sql`
    UPDATE workflow_steps SET thread_id = ${locator.threadId},
      environment_id = ${locator.environmentId}, turn_id = ${locator.runId}
    WHERE run_id = ${bound.workflowRunId} AND name = ${bound.workflowStepName}
      AND formal_remote_attempt_id = ${attempt.attemptId} AND status = 'running'
  `;
  return { ending: "completed", detail: "", reply: locator.resultText } satisfies AgentResult;
});

export const waitForReviewedRemoteResult = Effect.fn("WorkflowRemoteWorker.wait")(function* (
  sql: SqlClient.SqlClient,
  events: OrchestrationEventStore["Service"],
  turn: AgentTurn,
): Effect.fn.Return<AgentResult, WorkflowAgentError> {
  const bound = turn.remoteWorkAttempt;
  if (!bound) return yield* unavailable();
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const { commits } = yield* events.subscribeExodusCommits;
      while (true) {
        const result = yield* sql
          .withTransaction(inspectReviewedRemoteResult(turn, bound))
          .pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(SqlClient.SafeIntegers, false),
            Effect.mapError(unavailable),
          );
        if (result !== undefined) return result;
        yield* PubSub.take(commits).pipe(Effect.timeoutOption(WAIT_SLICE), Effect.asVoid);
      }
    }),
  );
});

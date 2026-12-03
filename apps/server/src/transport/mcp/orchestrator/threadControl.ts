import {
  MessageId,
  type NodeId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  ModelSelection,
  OrchestrationV2Subagent,
  RuntimeMode,
} from "@exodus/contracts/execution";
import { isWorkerDelegationId } from "../../../execution/binding/workerCausality.ts";
import {
  ORCHESTRATOR_MCP_RUNNING_TASK_NEXT,
  type OrchestratorMcpFailure,
  type OrchestratorMcpThreadInterruptInput,
  type OrchestratorMcpThreadInterruptResult,
  type OrchestratorMcpThreadSendInput,
  type OrchestratorMcpThreadSendResult,
  type OrchestratorMcpThreadWaitInput,
  type OrchestratorMcpThreadWaitResult,
} from "@exodus/contracts/protocol/mcp";
import * as Effect from "effect/Effect";

import { runOutcome } from "../../../execution/engine/policy/messages/RestartBackgroundNote.ts";
import type * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../../../execution/engine/policy/messages/UserFacingErrors.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import {
  type McpInvocationScope,
  stableCommandPart,
  stableMcpCommandId,
  threadLinkFor,
} from "../../../protocol/command/McpInvocationContext.ts";
import {
  assertTargetWithinLimits,
  errorMessage,
  failure,
  isThreadManagementError,
  threadManagementFailure,
} from "../access/threadAccess.ts";

// Return recoverable handles before common MCP client timeouts expire.
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const MAX_WAIT_TIMEOUT_MS = 45_000;
/** Slice the CLI uses so a wait can notice a pending user request between MCP timeouts. */
export const THREAD_WAIT_SLICE_MS = 15_000;
export const THREAD_WAIT_WAKE_GRACE_MS = 10_000;
export const THREAD_WAIT_WAKE_POLL_MS = 500;

export function threadWaitTimeoutMs(requestedTimeoutMs: number | undefined): number {
  return Math.min(MAX_WAIT_TIMEOUT_MS, Math.max(1, requestedTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS));
}

export interface ResolvedTarget {
  readonly modelSelection: ModelSelection;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
}

// Without a reason, a Stop reads as the user's (see RunExecutionService.USER_STOP_REASON).
export function agentStopReason(reason: string | undefined): string {
  return reason === undefined ? "Stopped by an agent" : `Stopped by an agent: ${reason}`;
}

export const stablePart = stableCommandPart;

export const stableCommandId = stableMcpCommandId;

function stableOperationMessageId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly operation: string;
}): MessageId {
  return MessageId.make(
    [
      "message",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.operation),
      stablePart(input.requestKey),
    ].join(":"),
  );
}

type ThreadControlManagement = Pick<
  ThreadManagementService.ThreadManagementService["Service"],
  | "getThreadRecords"
  | "dispatch"
  | "sendToThread"
  | "waitForThread"
  | "interruptThread"
  | "stopDelegatedTasks"
>;

interface ThreadControlDependencies {
  readonly threadManagement: ThreadControlManagement;
  readonly callerContext: Pick<
    ReturnType<typeof makeCallerContext>,
    "loadScopedThread" | "assertLiveCallerForOtherThread"
  >;
  readonly requestKey: (clientRequestId: string | undefined) => Effect.Effect<string>;
  readonly loadTasks: (
    threadId: ThreadId,
    taskIds: ReadonlyArray<NodeId>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2Subagent>, OrchestratorMcpFailure>;
}

export const makeThreadControl = ({
  threadManagement,
  callerContext,
  requestKey,
  loadTasks,
}: ThreadControlDependencies) => {
  // Shares OrchestratorMcpService.interruptThread's span for full-thread stop requests.
  const stopThread = Effect.fnUntraced(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadInterruptInput,
    key: string,
  ) {
    const commandId = stableCommandId({ scope, requestKey: key, operation: "thread-stop" });
    const reason = agentStopReason(input.reason);
    // The cause goes to the log; the caller learns only that the stop failed.
    const stopFailed = (error: unknown) =>
      Effect.logWarning("orchestrator-mcp.thread-stop-failed", {
        threadId: input.threadId,
        error,
      }).pipe(
        Effect.andThen(
          Effect.fail(failure("orchestration_error", `Unable to stop thread ${input.threadId}.`)),
        ),
      );
    const stopped = yield* threadManagement
      .dispatch({
        type: "thread.stop",
        commandId,
        threadId: input.threadId,
        reason,
      })
      .pipe(Effect.catch(stopFailed));
    // A retry with the same clientRequestId repeats only the stops that failed.
    yield* threadManagement
      .stopDelegatedTasks({ threadId: input.threadId, commandId, reason })
      .pipe(Effect.catch(stopFailed));
    // The run this stop interrupted, from its own events, so a retry
    // reports the same run even if another has started since. Stop also
    // holds queued runs and marks runs it could not interrupt, with no
    // provider turn; neither is the run it interrupted.
    const interrupted = stopped.storedEvents.find(
      ({ event }) =>
        (event.type === "run.updated" && event.payload.status === "interrupted") ||
        (event.type === "turn-item.updated" &&
          event.payload.type === "run_interrupt_request" &&
          event.payload.providerTurnId !== null),
    )?.event.runId;
    return {
      threadId: input.threadId,
      runId: interrupted ?? null,
      status: interrupted === undefined ? "no_active_run" : "interrupt_requested",
    } satisfies OrchestratorMcpThreadInterruptResult;
  });

  const sendToThread = Effect.fn("OrchestratorMcpService.sendToThread")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadSendInput,
  ) {
    const { parent, limits, target } = yield* callerContext.loadScopedThread(
      scope,
      input.threadId,
      ["runs"],
    );
    yield* callerContext.assertLiveCallerForOtherThread(scope, parent, target);
    yield* assertTargetWithinLimits(limits, target.thread);

    const mode = input.mode ?? "auto";
    const key = yield* requestKey(input.clientRequestId);
    const messageId = stableOperationMessageId({
      scope,
      requestKey: key,
      operation: "thread-send",
    });
    const result = yield* threadManagement
      .sendToThread({
        projectId: target.thread.projectId,
        commandId: stableCommandId({
          scope,
          requestKey: key,
          operation: "thread-send",
        }),
        threadId: input.threadId,
        ...(parent === undefined ? {} : { senderThreadId: parent.thread.id }),
        // A linked environment's agent has no thread here; the link names it.
        ...(parent === undefined && scope.client?.senderThread !== undefined
          ? { linkedSender: scope.client.senderThread }
          : {}),
        messageId,
        text: input.message,
        attachments: [],
        mode,
        ...(input.freshContext ? { freshContext: true } : {}),
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(
        Effect.mapError((error) =>
          isThreadManagementError(error)
            ? threadManagementFailure(error)
            : failure(
                "orchestration_error",
                `Unable to send to thread ${input.threadId}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
              ),
        ),
      );
    return {
      threadId: input.threadId,
      link: threadLinkFor(scope, input.threadId, target.thread.title),
      messageId,
      runId: result.run.id,
      ...(result.run.delegatedTaskId === undefined ? {} : { taskId: result.run.delegatedTaskId }),
      status: result.run.status,
      delivery: result.delivery,
    } satisfies OrchestratorMcpThreadSendResult;
  });

  const waitForThread = Effect.fn("OrchestratorMcpService.waitForThread")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadWaitInput,
  ) {
    const { parent, target } = yield* callerContext.loadScopedThread(scope, input.threadId, []);
    const result = yield* threadManagement
      .waitForThread({
        projectId: target.thread.projectId,
        threadId: input.threadId,
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        timeoutMs: threadWaitTimeoutMs(input.timeoutMs),
        ...(input.untilDelegatedWorkSettled === true ? { untilDelegatedWorkSettled: true } : {}),
        ...(input.untilOutput === true ? { untilOutput: true } : {}),
      })
      .pipe(Effect.mapError(threadManagementFailure));
    const status = result.run === null ? "idle" : runOutcome(result.run);
    // A task's first run carries no task id; the child's untagged runs continue that task
    // until it has a result.
    const taskId =
      result.run?.delegatedTaskId ??
      (target.thread.forkedFrom?.type === "node" ? target.thread.forkedFrom.nodeId : undefined);
    const ownedTask =
      result.timedOut &&
      status !== "waiting" &&
      parent !== undefined &&
      taskId !== undefined &&
      (yield* loadTasks(parent.thread.id, [taskId])).some(
        (task) =>
          task.id === taskId &&
          task.origin === "app_owned" &&
          task.threadId === parent.thread.id &&
          task.childThreadId === input.threadId &&
          task.completionWake !== "never" &&
          task.completionDelivery?.state !== "disposed" &&
          (result.run?.delegatedTaskId !== undefined || task.result === null),
      );
    // A child waiting on a question or approval needs an answer, not a wake.
    const wakesCaller =
      ownedTask &&
      !(yield* threadManagement
        .getThreadRecords(input.threadId, ["runtimeRequests"])
        .pipe(Effect.mapError(threadManagementFailure))).runtimeRequests.some(
        (request) => request.status === "pending" && request.responseCapability.type === "live",
      );
    return {
      threadId: input.threadId,
      runId: result.run?.id ?? null,
      status,
      timedOut: result.timedOut,
      ...(wakesCaller ? { next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT } : {}),
      ...(result.resultRun === undefined
        ? {}
        : {
            resultRun: { runId: result.resultRun.id, status: runOutcome(result.resultRun) },
          }),
      ...(result.run?.output === undefined || (taskId !== undefined && isWorkerDelegationId(taskId))
        ? {}
        : { output: result.run.output.value }),
    } satisfies OrchestratorMcpThreadWaitResult;
  });

  const interruptThread = Effect.fn("OrchestratorMcpService.interruptThread")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadInterruptInput,
  ) {
    const { parent, limits, target } = yield* callerContext.loadScopedThread(
      scope,
      input.threadId,
      ["runs"],
    );
    yield* callerContext.assertLiveCallerForOtherThread(scope, parent, target);
    yield* assertTargetWithinLimits(limits, target.thread);
    const key = yield* requestKey(input.clientRequestId);
    // A peer from before `stop` drops it when decoding, so it interrupts
    // the run instead, as this call did then.
    if (input.stop === true) {
      return yield* stopThread(scope, input, key);
    }
    const result = yield* threadManagement
      .interruptThread({
        projectId: target.thread.projectId,
        commandId: stableCommandId({
          scope,
          requestKey: key,
          operation: "thread-interrupt",
        }),
        threadId: input.threadId,
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        reason: agentStopReason(input.reason),
      })
      .pipe(
        Effect.mapError((error) =>
          isThreadManagementError(error)
            ? threadManagementFailure(error)
            : failure(
                "orchestration_error",
                `Unable to interrupt thread ${input.threadId}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
              ),
        ),
      );
    if (result.type === "no_active_run") {
      return {
        threadId: input.threadId,
        runId: null,
        status: "no_active_run",
      } satisfies OrchestratorMcpThreadInterruptResult;
    }
    return {
      threadId: input.threadId,
      runId: result.run.id,
      status: result.type === "already_terminal" ? result.run.status : "interrupt_requested",
    } satisfies OrchestratorMcpThreadInterruptResult;
  });

  return {
    sendToThread,
    waitForThread,
    interruptThread,
  };
};

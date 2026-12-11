import { MessageId } from "@exodus/contracts/protocol/identity";
import type { ModelSelection, RuntimeMode } from "@exodus/contracts/execution";
import {
  ORCHESTRATOR_MCP_RUNNING_TASK_NEXT,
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

function threadWaitTimeoutMs(requestedTimeoutMs: number | undefined): number {
  return Math.min(MAX_WAIT_TIMEOUT_MS, Math.max(1, requestedTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS));
}

export interface ResolvedTarget {
  readonly modelSelection: ModelSelection;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
}

// Without a reason, a Stop reads as the user's (see RunExecutionService.USER_STOP_REASON).
function agentStopReason(reason: string | undefined): string {
  return reason === undefined ? "Stopped by an agent" : `Stopped by an agent: ${reason}`;
}

const stablePart = stableCommandPart;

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
  "sendToThread" | "waitForThread" | "interruptThread" | "stopThread"
>;

interface ThreadControlDependencies {
  readonly threadManagement: ThreadControlManagement;
  readonly callerContext: Pick<
    ReturnType<typeof makeCallerContext>,
    "loadScopedThread" | "assertLiveCallerForOtherThread"
  >;
  readonly requestKey: (clientRequestId: string | undefined) => Effect.Effect<string>;
}

const stopThread = Effect.fnUntraced(function* (
  threadManagement: ThreadControlManagement,
  scope: McpInvocationScope,
  input: OrchestratorMcpThreadInterruptInput,
  key: string,
) {
  const commandId = stableCommandId({ scope, requestKey: key, operation: "thread-stop" });
  const reason = agentStopReason(input.reason);
  const stopped = yield* threadManagement
    .stopThread({ threadId: input.threadId, commandId, reason })
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("orchestrator-mcp.thread-stop-failed", {
          threadId: input.threadId,
          error,
        }).pipe(
          Effect.andThen(
            Effect.fail(failure("orchestration_error", `Unable to stop thread ${input.threadId}.`)),
          ),
        ),
      ),
    );
  return {
    threadId: input.threadId,
    runId: stopped.interruptedRunId,
    status: stopped.interruptedRunId === null ? "no_active_run" : "interrupt_requested",
  } satisfies OrchestratorMcpThreadInterruptResult;
});

const sendToScopedThread = (deps: ThreadControlDependencies) =>
  Effect.fn("OrchestratorMcpService.sendToThread")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadSendInput,
  ) {
    const { parent, limits, target } = yield* deps.callerContext.loadScopedThread(
      scope,
      input.threadId,
      ["runs"],
    );
    yield* deps.callerContext.assertLiveCallerForOtherThread(scope, parent, target);
    yield* assertTargetWithinLimits(limits, target.thread);

    const mode = input.mode ?? "auto";
    const key = yield* deps.requestKey(input.clientRequestId);
    const messageId = stableOperationMessageId({
      scope,
      requestKey: key,
      operation: "thread-send",
    });
    const result = yield* deps.threadManagement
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

const waitForScopedThread = (deps: ThreadControlDependencies) =>
  Effect.fn("OrchestratorMcpService.waitForThread")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadWaitInput,
  ) {
    const { parent, target } = yield* deps.callerContext.loadScopedThread(
      scope,
      input.threadId,
      [],
    );
    const result = yield* deps.threadManagement
      .waitForThread({
        projectId: target.thread.projectId,
        threadId: input.threadId,
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        timeoutMs: threadWaitTimeoutMs(input.timeoutMs),
        ...(parent === undefined ? {} : { parentThreadId: parent.thread.id }),
        ...(input.untilDelegatedWorkSettled === true ? { untilDelegatedWorkSettled: true } : {}),
        ...(input.untilOutput === true ? { untilOutput: true } : {}),
      })
      .pipe(Effect.mapError(threadManagementFailure));
    const status = result.run === null ? "idle" : runOutcome(result.run);
    return {
      threadId: input.threadId,
      runId: result.run?.id ?? null,
      status,
      timedOut: result.timedOut,
      ...(result.wakesCaller === true ? { next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT } : {}),
      ...(result.resultRun === undefined
        ? {}
        : {
            resultRun: { runId: result.resultRun.id, status: runOutcome(result.resultRun) },
          }),
      ...(result.output === undefined ? {} : { output: result.output }),
    } satisfies OrchestratorMcpThreadWaitResult;
  });

const interruptScopedThread = (deps: ThreadControlDependencies) =>
  Effect.fn("OrchestratorMcpService.interruptThread")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadInterruptInput,
  ) {
    const { parent, limits, target } = yield* deps.callerContext.loadScopedThread(
      scope,
      input.threadId,
      ["runs"],
    );
    yield* deps.callerContext.assertLiveCallerForOtherThread(scope, parent, target);
    yield* assertTargetWithinLimits(limits, target.thread);
    const key = yield* deps.requestKey(input.clientRequestId);
    // A peer from before `stop` drops it when decoding, so it interrupts
    // the run instead, as this call did then.
    if (input.stop === true) {
      return yield* stopThread(deps.threadManagement, scope, input, key);
    }
    const result = yield* deps.threadManagement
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

export const makeThreadControl = (deps: ThreadControlDependencies) => ({
  sendToThread: sendToScopedThread(deps),
  waitForThread: waitForScopedThread(deps),
  interruptThread: interruptScopedThread(deps),
});

import type { NodeId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type {
  OrchestratorMcpDelegateTaskResult,
  OrchestratorMcpFailure,
  OrchestratorMcpThreadTimelineItem,
} from "@exodus/contracts/protocol/mcp";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  delegatedTaskProgress,
  delegatedTaskReportRuns,
} from "@exodus/provider-core/server/subagentProjection";
import { formatThreadLink } from "@exodus/shared/threadLinks";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { SourceAuthorization } from "../../../access/disclosure/SourceAuthorization.ts";
import { WorkReconciler } from "../../../work/attempt/workReconciler.ts";
import { isWorkerDelegationId } from "../../../execution/binding/workerCausality.ts";
import {
  delegatedTaskAwaitsWork,
  delegatedTaskResultRun,
  delegatedTaskRuns,
} from "../../../execution/engine/policy/messages/RestartBackgroundNote.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as PeerForwarding from "../../../host/connection/peer/PeerForwarding.ts";
import type { RemoteDelegation } from "../../../host/connection/peer/RemoteDelegation.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import {
  type McpInvocationScope,
  type McpThreadInvocationScope,
  requireThreadScope,
} from "../../../protocol/command/McpInvocationContext.ts";
import { errorMessage, failure, threadManagementFailure } from "../access/threadAccess.ts";
import {
  delegatedTaskRun,
  directAppOwnedChildTasks,
  directChildTaskIds,
  endsTaskWait,
  isTerminalTaskStatus,
  latestTerminalResultRun,
  pageIncludesTerminalTaskResult,
  pendingTaskApproval,
  projectLocalTaskResult,
  taskResultTransfer,
  taskStatusForRun,
} from "./delegationState.ts";
import { DEFAULT_WAIT_TIMEOUT_MS, MAX_WAIT_TIMEOUT_MS, stableCommandId } from "./threadControl.ts";

const TASK_WAKE_EVENTS = [
  { thread: "parent", eventType: "subagent.updated" },
  { thread: "child", eventType: "run.updated" },
  { thread: "child", eventType: "subagent.updated" },
  { thread: "child", eventType: "provider-thread.updated" },
  { thread: "child", eventType: "runtime-request.updated" },
] as const;
const MAX_LISTED_TASKS = 10;

interface DelegationStatusDependencies {
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    | "getThreadRecords"
    | "delegatedTaskResultPending"
    | "dispatch"
    | "getThreadEventSequence"
    | "streamStoredEventsFrom"
  >;
  readonly callerContext: Pick<
    ReturnType<typeof makeCallerContext>,
    "requireCapability" | "loadThreadRecords" | "loadCallerRecords"
  >;
  readonly remoteDelegation: Pick<RemoteDelegation["Service"], "runStatus">;
  readonly loadTasks: (
    threadId: ThreadId,
    taskIds: ReadonlyArray<NodeId>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2Subagent>, OrchestratorMcpFailure>;
  readonly requestKey: (clientRequestId: string | undefined) => Effect.Effect<string>;
}

const taskHasPendingInteraction = (
  task: OrchestrationV2Subagent,
  response: OrchestratorMcpDelegateTaskResult,
  childControls: Parameters<typeof pendingTaskApproval>[0],
  childRun: ReturnType<typeof delegatedTaskRun>,
) =>
  endsTaskWait(response) ||
  (!isTerminalTaskStatus(response.status) &&
    !isWorkerDelegationId(task.id) &&
    task.completionDelivery?.state !== "disposed" &&
    pendingTaskApproval(childControls, task.id, childRun) !== null);

const withWakePolicyFailureLogging =
  (taskId: NodeId) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
          taskId,
          outcome:
            typeof error === "object" &&
            error !== null &&
            "_tag" in error &&
            error._tag === "OrchestratorCommandPreviouslyRejectedError"
              ? "previously_rejected"
              : "dispatch_failed",
          error,
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
          taskId,
          outcome: "defect",
          cause,
        }),
      ),
    );

const formatTaskNotFoundMessage = (
  threadId: ThreadId,
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
) => {
  const open = subagents.filter(
    (task) =>
      task.origin === "app_owned" &&
      (task.childThreadId !== null || task.remoteChild !== undefined),
  );
  const listed = open
    .slice(0, MAX_LISTED_TASKS)
    .map((task) => (task.title ? `${task.id} (${task.title})` : task.id))
    .join(", ");
  const more = open.length > MAX_LISTED_TASKS ? `, and ${open.length - MAX_LISTED_TASKS} more` : "";
  return (
    `No delegated task with id %s exists on thread ${threadId}. ` +
    (open.length === 0
      ? "This thread has no open delegated tasks."
      : `Open delegated tasks on this thread: ${listed}${more}.`)
  );
};

const readPublishedTaskResult = Effect.fn("OrchestratorMcpService.readPublishedTaskResult")(
  function* (
    threadManagement: DelegationStatusDependencies["threadManagement"],
    input: {
      readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
      readonly target: Pick<
        OrchestrationV2ThreadProjection,
        "thread" | "runs" | "providerTurns" | "contextTransfers"
      >;
      readonly items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>;
    },
    task: OrchestrationV2Subagent,
  ) {
    const transfer = taskResultTransfer(input.parent.thread.id, input.target, task);
    const resultRunId = transfer?.sourcePoint.runId ?? delegatedTaskRun(input.target, task)?.id;
    const resultRunIds = resultRunId === undefined ? [] : [resultRunId];
    const resultRecords = yield* threadManagement
      .getThreadRecords(input.target.thread.id, ["messages", "turnItems"], {
        messageRoles: ["assistant"],
        messageRunIds: resultRunIds,
        turnItemRunIds: resultRunIds,
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
      })
      .pipe(Effect.mapError(threadManagementFailure));
    if (
      pageIncludesTerminalTaskResult({
        parentThreadId: input.parent.thread.id,
        items: input.items,
        task,
        target: { ...input.target, ...resultRecords },
      })
    )
      return { resultRunId };
  },
);

const recordWorkerObservation = Effect.fn("OrchestratorMcpService.recordWorkerObservation")(
  function* (scope: McpThreadInvocationScope, taskId: NodeId, resultRunId: RunId) {
    const work = yield* Effect.serviceOption(WorkReconciler);
    const authorization = yield* Effect.serviceOption(SourceAuthorization);
    if (Option.isSome(work) && Option.isSome(authorization)) {
      return yield* work.value
        .observe({ taskId: taskId, resultRunId, credential: scope.thread }, authorization.value)
        .pipe(
          Effect.mapError(() =>
            failure("orchestration_error", "Unable to record Worker result observation."),
          ),
        );
    }
    return null;
  },
);

const projectWorkerResult = Effect.fn("OrchestratorMcpService.projectWorkerResult")(function* (
  scope: McpThreadInvocationScope,
  taskId: NodeId,
  response: OrchestratorMcpDelegateTaskResult,
  resultRunId: RunId | undefined,
) {
  const summary =
    resultRunId === undefined || !isTerminalTaskStatus(response.status)
      ? null
      : yield* recordWorkerObservation(scope, taskId, resultRunId);
  return {
    ...response,
    summary,
    latestTerminalSummary: null,
    resultContextTransferId: null,
    latestTerminalResultContextTransferId: null,
    pendingApproval: null,
  };
});

export const makeDelegationStatus = ({
  threadManagement,
  callerContext: { requireCapability, loadThreadRecords, loadCallerRecords },
  remoteDelegation,
  loadTasks,
  requestKey,
}: DelegationStatusDependencies) => {
  const taskNotFound = Effect.fn("OrchestratorMcpService.taskNotFound")(function* (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
  ): Effect.fn.Return<never, OrchestratorMcpFailure> {
    const { subagents } = yield* loadThreadRecords(scope.thread.threadId, ["subagents"], {
      omitSettledSubagents: true,
    });
    return yield* failure(
      "task_not_found",
      formatTaskNotFoundMessage(scope.thread.threadId, subagents).replace("%s", taskId),
    );
  });

  // Acknowledgement shares the task-read span, including when a timeline page triggers it.
  const acknowledgeTaskResult = Effect.fnUntraced(function* (
    scope: McpThreadInvocationScope,
    task: OrchestrationV2Subagent,
    operation = "task-status-acknowledge",
  ) {
    if (
      task.completionWake === "never" ||
      task.completionDelivery?.state === "acknowledged" ||
      task.completionDelivery?.state === "disposed"
    ) {
      return;
    }
    const parentProjection = yield* loadCallerRecords(scope.thread.threadId, ["runs"]);
    const observingRun = ThreadManagementService.latestActiveRun({
      runs: parentProjection.runs.filter(
        (run) => run.providerInstanceId === scope.thread.providerInstanceId,
      ),
    });
    const acknowledgementRequestKey = yield* requestKey(undefined);
    yield* threadManagement
      .dispatch({
        type: "delegated_task.completion-delivery.acknowledge",
        commandId: stableCommandId({ scope, requestKey: acknowledgementRequestKey, operation }),
        parentThreadId: scope.thread.threadId,
        taskId: task.id,
        observedByRunId: observingRun?.id ?? null,
      })
      .pipe(
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to acknowledge delegated task ${task.id}: ${errorMessage(error)}`,
          ),
        ),
      );
  });

  const readTaskSnapshot = Effect.fn("OrchestratorMcpService.readTaskSnapshot")(function* (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
    waitTimedOut = false,
    acknowledgeTerminal = false,
    acknowledgementOperation?: string,
  ): Effect.fn.Return<
    { readonly response: OrchestratorMcpDelegateTaskResult; readonly endsWait: boolean },
    OrchestratorMcpFailure
  > {
    yield* requireCapability(scope);
    const task = (yield* loadTasks(scope.thread.threadId, [taskId])).find(
      (candidate) =>
        candidate.id === taskId &&
        candidate.origin === "app_owned" &&
        candidate.threadId === scope.thread.threadId,
    );
    if (task === undefined || (task.childThreadId === null && task.remoteChild === undefined)) {
      return yield* taskNotFound(scope, taskId);
    }
    const childThreadId = task.childThreadId;
    if (childThreadId === null) {
      const response = yield* readRemoteTask(scope, task, waitTimedOut, acknowledgeTerminal);
      return { response, endsWait: endsTaskWait(response) };
    }
    const childControls = yield* threadManagement
      .getThreadRecords(
        childThreadId,
        [
          "runs",
          "messages",
          "contextTransfers",
          "subagents",
          "providerThreads",
          "providerTurns",
          "runtimeRequests",
          "nodes",
        ],
        // Progress reads only active or undelivered tasks under the child.
        { messageRoles: ["user"], omitSettledLeafNodes: true, omitSettledSubagents: true },
      )
      .pipe(Effect.mapError(threadManagementFailure));
    const childRun = delegatedTaskRun(childControls, task);
    const progress = delegatedTaskProgress(childControls);
    const followupRuns =
      childRun?.delegatedTaskId === task.id ? delegatedTaskRuns(childControls, task.id) : undefined;
    const taskResultRun =
      followupRuns === undefined ? progress.resultRun : delegatedTaskResultRun(followupRuns);
    const taskWorkState =
      followupRuns === undefined
        ? progress.state
        : !isTerminalTaskStatus(taskStatusForRun(taskResultRun))
          ? "working"
          : delegatedTaskAwaitsWork(followupRuns, childControls)
            ? "waiting_for_children"
            : "result_available";
    const heldForRestart =
      task.result === null &&
      taskWorkState === "result_available" &&
      (yield* threadManagement
        .delegatedTaskResultPending(childThreadId, childRun?.delegatedTaskId)
        .pipe(Effect.mapError(threadManagementFailure)));
    const terminalRun = latestTerminalResultRun(
      childControls,
      childRun,
      heldForRestart ? taskResultRun : undefined,
    );
    // Only the task's own result looks back for its report, and only among its own runs.
    const reportRuns =
      task.result === null && taskResultRun !== undefined
        ? delegatedTaskReportRuns(childControls, taskResultRun)
        : [];
    const resultRunIds = [
      ...new Set(
        [taskResultRun?.id, terminalRun?.id, ...reportRuns.map((run) => run.id)].filter(
          (id): id is RunId => id !== undefined,
        ),
      ),
    ];
    const resultRecords = yield* threadManagement
      .getThreadRecords(childThreadId, ["messages", "turnItems"], {
        messageRoles: ["assistant"],
        messageRunIds: resultRunIds,
        turnItemRunIds: resultRunIds,
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
      })
      .pipe(Effect.mapError(threadManagementFailure));
    let response = projectLocalTaskResult({
      scope,
      task,
      childThreadId,
      childControls,
      resultRecords,
      childRun,
      taskResultRun,
      taskWorkState,
      heldForRestart,
      terminalRun,
      reportRuns,
      waitTimedOut,
    });
    if (isWorkerDelegationId(task.id))
      response = yield* projectWorkerResult(scope, task.id, response, taskResultRun?.id ?? terminalRun?.id);
    if (acknowledgeTerminal && isTerminalTaskStatus(response.status)) {
      yield* acknowledgeTaskResult(scope, task, acknowledgementOperation);
    }
    return {
      response,
      endsWait: taskHasPendingInteraction(task, response, childControls, childRun),
    };
  });

  const readTask = Effect.fn("OrchestratorMcpService.readTask")(function* (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
    waitTimedOut = false,
    acknowledgeTerminal = false,
    acknowledgementOperation?: string,
  ): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
    return (yield* readTaskSnapshot(
      scope,
      taskId,
      waitTimedOut,
      acknowledgeTerminal,
      acknowledgementOperation,
    )).response;
  });

  /**
   * Blocks for `mode=wait`. A wait that ends without a terminal result, including an
   * interrupted tools/call, upgrades the wake so a later result still reaches the parent.
   */
  const awaitTask = Effect.fn("OrchestratorMcpService.awaitTask")(function* (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
    wakePolicyRequestKey: string,
    requestedTimeoutMs: number | undefined,
    restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R> = (effect) =>
      effect,
  ): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
    const timeoutMs = Math.min(
      MAX_WAIT_TIMEOUT_MS,
      Math.max(1, requestedTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
    );
    const fixedPolicy = (yield* loadTasks(scope.thread.threadId, [taskId])).some(
      (task) => task.id === taskId &&
        (task.completionWake === "never" || isWorkerDelegationId(task.id)),
    );
    const upgradeWake = fixedPolicy
      ? Effect.void
      : threadManagement
          .dispatch({
            type: "delegated_task.wake-policy",
            commandId: stableCommandId({
              scope,
              requestKey: wakePolicyRequestKey,
              operation: "delegate-task-wake-policy",
            }),
            parentThreadId: scope.thread.threadId,
            taskId,
            completionWake: "always",
          })
          .pipe(withWakePolicyFailureLogging(taskId));
    const delivered = (waited: Option.Option<OrchestratorMcpDelegateTaskResult>) =>
      Option.isSome(waited) && isTerminalTaskStatus(waited.value.status);
    // The finalizer runs uninterruptibly, and only the wait and the fallback read are
    // restored, so a cancel just before or after the wait still upgrades without the read
    // acknowledging a result the caller never receives.
    const waited = yield* restore(waitForTask(scope, taskId, timeoutMs)).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit) && delivered(exit.value) ? Effect.void : upgradeWake,
      ),
    );
    if (Option.isSome(waited) && delivered(waited)) return waited.value;
    return yield* restore(readTask(scope, taskId, Option.isNone(waited), true));
  });

  /**
   * A task that runs in a linked environment, answered from its row here:
   * the follower records its result once its thread there ends.
   */
  const readRemoteTask = Effect.fn("OrchestratorMcpService.readRemoteTask")(function* (
    scope: McpThreadInvocationScope,
    task: OrchestrationV2Subagent,
    waitTimedOut: boolean,
    acknowledgeTerminal: boolean,
  ): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
    yield* PeerForwarding.assertForwardable(scope);
    const status: OrchestratorMcpDelegateTaskResult["status"] =
      task.result === null
        ? (yield* remoteDelegation.runStatus(scope, task)) === "starting"
          ? "starting"
          : "running"
        : task.status === "completed" ||
            task.status === "failed" ||
            task.status === "cancelled" ||
            task.status === "interrupted"
          ? task.status
          : "completed";
    const terminal = isTerminalTaskStatus(status);
    if (acknowledgeTerminal && terminal) {
      yield* acknowledgeTaskResult(scope, task);
    }
    return {
      taskId: task.id,
      childThreadId: null,
      ...(task.remoteChild === undefined
        ? {}
        : {
            remoteChild: task.remoteChild,
            link: formatThreadLink(task.remoteChild, task.remoteChild.title),
          }),
      childRunId: null,
      childNodeId: task.id,
      status,
      workState: terminal ? "result_available" : "working",
      hasPendingChildRuns: false,
      providerInstanceId: task.providerInstanceId,
      model: task.model,
      executedModel: task.executedModel ?? null,
      summary: task.result,
      resultContextTransferId: null,
      latestTerminalRunId: null,
      latestTerminalStatus: terminal
        ? (status as OrchestratorMcpDelegateTaskResult["latestTerminalStatus"])
        : null,
      latestTerminalSummary: terminal ? task.result : null,
      latestTerminalResultContextTransferId: null,
      // Its questions and approvals are answered in the environment it runs in.
      hasPendingQuestion: false,
      pendingApproval: null,
      waitTimedOut,
    } satisfies OrchestratorMcpDelegateTaskResult;
  });

  const waitForTask = Effect.fn("OrchestratorMcpService.waitForTask")(
    function* (scope: McpThreadInvocationScope, taskId: NodeId, _timeoutMs: number) {
      const streamError = (error: unknown) =>
        failure(
          "orchestration_error",
          `Unable to watch delegated task ${taskId}: ${errorMessage(error)}`,
        );
      // One global cursor before both reads captures later events from either thread.
      const afterSequence = yield* threadManagement
        .getThreadEventSequence(scope.thread.threadId)
        .pipe(Effect.mapError(streamError));
      const initial = yield* readTaskSnapshot(scope, taskId, false, true);
      if (initial.endsWait) {
        return Option.some(initial.response);
      }
      // One stream per event type, so transcript events never fill a buffer.
      // A remote task has no child here; its completion lands on the parent.
      const childThreadId = initial.response.childThreadId;
      const wakeEvents =
        childThreadId === null
          ? TASK_WAKE_EVENTS.filter(({ thread }) => thread === "parent")
          : TASK_WAKE_EVENTS;
      return yield* Stream.mergeAll(
        wakeEvents.map(({ thread, eventType }) =>
          threadManagement
            .streamStoredEventsFrom({
              threadId:
                thread === "parent" || childThreadId === null
                  ? scope.thread.threadId
                  : childThreadId,
              afterSequence,
              eventType,
            })
            .pipe(
              Stream.filter(
                ({ event }) =>
                  thread === "child" ||
                  event.type !== "subagent.updated" ||
                  event.payload.id === taskId,
              ),
            ),
        ),
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapError(streamError),
        Stream.mapEffect(() => readTaskSnapshot(scope, taskId, false, true)),
        Stream.filter((snapshot) => snapshot.endsWait),
        Stream.map((snapshot) => snapshot.response),
        Stream.runHead,
      );
    },
    (effect, _scope, _taskId, timeoutMs) =>
      effect.pipe(Effect.timeoutOption(Duration.millis(timeoutMs)), Effect.map(Option.flatten)),
  );

  // Shares OrchestratorMcpService.readThread's span while acknowledging terminal child task results shown on the page.
  const acknowledgeReadTaskResults = Effect.fnUntraced(function* (input: {
    readonly scope: McpThreadInvocationScope;
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly target: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "providerTurns" | "contextTransfers"
    >;
    readonly items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>;
    readonly returnedRunIds: ReadonlySet<RunId | null>;
    readonly readPastEnd: boolean;
  }) {
    const tasks = directAppOwnedChildTasks(
      {
        thread: input.parent.thread,
        subagents: yield* loadTasks(
          input.parent.thread.id,
          directChildTaskIds(input.target, input.returnedRunIds),
        ),
      },
      input.target,
      input.returnedRunIds,
    );
    if (tasks.length === 0 || input.readPastEnd) return;
    for (const task of tasks) {
      if (task.completionWake === "never" && input.scope.thread.execution === undefined) continue;
      const page = yield* readPublishedTaskResult(threadManagement, input, task);
      if (page === undefined) continue;
      if (page.resultRunId !== undefined &&
        (isWorkerDelegationId(task.id) || task.completionWake === "never")) {
        yield* recordWorkerObservation(input.scope, task.id, page.resultRunId);
      }
      if (task.completionWake !== "never") {
        yield* acknowledgeTaskResult(input.scope, task, "thread-read-acknowledge");
      }
    }
  });

  const taskStatus = Effect.fn("OrchestratorMcpService.taskStatus")(function* (
    callerScope: McpInvocationScope,
    taskId: NodeId,
  ) {
    const scope = yield* requireThreadScope(callerScope, "task_status");
    return yield* readTask(scope, taskId, false, true);
  });

  return { taskStatus, readTask, taskNotFound, awaitTask, acknowledgeReadTaskResults };
};

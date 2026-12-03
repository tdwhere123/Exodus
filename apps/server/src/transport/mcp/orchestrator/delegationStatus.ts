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
import { formatThreadLink } from "@exodus/shared/threadLinks";
import { SUBAGENT_RESULT_TURN_ITEM_TYPES } from "@exodus/provider-core/server/subagentProjection";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { SourceAuthorization } from "../../../access/disclosure/SourceAuthorization.ts";
import { WorkReconciler } from "../../../work/attempt/workReconciler.ts";
import { isWorkerDelegationId } from "../../../execution/binding/workerCausality.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as PeerForwarding from "../../../host/connection/peer/PeerForwarding.ts";
import type { RemoteDelegation } from "../../../host/connection/peer/RemoteDelegation.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import {
  type McpInvocationScope,
  type McpThreadInvocationScope,
  requireThreadScope,
} from "../../../protocol/command/McpInvocationContext.ts";
import {
  errorMessage,
  failure,
  isThreadManagementError,
  threadManagementFailure,
} from "../access/threadAccess.ts";
import type { ThreadManagementDelegatedTaskWaitResult } from "../../../execution/engine/threads/management/threadManagementTypes.ts";
import {
  delegatedTaskRun,
  directAppOwnedChildTasks,
  directChildTaskIds,
  endsTaskWait,
  isTerminalTaskStatus,
  pageIncludesTerminalTaskResult,
  pendingTaskApproval,
  projectLocalTaskResult,
  taskResultTransfer,
} from "./delegationState.ts";
import { stableCommandId, threadWaitTimeoutMs } from "./threadControl.ts";

const MAX_LISTED_TASKS = 10;

interface DelegationStatusDependencies {
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "getThreadRecords" | "dispatch" | "loadDelegatedTaskView" | "waitForDelegatedTask"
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

const hasFixedCompletionWake = (task: OrchestrationV2Subagent) =>
  task.completionWake === "never" || isWorkerDelegationId(task.id);

type DelegatedTaskSnapshot = {
  readonly response: OrchestratorMcpDelegateTaskResult;
  readonly endsWait: boolean;
};

const confirmDelegatedTaskWait =
  (
    readTaskSnapshot: (
      scope: McpThreadInvocationScope,
      taskId: NodeId,
      waitTimedOut?: boolean,
      acknowledgeTerminal?: boolean,
    ) => Effect.Effect<DelegatedTaskSnapshot, OrchestratorMcpFailure>,
    confirmed: Ref.Ref<DelegatedTaskSnapshot | null>,
    scope: McpThreadInvocationScope,
    taskId: NodeId,
  ) =>
  (waited: ThreadManagementDelegatedTaskWaitResult) => {
    if (waited.timedOut || waited.view === null) return Effect.succeed(waited);
    return readTaskSnapshot(scope, taskId, false, true).pipe(
      Effect.flatMap((snapshot) =>
        Ref.set(confirmed, snapshot).pipe(
          Effect.as({
            ...waited,
            delivered: snapshot.endsWait && isTerminalTaskStatus(snapshot.response.status),
          }),
        ),
      ),
    );
  };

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

const makeAwaitTask = ({
  threadManagement,
  readTaskSnapshot,
  readTask,
  taskNotFound,
}: {
  readonly threadManagement: DelegationStatusDependencies["threadManagement"];
  readonly readTaskSnapshot: (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
    waitTimedOut?: boolean,
    acknowledgeTerminal?: boolean,
    acknowledgementOperation?: string,
  ) => Effect.Effect<DelegatedTaskSnapshot, OrchestratorMcpFailure>;
  readonly readTask: (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
    waitTimedOut?: boolean,
    acknowledgeTerminal?: boolean,
    acknowledgementOperation?: string,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly taskNotFound: (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
  ) => Effect.Effect<never, OrchestratorMcpFailure>;
}) =>
  Effect.fn("OrchestratorMcpService.awaitTask")(function* (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
    wakePolicyRequestKey: string,
    requestedTimeoutMs: number | undefined,
    restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R> = (effect) =>
      effect,
  ): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
    const timeoutMs = threadWaitTimeoutMs(requestedTimeoutMs);
    const confirmed = yield* Ref.make<DelegatedTaskSnapshot | null>(null);
    // The finalizer runs uninterruptibly, and only the wait and the fallback read are
    // restored, so a cancel just before or after the wait still upgrades without the read
    // acknowledging a result the caller never receives.
    const waitResult = yield* threadManagement
      .waitForDelegatedTask({
        parentThreadId: scope.thread.threadId,
        taskId,
        timeoutMs,
        wakePolicyCommandId: stableCommandId({
          scope,
          requestKey: wakePolicyRequestKey,
          operation: "delegate-task-wake-policy",
        }),
        restore,
        confirm: confirmDelegatedTaskWait(readTaskSnapshot, confirmed, scope, taskId),
      })
      .pipe(
        Effect.mapError((error) =>
          isThreadManagementError(error)
            ? failure(
                "orchestration_error",
                `Unable to watch delegated task ${taskId}: ${errorMessage(error)}`,
              )
            : error,
        ),
      );
    if (waitResult.timedOut) {
      return yield* restore(readTask(scope, taskId, true, true));
    }
    if (waitResult.view === null) return yield* taskNotFound(scope, taskId);
    if (waitResult.delivered === true) {
      const snapshot = yield* Ref.get(confirmed);
      if (snapshot !== null) return snapshot.response;
    }
    return yield* restore(readTask(scope, taskId, false, true));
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
    const view = yield* threadManagement
      .loadDelegatedTaskView({ parentThreadId: scope.thread.threadId, taskId })
      .pipe(Effect.mapError(threadManagementFailure));
    if (view === null) {
      return yield* taskNotFound(scope, taskId);
    }
    const task = view.task;
    const childThreadId = view.childThreadId;
    if (
      childThreadId === null ||
      view.childControls === undefined ||
      view.resultRecords === undefined
    ) {
      const response = yield* readRemoteTask(scope, task, waitTimedOut, acknowledgeTerminal);
      return { response, endsWait: endsTaskWait(response) };
    }
    const childControls = view.childControls;
    const childRun = view.childRun;
    let response = projectLocalTaskResult({
      scope,
      task,
      childThreadId,
      childControls,
      resultRecords: view.resultRecords,
      childRun,
      taskResultRun: view.taskResultRun,
      taskWorkState: view.taskWorkState ?? "working",
      heldForRestart: view.heldForRestart === true,
      terminalRun: view.terminalRun,
      reportRuns: view.reportRuns ?? [],
      waitTimedOut,
    });
    if (isWorkerDelegationId(task.id))
      response = yield* projectWorkerResult(
        scope,
        task.id,
        response,
        view.taskResultRun?.id ?? view.terminalRun?.id,
      );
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
  const awaitTask = makeAwaitTask({
    threadManagement,
    readTaskSnapshot,
    readTask,
    taskNotFound,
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
      if (page.resultRunId !== undefined && hasFixedCompletionWake(task)) {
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

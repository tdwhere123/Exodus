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
import { SUBAGENT_RESULT_TURN_ITEM_TYPES } from "@exodus/provider-core/server/subagentProjection";
import { formatThreadLink } from "@exodus/shared/threadLinks";
import * as Effect from "effect/Effect";

import { isWorkerDelegationId } from "../../../execution/binding/workerCausality.ts";
import { delegatedTaskRun } from "../../../execution/engine/policy/messages/RestartBackgroundNote.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as PeerForwarding from "../../../host/connection/peer/PeerForwarding.ts";
import type { RemoteDelegation } from "../../../host/connection/peer/RemoteDelegation.ts";
import {
  type McpInvocationScope,
  type McpThreadInvocationScope,
  requireThreadScope,
} from "../../../protocol/command/McpInvocationContext.ts";
import type { WorkerTaskQuery } from "../../../work/item/workerTaskQuery.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import { errorMessage, failure, threadManagementFailure } from "../access/threadAccess.ts";
import { stableCommandId } from "./threadControl.ts";
import {
  directAppOwnedChildTasks,
  directChildTaskIds,
  formatTaskNotFoundMessage,
  isTerminalTaskStatus,
  pageIncludesTerminalTaskResult,
  projectLocalTaskResult,
  projectProductWorkerTask,
  taskResultTransfer,
} from "./workerTaskProjection.ts";

export interface WorkerTaskStatusDependencies {
  readonly productWorkers?: WorkerTaskQuery["Service"];
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "getThreadRecords" | "dispatch" | "loadDelegatedTaskView"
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

const readPublishedTaskResult = Effect.fn("OrchestratorMcpService.readPublishedTaskResult")(
  function* (
    threadManagement: WorkerTaskStatusDependencies["threadManagement"],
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

const taskNotFoundWith = Effect.fn("OrchestratorMcpService.taskNotFound")(function* (
  loadThreadRecords: WorkerTaskStatusDependencies["callerContext"]["loadThreadRecords"],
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

const acknowledgeTaskResultWith = Effect.fnUntraced(function* (
  deps: Pick<WorkerTaskStatusDependencies, "threadManagement" | "requestKey"> &
    Pick<WorkerTaskStatusDependencies["callerContext"], "loadCallerRecords">,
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
  const parentProjection = yield* deps.loadCallerRecords(scope.thread.threadId, ["runs"]);
  const observingRun = ThreadManagementService.latestActiveRun({
    runs: parentProjection.runs.filter(
      (run) => run.providerInstanceId === scope.thread.providerInstanceId,
    ),
  });
  const acknowledgementRequestKey = yield* deps.requestKey(undefined);
  yield* deps.threadManagement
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

const readRemoteTaskWith = Effect.fn("OrchestratorMcpService.readRemoteTask")(function* (
  deps: Pick<WorkerTaskStatusDependencies, "remoteDelegation" | "threadManagement" | "requestKey"> &
    Pick<WorkerTaskStatusDependencies["callerContext"], "loadCallerRecords">,
  scope: McpThreadInvocationScope,
  task: OrchestrationV2Subagent,
  acknowledgeTerminal: boolean,
): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
  yield* PeerForwarding.assertForwardable(scope);
  const status: OrchestratorMcpDelegateTaskResult["status"] =
    task.result === null
      ? (yield* deps.remoteDelegation.runStatus(scope, task)) === "starting"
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
    yield* acknowledgeTaskResultWith(deps, scope, task);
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
    hasPendingQuestion: false,
    pendingApproval: null,
    waitTimedOut: false,
  } satisfies OrchestratorMcpDelegateTaskResult;
});

function completePageIds(
  items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>,
  threadId: ThreadId,
) {
  const complete = items.filter(
    (item) => item.sourceThreadId === threadId && item.text !== null && !item.textTruncated,
  );
  return {
    itemIds: new Set(complete.map((item) => item.itemId)),
    messageIds: new Set(
      complete.flatMap((item) =>
        item.type === "assistant_message" && item.messageId !== null ? [item.messageId] : [],
      ),
    ),
  };
}

const acknowledgeWorker = Effect.fn("OrchestratorMcpService.acknowledgeWorker")(function* (
  threadManagement: WorkerTaskStatusDependencies["threadManagement"],
  requestKey: WorkerTaskStatusDependencies["requestKey"],
  scope: McpThreadInvocationScope,
  taskId: NodeId,
  operation: "task-status-acknowledge" | "thread-read-acknowledge",
) {
  const key = yield* requestKey(undefined);
  yield* threadManagement
    .dispatch({
      type: "delegated_task.completion-delivery.acknowledge",
      commandId: stableCommandId({ scope, requestKey: key, operation }),
      parentThreadId: scope.thread.threadId,
      taskId,
      observedByRunId: scope.thread.execution?.runId ?? null,
    })
    .pipe(Effect.mapError(threadManagementFailure));
});

const readProductTask = Effect.fn("OrchestratorMcpService.readProductTask")(function* (
  scope: McpThreadInvocationScope,
  taskId: NodeId,
  productWorkers: WorkerTaskQuery["Service"],
  threadManagement: WorkerTaskStatusDependencies["threadManagement"],
  requestKey: WorkerTaskStatusDependencies["requestKey"],
) {
  const worker = yield* productWorkers
    .read(taskId, scope.thread)
    .pipe(Effect.mapError(() => failure("orchestration_error", "Unable to read Worker task.")));
  if (worker.kind === "denied") {
    return yield* failure("task_not_found", `No delegated task with id ${taskId} is available.`);
  }
  if (worker.kind === "worker") {
    const response = projectProductWorkerTask(scope, taskId, worker);
    if (
      worker.summary !== null &&
      worker.attempt.completionWake !== "never" &&
      scope.thread.execution !== undefined
    ) {
      yield* acknowledgeWorker(
        threadManagement,
        requestKey,
        scope,
        taskId,
        "task-status-acknowledge",
      );
    }
    return response;
  }
});

const observeTaskPage = Effect.fn("OrchestratorMcpService.observeTaskPage")(function* (
  {
    threadManagement,
    requestKey,
    productWorkers,
    loadTasks,
    callerContext: { loadCallerRecords },
  }: WorkerTaskStatusDependencies,
  input: {
    readonly scope: McpThreadInvocationScope;
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly target: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "providerTurns" | "contextTransfers"
    >;
    readonly items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>;
    readonly returnedRunIds: ReadonlySet<RunId | null>;
    readonly readPastEnd: boolean;
  },
) {
  if (input.readPastEnd) return;
  if (productWorkers !== undefined) {
    const page = yield* productWorkers
      .observeReadPage({
        threadId: input.target.thread.id,
        credential: input.scope.thread,
        ...completePageIds(input.items, input.target.thread.id),
      })
      .pipe(
        Effect.mapError(() =>
          failure("orchestration_error", "Unable to record Worker result observation."),
        ),
      );
    for (const taskId of page.acknowledged) {
      yield* acknowledgeWorker(
        threadManagement,
        requestKey,
        input.scope,
        taskId,
        "thread-read-acknowledge",
      );
    }
    if (page.owned) return;
  }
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
  if (tasks.length === 0) return;
  for (const task of tasks) {
    if (task.completionWake === "never" || isWorkerDelegationId(task.id)) continue;
    const page = yield* readPublishedTaskResult(threadManagement, input, task);
    if (page === undefined) continue;
    yield* acknowledgeTaskResultWith(
      { threadManagement, requestKey, loadCallerRecords },
      input.scope,
      task,
      "thread-read-acknowledge",
    );
  }
});

/** Worker wake and thread-read acknowledgement helpers for task status reads. */
export const makeWorkerTaskStatus = (deps: WorkerTaskStatusDependencies) => {
  const {
    threadManagement,
    callerContext: { requireCapability, loadThreadRecords, loadCallerRecords },
    remoteDelegation,
    requestKey,
    productWorkers,
  } = deps;
  const ackDeps = { threadManagement, loadCallerRecords, requestKey };
  const taskStatus = Effect.fn("OrchestratorMcpService.taskStatus")(function* (
    callerScope: McpInvocationScope,
    taskId: NodeId,
  ) {
    const scope = yield* requireThreadScope(callerScope, "task_status");
    yield* requireCapability(scope);
    if (productWorkers !== undefined) {
      const product = yield* readProductTask(
        scope,
        taskId,
        productWorkers,
        threadManagement,
        requestKey,
      );
      if (product !== undefined) return product;
    }
    if (isWorkerDelegationId(taskId)) {
      return yield* failure(
        productWorkers === undefined ? "orchestration_error" : "task_not_found",
        productWorkers === undefined
          ? "Product Worker query is unavailable."
          : "No local Worker attempt is available.",
      );
    }
    const view = yield* threadManagement
      .loadDelegatedTaskView({ parentThreadId: scope.thread.threadId, taskId })
      .pipe(Effect.mapError(threadManagementFailure));
    if (view === null) {
      return yield* taskNotFoundWith(loadThreadRecords, scope, taskId);
    }
    const task = view.task;
    const childThreadId = view.childThreadId;
    if (
      childThreadId === null ||
      view.childControls === undefined ||
      view.resultRecords === undefined
    ) {
      return yield* readRemoteTaskWith(
        { remoteDelegation, threadManagement, loadCallerRecords, requestKey },
        scope,
        task,
        true,
      );
    }
    const response = projectLocalTaskResult({
      scope,
      task,
      childThreadId,
      childControls: view.childControls,
      resultRecords: view.resultRecords,
      childRun: view.childRun,
      taskResultRun: view.taskResultRun,
      taskWorkState: view.taskWorkState ?? "working",
      heldForRestart: view.heldForRestart === true,
      terminalRun: view.terminalRun,
      reportRuns: view.reportRuns ?? [],
      waitTimedOut: false,
    });
    if (isTerminalTaskStatus(response.status)) {
      yield* acknowledgeTaskResultWith(ackDeps, scope, task, "task-status-acknowledge");
    }
    return response;
  });

  return {
    taskStatus,
    acknowledgeReadTaskResults: (input: Parameters<typeof observeTaskPage>[1]) =>
      observeTaskPage(deps, input),
  };
};

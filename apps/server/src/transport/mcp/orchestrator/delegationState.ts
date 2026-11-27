import type { NodeId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  ProviderRequestKind,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import {
  ORCHESTRATOR_MCP_RUNNING_TASK_NEXT,
  type OrchestratorMcpDelegateTaskResult,
  type OrchestratorMcpThreadTimelineItem,
} from "@exodus/contracts/protocol/mcp";
import {
  subagentResultForRun,
  subagentStopNotice,
} from "@exodus/provider-core/server/subagentProjection";
import { runRanAfter } from "@exodus/shared/orchestrationV2ThreadError";
import { formatThreadLink } from "@exodus/shared/threadLinks";
import { isWorkerDelegationId } from "../../../execution/binding/workerCausality.ts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { runOutcome } from "../../../execution/engine/policy/messages/RestartBackgroundNote.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import type { McpThreadInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
import { runExecutedModel } from "./threadTimeline.ts";

type TerminalTaskStatus = Extract<
  OrchestratorMcpDelegateTaskResult["status"],
  "completed" | "failed" | "cancelled" | "interrupted"
>;

export function taskStatusForRun(
  run: Pick<OrchestrationV2Run, "status" | "restartCancelledBackgroundWork"> | undefined,
): OrchestratorMcpDelegateTaskResult["status"] {
  switch (run === undefined ? undefined : runOutcome(run)) {
    case "queued":
      return "queued";
    case "starting":
      return "starting";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "rolled_back":
      return "cancelled";
    case "interrupted":
      return "interrupted";
    case "preparing":
    case "running":
    case undefined:
      return "running";
  }
}

export function delegatedTaskRun(
  childProjection: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">,
  task: OrchestrationV2Subagent,
): OrchestrationV2Run | undefined {
  const taskRun = childProjection.runs.find((run) => run.delegatedTaskId === task.id);
  if (taskRun !== undefined) return taskRun;
  const spawnTransfer = childProjection.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_spawn" &&
      transfer.sourceThreadId === task.threadId &&
      transfer.targetThreadId === task.childThreadId,
  );
  if (spawnTransfer === undefined) {
    return childProjection.runs[0];
  }
  return spawnTransfer.targetRunId === null
    ? undefined
    : childProjection.runs.find((run) => run.id === spawnTransfer.targetRunId);
}

function hasPendingChildRuns(
  childProjection: Pick<OrchestrationV2ThreadProjection, "runs">,
  delegatedRun: OrchestrationV2Run | undefined,
): boolean {
  return childProjection.runs.some(
    (run) =>
      !ThreadManagementService.isTerminalRunStatus(run.status) &&
      !(run.status === "queued" && run.queueHeld === true) &&
      (delegatedRun === undefined || run.ordinal > delegatedRun.ordinal),
  );
}

export function isTerminalTaskStatus(
  status: OrchestratorMcpDelegateTaskResult["status"],
): status is TerminalTaskStatus {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

export function endsTaskWait(result: OrchestratorMcpDelegateTaskResult): boolean {
  return (
    result.hasPendingQuestion ||
    result.pendingApproval !== null ||
    isTerminalTaskStatus(result.status)
  );
}

const isApprovalRequestKind = Schema.is(ProviderRequestKind);

export function pendingTaskApproval(
  child: Pick<OrchestrationV2ThreadProjection, "runs" | "nodes" | "runtimeRequests">,
  taskId: NodeId,
  originalRun: OrchestrationV2Run | undefined,
) {
  const taskRunIds = new Set(
    child.runs
      .filter(
        (run) =>
          !ThreadManagementService.isTerminalRunStatus(run.status) &&
          (run.delegatedTaskId === taskId ||
            // Legacy tasks own only their original run, not later turns in the child thread.
            (run.delegatedTaskId === undefined && run.id === originalRun?.id)),
      )
      .map((run) => run.id),
  );
  let approval: OrchestratorMcpDelegateTaskResult["pendingApproval"] = null;
  let oldestCreatedAt = Infinity;
  for (const request of child.runtimeRequests) {
    if (
      request.status !== "pending" ||
      request.responseCapability.type !== "live" ||
      !isApprovalRequestKind(request.kind)
    ) {
      continue;
    }
    const runId = child.nodes.find((node) => node.id === request.nodeId)?.runId;
    if (runId === undefined || runId === null || !taskRunIds.has(runId)) continue;
    const createdAt = DateTime.toEpochMillis(request.createdAt);
    if (createdAt < oldestCreatedAt) {
      oldestCreatedAt = createdAt;
      approval = { requestId: request.id, kind: request.kind, runId };
    }
  }
  return approval;
}

/** Every task `directAppOwnedChildTasks` can return, so callers load only those. */
export function directChildTaskIds(
  target: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  returnedRunIds: ReadonlySet<RunId | null>,
): ReadonlyArray<NodeId> {
  const ids = new Set<NodeId>();
  if (target.thread.forkedFrom?.type === "node") ids.add(target.thread.forkedFrom.nodeId);
  for (const run of target.runs) {
    if (returnedRunIds.has(run.id) && run.delegatedTaskId !== undefined) {
      ids.add(run.delegatedTaskId);
    }
  }
  return [...ids];
}

export function directAppOwnedChildTasks(
  parent: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">,
  target: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  returnedRunIds: ReadonlySet<RunId | null>,
): ReadonlyArray<OrchestrationV2Subagent> {
  if (
    target.thread.lineage.parentThreadId !== parent.thread.id ||
    target.thread.lineage.relationshipToParent !== "subagent"
  ) {
    return [];
  }
  const original = parent.subagents.find(
    (task) =>
      task.origin === "app_owned" &&
      task.threadId === parent.thread.id &&
      task.id ===
        (target.thread.forkedFrom?.type === "node" ? target.thread.forkedFrom.nodeId : undefined) &&
      task.childThreadId === target.thread.id,
  );
  const taskIds = new Set(
    target.runs
      .filter((run) => returnedRunIds.has(run.id))
      .map((run) => run.delegatedTaskId ?? original?.id),
  );
  return parent.subagents.filter(
    (task) =>
      taskIds.has(task.id) &&
      task.origin === "app_owned" &&
      task.childThreadId === target.thread.id,
  );
}

// The child's transfers include the results it sent, so the parent's transfers are never read.
export function taskResultTransfer(
  parentThreadId: ThreadId,
  child: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">,
  task: OrchestrationV2Subagent,
) {
  const originalRun = delegatedTaskRun(child, task);
  const resultRunIds = new Set(
    child.runs
      .filter(
        (run) =>
          run.delegatedTaskId === task.id ||
          (originalRun?.delegatedTaskId === undefined && run.delegatedTaskId === undefined),
      )
      .map((run) => run.id),
  );
  if (originalRun !== undefined) resultRunIds.add(originalRun.id);
  return child.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_result" &&
      transfer.sourceThreadId === task.childThreadId &&
      transfer.targetThreadId === parentThreadId &&
      ((transfer.sourcePoint.runId !== undefined && resultRunIds.has(transfer.sourcePoint.runId)) ||
        (transfer.sourcePoint.runId === undefined && originalRun?.delegatedTaskId === undefined)),
  );
}

export function pageIncludesTerminalTaskResult(input: {
  readonly parentThreadId: ThreadId;
  readonly items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>;
  readonly task: OrchestrationV2Subagent;
  readonly target: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "contextTransfers" | "messages" | "turnItems" | "providerTurns"
  >;
}): boolean {
  const transfer = taskResultTransfer(input.parentThreadId, input.target, input.task);
  if (transfer === undefined) return false;
  const run =
    transfer.sourcePoint.runId === undefined
      ? delegatedTaskRun(input.target, input.task)
      : input.target.runs.find((run) => run.id === transfer.sourcePoint.runId);
  if (run === undefined || !isTerminalTaskStatus(taskStatusForRun(run))) return false;

  const result = subagentResultForRun(input.target, run);
  if (result.messageId === null && result.turnItemId === null) return false;

  const onPage = (matches: (item: OrchestratorMcpThreadTimelineItem) => boolean) =>
    input.items.some(
      (item) =>
        item.sourceThreadId === input.target.thread.id &&
        matches(item) &&
        item.text !== null &&
        !item.textTruncated,
    );
  // The result ends with the stop reason, so the page shows it only when it has both.
  const notice = subagentStopNotice(input.target, run);
  return (
    onPage(
      (item) =>
        (result.turnItemId !== null && item.itemId === result.turnItemId) ||
        (result.messageId !== null &&
          item.type === "assistant_message" &&
          item.messageId === result.messageId),
    ) &&
    (notice === undefined || onPage((item) => item.itemId === notice.id))
  );
}

export function latestTerminalResultRun(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs">,
  delegatedRun: OrchestrationV2Run | undefined,
  awaitingContinuationRun: OrchestrationV2Run | undefined,
): OrchestrationV2Run | undefined {
  const monitorRunIds = new Set(
    projection.messages
      .filter((message) => message.notification?.source.kind === "monitor")
      .map((message) => message.runId),
  );
  // A restart-cut run, and each cut run before it in the chain, has no outcome while a
  // continuation is pending, live, or ran to a result.
  const runsById = new Map(projection.runs.map((run) => [run.id, run]));
  const supersededRunIds = new Set<RunId>();
  const supersede = (runId: RunId | undefined) => {
    let id = runId;
    while (id !== undefined && !supersededRunIds.has(id)) {
      supersededRunIds.add(id);
      id = runsById.get(id)?.restartContinuationOfRunId;
    }
  };
  supersede(awaitingContinuationRun?.id);
  for (const run of projection.runs) {
    if (
      !ThreadManagementService.isTerminalRunStatus(run.status) ||
      (run.status !== "rolled_back" && run.startedAt !== null)
    )
      supersede(run.restartContinuationOfRunId);
  }
  return projection.runs
    .filter(
      (run) =>
        ThreadManagementService.isTerminalRunStatus(run.status) &&
        !monitorRunIds.has(run.id) &&
        !supersededRunIds.has(run.id) &&
        run.status !== "rolled_back" &&
        (run.id === delegatedRun?.id || run.startedAt !== null),
    )
    .reduce<OrchestrationV2Run | undefined>(
      (latest, run) => (latest === undefined || runRanAfter(run, latest) ? run : latest),
      undefined,
    );
}

function canExposeTaskRunResult(run: OrchestrationV2Run | undefined): run is OrchestrationV2Run {
  return (
    run !== undefined && run.status !== "rolled_back" && isTerminalTaskStatus(taskStatusForRun(run))
  );
}

function pendingVisibleApproval(
  task: OrchestrationV2Subagent,
  status: OrchestratorMcpDelegateTaskResult["status"],
  childControls: Parameters<typeof pendingTaskApproval>[0],
  childRun: OrchestrationV2Run | undefined,
) {
  return isTerminalTaskStatus(status) ||
    task.completionDelivery?.state === "disposed" ||
    task.completionWake === "never" ||
    isWorkerDelegationId(task.id)
    ? null
    : pendingTaskApproval(childControls, task.id, childRun);
}

function finalizeTaskWaitResult(
  result: OrchestratorMcpDelegateTaskResult,
  task: OrchestrationV2Subagent,
): OrchestratorMcpDelegateTaskResult {
  return endsTaskWait(result) ||
    task.completionDelivery?.state === "disposed" ||
    task.completionWake === "never"
    ? result
    : { ...result, next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT };
}

export function projectLocalTaskResult(input: {
  readonly scope: McpThreadInvocationScope;
  readonly task: OrchestrationV2Subagent;
  readonly childThreadId: ThreadId;
  readonly childControls: Pick<
    OrchestrationV2ThreadProjection,
    | "thread"
    | "runs"
    | "messages"
    | "contextTransfers"
    | "providerTurns"
    | "runtimeRequests"
    | "nodes"
  >;
  readonly resultRecords: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">;
  readonly childRun: OrchestrationV2Run | undefined;
  readonly taskResultRun: OrchestrationV2Run | undefined;
  readonly taskWorkState: OrchestratorMcpDelegateTaskResult["workState"];
  readonly heldForRestart: boolean;
  readonly terminalRun: OrchestrationV2Run | undefined;
  readonly reportRuns: ReadonlyArray<OrchestrationV2Run>;
  readonly waitTimedOut: boolean;
}): OrchestratorMcpDelegateTaskResult {
  const {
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
  } = input;
  const childProjection = {
    ...childControls,
    messages: [...childControls.messages, ...resultRecords.messages],
    turnItems: resultRecords.turnItems,
  };
  const resultText = (run: OrchestrationV2Run) =>
    subagentResultForRun(
      { ...childProjection, runs: run.id === taskResultRun?.id ? reportRuns : [] },
      run,
    ).text;
  const workState =
    task.result !== null ? "result_available" : heldForRestart ? "working" : taskWorkState;
  const runStatus = taskStatusForRun(taskResultRun ?? childRun);
  const status =
    task.result !== null
      ? taskStatusForRun(
          task.status === "completed" ||
            task.status === "failed" ||
            task.status === "cancelled" ||
            task.status === "interrupted"
            ? { status: task.status }
            : childRun,
        )
      : workState === "result_available"
        ? // A cancelled task's finished turn settles it as interrupted.
          task.cancelledRunId !== undefined && runStatus === "completed"
          ? "interrupted"
          : runStatus
        : runStatus === "queued" || runStatus === "starting"
          ? runStatus
          : "running";
  const derivedResult =
    task.result !== null
      ? task.result
      : taskResultRun !== undefined && isTerminalTaskStatus(status)
        ? resultText(taskResultRun)
        : null;
  const resultTransfers = childControls.contextTransfers.filter(
    (transfer) =>
      transfer.type === "subagent_result" &&
      transfer.sourceThreadId === childThreadId &&
      transfer.targetThreadId === scope.thread.threadId,
  );
  const resultTransferForRun = (run: OrchestrationV2Run | undefined) =>
    !canExposeTaskRunResult(run)
      ? null
      : (resultTransfers.find((transfer) => transfer.sourcePoint.runId === run.id) ??
        (run.id === childRun?.id
          ? resultTransfers.find((transfer) => transfer.sourcePoint.runId === undefined)
          : undefined) ??
        null);
  const resultTransfer = taskResultTransfer(scope.thread.threadId, childProjection, task) ?? null;
  const terminalStatus = terminalRun === undefined ? null : taskStatusForRun(terminalRun);
  const latestTerminalSummary = canExposeTaskRunResult(terminalRun)
    ? terminalRun.id === childRun?.id
      ? derivedResult
      : resultText(terminalRun)
    : null;
  const resultContextTransferId = resultTransfer?.id ?? null;
  const latestTerminalResultContextTransferId = resultTransferForRun(terminalRun)?.id ?? null;
  const executionRun =
    task.result === null
      ? (taskResultRun ?? childRun)
      : (childControls.runs.find((run) => run.id === resultTransfer?.sourcePoint.runId) ??
        childRun);
  const modelSelection = executionRun?.modelSelection ??
    childControls.thread.modelSelection ?? {
      instanceId: task.providerInstanceId,
      model: task.model,
    };
  const result = {
    taskId: task.id,
    childThreadId,
    link: formatThreadLink(
      { environmentId: scope.environmentId, threadId: childThreadId },
      childControls.thread.title,
    ),
    childRunId: childRun?.id ?? null,
    childNodeId: task.id,
    status,
    workState,
    hasPendingChildRuns: hasPendingChildRuns(childProjection, childRun),
    providerInstanceId: modelSelection.instanceId,
    model: modelSelection.model,
    executedModel: runExecutedModel(childControls, executionRun),
    options: modelSelection.options ?? [],
    summary: derivedResult,
    resultContextTransferId,
    latestTerminalRunId: terminalRun?.id ?? null,
    latestTerminalStatus:
      terminalStatus !== null && isTerminalTaskStatus(terminalStatus) ? terminalStatus : null,
    latestTerminalSummary: latestTerminalSummary === derivedResult ? null : latestTerminalSummary,
    latestTerminalResultContextTransferId:
      latestTerminalResultContextTransferId === resultContextTransferId
        ? null
        : latestTerminalResultContextTransferId,
    hasPendingQuestion:
      !isTerminalTaskStatus(status) &&
      childControls.runtimeRequests.some(
        (request) =>
          request.kind === "user_input" &&
          request.status === "pending" &&
          request.responseCapability.type === "live",
      ),
    pendingApproval: pendingVisibleApproval(task, status, childControls, childRun),
    waitTimedOut,
  } satisfies OrchestratorMcpDelegateTaskResult;
  return finalizeTaskWaitResult(result, task);
}

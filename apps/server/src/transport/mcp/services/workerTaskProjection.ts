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
import { formatThreadLink } from "@exodus/shared/threadLinks";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { isWorkerDelegationId } from "../../../execution/binding/workerCausality.ts";
import {
  delegatedTaskRun,
  runOutcome,
} from "../../../execution/engine/policy/messages/RestartBackgroundNote.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import type { McpThreadInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
import type { WorkerTaskView } from "../../../work/item/workerTaskQuery.ts";
import { runExecutedModel } from "./threadTimeline.ts";

const MAX_LISTED_TASKS = 10;
const isApprovalRequestKind = Schema.is(ProviderRequestKind);

export function projectProductWorkerTask(
  scope: McpThreadInvocationScope,
  taskId: NodeId,
  view: WorkerTaskView,
): OrchestratorMcpDelegateTaskResult {
  const { attempt, run, modelSelection, summary } = view;
  const outcome =
    view.workStatus === "cancelled"
      ? "cancelled"
      : attempt.phase === "result_committed"
        ? attempt.terminalOutcome
        : null;
  const status =
    outcome === "unknown" ||
    attempt.phase === "dispatch_unknown" ||
    (outcome === null && view.hasPendingQuestion)
      ? "waiting"
      : outcome === "completed" ||
          outcome === "failed" ||
          outcome === "cancelled" ||
          outcome === "interrupted"
        ? outcome
        : run === undefined
          ? "queued"
          : run.status === "rolled_back"
            ? "cancelled"
            : run.status === "preparing"
              ? "starting"
              : run.status;
  const terminal = isTerminalTaskStatus(status);
  const result: OrchestratorMcpDelegateTaskResult = {
    taskId,
    childThreadId: attempt.childThreadId,
    link: formatThreadLink({ environmentId: scope.environmentId, threadId: attempt.childThreadId }),
    childRunId: run?.id ?? null,
    childNodeId: taskId,
    status,
    workState: summary !== null ? "result_available" : "working",
    hasPendingChildRuns: false,
    providerInstanceId: modelSelection.instanceId,
    model: modelSelection.model,
    executedModel: null,
    summary,
    resultContextTransferId: null,
    latestTerminalRunId: terminal ? (run?.id ?? null) : null,
    latestTerminalStatus: terminal ? status : null,
    latestTerminalSummary: null,
    latestTerminalResultContextTransferId: null,
    hasPendingQuestion: view.hasPendingQuestion,
    pendingApproval: null,
    waitTimedOut: false,
  };
  return terminal || status === "waiting"
    ? result
    : { ...result, next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT };
}

export type TerminalTaskStatus = Extract<
  OrchestratorMcpDelegateTaskResult["status"],
  "completed" | "failed" | "cancelled" | "interrupted"
>;

function taskStatusForRun(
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

function endsTaskWait(result: OrchestratorMcpDelegateTaskResult): boolean {
  return (
    result.hasPendingQuestion ||
    result.pendingApproval !== null ||
    isTerminalTaskStatus(result.status)
  );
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

function pendingTaskApproval(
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
      : input.target.runs.find((candidate) => candidate.id === transfer.sourcePoint.runId);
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

export function formatTaskNotFoundMessage(
  threadId: ThreadId,
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
): string {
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
}

function resolveLocalTaskStatusAndResult(input: {
  readonly task: OrchestrationV2Subagent;
  readonly childRun: OrchestrationV2Run | undefined;
  readonly taskResultRun: OrchestrationV2Run | undefined;
  readonly taskWorkState: OrchestratorMcpDelegateTaskResult["workState"];
  readonly heldForRestart: boolean;
  readonly resultText: (run: OrchestrationV2Run) => string;
}) {
  const { task, childRun, taskResultRun, taskWorkState, heldForRestart, resultText } = input;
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
        ? task.cancelledRunId !== undefined && runStatus === "completed"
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
  return { workState, status, derivedResult };
}

function buildResultTransferFields(input: {
  readonly parentThreadId: ThreadId;
  readonly childThreadId: ThreadId;
  readonly task: OrchestrationV2Subagent;
  readonly childControls: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">;
  readonly childProjection: Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "contextTransfers" | "messages" | "turnItems" | "providerTurns"
  >;
  readonly childRun: OrchestrationV2Run | undefined;
  readonly taskResultRun: OrchestrationV2Run | undefined;
  readonly terminalRun: OrchestrationV2Run | undefined;
  readonly derivedResult: string | null;
  readonly resultText: (run: OrchestrationV2Run) => string;
}) {
  const resultTransfers = input.childControls.contextTransfers.filter(
    (transfer) =>
      transfer.type === "subagent_result" &&
      transfer.sourceThreadId === input.childThreadId &&
      transfer.targetThreadId === input.parentThreadId,
  );
  const canExpose = (run: OrchestrationV2Run | undefined): run is OrchestrationV2Run =>
    run !== undefined &&
    run.status !== "rolled_back" &&
    isTerminalTaskStatus(taskStatusForRun(run));
  const resultTransferForRun = (run: OrchestrationV2Run | undefined) =>
    !canExpose(run)
      ? null
      : (resultTransfers.find((transfer) => transfer.sourcePoint.runId === run.id) ??
        (run.id === input.childRun?.id
          ? resultTransfers.find((transfer) => transfer.sourcePoint.runId === undefined)
          : undefined) ??
        null);
  const resultTransfer =
    taskResultTransfer(input.parentThreadId, input.childProjection, input.task) ?? null;
  const terminalStatus =
    input.terminalRun === undefined ? null : taskStatusForRun(input.terminalRun);
  const latestTerminalSummary = canExpose(input.terminalRun)
    ? input.terminalRun.id === input.childRun?.id
      ? input.derivedResult
      : input.resultText(input.terminalRun)
    : null;
  const resultContextTransferId = resultTransfer?.id ?? null;
  const latestTerminalResultContextTransferId = resultTransferForRun(input.terminalRun)?.id ?? null;
  const executionRun =
    input.task.result === null
      ? (input.taskResultRun ?? input.childRun)
      : (input.childControls.runs.find((run) => run.id === resultTransfer?.sourcePoint.runId) ??
        input.childRun);
  return {
    resultContextTransferId,
    terminalStatus,
    latestTerminalSummary,
    latestTerminalResultContextTransferId,
    executionRun,
  };
}

export interface ProjectLocalTaskResultInput {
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
}

export function projectLocalTaskResult(
  input: ProjectLocalTaskResultInput,
): OrchestratorMcpDelegateTaskResult {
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
  const { workState, status, derivedResult } = resolveLocalTaskStatusAndResult({
    task,
    childRun,
    taskResultRun,
    taskWorkState,
    heldForRestart,
    resultText,
  });
  const transfer = buildResultTransferFields({
    parentThreadId: scope.thread.threadId,
    childThreadId,
    task,
    childControls,
    childProjection,
    childRun,
    taskResultRun,
    terminalRun,
    derivedResult,
    resultText,
  });
  const modelSelection = transfer.executionRun?.modelSelection ??
    childControls.thread.modelSelection ?? {
      instanceId: task.providerInstanceId,
      model: task.model,
    };
  const pendingApproval =
    isTerminalTaskStatus(status) ||
    task.completionDelivery?.state === "disposed" ||
    task.completionWake === "never" ||
    isWorkerDelegationId(task.id)
      ? null
      : pendingTaskApproval(childControls, task.id, childRun);
  const result: OrchestratorMcpDelegateTaskResult = {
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
    executedModel: runExecutedModel(childControls, transfer.executionRun),
    options: modelSelection.options ?? [],
    summary: derivedResult,
    resultContextTransferId: transfer.resultContextTransferId,
    latestTerminalRunId: terminalRun?.id ?? null,
    latestTerminalStatus:
      transfer.terminalStatus !== null && isTerminalTaskStatus(transfer.terminalStatus)
        ? transfer.terminalStatus
        : null,
    latestTerminalSummary:
      transfer.latestTerminalSummary === derivedResult ? null : transfer.latestTerminalSummary,
    latestTerminalResultContextTransferId:
      transfer.latestTerminalResultContextTransferId === transfer.resultContextTransferId
        ? null
        : transfer.latestTerminalResultContextTransferId,
    hasPendingQuestion:
      !isTerminalTaskStatus(status) &&
      childControls.runtimeRequests.some(
        (request) =>
          request.kind === "user_input" &&
          request.status === "pending" &&
          request.responseCapability.type === "live",
      ),
    pendingApproval,
    waitTimedOut,
  };
  return endsTaskWait(result) ||
    task.completionDelivery?.state === "disposed" ||
    task.completionWake === "never"
    ? result
    : { ...result, next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT };
}

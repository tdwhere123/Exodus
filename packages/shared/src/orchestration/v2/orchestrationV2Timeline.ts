import type {
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  OrchestrationV2UserMessageInputIntent,
} from "@exodus/contracts/execution";
import * as Equal from "effect/Equal";

/** A task owns its lifecycle. Only patch existing local rows, never create an
 * unloaded history item or change an inherited copy in a different thread. */
export function projectDelegatedTask(
  projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "turnItems" | "visibleTurnItems">,
  task: OrchestrationV2Subagent,
) {
  let { nodes, turnItems, visibleTurnItems } = projection;
  const { status, completedAt, result, updatedAt } = task;
  const nodeIndex = nodes.findIndex(
    (n) => n.id === task.id && n.threadId === task.threadId && n.kind === "subagent",
  );
  const node = nodes[nodeIndex];
  if (node) {
    const providerThreadId =
      completedAt !== null && task.childThreadId !== null
        ? task.providerThreadId
        : node.providerThreadId;
    if (
      node.status !== status ||
      !Equal.equals(node.completedAt, completedAt) ||
      node.providerThreadId !== providerThreadId
    )
      nodes = nodes.with(nodeIndex, { ...node, status, completedAt, providerThreadId });
  }
  const index = turnItems.findIndex(
    (row) =>
      row.threadId === task.threadId && row.type === "subagent" && row.subagentId === task.id,
  );
  const item = turnItems[index];
  if (
    item?.type === "subagent" &&
    (item.status !== status ||
      !Equal.equals(item.completedAt, completedAt) ||
      item.result !== result)
  ) {
    const next = { ...item, status, completedAt, result, updatedAt };
    turnItems = turnItems.with(index, next);
    const position = visibleTurnItems.findIndex(
      (row) =>
        row.visibility === "local" &&
        row.sourceThreadId === task.threadId &&
        row.sourceItemId === item.id,
    );
    const row = visibleTurnItems[position];
    if (row) visibleTurnItems = visibleTurnItems.with(position, { ...row, item: next });
  }
  return { nodes, turnItems, visibleTurnItems };
}

type TimelineRun = Pick<OrchestrationV2Run, "id" | "status">;
type TimelineRunAttempt = Pick<OrchestrationV2RunAttempt, "runId" | "rootNodeId" | "status">;
type TimelineTurnItem = Pick<OrchestrationV2TurnItem, "type" | "runId" | "nodeId"> & {
  readonly inputIntent?: OrchestrationV2UserMessageInputIntent;
};

function isOrchestrationV2SupersededInterrupt(input: {
  readonly item: TimelineTurnItem;
  readonly attempts: ReadonlyArray<TimelineRunAttempt>;
  readonly items: ReadonlyArray<TimelineTurnItem>;
}): boolean {
  const { item } = input;
  if (item.type !== "run_interrupt_result" || item.runId === null || item.nodeId === null) {
    return false;
  }

  const isSuperseded = input.attempts.some(
    (attempt) =>
      attempt.runId === item.runId &&
      attempt.rootNodeId === item.nodeId &&
      attempt.status === "superseded",
  );
  if (!isSuperseded) {
    return false;
  }

  // Show paired stop-then-steer results; hide legacy plain-steer results without matching requests.
  const hasMatchingRequest = input.items.some(
    (candidate) => candidate.type === "run_interrupt_request" && candidate.runId === item.runId,
  );
  return !hasMatchingRequest;
}

export function isOrchestrationV2TurnItemVisible(input: {
  readonly item: TimelineTurnItem;
  readonly runs: ReadonlyArray<TimelineRun>;
  readonly attempts: ReadonlyArray<TimelineRunAttempt>;
  readonly items: ReadonlyArray<TimelineTurnItem>;
}): boolean {
  const { item } = input;
  if (
    item.runId !== null &&
    input.runs.some((run) => run.id === item.runId && run.status === "rolled_back")
  ) {
    return false;
  }

  // A steer can return to the queue before delivery. Keep its retained item out
  // of conversation history until its run starts; cancelled queued inputs stay hidden.
  if (
    item.type === "user_message" &&
    item.inputIntent === "queued_turn" &&
    item.runId !== null &&
    input.runs.some(
      (run) => run.id === item.runId && (run.status === "queued" || run.status === "cancelled"),
    )
  ) {
    return false;
  }

  return !isOrchestrationV2SupersededInterrupt({
    item,
    attempts: input.attempts,
    items: input.items,
  });
}

export function createOrchestrationV2TurnItemVisibility(input: {
  readonly runs: ReadonlyArray<TimelineRun>;
  readonly attempts: ReadonlyArray<TimelineRunAttempt>;
  readonly items: ReadonlyArray<TimelineTurnItem>;
}): (item: TimelineTurnItem) => boolean {
  const statuses = new Map<TimelineRun["id"], TimelineRun["status"]>();
  for (const run of input.runs) {
    if (run.status === "rolled_back" || run.status === "cancelled" || run.status === "queued")
      statuses.set(run.id, run.status);
    else statuses.delete(run.id);
  }
  const supersededRoots = new Map<
    TimelineRunAttempt["runId"],
    Set<TimelineRunAttempt["rootNodeId"]>
  >();
  for (const attempt of input.attempts) {
    if (attempt.status !== "superseded") continue;
    let roots = supersededRoots.get(attempt.runId);
    if (roots === undefined) supersededRoots.set(attempt.runId, (roots = new Set()));
    roots.add(attempt.rootNodeId);
  }
  if (statuses.size === 0 && supersededRoots.size === 0) return () => true;
  const interruptRuns = new Set<TimelineTurnItem["runId"]>();
  if (supersededRoots.size > 0) {
    for (const item of input.items) {
      if (item.type === "run_interrupt_request") interruptRuns.add(item.runId);
    }
  }
  return (item) => {
    const status = item.runId === null ? undefined : statuses.get(item.runId);
    if (status === "rolled_back") return false;
    if (
      (status === "queued" || status === "cancelled") &&
      item.type === "user_message" &&
      item.inputIntent === "queued_turn"
    )
      return false;
    return !(
      item.type === "run_interrupt_result" &&
      item.runId !== null &&
      item.nodeId !== null &&
      supersededRoots.get(item.runId)?.has(item.nodeId) === true &&
      !interruptRuns.has(item.runId)
    );
  };
}

import {
  applyExecutionThreadVisit,
  isQueuedProviderThreadPlaceholder,
  type ExecutionDomainEvent,
  type ExecutionProviderThread,
  type ExecutionProviderTurn,
  type ExecutionRun,
  type ExecutionSubagent,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";

import { projectDelegatedTask } from "@exodus/shared/executionTimeline";
import { applyThreadPullRequestLinkUpdate } from "../../../workspace/source-control/forge/threadPullRequests.ts";
import { withLocalVisibleTurnItems } from "../timeline/timelineVisibility.ts";

function upsertById<T extends { readonly id: string }>(items: ReadonlyArray<T>, next: T): Array<T> {
  const index = items.findIndex((item) => item.id === next.id);
  if (index === -1) {
    return [...items, next];
  }

  const updated = [...items];
  updated[index] = next;
  return updated;
}

/** Adapters resend whole rosters without runs, so a task keeps the run it first appeared under. */
export function attributePendingBackgroundTasks(
  next: ExecutionProviderThread,
  previous: Pick<ExecutionProviderThread, "pendingBackgroundTasks"> | undefined,
  runId: ExecutionDomainEvent["runId"],
): ExecutionProviderThread {
  const tasks = next.pendingBackgroundTasks ?? [];
  if (tasks.every((task) => task.runId !== undefined)) return next;
  const known = new Map(
    (previous?.pendingBackgroundTasks ?? []).map((task) => [task.taskId, task.runId]),
  );
  return {
    ...next,
    pendingBackgroundTasks: tasks.map((task) => {
      const owner = task.runId ?? (known.has(task.taskId) ? known.get(task.taskId) : runId);
      return owner === undefined ? task : { ...task, runId: owner };
    }),
  };
}

export function upsertProviderTurn(
  turns: ReadonlyArray<ExecutionProviderTurn>,
  next: ExecutionProviderTurn,
): Array<ExecutionProviderTurn> {
  const current = turns.find((turn) => turn.id === next.id);
  return upsertById(turns, {
    ...next,
    ...((next.tokenUsage ?? current?.tokenUsage) === undefined
      ? {}
      : { tokenUsage: next.tokenUsage ?? current?.tokenUsage }),
  });
}

function preserveRunRecordedFields(
  current: ExecutionRun | undefined,
  next: ExecutionRun,
): ExecutionRun {
  if (current === undefined) return next;
  return {
    ...next,
    ...(next.delegatedCompletion === undefined && current.delegatedCompletion !== undefined
      ? { delegatedCompletion: current.delegatedCompletion }
      : {}),
    ...(next.restartCancelledBackgroundWork === undefined &&
    current.restartCancelledBackgroundWork !== undefined
      ? { restartCancelledBackgroundWork: current.restartCancelledBackgroundWork }
      : {}),
    // Only a submission sets the output; a lifecycle write carries it as it was when read.
    ...(current.output !== undefined ? { output: current.output } : {}),
  };
}

function preserveCompletionDelivery(
  current: ExecutionSubagent | undefined,
  next: ExecutionSubagent,
): ExecutionSubagent {
  if (next.completionDelivery !== undefined || current?.completionDelivery === undefined) {
    return next;
  }
  return { ...next, completionDelivery: current.completionDelivery };
}

export function emptyProjection(
  event: Extract<ExecutionDomainEvent, { readonly type: "thread.created" }>,
): ExecutionThreadProjection {
  return {
    thread: event.payload,
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: event.occurredAt,
  };
}

type ThreadDomainEvent = Extract<ExecutionDomainEvent, { readonly type: `thread.${string}` }>;

function applyThreadEvent(
  projection: ExecutionThreadProjection,
  base: ExecutionThreadProjection,
  queuePauseField: Pick<ExecutionThreadProjection["thread"], "queuePause">,
  event: ThreadDomainEvent,
): ExecutionThreadProjection {
  switch (event.type) {
    case "thread.queue-pause-updated":
      return { ...base, thread: { ...base.thread, queuePause: event.payload } };
    case "thread.pull-request-link-updated":
      return {
        ...projection,
        thread: applyThreadPullRequestLinkUpdate(projection.thread, event.payload),
      };
    case "thread.created":
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
    case "thread.settled":
    case "thread.unsettled":
    case "thread.snoozed":
    case "thread.unsnoozed":
    case "thread.auto-settle-set":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.pin-reordered":
    case "thread.metadata-updated":
    case "thread.runtime-mode-updated":
    case "thread.interaction-mode-updated":
    case "thread.model-selection-updated":
    case "thread.provider-switched":
      return { ...base, thread: { ...event.payload, ...queuePauseField } };
    case "thread.active-reordered":
    case "thread.tags-updated":
    case "thread.pull-request-synced":
    case "thread.issue-synced":
      return {
        ...base,
        thread: { ...event.payload, ...queuePauseField },
        updatedAt: event.payload.updatedAt,
      };
    case "thread.visited":
    case "thread.marked-unread":
      return {
        ...projection,
        thread: { ...event.payload, ...queuePauseField },
      };
    case "thread.visit-recorded":
      return {
        ...projection,
        thread: applyExecutionThreadVisit(projection.thread, event.payload),
      };
  }
}

type RunOrProviderEvent = Extract<
  ExecutionDomainEvent,
  {
    readonly type:
      | "run.created"
      | "run.updated"
      | "run.background-work-cancelled"
      | "run.output-submitted"
      | "run-attempt.created"
      | "run-attempt.updated"
      | "node.updated"
      | "subagent.updated"
      | "provider-session.attached"
      | "provider-session.updated"
      | "provider-session.detached"
      | "provider-thread.updated"
      | "provider-turn.updated";
  }
>;

function applyRunOrProviderEvent(
  base: ExecutionThreadProjection,
  event: RunOrProviderEvent,
): ExecutionThreadProjection {
  switch (event.type) {
    case "run.created":
    case "run.updated":
      return withLocalVisibleTurnItems({
        ...base,
        runs: upsertById(
          base.runs,
          preserveRunRecordedFields(
            base.runs.find((run) => run.id === event.payload.id),
            event.payload,
          ),
        ),
      });
    case "run.background-work-cancelled":
      return {
        ...base,
        runs: base.runs.map((run) =>
          run.id === event.payload.runId
            ? {
                ...run,
                restartCancelledBackgroundWork: event.payload.restartCancelledBackgroundWork,
              }
            : run,
        ),
      };
    case "run.output-submitted":
      return {
        ...base,
        runs: base.runs.map((run) =>
          run.id === event.payload.runId ? { ...run, output: event.payload.output } : run,
        ),
      };
    case "run-attempt.created":
    case "run-attempt.updated":
      return withLocalVisibleTurnItems({
        ...base,
        attempts: upsertById(base.attempts, event.payload),
      });
    case "node.updated":
      return { ...base, nodes: upsertById(base.nodes, event.payload) };
    case "subagent.updated":
      return {
        ...base,
        ...projectDelegatedTask(base, event.payload),
        subagents: upsertById(
          base.subagents,
          preserveCompletionDelivery(
            base.subagents.find((task) => task.id === event.payload.id),
            event.payload,
          ),
        ),
      };
    case "provider-session.attached":
    case "provider-session.updated":
      return { ...base, providerSessions: upsertById(base.providerSessions, event.payload) };
    case "provider-session.detached":
      return {
        ...base,
        providerSessions: base.providerSessions.filter(
          (session) => session.id !== event.payload.providerSessionId,
        ),
      };
    case "provider-thread.updated":
      return {
        ...base,
        thread:
          event.payload.appThreadId === base.thread.id &&
          !isQueuedProviderThreadPlaceholder(event.payload)
            ? { ...base.thread, activeProviderThreadId: event.payload.id }
            : base.thread,
        providerThreads: upsertById(
          base.providerThreads,
          attributePendingBackgroundTasks(
            event.payload,
            base.providerThreads.find((thread) => thread.id === event.payload.id),
            event.runId,
          ),
        ),
      };
    case "provider-turn.updated":
      return { ...base, providerTurns: upsertProviderTurn(base.providerTurns, event.payload) };
  }
}

export function applyToProjection(
  projection: ExecutionThreadProjection,
  event: ExecutionDomainEvent,
): ExecutionThreadProjection {
  const { queuePause } = projection.thread;
  const queuePauseField = queuePause === undefined ? {} : { queuePause };
  const base = {
    ...projection,
    thread: {
      ...projection.thread,
      updatedAt: event.occurredAt,
    },
    updatedAt: event.occurredAt,
  };

  switch (event.type) {
    case "thread.queue-pause-updated":
    case "thread.pull-request-link-updated":
    case "thread.created":
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
    case "thread.settled":
    case "thread.unsettled":
    case "thread.snoozed":
    case "thread.unsnoozed":
    case "thread.auto-settle-set":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.pin-reordered":
    case "thread.metadata-updated":
    case "thread.runtime-mode-updated":
    case "thread.interaction-mode-updated":
    case "thread.model-selection-updated":
    case "thread.provider-switched":
    case "thread.active-reordered":
    case "thread.tags-updated":
    case "thread.pull-request-synced":
    case "thread.issue-synced":
    case "thread.visited":
    case "thread.marked-unread":
    case "thread.visit-recorded":
      return applyThreadEvent(projection, base, queuePauseField, event);
    case "run.created":
    case "run.updated":
    case "run.background-work-cancelled":
    case "run.output-submitted":
    case "run-attempt.created":
    case "run-attempt.updated":
    case "node.updated":
    case "subagent.updated":
    case "provider-session.attached":
    case "provider-session.updated":
    case "provider-session.detached":
    case "provider-thread.updated":
    case "provider-turn.updated":
      return applyRunOrProviderEvent(base, event);
    case "runtime-request.updated":
      return { ...base, runtimeRequests: upsertById(base.runtimeRequests, event.payload) };
    case "message.updated":
      return { ...base, messages: upsertById(base.messages, event.payload) };
    case "turn-item.updated":
      return withLocalVisibleTurnItems({
        ...base,
        turnItems: upsertById(base.turnItems, event.payload),
      });
    case "checkpoint-scope.created":
      return { ...base, checkpointScopes: upsertById(base.checkpointScopes, event.payload) };
    case "checkpoint.captured":
      return { ...base, checkpoints: upsertById(base.checkpoints, event.payload) };
    case "checkpoint.rollback-requested":
      return base;
    case "context-handoff.updated":
      return { ...base, contextHandoffs: upsertById(base.contextHandoffs, event.payload) };
    case "context-transfer.created":
    case "context-transfer.updated":
      return { ...base, contextTransfers: upsertById(base.contextTransfers, event.payload) };
  }
}

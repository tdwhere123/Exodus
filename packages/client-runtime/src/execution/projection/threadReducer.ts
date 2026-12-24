import { applyThreadPullRequestLinkUpdate } from "../../workspace/source-control/pull-request/links/threadPullRequests.ts";
import {
  applyExecutionThreadVisit,
  isQueuedProviderThreadPlaceholder,
  type ExecutionDomainEvent,
  type ExecutionRun,
  type ExecutionThreadProjection,
  type ExecutionTurnItem,
} from "@exodus/contracts/execution";
import {
  restoreSubagentBodies,
  restoreTurnItemBodies,
  truncateDetail,
  type DedupedBodySource,
} from "@exodus/shared/executionDedupedBodies";
import {
  createExecutionTurnItemVisibility,
  isExecutionTurnItemVisible,
  projectDelegatedTask,
} from "@exodus/shared/executionTimeline";

export type ApplyExecutionProjectionEventOptions = {
  readonly partialTimeline?: boolean;
  readonly latestLocalTurnOrdinal?: number | null;
};

// Only this exact pair differs at one index. Both keys are weak so hints
// neither retain streaming history nor apply to replacement snapshots.
const arrayReplacements = new WeakMap<
  ReadonlyArray<unknown>,
  WeakMap<ReadonlyArray<unknown>, number>
>();

export function getProjectionArrayReplacementIndex(
  previous: ReadonlyArray<unknown>,
  next: ReadonlyArray<unknown>,
): number | undefined {
  return arrayReplacements.get(previous)?.get(next);
}

function replaceProjectionArrayItem<T>(
  items: ReadonlyArray<T>,
  index: number,
  item: T,
): ReadonlyArray<T> {
  const next = items.slice();
  next[index] = item;
  let replacements = arrayReplacements.get(items);
  if (replacements === undefined) {
    replacements = new WeakMap();
    arrayReplacements.set(items, replacements);
  }
  replacements.set(next, index);
  return next;
}

function upsertEntity<T extends { readonly id: unknown }>(
  items: ReadonlyArray<T>,
  item: T,
): ReadonlyArray<T> {
  const index = items.findIndex((candidate) => candidate.id === item.id);
  if (index === -1) return [...items, item];
  const next = [...items];
  next[index] = item;
  return next;
}

// A deduped item repeats a record the stream just sent, so search newest first.
function latestBodies(projection: ExecutionThreadProjection): DedupedBodySource {
  return {
    messageText: (id) => projection.messages.findLast((message) => message.id === id)?.text,
    checkpointFiles: (id) =>
      projection.checkpoints.findLast((checkpoint) => checkpoint.id === id)?.files,
    subagent: (id) => projection.subagents.findLast((subagent) => subagent.id === id),
  };
}

// Inherited history can contain the same item id as a local stream update.
function visibleItemIndex(
  rows: ExecutionThreadProjection["visibleTurnItems"],
  item: ExecutionTurnItem,
): number {
  return rows.findLastIndex(
    (row) => row.sourceThreadId === item.threadId && row.sourceItemId === item.id,
  );
}

function removeVisibleItem(
  rows: ExecutionThreadProjection["visibleTurnItems"],
  item: ExecutionTurnItem,
): ExecutionThreadProjection["visibleTurnItems"] {
  const index = visibleItemIndex(rows, item);
  if (index === -1) return rows;
  return renumberVisibleItems([...rows.slice(0, index), ...rows.slice(index + 1)]);
}

export function renumberVisibleItems(
  rows: ExecutionThreadProjection["visibleTurnItems"],
): ExecutionThreadProjection["visibleTurnItems"] {
  return rows.map((row, position) => (row.position === position ? row : { ...row, position }));
}

function shouldShowLocalTurnItem(
  projection: ExecutionThreadProjection,
  item: ExecutionTurnItem,
): boolean {
  return isExecutionTurnItemVisible({
    item,
    runs: projection.runs,
    attempts: projection.attempts,
    items: projection.turnItems,
  });
}

function activeVisibleTurnItems(
  projection: ExecutionThreadProjection,
): ExecutionThreadProjection["visibleTurnItems"] {
  const rows = projection.visibleTurnItems;
  const isVisible = createExecutionTurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items: projection.turnItems,
  });
  let next: Array<(typeof rows)[number]> | null = null;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const keep = row.visibility !== "local" || isVisible(row.item);
    if (!keep) {
      next ??= rows.slice(0, index);
      continue;
    }
    next?.push(row);
  }
  return next === null ? rows : renumberVisibleItems(next);
}

function oldestLocalTurnOrdinal(
  rows: ExecutionThreadProjection["visibleTurnItems"],
): number | null {
  let oldest: number | null = null;
  for (const row of rows) {
    if (row.visibility !== "local") continue;
    if (oldest === null || row.item.ordinal < oldest) {
      oldest = row.item.ordinal;
    }
  }
  return oldest;
}

const UNFINISHED_RUN_STATUSES: ReadonlySet<ExecutionRun["status"]> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

function shouldDropMissingPartialTurnItem(
  projection: ExecutionThreadProjection,
  item: ExecutionTurnItem,
  latestLocalTurnOrdinal: number | null | undefined,
): boolean {
  if (visibleItemIndex(projection.visibleTurnItems, item) !== -1) {
    return false;
  }
  if (item.runId === null) {
    return isBelowPartialWindow(projection, item, latestLocalTurnOrdinal);
  }
  // A queued run keeps the ordinal it got when queued, so a steer sent later
  // can raise the watermark past it. Items of a run that has not finished are
  // new, not unloaded history: the first lands while the run is still queued,
  // and a bounded window can start after the ones before it.
  if (
    projection.runs.some((run) => run.id === item.runId && UNFINISHED_RUN_STATUSES.has(run.status))
  ) {
    return false;
  }
  if (
    projection.visibleTurnItems.some(
      (row) =>
        row.visibility === "local" &&
        row.item.runId === item.runId &&
        row.item.ordinal <= item.ordinal,
    )
  ) {
    return false;
  }
  return isBelowPartialWindow(projection, item, latestLocalTurnOrdinal);
}

function isBelowPartialWindow(
  projection: ExecutionThreadProjection,
  item: ExecutionTurnItem,
  latestLocalTurnOrdinal: number | null | undefined,
): boolean {
  if (
    latestLocalTurnOrdinal !== null &&
    latestLocalTurnOrdinal !== undefined &&
    item.ordinal <= latestLocalTurnOrdinal
  ) {
    return true;
  }
  const oldest = oldestLocalTurnOrdinal(projection.visibleTurnItems);
  return oldest !== null && item.ordinal < oldest;
}

function upsertVisibleTurnItem(
  projection: ExecutionThreadProjection,
  item: ExecutionTurnItem,
  partialTimeline: boolean,
  latestLocalTurnOrdinal: number | null | undefined,
): ExecutionThreadProjection["visibleTurnItems"] {
  const rows = projection.visibleTurnItems;
  const index = visibleItemIndex(rows, item);
  const next = {
    position: 0,
    visibility: "local" as const,
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  };
  const previous = index === -1 ? undefined : rows[index]!;
  if (previous?.visibility === next.visibility) {
    if (previous.item === item) return rows;
    if (previous.item.ordinal === item.ordinal) {
      return replaceProjectionArrayItem(rows, index, { ...next, position: previous.position });
    }
  }
  if (
    index === -1 &&
    partialTimeline &&
    shouldDropMissingPartialTurnItem(projection, item, latestLocalTurnOrdinal)
  ) {
    return rows;
  }
  // The item goes before the first later local row, as if its old row were
  // removed first. Inserts, reorders, and inherited-to-local changes need
  // this ordering pass; replacements above preserve every other row.
  let insertion = rows.length;
  for (let candidate = 0; candidate < rows.length; candidate += 1) {
    const row = rows[candidate]!;
    if (
      candidate !== index &&
      row.visibility === "local" &&
      (row.item.ordinal > item.ordinal ||
        (row.item.ordinal === item.ordinal &&
          String(row.item.id).localeCompare(String(item.id)) > 0))
    ) {
      insertion = candidate;
      break;
    }
  }
  const updated: Array<(typeof rows)[number]> = [];
  for (let source = 0; source < rows.length; source += 1) {
    if (source === insertion) updated.push(next);
    if (source !== index) updated.push(rows[source]!);
  }
  if (insertion === rows.length) updated.push(next);
  for (let position = 0; position < updated.length; position += 1) {
    const row = updated[position]!;
    if (row.position !== position) updated[position] = { ...row, position };
  }
  return updated;
}

// A user item retained for a queued run stays hidden until the run leaves the
// queue, and its update can arrive before or after that run update. Items in
// `turnItems` were loaded or streamed, so they skip the partial-window check;
// items never received stay absent.
function restoreQueuedUserItems(
  projection: ExecutionThreadProjection,
  runId: ExecutionRun["id"],
): ExecutionThreadProjection["visibleTurnItems"] {
  let visibleTurnItems = projection.visibleTurnItems;
  for (const item of projection.turnItems) {
    if (item.runId !== runId || item.type !== "user_message" || item.inputIntent !== "queued_turn")
      continue;
    if (!shouldShowLocalTurnItem(projection, item)) continue;
    visibleTurnItems = upsertVisibleTurnItem(
      { ...projection, visibleTurnItems },
      item,
      false,
      null,
    );
  }
  return visibleTurnItems;
}

export function applyExecutionProjectionEvent(
  projection: ExecutionThreadProjection | null,
  event: ExecutionDomainEvent,
  options?: ApplyExecutionProjectionEventOptions,
): ExecutionThreadProjection | null {
  if (projection === null || event.threadId !== projection.thread.id) return projection;

  return dispatchThreadEvent(projection, event, options);
}

type ThreadEventContext = {
  readonly projection: ExecutionThreadProjection;
  readonly base: ExecutionThreadProjection;
  readonly queuePauseField:
    | { readonly queuePause: NonNullable<ExecutionThreadProjection["thread"]["queuePause"]> }
    | Record<never, never>;
  readonly partialTimeline: boolean;
  readonly latestLocalTurnOrdinal: number | null | undefined;
};

type ThreadEventHandler<T extends ExecutionDomainEvent["type"]> = (
  ctx: ThreadEventContext,
  event: Extract<ExecutionDomainEvent, { type: T }>,
) => ExecutionThreadProjection;

type ThreadEventHandlerTable = {
  readonly [K in ExecutionDomainEvent["type"]]: ThreadEventHandler<K>;
};

const replaceThreadPayload = (
  ctx: ThreadEventContext,
  event: { readonly payload: ExecutionThreadProjection["thread"] },
): ExecutionThreadProjection => ({
  ...ctx.base,
  thread: { ...event.payload, ...ctx.queuePauseField },
});

// Visited tracking and tags are not activity: skip the updatedAt bump.
const replaceQuietThreadPayload = (
  ctx: ThreadEventContext,
  event: { readonly payload: ExecutionThreadProjection["thread"] },
): ExecutionThreadProjection => ({
  ...ctx.projection,
  thread: { ...event.payload, ...ctx.queuePauseField },
});

const applyRunUpsert = (
  ctx: ThreadEventContext,
  event: Extract<ExecutionDomainEvent, { type: "run.created" | "run.updated" }>,
): ExecutionThreadProjection => {
  // Lifecycle updates carry the run as it was when the turn started. What the run returned
  // is written by its own event, and an update without it must not take it away.
  const known = ctx.base.runs.find((run) => run.id === event.payload.id);
  const run =
    event.payload.output === undefined && known?.output !== undefined
      ? { ...event.payload, output: known.output }
      : event.payload;
  const next = { ...ctx.base, runs: upsertEntity(ctx.base.runs, run) };
  const visible = { ...next, visibleTurnItems: activeVisibleTurnItems(next) };
  const wasQueued = known?.status === "queued";
  return wasQueued && event.payload.status !== "queued"
    ? { ...visible, visibleTurnItems: restoreQueuedUserItems(visible, event.payload.id) }
    : visible;
};

const applyRunAttemptUpsert = (
  ctx: ThreadEventContext,
  event: Extract<ExecutionDomainEvent, { type: "run-attempt.created" | "run-attempt.updated" }>,
): ExecutionThreadProjection => {
  const next = { ...ctx.base, attempts: upsertEntity(ctx.base.attempts, event.payload) };
  return { ...next, visibleTurnItems: activeVisibleTurnItems(next) };
};

const applyProviderSessionUpsert = (
  ctx: ThreadEventContext,
  event: Extract<
    ExecutionDomainEvent,
    { type: "provider-session.attached" | "provider-session.updated" }
  >,
): ExecutionThreadProjection => ({
  ...ctx.base,
  providerSessions: upsertEntity(ctx.base.providerSessions, event.payload),
});

const applyContextTransferUpsert = (
  ctx: ThreadEventContext,
  event: Extract<
    ExecutionDomainEvent,
    { type: "context-transfer.created" | "context-transfer.updated" }
  >,
): ExecutionThreadProjection => ({
  ...ctx.base,
  contextTransfers: upsertEntity(ctx.base.contextTransfers, event.payload),
});

const threadEventHandlers = {
  "thread.queue-pause-updated": (ctx, event) => ({
    ...ctx.base,
    thread: { ...ctx.projection.thread, queuePause: event.payload, updatedAt: event.occurredAt },
  }),
  "thread.pull-request-link-updated": (ctx, event) => ({
    ...ctx.base,
    thread: applyThreadPullRequestLinkUpdate(ctx.projection.thread, event.payload),
  }),
  "thread.created": replaceThreadPayload,
  "thread.archived": replaceThreadPayload,
  "thread.unarchived": replaceThreadPayload,
  "thread.deleted": replaceThreadPayload,
  "thread.settled": replaceThreadPayload,
  "thread.unsettled": replaceThreadPayload,
  "thread.snoozed": replaceThreadPayload,
  "thread.unsnoozed": replaceThreadPayload,
  "thread.auto-settle-set": replaceThreadPayload,
  "thread.pinned": replaceThreadPayload,
  "thread.unpinned": replaceThreadPayload,
  "thread.pin-reordered": replaceThreadPayload,
  "thread.active-reordered": replaceThreadPayload,
  "thread.metadata-updated": replaceThreadPayload,
  "thread.pull-request-synced": replaceThreadPayload,
  "thread.issue-synced": replaceThreadPayload,
  "thread.runtime-mode-updated": replaceThreadPayload,
  "thread.interaction-mode-updated": replaceThreadPayload,
  "thread.model-selection-updated": replaceThreadPayload,
  "thread.provider-switched": replaceThreadPayload,
  "thread.visited": replaceQuietThreadPayload,
  "thread.tags-updated": replaceQuietThreadPayload,
  "thread.marked-unread": replaceQuietThreadPayload,
  "thread.visit-recorded": (ctx, event) => ({
    ...ctx.projection,
    thread: applyExecutionThreadVisit(ctx.projection.thread, event.payload),
  }),
  "run.created": applyRunUpsert,
  "run.updated": applyRunUpsert,
  "run.background-work-cancelled": (ctx, event) => ({
    ...ctx.base,
    runs: ctx.base.runs.map((run) =>
      run.id === event.payload.runId
        ? {
            ...run,
            restartCancelledBackgroundWork: event.payload.restartCancelledBackgroundWork,
          }
        : run,
    ),
  }),
  "run.output-submitted": (ctx, event) => ({
    ...ctx.base,
    runs: ctx.base.runs.map((run) =>
      run.id === event.payload.runId ? { ...run, output: event.payload.output } : run,
    ),
  }),
  "run-attempt.created": applyRunAttemptUpsert,
  "run-attempt.updated": applyRunAttemptUpsert,
  "node.updated": (ctx, event) => ({
    ...ctx.base,
    nodes: upsertEntity(ctx.base.nodes, event.payload),
  }),
  "subagent.updated": (ctx, event) => {
    const task = restoreSubagentBodies(
      event.payload,
      ctx.base.subagents.find((subagent) => subagent.id === event.payload.id),
    );
    return {
      ...ctx.base,
      ...projectDelegatedTask(ctx.base, {
        ...task,
        result: task.result === null ? null : (truncateDetail(task.result) ?? null),
      }),
      subagents: upsertEntity(ctx.base.subagents, task),
    };
  },
  "provider-session.attached": applyProviderSessionUpsert,
  "provider-session.updated": applyProviderSessionUpsert,
  "provider-session.detached": (ctx, event) => ({
    ...ctx.base,
    providerSessions: ctx.base.providerSessions.filter(
      (session) => session.id !== event.payload.providerSessionId,
    ),
  }),
  "provider-thread.updated": (ctx, event) => ({
    ...ctx.base,
    thread:
      event.payload.appThreadId === ctx.base.thread.id &&
      !isQueuedProviderThreadPlaceholder(event.payload)
        ? { ...ctx.base.thread, activeProviderThreadId: event.payload.id }
        : ctx.base.thread,
    providerThreads: upsertEntity(ctx.base.providerThreads, event.payload),
  }),
  "provider-turn.updated": (ctx, event) => ({
    ...ctx.base,
    providerTurns: upsertEntity(ctx.base.providerTurns, {
      ...event.payload,
      ...((event.payload.tokenUsage ??
        ctx.base.providerTurns.find((turn) => turn.id === event.payload.id)?.tokenUsage) ===
      undefined
        ? {}
        : {
            tokenUsage:
              event.payload.tokenUsage ??
              ctx.base.providerTurns.find((turn) => turn.id === event.payload.id)?.tokenUsage,
          }),
    }),
  }),
  "runtime-request.updated": (ctx, event) => ({
    ...ctx.base,
    runtimeRequests: upsertEntity(ctx.base.runtimeRequests, event.payload),
  }),
  "message.updated": (ctx, event) => ({
    ...ctx.base,
    messages: upsertEntity(ctx.base.messages, event.payload),
  }),
  "turn-item.updated": (ctx, event) => {
    let payload = restoreTurnItemBodies(event.payload, latestBodies(ctx.projection));
    // Streamed updates land on the newest items, so search from the end.
    let itemIndex = ctx.projection.turnItems.length - 1;
    while (itemIndex >= 0 && ctx.projection.turnItems[itemIndex]!.id !== payload.id) {
      itemIndex -= 1;
    }
    const deferredWork =
      itemIndex === -1 ? undefined : ctx.projection.turnItems[itemIndex]?.deferredWork;
    if (deferredWork !== undefined) payload = { ...payload, deferredWork };
    if (
      ctx.partialTimeline &&
      itemIndex === -1 &&
      shouldDropMissingPartialTurnItem(ctx.projection, payload, ctx.latestLocalTurnOrdinal)
    ) {
      return ctx.projection;
    }
    const turnItems =
      itemIndex === -1
        ? [...ctx.projection.turnItems, payload]
        : replaceProjectionArrayItem(ctx.projection.turnItems, itemIndex, payload);
    const next = { ...ctx.base, turnItems };
    // Only interrupt requests can change another item's visibility. Streaming
    // text/tool updates must not recheck every row against every run.
    const previous = itemIndex === -1 ? undefined : ctx.projection.turnItems[itemIndex];
    const visible =
      payload.type === "run_interrupt_request" || previous?.type === "run_interrupt_request"
        ? { ...next, visibleTurnItems: activeVisibleTurnItems(next) }
        : next;
    return {
      ...next,
      visibleTurnItems: shouldShowLocalTurnItem(next, payload)
        ? upsertVisibleTurnItem(
            visible,
            payload,
            ctx.partialTimeline && itemIndex !== -1,
            ctx.latestLocalTurnOrdinal,
          )
        : removeVisibleItem(visible.visibleTurnItems, payload),
    };
  },
  "checkpoint-scope.created": (ctx, event) => ({
    ...ctx.base,
    checkpointScopes: upsertEntity(ctx.base.checkpointScopes, event.payload),
  }),
  "checkpoint.captured": (ctx, event) => ({
    ...ctx.base,
    checkpoints: upsertEntity(ctx.base.checkpoints, event.payload),
  }),
  "checkpoint.rollback-requested": (ctx) => ctx.base,
  "context-handoff.updated": (ctx, event) => ({
    ...ctx.base,
    contextHandoffs: upsertEntity(ctx.base.contextHandoffs, event.payload),
  }),
  "context-transfer.created": applyContextTransferUpsert,
  "context-transfer.updated": applyContextTransferUpsert,
} satisfies ThreadEventHandlerTable;

function dispatchThreadEvent(
  projection: ExecutionThreadProjection,
  event: ExecutionDomainEvent,
  options?: ApplyExecutionProjectionEventOptions,
): ExecutionThreadProjection {
  if (!Object.hasOwn(threadEventHandlers, event.type)) {
    throw new Error(`Unhandled execution domain event type: ${String(event.type)}`);
  }
  const { queuePause } = projection.thread;
  const ctx: ThreadEventContext = {
    projection,
    base: { ...projection, updatedAt: event.occurredAt },
    queuePauseField: queuePause === undefined ? {} : { queuePause },
    partialTimeline: options?.partialTimeline === true,
    latestLocalTurnOrdinal: options?.latestLocalTurnOrdinal,
  };
  const handler = threadEventHandlers[event.type] as ThreadEventHandler<typeof event.type>;
  return handler(ctx, event);
}

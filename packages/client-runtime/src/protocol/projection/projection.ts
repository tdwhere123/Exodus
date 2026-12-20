import type {
  ProjectId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  ExecutionBindingProjection,
  RoomId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import type { WorkDeliveryProjection, WorkItemProjection } from "@exodus/contracts/work";

import { emptyDomainProjectionState, type DomainProjectionState } from "./projectionReducer.ts";
import { selectRoomQueuePointer } from "./projectionBindings.ts";
import { isUserViewed } from "../../work/item/selectors.ts";

export { selectRoomQueuePointer };

/** Resolve the queue's authority before reading either shared or private runs. */
export function selectThreadQueueBinding(state: DomainProjectionState, threadId: ThreadId) {
  if (
    state.replaying ||
    state.cursor === null ||
    state.resync !== null ||
    state.pendingSnapshot !== null
  )
    return null;
  for (const { bindingId, scope } of Object.values(state.currentBindings)) {
    const binding = state.bindings[bindingId];
    if (binding?.threadId !== threadId || binding.status !== "valid") continue;
    if (scope.kind === "conversation") {
      if (
        (binding.kind === "bot_main" || binding.kind === "bot_fork") &&
        binding.conversationId === scope.conversationId
      ) {
        return binding;
      }
      continue;
    }
    if (
      binding.kind === "room_member" &&
      binding.botId === scope.botId &&
      binding.projectId === scope.scopeProjectId &&
      binding.conversationId === state.rooms[scope.roomId]?.conversationId &&
      selectRoomQueuePointer(state, scope.roomId, scope.botId)?.bindingId === bindingId
    ) {
      return binding;
    }
  }
  // Worker queues are private and never appear in the shared run projection.
  return (
    Object.values(state.bindings).find(
      (binding) =>
        binding.threadId === threadId &&
        binding.status === "valid" &&
        binding.kind === "ephemeral_worker",
    ) ?? null
  );
}

export function selectThreadQueueRuns(state: DomainProjectionState, threadId: ThreadId) {
  const binding = selectThreadQueueBinding(state, threadId);
  if (binding === null || binding.kind === "ephemeral_worker") return null;
  return Object.values(state.executionRuns)
    .map((item) => item.run)
    .filter((run) => run.threadId === threadId)
    .sort((left, right) => left.ordinal - right.ordinal);
}

export interface ThreadBindingContext {
  readonly threadId: ThreadId;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly bindingKind: ExecutionBindingProjection["kind"];
  readonly status: ExecutionBindingProjection["status"];
  readonly conversationId: ConversationId | null;
  readonly roomId: RoomId | null;
  readonly projectId: ProjectId | null;
  readonly workItemId: WorkItemId | null;
  readonly attemptId: WorkAttemptId | null;
}

export interface UnviewedWorkDelivery {
  readonly workItem: WorkItemProjection;
  readonly delivery: WorkDeliveryProjection;
}

export function selectBotReadinessMap(
  state: DomainProjectionState,
): Readonly<Record<string, BotModelReadiness>> {
  return state.botReadiness;
}

export function selectBotReadiness(
  state: DomainProjectionState,
  botId: BotId,
): BotModelReadiness | undefined {
  return state.botReadiness[botId];
}

export function selectWorkItemsForBot(
  state: DomainProjectionState,
  botId: BotId,
): ReadonlyArray<WorkItemProjection> {
  return Object.values(state.workItems)
    .filter((item) => item.responsibleBotId === botId)
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.workItemId.localeCompare(right.workItemId),
    );
}

export function selectUnviewedWorkDeliveriesForBot(
  state: DomainProjectionState,
  botId: BotId,
): ReadonlyArray<UnviewedWorkDelivery> {
  const result: UnviewedWorkDelivery[] = [];
  for (const delivery of Object.values(state.workDeliveries)) {
    const workItem = state.workItems[delivery.workItemId];
    if (workItem === undefined || workItem.responsibleBotId !== botId) continue;
    const notifiesBot =
      delivery.kind === "result_published" ||
      (delivery.kind === "waiting_notice" &&
        workItem.status === "waiting" &&
        workItem.waitingReason === "unknown_outcome");
    if (!notifiesBot || isUserViewed(delivery)) continue;
    result.push({ workItem, delivery });
  }
  result.sort(
    (left, right) =>
      right.delivery.publishedAt.localeCompare(left.delivery.publishedAt) ||
      left.delivery.deliveryId.localeCompare(right.delivery.deliveryId),
  );
  return result;
}

function bindingPriority(candidate: ThreadBindingContext): number {
  return candidate.status === "valid" ? 1 : 0;
}

export function selectThreadBindingIndex(
  state: DomainProjectionState,
): ReadonlyMap<ThreadId, ThreadBindingContext> {
  const attemptByBindingId = new Map<
    BindingId,
    { readonly attemptId: WorkAttemptId; readonly workItemId: WorkItemId }
  >();
  for (const attempt of Object.values(state.workAttempts)) {
    const existing = attemptByBindingId.get(attempt.bindingId);
    if (existing === undefined) {
      attemptByBindingId.set(attempt.bindingId, {
        attemptId: attempt.attemptId,
        workItemId: attempt.workItemId,
      });
    }
  }

  const index = new Map<
    ThreadId,
    { readonly priority: number; readonly context: ThreadBindingContext }
  >();

  const upsert = (priority: number, context: ThreadBindingContext) => {
    const existing = index.get(context.threadId);
    if (existing === undefined || priority >= existing.priority) {
      index.set(context.threadId, { priority, context });
    }
  };

  for (const binding of Object.values(state.bindings)) {
    const conversation =
      binding.conversationId === null ? undefined : state.conversations[binding.conversationId];
    const roomId = conversation?.kind === "room" ? conversation.roomId : null;
    const attemptInfo = attemptByBindingId.get(binding.bindingId);
    const context: ThreadBindingContext = {
      threadId: binding.threadId,
      botId: binding.botId,
      bindingId: binding.bindingId,
      bindingKind: binding.kind,
      status: binding.status,
      conversationId: binding.conversationId,
      roomId,
      projectId: binding.projectId,
      workItemId: attemptInfo?.workItemId ?? null,
      attemptId: attemptInfo?.attemptId ?? null,
    };
    upsert(bindingPriority(context) * 1000 + binding.version, context);
  }

  for (const attempt of Object.values(state.workAttempts)) {
    if (index.has(attempt.childThreadId)) continue;
    const workItem = state.workItems[attempt.workItemId];
    if (workItem === undefined) continue;
    upsert(attempt.version, {
      threadId: attempt.childThreadId,
      botId: workItem.responsibleBotId,
      bindingId: attempt.bindingId,
      bindingKind: "ephemeral_worker",
      status: "valid",
      conversationId: null,
      roomId: null,
      projectId: workItem.projectId,
      workItemId: attempt.workItemId,
      attemptId: attempt.attemptId,
    });
  }

  return new Map([...index.entries()].map(([threadId, entry]) => [threadId, entry.context]));
}
// Presentation subscribers do not consume the transport cursor or tombstone versions.
// A resync must still invalidate even a view that only observes a single table.
const presentationFields = (
  Object.keys(emptyDomainProjectionState) as (keyof DomainProjectionState)[]
).filter((key) => key !== "cursor" && key !== "watermarks");

export function sameDomainRecords(
  previous: DomainProjectionState,
  next: DomainProjectionState,
  fields: readonly (keyof DomainProjectionState)[] = presentationFields,
) {
  return (
    previous === next ||
    (previous.replaying === next.replaying &&
      previous.resync === next.resync &&
      previous.pendingSnapshot === next.pendingSnapshot &&
      fields.every((key) => previous[key] === next[key]))
  );
}

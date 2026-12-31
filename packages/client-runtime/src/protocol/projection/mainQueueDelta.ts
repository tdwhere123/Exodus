import {
  isActiveExecutionQueueStatus,
  type DomainProjectionStreamItem,
  type DomainProjectionSnapshot,
} from "@exodus/contracts/protocol/projection";
import type { Conversation, ExecutionBindingProjection } from "@exodus/contracts/protocol/identity";
import {
  canReadRegisteredProject,
  currentBindingKey,
  type RoomBindingState,
} from "./projectionBindings.ts";

interface MainQueueState extends RoomBindingState {
  readonly conversations: Readonly<Record<string, Conversation>>;
  readonly executionRuns: Readonly<
    Record<string, NonNullable<DomainProjectionSnapshot["executionRuns"]>[number]>
  >;
  readonly watermarks: Readonly<Record<string, number>>;
}

export type MainQueueDelta = Extract<DomainProjectionStreamItem, { kind: "main_queue_delta" }>;

function sameBinding(left: ExecutionBindingProjection, right: ExecutionBindingProjection) {
  return (
    left.bindingId === right.bindingId &&
    left.conversationId === right.conversationId &&
    left.botId === right.botId &&
    left.kind === right.kind &&
    left.generation === right.generation &&
    left.projectId === right.projectId &&
    (left.matterId ?? null) === (right.matterId ?? null) &&
    (left.workLocationCwd ?? null) === (right.workLocationCwd ?? null) &&
    left.threadId === right.threadId &&
    left.status === right.status &&
    left.invalidationReason === right.invalidationReason &&
    left.version === right.version &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt
  );
}

/** Apply the server-certified replacement atomically, or reject the entire cursor. */
export function applyMainQueueTransition<T extends MainQueueState>(
  previous: T,
  next: T,
  item: MainQueueDelta,
  watermarkKey: (entity: string, id: string) => string,
): T | null {
  const { change } = item.delta.event;
  if (change.kind !== "upsert" || change.entity.entity !== "current_binding") return null;
  const pointer = change.entity.value;
  if (pointer.scope.kind !== "conversation") return null;
  const key = currentBindingKey(pointer.scope);
  const oldPointer = previous.currentBindings[key];
  const target = previous.bindings[pointer.bindingId];
  const { binding } = item;
  const conversation = previous.conversations[pointer.scope.conversationId];
  if (
    next === previous ||
    pointer.version !== (oldPointer?.version ?? 0) + 1 ||
    next.currentBindings[key]?.bindingId !== pointer.bindingId ||
    next.currentBindings[key]?.version !== pointer.version ||
    !target ||
    !sameBinding(target, binding) ||
    binding.kind !== "bot_main" ||
    binding.status !== "valid" ||
    binding.invalidationReason !== null ||
    binding.bindingId !== pointer.bindingId ||
    binding.conversationId !== pointer.scope.conversationId ||
    conversation?.kind !== "main" ||
    conversation.botId !== binding.botId ||
    previous.bots[binding.botId]?.lifecycle !== "active" ||
    previous.bots[binding.botId]?.deletionBarrierAt != null ||
    (binding.projectId !== null &&
      !canReadRegisteredProject(previous, binding.botId, binding.projectId))
  )
    return null;
  const oldBinding = oldPointer && previous.bindings[oldPointer.bindingId];
  if (
    oldPointer &&
    (!oldBinding ||
      oldBinding.bindingId === binding.bindingId ||
      oldBinding.kind !== "bot_main" ||
      oldBinding.status !== "valid" ||
      oldBinding.conversationId !== binding.conversationId ||
      oldBinding.botId !== binding.botId ||
      oldBinding.threadId === binding.threadId)
  )
    return null;

  const sequence = item.delta.cursor.sequence;
  const executionRuns = { ...next.executionRuns };
  const watermarks = { ...next.watermarks };
  for (const [id, { run }] of Object.entries(executionRuns)) {
    if (run.threadId !== binding.threadId && run.threadId !== oldBinding?.threadId) continue;
    delete executionRuns[id];
    watermarks[watermarkKey("execution_run", id)] = sequence;
  }
  const ids = new Set<string>();
  for (const projection of item.executionRuns) {
    const { run } = projection;
    if (
      projection.version !== sequence ||
      run.threadId !== binding.threadId ||
      !isActiveExecutionQueueStatus(run.status) ||
      ids.has(run.id) ||
      executionRuns[run.id] !== undefined
    )
      return null;
    ids.add(run.id);
    executionRuns[run.id] = projection;
    watermarks[watermarkKey("execution_run", run.id)] = sequence;
  }

  return {
    ...next,
    // MainStore records the exact departure timestamp without incrementing the
    // departed binding's version. Preserve the same history ordering metadata.
    bindings:
      oldBinding === undefined
        ? next.bindings
        : {
            ...next.bindings,
            [oldBinding.bindingId]: { ...oldBinding, updatedAt: pointer.updatedAt },
          },
    executionRuns,
    watermarks,
  };
}

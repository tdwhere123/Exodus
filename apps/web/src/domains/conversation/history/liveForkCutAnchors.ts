import { selectForksByOrigin } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ForkAnchorL1, TimelineWindowItem } from "@exodus/contracts/conversation";
import { AnchorId, type ConversationId } from "@exodus/contracts/protocol/identity";

export function liveForkCutAnchors(
  input: {
    readonly projectionState?: DomainProjectionState | null;
    readonly conversationId: ConversationId;
    readonly loadedItems: readonly TimelineWindowItem[];
  },
  canonicalForkIds: ReadonlySet<ConversationId>,
): readonly ForkAnchorL1[] {
  const state = input.projectionState;
  if (!state) return [];
  const conversation = state.conversations[input.conversationId];
  if (!conversation || conversation.kind === "room") return [];

  // Fork creation publishes an authoritative projection but does not append a
  // turn to its parent, which normally drives ruler refresh. Bridge only a
  // visible, exact cut; the server ruler continues to place off-window cuts.
  const anchors: ForkAnchorL1[] = [];
  for (const fork of selectForksByOrigin(state, input.conversationId)) {
    if (
      canonicalForkIds.has(fork.forkConversationId) ||
      fork.botId !== conversation.botId ||
      fork.originTurnItemId === null ||
      fork.originCutRunId === null ||
      state.conversations[fork.forkConversationId]?.kind !== "fork"
    )
      continue;
    const origin = state.bindings[fork.originBindingId];
    if (
      origin?.status !== "valid" ||
      origin.conversationId !== input.conversationId ||
      origin.threadId !== fork.originThreadId ||
      (origin.kind !== "bot_main" && origin.kind !== "bot_fork")
    )
      continue;
    const cut = input.loadedItems.find(
      (item) =>
        item.conversationId === input.conversationId &&
        item.bindingId === fork.originBindingId &&
        item.bindingGeneration === origin.generation &&
        item.threadId === fork.originThreadId &&
        item.turnItemId === fork.originTurnItemId &&
        item.runId === fork.originCutRunId &&
        // Host pins the last timeline item of the closed Run, which can be a Pi checkpoint.
        (item.item.type === "assistant_message" ||
          item.item.type === "user_message" ||
          item.item.type === "checkpoint") &&
        item.item.status === "completed" &&
        item.item.completedAt !== null &&
        !(item.item.type === "assistant_message" && item.item.streaming),
    );
    if (!cut) continue;
    anchors.push({
      // Identical to the Host timeline's identity for the same fork record.
      anchorId: AnchorId.make(`fork-cut:${fork.forkConversationId}`),
      conversationId: input.conversationId,
      bindingId: cut.bindingId,
      threadId: cut.threadId,
      turnItemId: cut.turnItemId,
      kind: "fork_cut_point",
      title: fork.title,
      projectId: cut.projectId,
      displayOrder: cut.displayOrder,
      anchoredAt: fork.createdAt,
      forkConversationId: fork.forkConversationId,
      forkBindingId: fork.bindingId,
      forkThreadId: fork.threadId,
      botId: fork.botId,
      forkProjectId: fork.projectId,
      originCutRunId: fork.originCutRunId,
      mode: fork.mode,
      status: fork.status,
    });
  }
  return anchors;
}

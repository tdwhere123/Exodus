import type { MainHeldQueueDisposition } from "@exodus/contracts/conversation";
import type { BindingId, BotId } from "@exodus/contracts/protocol/identity";

import { resolveSendDispositionGate } from "../../queue/queueController";
import type { ConversationQueueLoadState } from "../../queue/queueTypes";
import type { ComposerSendEnvelopeBuildInput, RoomComposerTargetBinding } from "../composerTypes";

export function resolveThreadLoadSendBlocker(
  loadState: ConversationQueueLoadState | undefined,
): string | null {
  if (loadState === undefined || loadState.status === "ready" || loadState.status === "no_thread") {
    return null;
  }
  switch (loadState.status) {
    case "loading":
      return "thread_loading";
    case "error":
      return "thread_unavailable";
    case "unbound":
      return "target_unbound";
  }
}

type Disposition = MainHeldQueueDisposition & {
  readonly botId: BotId;
  readonly bindingId: BindingId;
};
type Gate =
  | { readonly kind: "error"; readonly reason: string }
  | Exclude<ReturnType<typeof resolveSendDispositionGate>, { kind: "ready" }>
  | {
      readonly kind: "ready";
      readonly dispositions: readonly Disposition[] | undefined;
      readonly heldQueueDisposition: MainHeldQueueDisposition | undefined;
    };

export function resolveRoomQueueGate(
  target: RoomComposerTargetBinding,
  recipients: readonly BotId[],
  input: Pick<
    ComposerSendEnvelopeBuildInput,
    "queueState" | "chosenDisposition" | "roomRecipientQueues" | "roomRecipientChoices"
  >,
): Gate {
  const scopeMismatch = { kind: "error", reason: "room_recipient_queue_changed" } as const;
  const stale = { kind: "stale_pause_version" } as const;
  const missingBinding = { kind: "error", reason: "missing_recipient_binding" } as const;
  const currentBinding = (botId: BotId) =>
    target.recipientBindings?.find((b) => b.botId === botId)?.bindingId ?? null;
  if (
    recipients.length !== target.recipientBotIds.length ||
    recipients.some((id, i) => target.recipientBotIds[i] !== id)
  )
    return scopeMismatch;

  const queues = input.roomRecipientQueues;
  if (queues === undefined) {
    const gate = resolveSendDispositionGate(input.queueState.pausedQueue, input.chosenDisposition);
    if (gate.kind !== "ready") return gate;
    const botId = recipients[0];
    const bindingId = botId !== undefined ? currentBinding(botId) : null;
    if (gate.heldQueueDisposition && (!botId || !bindingId)) return missingBinding;
    // A single projected queue covers the other recipients only if they have never been bound.
    if (
      recipients
        .slice(1)
        .some((id) => target.recipientBindings === undefined || currentBinding(id) !== null)
    )
      return scopeMismatch;
    return {
      ...gate,
      dispositions:
        gate.heldQueueDisposition && botId && bindingId
          ? [{ botId, bindingId, ...gate.heldQueueDisposition }]
          : undefined,
    };
  }

  if (
    queues.length !== recipients.length ||
    queues.some(
      ({ botId, bindingId, queueState }, index) =>
        botId !== recipients[index] ||
        bindingId !== currentBinding(botId) ||
        queueState.scope.kind !== "room_member" ||
        queueState.scope.roomId !== target.roomId ||
        queueState.scope.botId !== botId,
    )
  )
    return scopeMismatch;
  const choices = input.roomRecipientChoices ?? [];
  const byBot = new Map(choices.map((choice) => [choice.botId, choice]));
  if (byBot.size !== choices.length) return stale;
  const dispositions: Disposition[] = [];
  for (const { botId, bindingId, queueState } of queues) {
    const reason = resolveThreadLoadSendBlocker(queueState.loadState);
    if (reason !== null) return { kind: "error", reason };
    const choice = byBot.get(botId);
    if (choice && (!queueState.pausedQueue.isPaused || choice.bindingId !== bindingId))
      return stale;
    if (!queueState.pausedQueue.isPaused) continue;
    if (bindingId === null) return missingBinding;
    const gate = resolveSendDispositionGate(queueState.pausedQueue, choice);
    if (gate.kind !== "ready") return gate;
    if (gate.heldQueueDisposition)
      dispositions.push({ botId, bindingId, ...gate.heldQueueDisposition });
    byBot.delete(botId);
  }
  if (byBot.size !== 0) return stale;
  return {
    kind: "ready",
    dispositions: dispositions.length ? dispositions : undefined,
    heldQueueDisposition: undefined,
  };
}

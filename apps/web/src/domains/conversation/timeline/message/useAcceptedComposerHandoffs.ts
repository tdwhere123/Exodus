import {
  getComposerSendScope,
  type AcceptedComposerHandoff,
} from "@exodus/client-runtime/conversation/composer";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useEffect, useSyncExternalStore } from "react";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";

/** Stable presentation key shared by the native and mobile virtual lists. */
export function acceptedSendRows(handoffs: readonly AcceptedComposerHandoff[]) {
  return handoffs.map((handoff) => ({
    kind: "accepted-send" as const,
    key: "accepted-send:" + handoff.requestId,
    handoff,
  }));
}

function observedUserMessageIds(items: readonly TimelineWindowItem[]) {
  return new Set(
    items.flatMap((row) =>
      row.item.type === "user_message" && row.messageId !== null ? [String(row.messageId)] : [],
    ),
  );
}

/** Presentation-only continuity between a correlated Host receipt and its real history row.
 * Neither these rows nor their keys can advance a read cursor or act as a SourceRef. */
const NO_HANDOFFS: readonly AcceptedComposerHandoff[] = [];

export function useAcceptedComposerHandoffs(
  environmentId: EnvironmentId | null,
  conversationId: ConversationId | null,
  items: readonly TimelineWindowItem[],
  store: InteractionTargetStore = defaultInteractionTargetStore,
): {
  readonly accepted: readonly AcceptedComposerHandoff[];
  readonly missing: readonly AcceptedComposerHandoff[];
} {
  const scope =
    conversationId === null ? null : getComposerSendScope(environmentId, conversationId);
  const read = () => (scope === null ? NO_HANDOFFS : store.getAcceptedHandoffs(scope));
  const handoffs = useSyncExternalStore(
    (listener) => (scope === null ? () => {} : store.subscribeSendState(scope, listener)),
    read,
    read,
  );
  const observed = handoffs.length === 0 ? null : observedUserMessageIds(items);
  const missing =
    observed === null ? handoffs : handoffs.filter((handoff) => !observed.has(handoff.messageId));
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- prune presentation-only receipts when the exact authoritative message arrives
  useEffect(() => {
    if (scope !== null && handoffs.length)
      store.reconcileAcceptedHandoffs(scope, observedUserMessageIds(items));
  }, [handoffs, items, scope, store]);
  return { accepted: handoffs, missing };
}

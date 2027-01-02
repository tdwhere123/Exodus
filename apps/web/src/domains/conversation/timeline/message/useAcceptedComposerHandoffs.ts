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

function observedUserMessageIds(items: readonly TimelineWindowItem[]) {
  return new Set(
    items.flatMap((row) =>
      row.item.type === "user_message" && row.messageId !== null ? [String(row.messageId)] : [],
    ),
  );
}

/** Presentation-only continuity between a correlated Host receipt and its real history row.
 * Neither these rows nor their keys can advance a read cursor or act as a SourceRef. */
export function useAcceptedComposerHandoffs(
  environmentId: EnvironmentId | null,
  conversationId: ConversationId,
  items: readonly TimelineWindowItem[],
  store: InteractionTargetStore = defaultInteractionTargetStore,
): {
  readonly accepted: readonly AcceptedComposerHandoff[];
  readonly missing: readonly AcceptedComposerHandoff[];
} {
  const scope = getComposerSendScope(environmentId, conversationId);
  const read = () => store.getAcceptedHandoffs(scope);
  const handoffs = useSyncExternalStore(
    (listener) => store.subscribeSendState(scope, listener),
    read,
    read,
  );
  const observed = handoffs.length === 0 ? null : observedUserMessageIds(items);
  const missing =
    observed === null ? handoffs : handoffs.filter((handoff) => !observed.has(handoff.messageId));
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- prune presentation-only receipts when the exact authoritative message arrives
  useEffect(() => {
    if (handoffs.length) store.reconcileAcceptedHandoffs(scope, observedUserMessageIds(items));
  }, [handoffs, items, scope, store]);
  return { accepted: handoffs, missing };
}

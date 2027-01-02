import {
  getComposerSendScope,
  type AcceptedComposerHandoff,
} from "@exodus/client-runtime/conversation/composer";
import type { RoomMessage, TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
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

type HandoffSource =
  | { readonly kind: "native"; readonly items: readonly TimelineWindowItem[] }
  | { readonly kind: "room"; readonly roomId: RoomId; readonly messages: readonly RoomMessage[] };

function observedUserMessageIds(source: HandoffSource) {
  return new Set(
    source.kind === "native"
      ? source.items.flatMap((row) =>
          row.item.type === "user_message" && row.messageId !== null ? [String(row.messageId)] : [],
        )
      : source.messages.flatMap((message) =>
          message.roomId === source.roomId && message.author.kind === "user"
            ? [String(message.messageId)]
            : [],
        ),
  );
}

function matchesSource(handoff: AcceptedComposerHandoff, source: HandoffSource) {
  return source.kind === "native" ? handoff.roomId === undefined : handoff.roomId === source.roomId;
}

/** Presentation-only continuity between a correlated Host receipt and its real history row.
 * Neither these rows nor their keys can advance a read cursor or act as a SourceRef. */
const NO_HANDOFFS: readonly AcceptedComposerHandoff[] = [];

export function useAcceptedComposerHandoffs(
  environmentId: EnvironmentId | null,
  conversationId: ConversationId | null,
  source: HandoffSource,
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
  const accepted =
    handoffs.length === 0
      ? NO_HANDOFFS
      : handoffs.filter((handoff) => matchesSource(handoff, source));
  const observed = accepted.length === 0 ? null : observedUserMessageIds(source);
  const missing =
    observed === null ? accepted : accepted.filter((handoff) => !observed.has(handoff.messageId));
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- prune presentation-only receipts when the exact authoritative message arrives
  useEffect(() => {
    if (scope !== null && observed !== null) {
      store.reconcileAcceptedHandoffs(
        scope,
        new Set(
          accepted
            .filter((handoff) => observed.has(handoff.messageId))
            .map((handoff) => handoff.messageId),
        ),
      );
    }
  }, [accepted, observed, scope, store]);
  return { accepted, missing };
}

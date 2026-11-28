import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { useSyncExternalStore } from "react";

import { defaultInteractionTargetStore } from "./interactionTargetStore";

const getServerTarget = () => null;
const getServerDraft = () => undefined;

export function useActiveInteractionTarget(store = defaultInteractionTargetStore) {
  return useSyncExternalStore(store.subscribe, store.getActiveTarget, getServerTarget);
}

export function useConversationDraft(
  conversationId: ConversationId,
  store = defaultInteractionTargetStore,
) {
  return useSyncExternalStore(
    store.subscribe,
    () => store.getDraft(conversationId),
    getServerDraft,
  );
}

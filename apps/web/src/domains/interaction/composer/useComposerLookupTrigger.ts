import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { detectComposerTrigger } from "@exodus/shared/composerTrigger";
import { useState, useSyncExternalStore } from "react";

import type { InteractionTargetStore } from "../target/interactionTargetStore";

// The editor owns its raw selection. Consumers doing remote lookups only
// need a new render when the path query or the open/closed skill catalog changes.
function createLookupCursor() {
  let position: { conversationId: ConversationId; offset: number } | null = null;
  const listeners = new Set<() => void>();
  return {
    offset(id: ConversationId, length: number) {
      return position?.conversationId === id ? Math.min(position.offset, length) : length;
    },
    move(id: ConversationId, offset: number) {
      if (position?.conversationId === id && position.offset === offset) return;
      position = { conversationId: id, offset };
      for (const notify of listeners) notify();
    },
    subscribe(store: InteractionTargetStore, notify: () => void) {
      listeners.add(notify);
      const unsubscribe = store.subscribe(notify);
      return () => {
        listeners.delete(notify);
        unsubscribe();
      };
    },
  };
}

export function useComposerLookupTrigger(
  store: InteractionTargetStore,
  conversationId: ConversationId | null,
) {
  const [cursor] = useState(createLookupCursor);
  const read = (): string | true | null => {
    if (conversationId === null) return null;
    const draft = store.getDraft(conversationId);
    if (draft?.recordOnly) return null;
    const text = draft?.text ?? "";
    if (!text) return null;
    const trigger = detectComposerTrigger(text, cursor.offset(conversationId, text.length));
    if (trigger?.kind === "path") return trigger.query;
    return trigger?.kind === "skill" ? true : null;
  };
  const lookup = useSyncExternalStore((notify) => cursor.subscribe(store, notify), read, read);
  return {
    pathTriggerQuery: typeof lookup === "string" ? lookup : null,
    skillTriggerOpen: lookup === true,
    onCursorOffsetChange: (offset: number) => {
      if (conversationId !== null) cursor.move(conversationId, offset);
    },
  };
}

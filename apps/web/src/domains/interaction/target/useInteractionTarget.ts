import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useSyncExternalStore } from "react";

import { defaultInteractionTargetStore, draftOwnerKey } from "./interactionTargetStore";
import type { InteractionTarget } from "./interactionTargetTypes";

const getServerTarget = () => null;
const getServerDraft = () => undefined;

export function useActiveInteractionTarget(store = defaultInteractionTargetStore) {
  const subscribe = store.subscribeTarget ?? store.subscribe;
  return useSyncExternalStore(subscribe, store.getActiveTarget, getServerTarget);
}

export function useInteractionOwner(environmentId: EnvironmentId | null) {
  const store = defaultInteractionTargetStore;
  const subscribe = store.subscribeSession ?? store.subscribe;
  const session = useSyncExternalStore(subscribe, store.getSession, store.getSession);
  return typeof session === "object" && session.environmentId === environmentId
    ? draftOwnerKey(session)
    : null;
}

export async function stagePreviewSelection(
  target: InteractionTarget,
  environmentId: EnvironmentId,
  file: File,
  previewLabel: string,
) {
  const [{ stageComposerFiles }, { uploadComposerAttachment }] = await Promise.all([
    import("../controls/attachments/composerAttachments"),
    import("../controls/attachments/uploadComposerAttachment"),
  ]);
  const store = defaultInteractionTargetStore;
  if (!store.canSend(environmentId) || store.getActiveTarget() !== target) return;
  await stageComposerFiles({
    conversationId: target.conversationId,
    store,
    files: [file],
    previewLabel,
    uploadTarget: {
      environmentId,
      upload: (attachment, bytes) => uploadComposerAttachment(environmentId, attachment, bytes),
    },
  });
}

export function useConversationDraft(
  conversationId: ConversationId,
  store = defaultInteractionTargetStore,
) {
  return useSyncExternalStore(
    (listener) =>
      store.subscribeDraft
        ? store.subscribeDraft(conversationId, listener)
        : store.subscribe(listener),
    () => store.getDraft(conversationId),
    getServerDraft,
  );
}

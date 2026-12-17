import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { InteractionTarget } from "./interactionTargetTypes";
import { useSyncExternalStore } from "react";

import { defaultInteractionTargetStore, draftOwnerKey } from "./interactionTargetStore";

const getServerTarget = () => null;
const getServerDraft = () => undefined;

export function useActiveInteractionTarget(store = defaultInteractionTargetStore) {
  return useSyncExternalStore(store.subscribe, store.getActiveTarget, getServerTarget);
}

export function useInteractionOwner(environmentId: EnvironmentId | null) {
  const store = defaultInteractionTargetStore;
  const session = useSyncExternalStore(store.subscribe, store.getSession, store.getSession);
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
    store.subscribe,
    () => store.getDraft(conversationId),
    getServerDraft,
  );
}

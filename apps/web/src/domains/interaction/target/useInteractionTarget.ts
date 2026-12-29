import type { ChatAttachmentId } from "@exodus/contracts/content";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useSyncExternalStore } from "react";

import type { ComposerAttachmentUploadTarget } from "../controls/attachments/composerAttachments";
import {
  defaultInteractionTargetStore,
  draftOwnerKey,
  type InteractionTargetStore,
} from "./interactionTargetStore";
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

async function loadAttachmentTarget(
  environmentId: EnvironmentId,
): Promise<ComposerAttachmentUploadTarget> {
  const { uploadComposerAttachment } =
    await import("../controls/attachments/uploadComposerAttachment");
  return {
    environmentId,
    upload: (attachment, bytes) => uploadComposerAttachment(environmentId, attachment, bytes),
  };
}

export async function stagePreviewSelection(
  target: InteractionTarget,
  environmentId: EnvironmentId,
  file: File,
  previewLabel: string,
  store = defaultInteractionTargetStore,
  mainVersion?: number | null,
) {
  const [{ stageComposerFiles }, uploadTarget] = await Promise.all([
    import("../controls/attachments/composerAttachments"),
    loadAttachmentTarget(environmentId),
  ]);
  if (!store.canSend(environmentId) || store.getActiveTarget() !== target) return;
  await stageComposerFiles({
    conversationId: target.conversationId,
    store,
    files: [file],
    previewLabel,
    mainVersion,
    uploadTarget,
  });
}

export async function retryDraftAttachment(
  store: InteractionTargetStore,
  conversationId: ConversationId,
  environmentId: EnvironmentId,
  id: ChatAttachmentId,
) {
  const previous = store.getDraftAttachmentUploads().get(id);
  if (!previous || previous.status === "uploading" || previous.status === "pending") return;
  const [{ uploadComposerDraftAttachment }, uploadTarget] = await Promise.all([
    import("../controls/attachments/composerAttachments"),
    loadAttachmentTarget(environmentId),
  ]);
  // A removal, owner change or another retry can invalidate the original file while loading.
  if (store.getDraftAttachmentUploads().get(id) !== previous) return;
  await uploadComposerDraftAttachment({ conversationId, store, uploadTarget }, id);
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

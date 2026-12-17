import { ChatAttachmentId, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@exodus/contracts/content";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";

import { isHeicImageFile, prepareImageForAttachment } from "~/assets/imageCompression";

import type { InteractionTargetStore } from "../../target/interactionTargetStore";
import type {
  DraftAttachmentRef,
  DraftAttachmentUpload,
} from "../../target/interactionTargetTypes";

let fallbackAttachmentCounter = 0;

function createDraftAttachmentId(): ChatAttachmentId {
  fallbackAttachmentCounter += 1;
  return ChatAttachmentId.make(`att_${Date.now().toString(36)}_${fallbackAttachmentCounter}`);
}

function isComposerImageFile(file: Pick<File, "name" | "type">): boolean {
  return /^image\//i.test(file.type) || isHeicImageFile(file);
}

function toDraftAttachmentRef(id: ChatAttachmentId, file: File): DraftAttachmentRef {
  const mimeType =
    file.type.trim() || (isHeicImageFile(file) ? "image/heic" : "application/octet-stream");
  return {
    id,
    name: file.name.trim() || "attachment",
    mimeType,
    sizeBytes: Math.max(0, Math.trunc(file.size)),
  };
}

export function extractClipboardImageFiles(clipboardData: DataTransfer | null): readonly File[] {
  if (!clipboardData) return [];
  const files: File[] = [];
  if (clipboardData.files && clipboardData.files.length > 0) {
    for (const file of Array.from(clipboardData.files)) {
      if (isComposerImageFile(file)) files.push(file);
    }
    if (files.length > 0) return files;
  }
  if (clipboardData.items) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file && isComposerImageFile(file)) files.push(file);
    }
  }
  return files;
}

export function extractDroppedFiles(dataTransfer: DataTransfer | null): readonly File[] {
  if (!dataTransfer?.files || dataTransfer.files.length === 0) return [];
  return Array.from(dataTransfer.files);
}

export type UploadedComposerAttachment = Omit<DraftAttachmentRef, "id"> & {
  readonly attachmentId: ChatAttachmentId;
};

export interface ComposerAttachmentUploadTarget {
  readonly environmentId: EnvironmentId;
  readonly upload: (attachment: DraftAttachmentRef, file: File) => Promise<ChatAttachmentId>;
}

interface ComposerAttachmentDraft {
  readonly conversationId: ConversationId;
  readonly store: InteractionTargetStore;
  readonly uploadTarget: ComposerAttachmentUploadTarget | undefined;
}

export async function stageComposerFiles(
  input: ComposerAttachmentDraft & {
    readonly files: readonly File[];
    readonly previewLabel?: string;
  },
) {
  const { conversationId, store, files } = input;
  if (!store.canSend(input.uploadTarget?.environmentId)) return;
  const ids = files.map((file) => {
    const id = createDraftAttachmentId();
    store.addDraftAttachment(conversationId, {
      ...toDraftAttachmentRef(id, file),
      ...(input.previewLabel ? { previewLabel: input.previewLabel } : {}),
    });
    store.setDraftAttachmentUpload(conversationId, id, { status: "pending", file });
    return id;
  });
  for (const id of ids) await uploadComposerDraftAttachment(input, id);
}

export async function uploadComposerDraftAttachment(
  { conversationId, store, uploadTarget }: ComposerAttachmentDraft,
  id: ChatAttachmentId,
) {
  if (!store.canSend(uploadTarget?.environmentId)) return;
  const getUpload = () => store.getDraftAttachmentUploads().get(id);
  const previous = getUpload();
  if (!previous || previous.status === "uploading") return;
  if (previous.status === "uploaded" && previous.environmentId === uploadTarget?.environmentId)
    return;
  const { file } = previous;
  const setUpload = (upload: DraftAttachmentUpload) =>
    store.setDraftAttachmentUpload(conversationId, id, upload);
  if (uploadTarget === undefined) {
    setUpload({ status: "failed", file, reason: "unavailable" });
    return;
  }

  const uploading = { status: "uploading", file } as const;
  setUpload(uploading);
  if (getUpload() !== uploading) return;
  let failureReason: "prepare" | "upload" = "prepare";
  try {
    const prepared = isComposerImageFile(file)
      ? await prepareImageForAttachment(file, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)
      : ({ ok: true, file } as const);
    if (!prepared.ok) {
      if (getUpload() === uploading) setUpload({ status: "failed", file, reason: failureReason });
      return;
    }
    if (getUpload() !== uploading) return;
    const ref = toDraftAttachmentRef(id, prepared.file);
    failureReason = "upload";
    const attachmentId = await uploadTarget.upload(ref, prepared.file);
    if (getUpload() !== uploading) return;
    const previewLabel = store
      .getDraft(conversationId)
      ?.attachments.find((item) => item.id === id)?.previewLabel;
    store.addDraftAttachment(conversationId, previewLabel ? { ...ref, previewLabel } : ref);
    setUpload({
      status: "uploaded",
      file,
      attachmentId,
      environmentId: uploadTarget.environmentId,
    });
  } catch {
    if (getUpload() === uploading) setUpload({ status: "failed", file, reason: failureReason });
  }
}

export function resolveComposerAttachments(
  attachments: readonly DraftAttachmentRef[],
  uploads: ReadonlyMap<ChatAttachmentId, DraftAttachmentUpload>,
  environmentId: EnvironmentId | null | undefined,
): readonly UploadedComposerAttachment[] | null {
  const uploaded: UploadedComposerAttachment[] = [];
  for (const { id, ...attachment } of attachments) {
    const upload = uploads.get(id);
    if (upload?.status !== "uploaded" || upload.environmentId !== environmentId) return null;
    uploaded.push({ attachmentId: upload.attachmentId, ...attachment });
  }
  return uploaded;
}

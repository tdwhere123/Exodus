import type { ChatAttachmentId } from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";

import { Code, File, Image, X } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import { formatSelectionChipLabel } from "../../composer/composerSendState";
import type { InteractionTargetStore } from "../../target/interactionTargetStore";
import type { ConversationDraft, DraftAttachmentUpload } from "../../target/interactionTargetTypes";
import { ComposerImageThumbnail } from "./ComposerImageThumbnail";

function AttachmentUploadFeedback({
  upload,
  environmentId,
  onRetry,
}: {
  readonly upload: DraftAttachmentUpload | undefined;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly onRetry: (() => void) | undefined;
}) {
  if (upload?.status === "uploaded" && upload.environmentId === environmentId) return null;
  if (upload?.status === "pending" || upload?.status === "uploading") {
    return (
      <span role="status">
        <T>Uploading…</T>
      </span>
    );
  }
  return (
    <>
      <span role="status">
        {upload === undefined ? (
          <T>Local file unavailable. Attach it again.</T>
        ) : upload.status === "uploaded" ? (
          <T>Upload required for this environment.</T>
        ) : upload.status === "failed" && upload.reason === "unavailable" ? (
          <T>Connect to an environment to upload.</T>
        ) : upload.status === "failed" && upload.reason === "prepare" ? (
          <T>Could not prepare this file.</T>
        ) : (
          <T>Upload failed.</T>
        )}
      </span>
      {upload !== undefined && (
        <Button size="xs" variant="ghost" disabled={onRetry === undefined} onClick={onRetry}>
          <T>Retry upload</T>
        </Button>
      )}
    </>
  );
}

export function ComposerDraftChips({
  draft,
  uploads,
  environmentId,
  store,
  disabled,
  onRetryAttachment,
}: {
  readonly draft: ConversationDraft | undefined;
  readonly uploads: ReadonlyMap<ChatAttachmentId, DraftAttachmentUpload>;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly store: InteractionTargetStore;
  readonly disabled: boolean;
  readonly onRetryAttachment: ((id: ChatAttachmentId) => void) | undefined;
}) {
  const gt = useGT();
  if (draft === undefined) return null;
  const { conversationId, selection, attachments } = draft;
  if (selection == null && attachments.length === 0) return null;
  const selectionLabel = selection == null ? null : formatSelectionChipLabel(selection);

  return (
    <div data-slot="composer-chips">
      {selectionLabel !== null && (
        <button
          type="button"
          data-slot="composer-selection-chip"
          aria-label={gt("Remove selection {label}", { label: selectionLabel })}
          disabled={disabled}
          onClick={() => store.setDraftSelection(conversationId, null)}
        >
          <Code size={12} />
          <span data-slot="composer-chip-text">{selectionLabel}</span>
          <X size={11} />
        </button>
      )}
      {attachments.map(({ id, mimeType, name }) => {
        const upload = uploads.get(id);
        const isImage = /^image\//i.test(mimeType);
        return (
          <div key={id} className="inline-flex items-center gap-1">
            <button
              type="button"
              data-slot="composer-attachment-chip"
              data-attachment-kind={isImage ? "image" : "file"}
              aria-label={gt("Remove attachment {name}", { name })}
              disabled={disabled}
              onClick={() => store.removeDraftAttachment(conversationId, id)}
            >
              {isImage && upload !== undefined ? (
                <span data-slot="composer-attachment-thumb">
                  <ComposerImageThumbnail
                    file={upload.file}
                    alt={name}
                    className="size-full rounded object-cover"
                    fallback={<Image size={12} />}
                  />
                </span>
              ) : isImage ? (
                <Image size={12} />
              ) : (
                <File size={12} />
              )}
              <span data-slot="composer-chip-text">{name}</span>
              <X size={11} />
            </button>
            <AttachmentUploadFeedback
              upload={upload}
              environmentId={environmentId}
              onRetry={
                disabled || onRetryAttachment === undefined
                  ? undefined
                  : () => onRetryAttachment(id)
              }
            />
          </div>
        );
      })}
    </div>
  );
}

import type { ChatAttachmentId } from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion } from "motion/react";

import { Code, File, Image, X } from "~/ui/icons";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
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
  onResumeWriting,
}: {
  readonly draft: ConversationDraft | undefined;
  readonly uploads: ReadonlyMap<ChatAttachmentId, DraftAttachmentUpload>;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly store: InteractionTargetStore;
  readonly disabled: boolean;
  readonly onResumeWriting: () => void;
  readonly onRetryAttachment: ((id: ChatAttachmentId) => void) | undefined;
}) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const selection = draft?.selection;
  const attachments = draft?.attachments ?? [];
  const hasChips = selection != null || attachments.length > 0;
  const focusAfterRemoval = (button: HTMLButtonElement) => {
    if (button.ownerDocument.activeElement === button) onResumeWriting();
  };
  const selectionLabel = selection == null ? null : formatSelectionChipLabel(selection);
  const chipTransition = reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION;

  return (
    <motion.div
      data-slot="composer-chip-region"
      initial={false}
      animate={{ height: hasChips ? "auto" : 0 }}
      transition={chipTransition}
      hidden={reducedMotion && !hasChips}
      inert={!hasChips}
      aria-hidden={hasChips ? undefined : true}
      style={{ overflow: "hidden" }}
    >
      <div data-slot="composer-chips">
        <AnimatePresence initial={false}>
          {selectionLabel !== null && (
            <motion.button
              key="composer-selection-chip"
              type="button"
              data-slot="composer-selection-chip"
              aria-label={gt("Remove selection {label}", { label: selectionLabel })}
              disabled={disabled}
              initial={reducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={chipTransition}
              onClick={(event) => {
                if (!draft) return;
                focusAfterRemoval(event.currentTarget);
                store.setDraftSelection(draft.conversationId, null);
              }}
            >
              <Code size={12} />
              <span data-slot="composer-chip-text">{selectionLabel}</span>
              <X size={11} />
            </motion.button>
          )}
          {attachments.map(({ id, mimeType, name }) => {
            const upload = uploads.get(id);
            const isImage = /^image\//i.test(mimeType);
            return (
              <motion.div
                key={id}
                className="inline-flex items-center gap-1"
                initial={reducedMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={chipTransition}
              >
                <button
                  type="button"
                  data-slot="composer-attachment-chip"
                  data-attachment-kind={isImage ? "image" : "file"}
                  aria-label={gt("Remove attachment {name}", { name })}
                  disabled={disabled}
                  onClick={(event) => {
                    if (!draft) return;
                    focusAfterRemoval(event.currentTarget);
                    store.removeDraftAttachment(draft.conversationId, id);
                  }}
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
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

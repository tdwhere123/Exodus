import type { ChatAttachmentId } from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion } from "motion/react";

import { use } from "react";

import { formatBytes } from "~/ui/formatBytes";
import { ChatCircle, Code, File, GitCommit, Image } from "~/ui/icons";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { Spinner } from "~/ui/layout/spinner";
import { Button } from "~/ui/primitives/button";

import { DraftMessageJump } from "../../selection/InlineSelectionRoot";
import { formatSelectionChipLabel } from "../../composer/composerSendState";
import type { InteractionTargetStore } from "../../target/interactionTargetStore";
import type {
  ConversationDraft,
  DraftAttachmentUpload,
  SelectionReference,
} from "../../target/interactionTargetTypes";
import { DraftChip } from "./DraftChip";
import { ComposerImageThumbnail } from "~/ui/surfaces/ComposerImageThumbnail";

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
      <span
        role="status"
        className="inline-flex items-center gap-1 text-(length:--ex-text-caption) text-(color:--ex-text-muted)"
      >
        <Spinner size="xs" aria-hidden="true" />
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
  onOpenSelection,
  onResumeWriting,
}: {
  readonly draft: ConversationDraft | undefined;
  readonly uploads: ReadonlyMap<ChatAttachmentId, DraftAttachmentUpload>;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly store: InteractionTargetStore;
  readonly disabled: boolean;
  readonly onResumeWriting: () => void;
  readonly onOpenSelection?: ((selection: SelectionReference) => boolean) | undefined;
  readonly onRetryAttachment: ((id: ChatAttachmentId) => void) | undefined;
}) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const jumpToMessage = use(DraftMessageJump);
  const selection = draft?.selection;
  const attachments = draft?.attachments ?? [];
  const hasChips = selection != null || attachments.length > 0;
  const focusAfterRemoval = (button: HTMLButtonElement) => {
    if (button.ownerDocument.activeElement === button) onResumeWriting();
  };
  const selectionLabel = selection == null ? "" : formatSelectionChipLabel(selection);
  const resource = selection?.resource;
  const commit =
    resource?.kind === "diff" && resource.scope.kind === "commit" ? resource.scope.commitSha : null;
  const source =
    resource?.kind === "conversation" && selection?.messageAnchor && jumpToMessage
      ? { label: gt("View source"), open: () => jumpToMessage(selection) }
      : (resource?.kind === "file" || commit !== null) && selection && onOpenSelection
        ? {
            label: commit !== null ? gt("Open diff") : gt("Open current file"),
            open: () => onOpenSelection(selection),
          }
        : undefined;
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
          {selection && draft && (
            <motion.div
              key="composer-selection-chip"
              className="min-w-0 max-w-full"
              initial={reducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={chipTransition}
            >
              <DraftChip
                key={JSON.stringify([resource, selectionLabel, selection.messageAnchor])}
                kind="selection"
                name={selectionLabel}
                removeLabel={gt("Remove selection {label}", { label: selectionLabel })}
                disabled={disabled}
                onRemove={(button) => {
                  if (store.getDraft(draft.conversationId)?.selection !== selection) return;
                  focusAfterRemoval(button);
                  store.setDraftSelection(draft.conversationId, null);
                }}
                source={source}
                icon={
                  commit !== null ? (
                    <GitCommit size={14} aria-hidden />
                  ) : resource?.kind === "conversation" ? (
                    <ChatCircle size={14} aria-hidden />
                  ) : (
                    <Code size={14} aria-hidden />
                  )
                }
              >
                {resource?.kind === "file" && <code dir="ltr">{resource.path}</code>}
                {commit !== null && <code dir="ltr">{commit}</code>}
                {selection.excerpt &&
                  !(resource?.kind === "file" && resource.path === selection.excerpt) &&
                  selection.excerpt !== commit && (
                    <blockquote dir="auto">{selection.excerpt}</blockquote>
                  )}
              </DraftChip>
            </motion.div>
          )}
          {attachments.map(({ id, mimeType, name, sizeBytes, previewLabel }) => {
            const upload = uploads.get(id);
            const isImage = /^image\//i.test(mimeType);
            return (
              <motion.div
                key={id}
                className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1"
                initial={reducedMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={chipTransition}
              >
                <DraftChip
                  kind="attachment"
                  name={name}
                  removeLabel={gt("Remove attachment {name}", { name })}
                  disabled={disabled}
                  onRemove={(button) => {
                    if (!draft) return;
                    focusAfterRemoval(button);
                    store.removeDraftAttachment(draft.conversationId, id);
                  }}
                  icon={
                    isImage && upload !== undefined ? (
                      <span data-slot="composer-attachment-thumb">
                        <ComposerImageThumbnail
                          file={upload.file}
                          alt=""
                          className="size-full object-cover"
                          fallback={<Image size={12} aria-hidden />}
                        />
                      </span>
                    ) : isImage ? (
                      <Image size={12} aria-hidden />
                    ) : (
                      <File size={12} aria-hidden />
                    )
                  }
                >
                  {isImage && upload && (
                    <div data-slot="composer-image-preview">
                      <ComposerImageThumbnail
                        file={upload.file}
                        alt={name}
                        className="size-full object-contain"
                        fallback={<T>Attachment preview unavailable</T>}
                      />
                    </div>
                  )}
                  <span>
                    {previewLabel && (
                      <code dir="ltr" className="block break-all">
                        {previewLabel}
                      </code>
                    )}
                    {mimeType} · {formatBytes(sizeBytes)}
                  </span>
                </DraftChip>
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

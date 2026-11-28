import type {
  ChatAttachment,
  ChatFileAttachment,
  ChatImageAttachment,
  SnapShotSource,
} from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { formatAttachmentSize } from "@exodus/client-runtime/content";
import { T, useGT, useMessages } from "gt-react";
import {
  WarningCircle as CircleAlertIcon,
  Image as ImageIcon,
  Paperclip as PaperclipIcon,
  Play as PlayIcon,
  X as XIcon,
  File as FileIcon,
} from "@phosphor-icons/react";
import {
  type ComponentProps,
  type ComponentType,
  type ReactNode,
  type Ref,
  useLayoutEffect,
  useRef,
} from "react";
import {
  attachmentUploadFailureText,
  type AttachmentUploadState,
} from "~/lib/attachmentUploadState";
import { useAttachmentUploadProgress } from "~/hooks/useAttachmentUploadProgress";
import { isHeicImageFile } from "~/lib/imageCompression";
import { cn } from "~/ui/cn";
import { RefreshIcon } from "~/ui/surfaces/RefreshIcon";
import { Button } from "~/ui/primitives/button";
import { Dialog, DialogPopup, DialogTitle } from "~/ui/overlays/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { ComposerImageThumbnail } from "./attachments/ComposerImageThumbnail";
import { attachVideoThumbnail, prepareVideoFirstFrame } from "~/lib/videoFirstFrame";

interface ComposerImageAttachment extends Omit<ChatImageAttachment, "previewUrl"> {
  previewUrl: string;
  file: File;
}

interface ComposerFileAttachment extends Omit<ChatFileAttachment, "previewUrl"> {
  file: File | null;
  uploadedAttachmentId?: string;
  uploadEnvironmentId?: EnvironmentId;
}

type PreparingComposerImage = Pick<ComposerImageAttachment, "id" | "name" | "file">;
type PendingSnapShotAnimation = { id: string; source?: SnapShotSource | undefined };
type AttachmentImageView = ComponentType<{
  name: string;
  mimeType: string;
  src: string;
  alt: string;
  className: string;
}>;
type RegisterDestination = (id: string, frame: HTMLElement, source?: SnapShotSource) => () => void;

const RESTING_COMPOSER_IMAGE_THUMBNAIL_LIMIT = 3;

function getRestingComposerImagePreviewCounts(imageCount: number): {
  visibleCount: number;
  overflowCount: number;
} {
  const visibleCount = Math.min(imageCount, RESTING_COMPOSER_IMAGE_THUMBNAIL_LIMIT);
  return {
    visibleCount,
    overflowCount: Math.max(0, imageCount - visibleCount),
  };
}

function ComposerAttachmentUploadProgress({
  id,
  upload,
  fallback,
}: {
  id: string;
  upload: AttachmentUploadState | undefined;
  fallback?: string;
}) {
  return useAttachmentUploadProgress(id, upload) ?? fallback ?? null;
}

function ComposerImageFallback() {
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt("Image attachment")}
      className="flex size-full items-center justify-center p-3 text-(color:--ex-text-muted)"
    >
      <ImageIcon aria-hidden="true" className="size-4" />
    </span>
  );
}

function ComposerVideoThumbnail({ file }: { file: File }) {
  const setVideo = (video: HTMLVideoElement | null) => {
    if (!video) return;
    return attachVideoThumbnail(video, file);
  };

  return (
    <video
      ref={setVideo}
      muted
      playsInline
      preload="metadata"
      aria-hidden="true"
      onLoadedMetadata={(event) => prepareVideoFirstFrame(event.currentTarget)}
      className="pointer-events-none absolute inset-0 size-full object-cover"
    />
  );
}

function SnapShotAttachmentFrame({
  animationId,
  animationSource,
  arrival,
  animateArrival,
  registerDestination,
  className,
  ...props
}: ComponentProps<"div"> & {
  readonly animationId?: string | undefined;
  readonly animationSource?: SnapShotSource | undefined;
  readonly arrival?: boolean | undefined;
  readonly animateArrival?: boolean | undefined;
  readonly registerDestination?: RegisterDestination | undefined;
}) {
  const frameRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- scrolls the mounted tile into view and registers it as the SnapShot animation destination
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame || (!animationId && !arrival)) return;
    frame.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (!animationId) return;

    return registerDestination?.(animationId, frame, animationSource);
  }, [animationId, animationSource, arrival, registerDestination]);

  return (
    <div
      ref={frameRef}
      className={cn(
        animateArrival &&
          !animationId &&
          "origin-center transition-[opacity,scale] duration-300 ease-drawer starting:scale-95 starting:opacity-0 motion-reduce:transition-none motion-reduce:starting:scale-100 motion-reduce:starting:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

/** Image, SnapShot and video tiles above the composer editor. */
export function ComposerAttachmentMediaRow({
  expandedImages,
  preparingImages,
  videos,
  pendingSnapShotAnimations,
  pendingSnapShotIds,
  uncommittedSnapShotIds,
  nonPersistedImageIds,
  snapShotAnimations,
  supportsAttachmentUploads,
  maxFileAttachmentBytes,
  uploadsByImageId = {},
  onRetryUpload,
  onCopySnapshot,
  onOpenImage,
  onOpenVideo,
  AttachmentImage,
  SnapshotDetails,
  snapshotFrameClassName,
  isRecentSnapshot,
  registerDestination,
  onRemoveImage,
  onRemoveFile,
}: {
  readonly expandedImages: ReadonlyArray<ComposerImageAttachment>;
  readonly preparingImages: ReadonlyArray<PreparingComposerImage>;
  readonly videos: ReadonlyArray<ComposerFileAttachment>;
  readonly pendingSnapShotAnimations: ReadonlyArray<PendingSnapShotAnimation>;
  readonly pendingSnapShotIds: ReadonlyArray<string>;
  readonly uncommittedSnapShotIds: ReadonlyArray<string>;
  readonly nonPersistedImageIds: ReadonlyArray<string>;
  readonly snapShotAnimations: boolean;
  readonly supportsAttachmentUploads: boolean;
  readonly maxFileAttachmentBytes: number | null;
  readonly uploadsByImageId?: Readonly<Record<string, AttachmentUploadState>>;
  readonly onRetryUpload?:
    | ((attachment: ComposerImageAttachment | ComposerFileAttachment) => void)
    | undefined;
  readonly onCopySnapshot?: (imageId: string) => Promise<void>;
  readonly onOpenImage: (imageId: string) => void;
  readonly onOpenVideo: (file: ComposerFileAttachment) => void;
  readonly AttachmentImage?: AttachmentImageView;
  readonly SnapshotDetails?: ComponentType<{
    source: SnapShotSource;
    onCopySnapshot?: (() => Promise<void>) | undefined;
    className?: string;
  }>;
  readonly snapshotFrameClassName?: string;
  readonly isRecentSnapshot?: (capturedAt: string) => boolean;
  readonly registerDestination?: RegisterDestination;
  readonly onRemoveImage: (imageId: string) => void;
  readonly onRemoveFile: (fileId: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const pendingSnapShotIdSet = new Set(pendingSnapShotIds);
  const nonPersistedImageIdSet = new Set(nonPersistedImageIds);
  return (
    <div
      className={cn(
        "mb-3 flex max-w-full gap-2",
        pendingSnapShotIds.length > 0 ||
          expandedImages.some((image) => image.source?.kind === "snap-shot")
          ? "snap-x snap-proximity overflow-x-auto overscroll-x-contain pb-1 scrollbar-thumb-(--ex-text)/18 scrollbar-track-transparent [scrollbar-width:thin] [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-3 [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-(--ex-text)/18 [&::-webkit-scrollbar-thumb]:bg-clip-content [&::-webkit-scrollbar-thumb:hover]:bg-(--ex-text)/28 [&::-webkit-scrollbar-track]:mx-1 [&::-webkit-scrollbar-track]:bg-transparent"
          : "flex-wrap",
      )}
    >
      {/* A preparing image renders through the same tile, keyed by the id its compressed image
          takes, so the thumbnail element survives the swap. */}
      {[
        ...expandedImages.map((image) => ({ image, ready: image })),
        ...preparingImages.map((image) => ({ image, ready: null })),
      ]
        .map(({ image, ready }) => {
          const upload =
            ready && supportsAttachmentUploads ? uploadsByImageId[image.id] : undefined;
          const source = ready?.source;
          const snapShotAnimationPending =
            source?.kind === "snap-shot" && pendingSnapShotIdSet.has(image.id);
          const snapShotArrival =
            source?.kind === "snap-shot" && (isRecentSnapshot?.(source.capturedAt) ?? false);
          return (
            <SnapShotAttachmentFrame
              key={image.id}
              data-chat-composer-expanded-image="true"
              aria-hidden={snapShotAnimationPending || undefined}
              inert={snapShotAnimationPending || undefined}
              arrival={snapShotArrival}
              registerDestination={registerDestination}
              animateArrival={snapShotAnimations && !snapShotAnimationPending && snapShotArrival}
              animationId={snapShotAnimationPending ? image.id : undefined}
              animationSource={snapShotAnimationPending ? source : undefined}
              className={cn(
                "group/attachment shrink-0 snap-start bg-(--ex-surface)",
                source?.kind === "snap-shot"
                  ? (snapshotFrameClassName ??
                      "relative h-16 w-16 overflow-hidden rounded-(--ex-radius-row)")
                  : "relative h-16 w-16 overflow-hidden rounded-lg border border-(--ex-border)/80",
                snapShotAnimationPending && "invisible",
              )}
            >
              {!ready || ready.previewUrl ? (
                <button
                  type="button"
                  className={cn("h-full w-full", ready && "cursor-zoom-in")}
                  aria-label={gt("Preview {name}", { name: image.name })}
                  disabled={!ready}
                  onClick={() => onOpenImage(image.id)}
                >
                  <ComposerImageThumbnail
                    file={image.file}
                    alt={image.name}
                    className="h-full w-full object-cover"
                    fallback={
                      ready &&
                      AttachmentImage &&
                      isHeicImageFile({ name: ready.name, type: ready.mimeType }) ? (
                        <AttachmentImage
                          name={ready.name}
                          mimeType={ready.mimeType}
                          src={ready.previewUrl}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <ComposerImageFallback />
                      )
                    }
                  />
                </button>
              ) : (
                <ComposerImageFallback />
              )}
              {source?.kind === "snap-shot" && SnapshotDetails ? (
                <SnapshotDetails
                  source={source}
                  onCopySnapshot={
                    ready && onCopySnapshot ? () => onCopySnapshot(ready.id) : undefined
                  }
                  className={cn(
                    upload?.status === "uploading" && "bottom-4",
                    upload?.status === "failed" && "bottom-8",
                  )}
                />
              ) : null}
              {nonPersistedImageIdSet.has(image.id) && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        role="img"
                        aria-label={gt("Draft attachment may not persist")}
                        className="absolute left-1 top-1 inline-flex items-center justify-center rounded bg-(--ex-surface)/85 p-0.5 text-(color:--ex-warning)"
                      >
                        <CircleAlertIcon className="size-3" />
                      </span>
                    }
                  />
                  <TooltipPopup side="top">
                    <T>
                      Draft attachment could not be saved locally and may be lost on navigation.
                    </T>
                  </TooltipPopup>
                </Tooltip>
              )}
              {(!ready || upload?.status === "uploading") && (
                <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-(--ex-surface)/85 px-1 text-center text-3xs text-(color:--ex-text)">
                  {upload?.status === "uploading" ? (
                    <ComposerAttachmentUploadProgress id={image.id} upload={upload} />
                  ) : (
                    gt("Preparing", {
                      $context: "attachment status while an image is being processed",
                    })
                  )}
                </span>
              )}
              {ready && upload?.status === "failed" && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="glass"
                        size="icon-xs"
                        className="absolute bottom-1 left-1"
                        onClick={() => onRetryUpload?.(ready)}
                        disabled={!onRetryUpload}
                        aria-label={gt("Retry upload for {name}", { name: image.name })}
                      />
                    }
                  >
                    <RefreshIcon />
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    {attachmentUploadFailureText(upload, messages)}
                  </TooltipPopup>
                </Tooltip>
              )}
              <span
                className={cn(
                  "absolute right-1 top-1 flex",
                  source?.kind === "snap-shot" &&
                    "opacity-0 transition-opacity pointer-coarse:opacity-100 group-hover/attachment:opacity-100 group-focus-within/attachment:opacity-100",
                )}
              >
                <Button
                  variant="glass"
                  size="icon-xs"
                  onClick={() => onRemoveImage(image.id)}
                  aria-label={gt("Remove {name}", { name: image.name })}
                >
                  <XIcon />
                </Button>
              </span>
            </SnapShotAttachmentFrame>
          );
        })
        .concat(
          uncommittedSnapShotIds.map((captureId) => (
            <SnapShotAttachmentFrame
              key={captureId}
              aria-hidden="true"
              animationId={captureId}
              registerDestination={registerDestination}
              animationSource={
                pendingSnapShotAnimations.find((capture) => capture.id === captureId)?.source
              }
              className={cn(
                snapshotFrameClassName ??
                  "relative h-16 w-16 overflow-hidden rounded-(--ex-radius-row)",
                "invisible shrink-0 snap-start bg-(--ex-surface)",
              )}
            />
          )),
        )}
      {videos.map((file) => {
        const fileCanUpload =
          supportsAttachmentUploads &&
          maxFileAttachmentBytes !== null &&
          file.sizeBytes <= maxFileAttachmentBytes;
        const upload = fileCanUpload ? uploadsByImageId[file.id] : undefined;
        return (
          <div
            key={file.id}
            className="relative h-16 w-16 shrink-0 snap-start overflow-hidden rounded-lg border border-(--ex-border)/80 bg-(--ex-action-bg)"
          >
            <button
              type="button"
              className="flex h-full w-full cursor-zoom-in flex-col items-center justify-center gap-1 px-1 text-(color:--ex-action-fg)"
              aria-label={gt("Play {name}", { name: file.name })}
              onClick={() => onOpenVideo(file)}
            >
              {file.file && (
                <>
                  <ComposerVideoThumbnail file={file.file} />
                  <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-(--ex-action-bg)/70 via-(--ex-action-bg)/10 to-(--ex-action-bg)/10" />
                </>
              )}
              <PlayIcon className="relative z-10 size-4 fill-current drop-shadow-md" />
            </button>
            {upload?.status === "uploading" && (
              <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-(--ex-surface)/85 px-1 text-center text-3xs text-(color:--ex-text)">
                <ComposerAttachmentUploadProgress id={file.id} upload={upload} />
              </span>
            )}
            {upload?.status === "failed" && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="glass"
                      size="icon-xs"
                      className="absolute bottom-1 left-1"
                      onClick={() => onRetryUpload?.(file)}
                      disabled={!onRetryUpload}
                      aria-label={gt("Retry upload for {name}", { name: file.name })}
                    />
                  }
                >
                  <RefreshIcon />
                </TooltipTrigger>
                <TooltipPopup side="top">
                  {attachmentUploadFailureText(upload, messages)}
                </TooltipPopup>
              </Tooltip>
            )}
            <Button
              variant="glass"
              size="icon-xs"
              className="absolute right-1 top-1"
              onClick={() => onRemoveFile(file.id)}
              aria-label={gt("Remove {name}", { name: file.name })}
            >
              <XIcon />
            </Button>
          </div>
        );
      })}
    </div>
  );
}

/** Non-media file attachments, listed under the media row. */
export function ComposerAttachmentFileList({
  files,
  supportsAttachmentUploads,
  maxFileAttachmentBytes,
  fileStagingLimit,
  uploadsByImageId = {},
  onRetryUpload,
  needsReattach: fileNeedsReattach,
  onPreviewFile,
  onRemoveFile,
}: {
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly supportsAttachmentUploads: boolean;
  readonly maxFileAttachmentBytes: number | null;
  readonly fileStagingLimit: number | null;
  readonly uploadsByImageId?: Readonly<Record<string, AttachmentUploadState>>;
  readonly onRetryUpload?: ((file: ComposerFileAttachment) => void) | undefined;
  readonly needsReattach: (file: ComposerFileAttachment) => boolean;
  readonly onPreviewFile: (fileId: string) => void;
  readonly onRemoveFile: (fileId: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <div className="mb-3 flex flex-col gap-1">
      {files.map((file) => {
        const fileCanUpload =
          supportsAttachmentUploads &&
          maxFileAttachmentBytes !== null &&
          file.sizeBytes <= maxFileAttachmentBytes;
        const upload = fileCanUpload ? uploadsByImageId[file.id] : undefined;
        const needsReattach = fileNeedsReattach(file);
        const canReattachFile = fileStagingLimit !== null && file.sizeBytes <= fileStagingLimit;
        return (
          <div
            key={file.id}
            className="flex min-w-0 items-center gap-2 py-1 text-sm text-(color:--ex-text)"
          >
            <FileIcon aria-hidden className="size-4 text-(color:--ex-text-muted)" />
            <button
              type="button"
              disabled={needsReattach}
              className="min-w-0 flex-1 truncate text-left hover:underline focus-visible:outline-2"
              onClick={() => onPreviewFile(file.id)}
            >
              {file.name}
            </button>
            <span className="shrink-0 text-xs text-(color:--ex-text-muted)">
              {needsReattach ? (
                canReattachFile ? (
                  gt("Attach again")
                ) : (
                  gt("Remove to send")
                )
              ) : upload?.status === "uploading" ? (
                <ComposerAttachmentUploadProgress
                  id={file.id}
                  upload={upload}
                  fallback={formatAttachmentSize(file.sizeBytes, messages)}
                />
              ) : (
                formatAttachmentSize(file.sizeBytes, messages)
              )}
            </span>
            {!needsReattach && upload?.status === "failed" ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => onRetryUpload?.(file)}
                      disabled={!onRetryUpload}
                      aria-label={gt("Retry upload for {name}", { name: file.name })}
                    />
                  }
                >
                  <RefreshIcon />
                </TooltipTrigger>
                <TooltipPopup side="top">
                  {attachmentUploadFailureText(upload, messages)}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onRemoveFile(file.id)}
              aria-label={gt("Remove {name}", { name: file.name })}
            >
              <XIcon />
            </Button>
          </div>
        );
      })}
    </div>
  );
}

export function ComposerFilePreviewDialog({
  file,
  onRemove,
  onPreviewFileIdChange,
  renderPreview,
}: {
  readonly file: ComposerFileAttachment;
  readonly onRemove: (fileId: string) => void;
  readonly onPreviewFileIdChange: (fileId: string | null) => void;
  readonly renderPreview: (actions: { onRemove: () => void; onClose: () => void }) => ReactNode;
}) {
  const onClose = () => onPreviewFileIdChange(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup
        data-chat-composer-floating-layer="true"
        className="h-[min(85vh,52rem)] max-w-4xl overflow-hidden"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{file.name}</DialogTitle>
        {renderPreview({
          onRemove: () => {
            onRemove(file.id);
            onClose();
          },
          onClose,
        })}
      </DialogPopup>
    </Dialog>
  );
}

/** Thumbnails beside the single-line prompt while the composer rests. */
export function ComposerRestingImagePreviews({
  images,
  onOpenImage,
  AttachmentImage,
  onShowMore,
}: {
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly onOpenImage: (imageId: string) => void;
  readonly AttachmentImage?: AttachmentImageView;
  readonly onShowMore: () => void;
}) {
  const gt = useGT();
  const counts = getRestingComposerImagePreviewCounts(images.length);
  const visibleImages = images.slice(0, counts.visibleCount);
  return (
    <div data-chat-composer-resting-images="true" className="flex shrink-0 items-center gap-1 ps-1">
      {visibleImages.map((image) => (
        <button
          key={image.id}
          type="button"
          className="relative size-7 shrink-0 cursor-zoom-in overflow-hidden rounded-md border border-(--ex-border)/70 bg-(--ex-surface-subtle)/60"
          aria-label={gt("Preview {name}", { name: image.name })}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onOpenImage(image.id)}
        >
          {image.previewUrl ? (
            <ComposerImageThumbnail
              file={image.file}
              alt=""
              className="size-full object-cover"
              fallback={
                AttachmentImage && isHeicImageFile({ name: image.name, type: image.mimeType }) ? (
                  <AttachmentImage
                    name={image.name}
                    mimeType={image.mimeType}
                    src={image.previewUrl}
                    alt=""
                    className="size-full object-cover"
                  />
                ) : (
                  <FileIcon aria-hidden className="m-auto size-3.5 text-(color:--ex-text-muted)" />
                )
              }
            />
          ) : (
            <FileIcon aria-hidden className="m-auto size-3.5 text-(color:--ex-text-muted)" />
          )}
        </button>
      ))}
      {counts.overflowCount > 0 ? (
        <button
          type="button"
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-(--ex-border)/70 bg-(--ex-surface-subtle)/60 font-medium text-(color:--ex-text-muted) text-xs tabular-nums outline-none hover:bg-(--ex-surface-subtle) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) focus-visible:ring-offset-1 focus-visible:ring-offset-(--ex-surface)"
          aria-label={gt(
            "{count, plural, one {Show {count} more image attachments} other {Show {count} more image attachments}}",
            {
              count: counts.overflowCount,
            },
          )}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onShowMore}
        >
          +{counts.overflowCount}
        </button>
      ) : null}
    </div>
  );
}

/** Attachments of the queued message being edited; they are already uploaded. */
export function ComposerQueuedAttachmentRow({
  attachments,
  onRemove,
}: {
  readonly attachments: ReadonlyArray<{
    readonly attachment: ChatAttachment;
    readonly url: string | null;
  }>;
  readonly onRemove: (attachmentId: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="mb-3 flex flex-wrap gap-2">
      {attachments.map(({ attachment, url }) => (
        <div
          key={attachment.id}
          className="relative h-16 w-16 overflow-hidden rounded-lg border border-(--ex-border)/80 bg-(--ex-surface)"
        >
          {attachment.type === "image" && url ? (
            <img src={url} alt={attachment.name} className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center px-1 text-center text-3xs text-(color:--ex-text-muted)">
              {attachment.name}
            </div>
          )}
          <Button
            variant="glass"
            size="icon-xs"
            className="absolute right-1 top-1"
            onClick={() => onRemove(attachment.id)}
            aria-label={gt("Remove {name}", { name: attachment.name })}
          >
            <XIcon />
          </Button>
        </div>
      ))}
    </div>
  );
}

// Kept outside the composer footer: on mobile the picker blurs the editor and the
// footer unmounts, and a detached input never delivers its change event.
export function ComposerAttachInput({
  ref,
  addComposerAttachments,
  focusComposer,
}: {
  readonly ref: Ref<HTMLInputElement>;
  readonly addComposerAttachments: (files: File[]) => Promise<boolean>;
  readonly focusComposer: () => void;
}) {
  return (
    <input
      ref={ref}
      type="file"
      multiple
      className="hidden"
      onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        // Inserting a chip refocuses the editor after the draft renders;
        // focusing synchronously here would report the editor's stale text
        // over the prompt that was just written.
        void addComposerAttachments(files).then((inserted) => {
          if (!inserted) focusComposer();
        });
      }}
    />
  );
}

export function ComposerAttachButton({ onOpenPicker }: { readonly onOpenPicker: () => void }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onPointerDown={(event) => event.preventDefault()}
            onClick={onOpenPicker}
            aria-label={gt("Attach files")}
          />
        }
      >
        {/* The clip's weight sits in its upper loop; 1px down reads as centered on the row. */}
        <PaperclipIcon className="translate-y-px" />
      </TooltipTrigger>
      <TooltipPopup>
        <T>Attach files</T>
      </TooltipPopup>
    </Tooltip>
  );
}

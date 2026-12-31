import { parseComposerContextHref } from "@exodus/shared/composerContextReferences";
import { chatMarkdownImageSource } from "@exodus/shared/markdownHast";
import { shouldRenderMarkdownImageAsFileLink } from "@exodus/shared/markdownLinks";
import { mediaKindFromPath } from "@exodus/shared/mediaPreview";
import {
  classifyMarkdownImageSource,
  markdownImageSourceFragment,
  mediaFileReference,
  mediaUrlReference,
} from "@exodus/client-runtime/content";
import { sourceControlClients } from "@exodus/client-runtime/workspace/source-control/forge/clients";
import { SOURCE_CONTROL_MEDIA_ASSET } from "@exodus/contracts/content";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { Element as HastElement } from "hast";
import { msg, useGT, useMessages } from "gt-react";
import {
  createContext,
  memo,
  use,
  useState,
  useRef,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/ui/cn";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { ImageProgressVisual } from "~/ui/surfaces/ImageProgressVisual";
import { decodeVisibleImage, type ImageDecodeRequest } from "~/ui/surfaces/imageDecode";
import { Warning } from "~/ui/icons";
import { Dialog, DialogPopup, DialogTitle } from "~/ui/overlays/dialog";

import {
  MarkdownHostContext,
  type ConversationAssetResource,
} from "../pipeline/markdownHostContext";
import {
  markdownImageGallery,
  markdownImageItems,
  resolveExternalHttpHost,
  resolveProtocolRelativeMediaHref,
  type ConversationImagePreview,
  type ConversationMediaActionSource,
} from "../pipeline/markdownImageGallery";

export type MediaActionSource = ConversationMediaActionSource;

const CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME = "max-w-[min(100%,30rem)]";
const CHAT_MARKDOWN_MEDIA_BOUNDS_CLASS_NAME = cn(
  "max-h-[30rem]",
  CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME,
);
const CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME = "inline-block!";
const CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME =
  "rounded-(--ex-radius-row) border border-(--ex-border)";
const CHAT_MARKDOWN_IMAGE_SIZE_CLASS_NAME = cn(
  "h-auto w-auto object-contain",
  CHAT_MARKDOWN_MEDIA_BOUNDS_CLASS_NAME,
);

export function markdownImageCopy(alt: string, src: string, title: string | undefined): string {
  const escapedAlt = alt.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
  const titleSuffix =
    title === undefined ? "" : ` "${title.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  return `![${escapedAlt}](${markdownDestination(src)}${titleSuffix})`;
}

// Raw HTML sources keep spaces and parentheses that a bare Markdown destination cannot hold.
function markdownDestination(src: string): string {
  if (!/[\s<>()]/.test(src)) return src;
  const escaped = src
    .replaceAll("\\", "\\\\")
    .replaceAll("<", "\\<")
    .replaceAll(">", "\\>")
    .replaceAll("\n", "%0A")
    .replaceAll("\r", "%0D");
  return `<${escaped}>`;
}

function parseImageDimension(value: string | number | undefined): number {
  return Number(typeof value === "string" ? value.trim().replace(/px$/i, "") : value);
}

/**
 * `maxHeightRem` folds a height cap into the width bound: `max-height` alone
 * would not feed back through `aspect-ratio` once `width` is definite, so a
 * tall image would keep a box wider than the picture it draws.
 */
function authoredImageSizeStyle(
  width: string | number | undefined,
  height: string | number | undefined,
  maxHeightRem = 30,
): CSSProperties | undefined {
  const parsedWidth = parseImageDimension(width);
  const parsedHeight = parseImageDimension(height);
  const hasWidth = Number.isFinite(parsedWidth) && parsedWidth > 0;
  const hasHeight = Number.isFinite(parsedHeight) && parsedHeight > 0;
  if (hasWidth && hasHeight) {
    return {
      width: parsedWidth,
      height: "auto",
      aspectRatio: `${parsedWidth} / ${parsedHeight}`,
      maxWidth: `min(100%, 30rem, ${(maxHeightRem * parsedWidth) / parsedHeight}rem)`,
    };
  }
  if (hasWidth) return { maxWidth: `min(100%, 30rem, ${parsedWidth}px)` };
  if (hasHeight) return { maxHeight: `min(30rem, ${parsedHeight}px)` };
  return undefined;
}

const CHAT_MARKDOWN_WORKSPACE_IMAGE_CLASS_NAME = cn(
  CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
  CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
);
export const MarkdownLinkContext = createContext(false);
/** The thread's workspace mutation id, so a host image the agent rewrites gets a fresh URL. */
export const WorkspaceMutationIdContext = createContext<string | null | undefined>(undefined);

function expandableMarkdownImageProps(
  onImageExpand: ((preview: ConversationImagePreview) => void) | undefined,
  alt: string,
  resolve: MessageResolver,
) {
  if (!onImageExpand) return {};
  const previewName = alt.trim();
  const expand = (event: ReactMouseEvent | ReactKeyboardEvent) => {
    if (event.currentTarget.closest("a")) return;
    event.preventDefault();
    event.stopPropagation();
    const item = markdownImageItems.get(event.currentTarget);
    if (item) onImageExpand(markdownImageGallery(event.currentTarget, item));
  };
  return {
    role: "button" as const,
    tabIndex: 0,
    "aria-label": previewName
      ? resolve(msg("Preview {name}", { name: previewName }))
      : resolve(msg("Preview image")),
    onClick: expand,
    onKeyDown: (event: ReactKeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") expand(event);
    },
  };
}

function ChatMarkdownMediaUnavailableLabel(props: {
  readonly alt: string;
  readonly kind?: "image" | "video" | "audio" | undefined;
  readonly detail?: string | undefined;
}) {
  const gt = useGT();
  const label =
    props.kind === "audio"
      ? gt("Audio unavailable")
      : props.kind === "video"
        ? gt("Video unavailable")
        : gt("Image unavailable");
  return (
    <span data-thread-find-ignore className="inline-flex items-center gap-1.5">
      <Warning aria-hidden className="size-3.5 shrink-0" />
      {[label, props.alt, props.detail].filter(Boolean).join(" · ")}
    </span>
  );
}

function ChatMarkdownImageFallback(props: {
  readonly alt: string;
  readonly copyMarkdown?: string | undefined;
  readonly kind?: "image" | "video" | "audio";
  readonly actionsSource?: MediaActionSource | undefined;
  readonly detail?: string | undefined;
}) {
  const host = use(MarkdownHostContext);
  const content = (
    <span
      data-markdown-copy={props.copyMarkdown}
      className={cn(
        CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
        "rounded-(--ex-radius-control) border border-(--ex-border) bg-(--ex-surface-subtle) px-2 py-1 text-xs text-(color:--ex-text-muted)",
      )}
    >
      <ChatMarkdownMediaUnavailableLabel alt={props.alt} kind={props.kind} detail={props.detail} />
    </span>
  );
  if (props.actionsSource && host?.renderMediaActions) {
    return host.renderMediaActions({ source: props.actionsSource, children: content });
  }
  return content;
}

const CHAT_MARKDOWN_IMAGE_FRAME_CLASS_NAME = cn(
  "aspect-video w-full overflow-hidden bg-(--ex-surface-subtle)",
  CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME,
  CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
);

function StandaloneImageFrame({
  src,
  settled,
  hasPreviousImage,
  failed,
  style,
  id,
  copyMarkdown,
  mode,
  image,
  fallback,
}: {
  readonly src: string | null;
  readonly settled: boolean;
  readonly hasPreviousImage: boolean;
  readonly failed: boolean;
  readonly style?: CSSProperties | undefined;
  readonly id?: string | undefined;
  readonly copyMarkdown?: string | undefined;
  readonly mode: "loading" | "generating";
  readonly image: ReactNode;
  readonly fallback: ReactNode;
}) {
  const gt = useGT();
  const reduced = useExodusReducedMotion();
  const [revealedSrc, setRevealedSrc] = useState<string | null>(null);
  const refreshing = !settled && hasPreviousImage;
  const revealing = settled && !reduced && revealedSrc === null;
  const phase = failed
    ? "error"
    : refreshing
      ? "refreshing"
      : !settled
        ? "loading"
        : revealing
          ? "revealing"
          : "ready";
  return (
    <span
      id={src === null || failed ? id : undefined}
      data-markdown-copy={settled ? undefined : copyMarkdown}
      className={cn(
        CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
        "relative max-w-full",
        !settled && !refreshing && CHAT_MARKDOWN_IMAGE_FRAME_CLASS_NAME,
      )}
      style={style}
      data-slot="chat-image-frame"
      data-image-phase={phase}
      data-image-mode={mode}
      {...(failed
        ? { role: "alert" as const }
        : !settled && !refreshing
          ? {
              role: "status" as const,
              "aria-label": mode === "generating" ? gt("Generating image") : gt("Loading image"),
            }
          : {})}
      onAnimationEnd={(event) => {
        if (
          event.target instanceof HTMLImageElement &&
          event.animationName === "ex-image-wash-in" &&
          src !== null
        )
          setRevealedSrc(src);
      }}
    >
      {failed ? fallback : image}
      {!failed && ((!settled && !refreshing) || revealing) && <ImageProgressVisual mode={mode} />}
    </span>
  );
}

/**
 * Callers key this on the file's identity, not its URL: a re-signed URL for
 * the same file keeps the decoded image on screen while the new bytes arrive,
 * and a different file starts from the slot again.
 */
export function ChatMarkdownImage(props: {
  readonly src: string | null;
  readonly sourceFailed?: boolean | undefined;
  readonly unavailableDetail?: string | undefined;
  readonly alt: string;
  readonly copyMarkdown: string | undefined;
  readonly standalone: boolean;
  readonly pendingVisualMode?: "loading" | "generating" | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly imageProps?:
    | Omit<ComponentProps<"img">, "src" | "alt" | "className" | "style">
    | undefined;
  readonly actionsSource: MediaActionSource;
  readonly originalUrl?: string | undefined;
  readonly onImageExpand?: ((preview: ConversationImagePreview) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const host = use(MarkdownHostContext);
  const inLink = use(MarkdownLinkContext);
  const onImageExpand = inLink ? undefined : props.onImageExpand;
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const decoding = useRef<ImageDecodeRequest | null>(null);
  const src = props.src ?? loadedSrc;
  const failed = props.sourceFailed === true || (src !== null && failedSrc === src);
  const settled = src !== null && !failed && (!props.standalone || loadedSrc === src);
  // onLoad alone does not mean pixels are ready to paint when decoding is async.
  // A cached image follows the exact same reveal path, rather than bypassing it.
  const settleDecodedImage = (image: HTMLImageElement, loadingSrc: string) => {
    if (loadedSrc === loadingSrc) return;
    decodeVisibleImage(decoding, image, loadingSrc, () => {
      setLoadedSrc(loadingSrc);
      setFailedSrc(null);
    });
  };
  const markLoadedIfComplete = (image: HTMLImageElement | null) => {
    if (!image) return;
    if (image.complete && image.naturalWidth > 0 && src !== null) settleDecodedImage(image, src);
    markdownImageItems.set(image, {
      src,
      name: props.alt.trim() || "image",
      actionsSource: props.actionsSource,
      ...(props.originalUrl ? { originalUrl: props.originalUrl } : {}),
    });
  };
  const imageEvents = (loadingSrc: string) => ({
    onLoad: (event: React.SyntheticEvent<HTMLImageElement>) =>
      settleDecodedImage(event.currentTarget, loadingSrc),
    onError: () => {
      if (decoding.current?.identity === loadingSrc) decoding.current = null;
      setFailedSrc(loadingSrc);
      setLoadedSrc(null);
    },
  });

  const wrapActions = (node: React.ReactNode) =>
    host?.renderMediaActions
      ? host.renderMediaActions({ source: props.actionsSource, children: node })
      : node;

  const image =
    src !== null && !failed ? (
      <img
        {...props.imageProps}
        ref={markLoadedIfComplete}
        src={src}
        alt={props.alt}
        data-markdown-copy={settled ? props.copyMarkdown : undefined}
        decoding="async"
        loading="lazy"
        draggable={false}
        aria-hidden={(!settled && loadedSrc === null) || undefined}
        data-image-settled={(props.standalone && settled) || undefined}
        className={cn(
          CHAT_MARKDOWN_IMAGE_SIZE_CLASS_NAME,
          props.className,
          settled && onImageExpand && "cursor-zoom-in",
        )}
        style={props.style}
        {...expandableMarkdownImageProps(settled ? onImageExpand : undefined, props.alt, m)}
        {...imageEvents(src)}
      />
    ) : null;
  if (props.standalone) {
    return wrapActions(
      <StandaloneImageFrame
        src={src}
        settled={settled}
        hasPreviousImage={loadedSrc !== null}
        failed={failed}
        style={props.style}
        id={props.imageProps?.id}
        copyMarkdown={props.copyMarkdown}
        mode={props.pendingVisualMode ?? "loading"}
        image={image}
        fallback={
          <span className="flex size-full items-center justify-center p-2 text-center text-xs text-(color:--ex-text-muted)">
            <ChatMarkdownMediaUnavailableLabel alt={props.alt} detail={props.unavailableDetail} />
          </span>
        }
      />,
    );
  }
  if (settled) return wrapActions(image);
  return failed ? (
    <ChatMarkdownImageFallback
      alt={props.alt}
      copyMarkdown={props.copyMarkdown}
      actionsSource={props.actionsSource}
      detail={props.unavailableDetail}
    />
  ) : (
    <span
      id={props.imageProps?.id}
      data-markdown-copy={props.copyMarkdown}
      role="status"
      aria-label={gt("Loading image")}
      className={CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME}
    />
  );
}

export function ChatMarkdownVideo(props: {
  readonly src: string | null;
  readonly alt: string;
  readonly copyMarkdown: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly sourceFailed?: boolean | undefined;
  readonly unavailableDetail?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly mediaIdentity?: string | undefined;
  readonly actionsSource?: MediaActionSource | undefined;
  readonly onRetry?: (() => Promise<unknown>) | undefined;
}) {
  const host = use(MarkdownHostContext);
  const className = cn(
    CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
    CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME,
    "w-full",
  );
  const videoClassName = cn(
    CHAT_MARKDOWN_MEDIA_BOUNDS_CLASS_NAME,
    CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
  );
  if (host?.renderVideoPlayer) {
    return host.renderVideoPlayer({
      src: props.src,
      sourceFailed: props.sourceFailed,
      unavailableDetail: props.unavailableDetail,
      label: props.alt,
      originalUrl: props.originalUrl,
      style: props.style,
      copyMarkdown: props.copyMarkdown,
      className,
      videoClassName,
      onRetry: props.onRetry,
      actionsSource: props.actionsSource,
    });
  }
  if (props.sourceFailed || props.src === null) {
    return (
      <ChatMarkdownImageFallback
        alt={props.alt}
        copyMarkdown={props.copyMarkdown}
        kind="video"
        detail={props.unavailableDetail}
      />
    );
  }
  return (
    <video
      src={props.src}
      controls
      aria-label={props.alt || undefined}
      data-markdown-copy={props.copyMarkdown}
      className={cn(className, videoClassName)}
      style={props.style}
    />
  );
}

function assetMediaActionsSource(input: {
  readonly environmentId: EnvironmentId;
  readonly resource: ConversationAssetResource;
  readonly kind: "image" | "video";
  readonly name: string;
  readonly src: string | null;
  readonly workspaceRoot?: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly downloadable?: boolean | undefined;
  readonly onOpenFile?: ((relativePath: string) => void) | undefined;
}): MediaActionSource {
  const { environmentId, resource } = input;
  const path =
    resource._tag === "media-file"
      ? resource.path
      : resource._tag === "workspace-file" && input.workspaceRoot
        ? `${input.workspaceRoot.replace(/[\\/]+$/, "")}/${resource.path}`
        : undefined;
  const reference = path
    ? mediaFileReference(path, input.workspaceRoot)
    : input.originalUrl
      ? mediaUrlReference(input.originalUrl)
      : undefined;
  const relativePath = reference?.kind === "file" ? reference.relativePath : undefined;
  const { onOpenFile } = input;
  return {
    kind: input.kind,
    name: input.name,
    src: input.src,
    ...(input.downloadable === false ? {} : { asset: { environmentId, resource } }),
    ...(reference ? { reference } : {}),
    ...(relativePath &&
    onOpenFile &&
    (resource._tag === "media-file" || resource._tag === "workspace-file")
      ? { onOpenFile: () => onOpenFile(relativePath) }
      : {}),
  };
}

export const ChatMarkdownAssetImage = memo(function ChatMarkdownAssetImage(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: ConversationAssetResource;
  readonly kind?: "image" | "video";
  readonly alt: string;
  readonly copyMarkdown?: string;
  readonly srcFragment?: string;
  readonly standalone?: boolean | undefined;
  readonly maxHeightRem?: number | undefined;
  readonly style?: CSSProperties | undefined;
  readonly className?: string | undefined;
  readonly imageProps?:
    | Omit<ComponentProps<"img">, "src" | "alt" | "className" | "style">
    | undefined;
  readonly originalUrl?: string | undefined;
  readonly framed?: boolean | undefined;
  readonly fallbackSrc?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly workspaceMutationId?: string | null | undefined;
  readonly onImageExpand?: ((preview: ConversationImagePreview) => void) | undefined;
}) {
  const host = use(MarkdownHostContext);
  const threadWorkspaceMutationId = use(WorkspaceMutationIdContext);
  const workspaceMutationId = props.workspaceMutationId ?? threadWorkspaceMutationId;

  if (host?.renderAssetMedia) {
    return host.renderAssetMedia({
      ...props,
      workspaceMutationId,
    });
  }

  const src =
    props.fallbackSrc === undefined ? null : props.fallbackSrc + (props.srcFragment ?? "");
  const actionsSource = assetMediaActionsSource({
    environmentId: props.environmentId,
    resource: props.resource,
    kind: props.kind ?? "image",
    name: props.alt || (props.kind ?? "image"),
    src,
    workspaceRoot: props.workspaceRoot,
    originalUrl: props.originalUrl,
    downloadable: props.fallbackSrc === undefined,
  });

  if (props.kind === "video") {
    return (
      <ChatMarkdownVideo
        src={src}
        sourceFailed={src === null}
        alt={props.alt}
        copyMarkdown={props.copyMarkdown}
        originalUrl={props.originalUrl}
        style={props.style}
        mediaIdentity={JSON.stringify([props.environmentId, props.resource, props.srcFragment])}
        actionsSource={actionsSource}
      />
    );
  }

  return (
    <ChatMarkdownImage
      key={JSON.stringify([props.environmentId, props.resource, props.srcFragment])}
      src={src}
      sourceFailed={src === null}
      alt={props.alt}
      copyMarkdown={props.copyMarkdown}
      standalone={props.standalone ?? true}
      className={cn(
        props.framed === false ? undefined : CHAT_MARKDOWN_WORKSPACE_IMAGE_CLASS_NAME,
        props.className,
      )}
      style={props.style}
      imageProps={props.imageProps}
      actionsSource={actionsSource}
      originalUrl={props.originalUrl}
      onImageExpand={props.onImageExpand}
    />
  );
});

export function DefaultMarkdownImageDialog(props: {
  readonly preview: ConversationImagePreview;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const current = props.preview.images[props.preview.index] ?? props.preview.images[0];
  if (!current || current.src === null) return null;
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup variant="media" showCloseButton={false} bottomStickOnMobile={false}>
        <DialogTitle className="sr-only">{gt("Expanded image preview")}</DialogTitle>
        <img
          src={current.src}
          alt={current.name}
          className="max-h-[80vh] max-w-[90vw] rounded-(--ex-radius-card) object-contain"
        />
      </DialogPopup>
    </Dialog>
  );
}

export function MarkdownMediaElement({
  node,
  title,
  src,
  alt,
  cwd,
  environmentId,
  imageBaseDir,
  threadRef,
  workspaceMutationId,
  resolvedTheme,
  sourceControlMedia,
  sourceControlMediaRepository,
  expandMedia,
  renderContextReference,
  renderFileLinkFromSource,
  ...props
}: Omit<ComponentProps<"img">, "node"> & {
  readonly node?: HastElement | undefined;
  readonly cwd: string | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly imageBaseDir?: string | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly workspaceMutationId?: string | null | undefined;
  readonly resolvedTheme: "light" | "dark";
  readonly sourceControlMedia: boolean;
  readonly sourceControlMediaRepository?: string | undefined;
  readonly expandMedia: (preview: ConversationImagePreview) => void;
  readonly renderContextReference?:
    | ((reference: { kind: string; contextId: string; label: string }) => ReactNode)
    | undefined;
  readonly renderFileLinkFromSource: (srcString: string, copyMarkdown: string) => ReactNode | null;
}) {
  const host = use(MarkdownHostContext);
  const imageExpand = use(MarkdownLinkContext) ? undefined : expandMedia;
  const contextReference = typeof src === "string" ? parseComposerContextHref(src) : null;
  if (contextReference) {
    const label = alt || contextReference.contextId;
    return renderContextReference ? (
      renderContextReference({ ...contextReference, label })
    ) : (
      <span>{label}</span>
    );
  }
  const { authoredSrc: srcString = "", classifiedSrc = "" } =
    chatMarkdownImageSource(node?.properties ?? { src }, resolvedTheme) ?? {};
  const markdownTitle = node?.properties?.dataMarkdownTitle;
  const standalone = node?.properties?.dataStandalone === true;
  const authoredTitle = typeof markdownTitle === "string" ? markdownTitle : title;
  const altText = alt ?? "";
  const copyMarkdown = markdownImageCopy(altText, srcString, authoredTitle);
  const { className, style: _style, width, height, ...imageProps } = props;
  const authoredSizeStyle = authoredImageSizeStyle(width, height);
  const imageSource = classifyMarkdownImageSource(classifiedSrc, imageBaseDir ?? cwd);
  const mediaKind = mediaKindFromPath(classifiedSrc);
  if (mediaKind === "audio") {
    const filePath = imageSource._tag === "WorkspaceFile" ? imageSource.path : null;
    const name =
      (filePath ?? classifiedSrc.split(/[?#]/, 1)[0] ?? "").split(/[\\/]/).at(-1) ||
      altText ||
      "Audio";
    if (imageSource._tag !== "Direct" && !(filePath && threadRef)) {
      return <ChatMarkdownImageFallback alt={altText} copyMarkdown={copyMarkdown} kind="audio" />;
    }
    if (host?.renderAudioPreview) {
      return host.renderAudioPreview({
        name,
        copyMarkdown,
        ...(filePath && threadRef
          ? { environmentId: threadRef.environmentId, threadRef, filePath }
          : imageSource._tag === "Direct"
            ? { directSrc: resolveProtocolRelativeMediaHref(imageSource.uri) }
            : {}),
      });
    }
    if (imageSource._tag === "Direct") {
      return (
        <audio
          controls
          src={resolveProtocolRelativeMediaHref(imageSource.uri)}
          data-markdown-copy={copyMarkdown}
        />
      );
    }
    return <ChatMarkdownImageFallback alt={altText} copyMarkdown={copyMarkdown} kind="audio" />;
  }
  if (shouldRenderMarkdownImageAsFileLink(imageSource, mediaKind)) {
    const fileChip = renderFileLinkFromSource(srcString, copyMarkdown);
    if (fileChip) return fileChip;
  }
  const kind = mediaKind ?? "image";
  const directUri = imageSource._tag === "Direct" ? imageSource.uri : null;
  const hostMediaUrl =
    directUri === null
      ? null
      : (sourceControlClients.mediaUrl(resolveProtocolRelativeMediaHref(directUri))?.fetchUrl ??
        null);
  if (
    sourceControlMedia &&
    cwd !== undefined &&
    environmentId !== null &&
    directUri !== null &&
    hostMediaUrl !== null
  ) {
    return (
      <ChatMarkdownAssetImage
        environmentId={environmentId}
        resource={{
          _tag: SOURCE_CONTROL_MEDIA_ASSET,
          cwd,
          url: hostMediaUrl,
          ...(sourceControlMediaRepository ? { repository: sourceControlMediaRepository } : {}),
        }}
        alt={altText}
        kind={kind}
        copyMarkdown={copyMarkdown}
        standalone={standalone}
        className={className}
        style={authoredSizeStyle}
        imageProps={imageProps}
        srcFragment={markdownImageSourceFragment(classifiedSrc)}
        originalUrl={resolveProtocolRelativeMediaHref(directUri)}
        framed={false}
        fallbackSrc={hostMediaUrl}
        onImageExpand={imageExpand}
      />
    );
  }
  if (imageSource._tag === "Direct") {
    const mediaSrc = resolveProtocolRelativeMediaHref(imageSource.uri);
    const originalUrl =
      resolveExternalHttpHost(imageSource.uri) !== null ? imageSource.uri : undefined;
    const reference = mediaUrlReference(imageSource.uri);
    const actionsSource: ConversationMediaActionSource = {
      kind,
      name: altText || kind,
      src: mediaSrc,
      ...(reference ? { reference } : {}),
    };
    if (kind === "video") {
      return (
        <ChatMarkdownVideo
          src={mediaSrc}
          alt={altText}
          copyMarkdown={copyMarkdown}
          originalUrl={originalUrl}
          style={authoredSizeStyle}
          actionsSource={actionsSource}
        />
      );
    }
    return (
      <ChatMarkdownImage
        key={mediaSrc}
        src={mediaSrc}
        alt={altText}
        copyMarkdown={copyMarkdown}
        standalone={standalone}
        className={className}
        style={authoredSizeStyle}
        imageProps={imageProps}
        actionsSource={actionsSource}
        originalUrl={originalUrl}
        onImageExpand={imageExpand}
      />
    );
  }
  if (imageSource._tag === "WorkspaceFile" && threadRef) {
    return (
      <ChatMarkdownAssetImage
        environmentId={threadRef.environmentId}
        resource={{
          _tag: "media-file",
          threadId: threadRef.threadId,
          path: imageSource.path,
          ...(imageSource.relative ? { hostOnly: true as const } : {}),
        }}
        alt={altText}
        kind={kind}
        copyMarkdown={copyMarkdown}
        srcFragment={markdownImageSourceFragment(classifiedSrc)}
        standalone={standalone}
        style={authoredSizeStyle}
        workspaceRoot={cwd}
        workspaceMutationId={workspaceMutationId}
        onImageExpand={imageExpand}
      />
    );
  }
  return <ChatMarkdownImageFallback alt={altText} copyMarkdown={copyMarkdown} kind={kind} />;
}

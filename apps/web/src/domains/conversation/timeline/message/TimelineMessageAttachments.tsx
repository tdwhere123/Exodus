import type { ChatAttachment } from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { lazy, Suspense, use, useRef, useState } from "react";
import { ImageProgressVisual } from "~/ui/surfaces/ImageProgressVisual";
import { decodeVisibleImage, type ImageDecodeRequest } from "~/ui/surfaces/imageDecode";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";

import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { FileSurfaceLoading } from "~/domains/files/preview-core/fileSurfaceChrome";
import { AttachmentImage } from "~/domains/files/preview-core/media/AttachmentImage";
import { File } from "~/ui/icons";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";

import { BrowserDocumentFrame } from "../../html-frame/BrowserDocumentFrame";
import ChatMarkdown from "../../markdown/blocks/ChatMarkdown";
import { DefaultMarkdownImageDialog } from "../../markdown/blocks/ChatMarkdownMedia";
import { MarkdownHostContext } from "../../markdown/pipeline/markdownHostContext";

const AttachmentFilePreview = lazy(() =>
  import("~/domains/files/preview-core/AttachmentFilePreview").then((module) => ({
    default: module.AttachmentFilePreview,
  })),
);

function AttachmentPreview({
  attachment,
  environmentId,
  cwd,
}: {
  readonly attachment: ChatAttachment;
  readonly environmentId: EnvironmentId | null;
  readonly cwd?: string | undefined;
}) {
  const markdown = use(MarkdownHostContext);
  const resource = {
    _tag: "attachment" as const,
    attachmentId: attachment.id,
    fileName: attachment.name,
    mimeType: attachment.mimeType,
  };
  const load = useAssetUrlRefresh(environmentId, { ...resource, disposition: "inline" });
  const download = useAssetUrlRefresh(environmentId, { ...resource, disposition: "attachment" });
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <AttachmentFilePreview
        name={attachment.name}
        mimeType={attachment.mimeType}
        sizeBytes={attachment.sizeBytes}
        source={{ load, download, positionKey: attachment.id }}
        renderMarkdown={({ text, className }) => (
          <ChatMarkdown
            cwd={cwd}
            environmentId={environmentId ?? undefined}
            text={text}
            className={className}
          />
        )}
        renderDocumentFrame={(props) => <BrowserDocumentFrame {...props} />}
        renderExpandedImage={({ src, name, onClose }) => (
          <DefaultMarkdownImageDialog
            preview={{ images: [{ src, name }], index: 0 }}
            onClose={onClose}
          />
        )}
        renderMermaid={({ source, onExpand }) =>
          markdown?.renderMermaidDiagram?.({
            source,
            onExpand,
            theme: markdown.theme ?? "light",
          }) ?? <pre className="p-4 text-sm">{source}</pre>
        }
      />
    </Suspense>
  );
}

function AttachmentThumbnail({
  attachment,
  environmentId,
  reveal,
}: {
  readonly attachment: ChatAttachment;
  readonly environmentId: EnvironmentId | null;
  readonly reveal: boolean;
}) {
  const asset = useAssetUrlState(environmentId, {
    _tag: "attachment",
    attachmentId: attachment.id,
    disposition: "inline",
    fileName: attachment.name,
    mimeType: attachment.mimeType,
  });
  const reduced = useExodusReducedMotion();
  const [failedUrl, setFailedUrl] = useState<string>();
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const [revealed, setRevealed] = useState(false);
  const pending = useRef<ImageDecodeRequest | null>(null);
  const src =
    asset._tag === "Success"
      ? asset.url
      : reveal && asset._tag === "Loading"
        ? loadedUrl
        : undefined;
  const decode = (image: HTMLImageElement, url: string) => {
    if (!reveal || loadedUrl === url) return;
    decodeVisibleImage(pending, image, url, () => {
      setLoadedUrl(url);
      if (reduced) setRevealed(true);
    });
  };
  const available = src !== undefined && src !== failedUrl;
  const image = available ? (
    <AttachmentImage
      name={attachment.name}
      mimeType={attachment.mimeType}
      alt={attachment.name}
      src={src}
      loading="lazy"
      className={
        reveal
          ? "size-full rounded-(--ex-radius-card) object-contain"
          : "max-h-32 max-w-48 rounded-(--ex-radius-card) object-contain"
      }
      data-image-settled={reveal && loadedUrl === src ? true : undefined}
      ref={(element) => {
        if (element?.complete && element.naturalWidth > 0) decode(element, src);
      }}
      onLoad={(event) => decode(event.currentTarget, src)}
      onError={() => {
        pending.current = null;
        setFailedUrl(src);
      }}
    />
  ) : null;
  if (reveal && (image !== null || asset._tag === "Loading")) {
    const ready = loadedUrl !== undefined && loadedUrl === src;
    const revealing = ready && !revealed && !reduced;
    const phase = revealing ? "revealing" : ready || revealed ? "ready" : "loading";
    return (
      <span
        data-slot="chat-image-frame"
        data-image-phase={phase}
        data-image-mode="loading"
        className="relative grid h-32 w-48 max-w-full place-items-center rounded-(--ex-radius-card)"
        onAnimationEnd={(event) => {
          if (
            event.target instanceof HTMLImageElement &&
            event.animationName === "ex-image-wash-in"
          )
            setRevealed(true);
        }}
      >
        {image}
        {((!ready && !revealed) || revealing) && <ImageProgressVisual mode="loading" />}
        <span className="sr-only">{attachment.name}</span>
      </span>
    );
  }
  if (image) return image;
  return (
    <span className="flex items-center gap-2">
      <File aria-hidden="true" />
      {asset._tag === "Loading" ? attachment.name : <T>Image unavailable</T>}
    </span>
  );
}

export function TimelineMessageAttachments({
  attachments,
  environmentId,
  cwd,
  previewAvailable = true,
  revealImages = false,
}: {
  readonly attachments: readonly ChatAttachment[] | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly cwd?: string | undefined;
  readonly previewAvailable?: boolean;
  readonly revealImages?: boolean;
}) {
  const gt = useGT();
  if (!attachments?.length) return null;
  return (
    <ul aria-label={gt("Attachments")} className="flex flex-wrap gap-2">
      {attachments.map((attachment) => (
        <li key={attachment.id}>
          {!previewAvailable ? (
            <Button variant="outline" disabled title={gt("Attachment preview unavailable")}>
              <File aria-hidden="true" />
              {attachment.name}
            </Button>
          ) : (
            <Dialog>
              <DialogTrigger
                render={<Button variant="outline" className="h-auto max-w-64 whitespace-normal" />}
                aria-label={gt("Preview {name}", { name: attachment.name })}
              >
                {attachment.type === "image" ? (
                  <AttachmentThumbnail
                    attachment={attachment}
                    environmentId={environmentId}
                    reveal={revealImages}
                  />
                ) : (
                  <>
                    <File aria-hidden="true" />
                    <span className="truncate">{attachment.name}</span>
                  </>
                )}
              </DialogTrigger>
              <DialogPopup className="w-full sm:max-w-4xl">
                <DialogTitle className="sr-only">{attachment.name}</DialogTitle>
                <div className="flex h-[65vh] min-h-0 flex-col">
                  <AttachmentPreview
                    attachment={attachment}
                    environmentId={environmentId}
                    cwd={cwd}
                  />
                </div>
              </DialogPopup>
            </Dialog>
          )}
        </li>
      ))}
    </ul>
  );
}

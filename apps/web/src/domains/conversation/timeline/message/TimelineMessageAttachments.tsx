import type { ChatAttachment } from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { lazy, Suspense, use, useState } from "react";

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
}: {
  readonly attachment: ChatAttachment;
  readonly environmentId: EnvironmentId | null;
}) {
  const asset = useAssetUrlState(environmentId, {
    _tag: "attachment",
    attachmentId: attachment.id,
    disposition: "inline",
    fileName: attachment.name,
    mimeType: attachment.mimeType,
  });
  const [failedUrl, setFailedUrl] = useState<string>();
  if (asset._tag === "Success" && asset.url !== failedUrl) {
    return (
      <AttachmentImage
        name={attachment.name}
        mimeType={attachment.mimeType}
        alt={attachment.name}
        src={asset.url}
        loading="lazy"
        className="max-h-32 max-w-48 rounded-(--ex-radius-card) object-contain"
        onError={() => setFailedUrl(asset.url)}
      />
    );
  }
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
}: {
  readonly attachments: readonly ChatAttachment[] | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly cwd?: string | undefined;
  readonly previewAvailable?: boolean;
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
                  <AttachmentThumbnail attachment={attachment} environmentId={environmentId} />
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

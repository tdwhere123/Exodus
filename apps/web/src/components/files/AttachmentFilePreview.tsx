import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { ComponentProps } from "react";
import { toastManager } from "~/components/ui/toast";
import {
  AttachmentFilePreview as AttachmentPreview,
  ReadOnlySourcePreview,
} from "~/domains/files/preview-core/AttachmentFilePreview";
import type {
  RenderExpandedImage,
  RenderMermaid,
  RenderPreviewMarkdown,
} from "~/domains/files/preview-core/previewRenderers";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { EnvironmentBrowserDocumentFrame as BrowserDocumentFrame } from "~/hooks/conversation/EnvironmentDocumentFrames";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import { MermaidDiagram } from "../chat/MermaidDiagram";

const INERT_MARKDOWN = { inert: true } as const;

const renderPreviewMarkdown: RenderPreviewMarkdown = ({ text, className, inert }) => (
  <ChatMarkdown
    text={text}
    cwd={undefined}
    parseRawHtml={!inert}
    className={className}
    {...(inert ? { extensions: INERT_MARKDOWN } : {})}
  />
);

export const renderExpandedImage: RenderExpandedImage = ({ src, name, mimeType, onClose }) => (
  <ExpandedImageDialog
    preview={{ images: [{ src, name, ...(mimeType ? { mimeType } : {}) }], index: 0 }}
    onClose={onClose}
  />
);

export const renderMermaid: RenderMermaid = (props) => <MermaidDiagram {...props} />;

export function AttachmentFilePreview({
  threadRef,
  ...props
}: Omit<
  ComponentProps<typeof AttachmentPreview>,
  | "renderMarkdown"
  | "renderDocumentFrame"
  | "renderExpandedImage"
  | "renderMermaid"
  | "onErrorNotice"
> & {
  threadRef?: ScopedThreadRef;
}) {
  return (
    <AttachmentPreview
      {...props}
      renderMarkdown={renderPreviewMarkdown}
      renderDocumentFrame={(frame) => <BrowserDocumentFrame {...frame} threadRef={threadRef} />}
      renderExpandedImage={renderExpandedImage}
      renderMermaid={renderMermaid}
      onErrorNotice={(notice) => toastManager.add({ type: "error", ...notice })}
    />
  );
}

export { ReadOnlySourcePreview };

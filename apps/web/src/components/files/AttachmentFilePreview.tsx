import type { AssetResource } from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useClientSettings } from "~/hooks/useSettings";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { ComponentProps } from "react";
import { toastManager } from "~/components/ui/toast";
import {
  AttachmentFilePreview as AttachmentPreview,
  ReadOnlySourcePreview as SourcePreview,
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
  asset,
  ...props
}: Omit<
  ComponentProps<typeof AttachmentPreview>,
  | "source"
  | "defaultWordWrap"
  | "renderMarkdown"
  | "renderDocumentFrame"
  | "renderExpandedImage"
  | "renderMermaid"
  | "onErrorNotice"
> & {
  threadRef?: ScopedThreadRef;
  asset?:
    | { environmentId: EnvironmentId; attachmentId: string }
    | {
        environmentId: EnvironmentId;
        resource: Extract<AssetResource, { _tag: "media-file" | "draft-workspace-file" }>;
      };
}) {
  const defaultWordWrap = useClientSettings((settings) => settings.wordWrap);
  const attachmentId = asset && "attachmentId" in asset ? asset.attachmentId : undefined;
  const { file, name, mimeType } = props;
  const workspaceResource = asset && "resource" in asset ? asset.resource : null;
  // The refresh callback follows resource identity. Parents can rebuild the asset wrapper on every render.
  const attachmentResource = attachmentId
    ? {
        _tag: "attachment" as const,
        attachmentId,
        fileName: name,
        mimeType,
        disposition: "inline" as const,
      }
    : null;
  const resource = workspaceResource ?? attachmentResource;
  const downloadResource =
    resource && resource._tag !== "draft-workspace-file"
      ? { ...resource, disposition: "attachment" as const }
      : resource;
  const load = useAssetUrlRefresh(
    file ? null : (asset?.environmentId ?? null),
    file ? null : resource,
  );
  const download = useAssetUrlRefresh(asset?.environmentId ?? null, downloadResource);
  return (
    <AttachmentPreview
      {...props}
      defaultWordWrap={defaultWordWrap}
      source={
        asset && {
          load,
          download,
          positionKey: attachmentId ? `${asset.environmentId}:${attachmentId}` : undefined,
          sizeUnknown: resource?._tag === "attachment" && props.sizeBytes === 0,
        }
      }
      renderMarkdown={renderPreviewMarkdown}
      renderDocumentFrame={(frame) => <BrowserDocumentFrame {...frame} threadRef={threadRef} />}
      renderExpandedImage={renderExpandedImage}
      renderMermaid={renderMermaid}
      onErrorNotice={(notice) => toastManager.add({ type: "error", ...notice })}
    />
  );
}

export function ReadOnlySourcePreview(props: ComponentProps<typeof SourcePreview>) {
  const defaultWordWrap = useClientSettings((settings) => settings.wordWrap);
  return <SourcePreview {...props} wordWrap={props.wordWrap ?? defaultWordWrap} />;
}

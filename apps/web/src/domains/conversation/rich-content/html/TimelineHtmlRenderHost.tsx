import type { RichArtifactPreviewSelection } from "@exodus/client-runtime/content";
import type { RichViewServerActionEnvelope } from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { HtmlRenderReference } from "@exodus/shared/htmlRender";

import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";

import {
  RichContentHost,
  type RichContentBlock,
  type RichContentHostProps,
} from "../registry/RichContentHostView";
import type {
  RichComponentActionFeedback,
  RichContentRegistry,
} from "../registry/richContentRegistry";
import type { RichHtmlRenderView } from "../../html-frame/HtmlRenderFrame";

export interface ExtractedL3HtmlRender {
  readonly viewId: string;
  readonly htmlRender: HtmlRenderReference;
  readonly status?: RichHtmlRenderView["status"] | undefined;
  readonly failed?: boolean | undefined;
  readonly reason?: string | undefined;
}

export function ConnectedHtmlRenderHost({
  environmentId,
  baseBlocks,
  l3,
  registry,
  onOpenArtifactPreview,
  onJumpToSource,
  htmlFrameOptions,
  onServerAction,
  actionFeedbackByComponentId,
}: {
  readonly environmentId: EnvironmentId;
  readonly baseBlocks: readonly RichContentBlock[];
  readonly l3: ExtractedL3HtmlRender;
  readonly registry: RichContentRegistry;
  readonly onJumpToSource?: RichContentHostProps["onJumpToSource"];
  readonly onOpenArtifactPreview?: ((selection: RichArtifactPreviewSelection) => void) | undefined;
  readonly htmlFrameOptions?: RichContentHostProps["htmlFrameOptions"];
  readonly onServerAction?:
    | ((envelope: RichViewServerActionEnvelope) => void | Promise<unknown>)
    | undefined;
  readonly actionFeedbackByComponentId?:
    | Readonly<Record<string, RichComponentActionFeedback>>
    | undefined;
}) {
  const resource = {
    _tag: "attachment" as const,
    attachmentId: l3.htmlRender.attachmentId,
    disposition: "inline" as const,
  };
  const assetUrl = useAssetUrlState(environmentId, resource);
  const refreshAssetUrl = useAssetUrlRefresh(environmentId, resource);

  const htmlBlock: RichHtmlRenderView = {
    kind: "html_render",
    viewId: l3.viewId,
    htmlRender: l3.htmlRender,
    src: assetUrl._tag === "Success" ? assetUrl.url : null,
    status:
      l3.status ??
      (assetUrl._tag === "Success"
        ? "ready"
        : assetUrl._tag === "Failure"
          ? "unavailable"
          : "loading"),
    ...(l3.failed || assetUrl._tag === "Failure" ? { failed: true } : {}),
    ...(l3.reason === undefined ? {} : { reason: l3.reason }),
  };

  return (
    <RichContentHost
      blocks={[...baseBlocks, htmlBlock]}
      registry={registry}
      htmlFrameOptions={{
        ...htmlFrameOptions,
        onRequestExpandedSrc: htmlFrameOptions?.onRequestExpandedSrc ?? refreshAssetUrl,
      }}
      onJumpToSource={onJumpToSource}
      {...(onOpenArtifactPreview === undefined ? {} : { onOpenArtifactPreview })}
      {...(onServerAction === undefined ? {} : { onServerAction })}
      {...(actionFeedbackByComponentId === undefined ? {} : { actionFeedbackByComponentId })}
    />
  );
}

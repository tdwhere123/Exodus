import type { RichArtifactPreviewSelection } from "@exodus/client-runtime/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { HtmlRenderReference } from "@exodus/shared/htmlRender";
import { htmlRenderFromToolItem } from "@exodus/shared/toolOutput";
import { unwrapToolOutput } from "../richActionFeedback";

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
  readonly onServerAction?: RichContentHostProps["onServerAction"];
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

/** Reads an L3 html_render host attachment reference from a verified html_render tool item. Explicit raw `src` URLs are never accepted. */
export function extractL3HtmlRenderRef(row: TimelineWindowItem): ExtractedL3HtmlRender | null {
  const { item } = row;
  if (item.type !== "dynamic_tool") return null;

  const fromTool = htmlRenderFromToolItem(item);
  if (fromTool === undefined) return null;

  const output = unwrapToolOutput(item.output);
  const viewId =
    output !== null && typeof output.viewId === "string" && output.viewId.trim().length > 0
      ? output.viewId.trim()
      : row.turnItemId;
  const status =
    output !== null &&
    (output.status === "ready" ||
      output.status === "loading" ||
      output.status === "unavailable" ||
      output.status === "blocked" ||
      output.status === "invalidated")
      ? output.status
      : undefined;
  const failed = output !== null && output.failed === true ? true : undefined;
  const reason = output !== null && typeof output.reason === "string" ? output.reason : undefined;

  return {
    viewId,
    htmlRender: fromTool,
    ...(status === undefined ? {} : { status }),
    ...(failed === undefined ? {} : { failed }),
    ...(reason === undefined ? {} : { reason }),
  };
}

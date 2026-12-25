import type { AssetResource } from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { Spinner } from "~/ui/layout/spinner";
import type { RenderDocumentFrame } from "../previewRenderers";

interface HtmlPreviewFrame {
  readonly revision: string | null;
  readonly url: string;
  /** When the loaded page's grant is about to expire and a fresh URL has to replace it. */
  readonly renewAt: number;
}

const HTML_PREVIEW_RENEW_BEFORE_EXPIRY_MS = 2 * 60_000;
// Grants last an hour. A client clock far from the server's would otherwise renew at once, forever.
const HTML_PREVIEW_MIN_GRANT_HOLD_MS = 3 * 60_000;
const HTML_PREVIEW_MAX_GRANT_HOLD_MS = 60 * 60_000;

const htmlPreviewFrame = (
  minted: { readonly revision: string | null; readonly url: string; readonly expiresAt: number },
  now: number,
): HtmlPreviewFrame => ({
  revision: minted.revision,
  url: minted.url,
  renewAt: Math.min(
    Math.max(
      minted.expiresAt - HTML_PREVIEW_RENEW_BEFORE_EXPIRY_MS,
      now + HTML_PREVIEW_MIN_GRANT_HOLD_MS,
    ),
    now + HTML_PREVIEW_MAX_GRANT_HOLD_MS,
  ),
});

export function DocumentFilePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: AssetResource;
  readonly title: string;
  readonly pdf: boolean;
  readonly documentId: string;
  readonly workspaceMutationId: string | null;
  readonly renderDocumentFrame: RenderDocumentFrame;
  readonly pdfActions?: ReactNode;
}) {
  const { pdf, resource, documentId } = props;
  // Each workspace mutation re-mints the URL: a file outside the workspace is signed by its
  // inode, which an atomic replace changes.
  const assetUrl = useAssetUrlState(props.environmentId, resource, props.workspaceMutationId);
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  // Servers that report the file's revision let an unchanged page stay loaded; older ones only
  // offer the workspace mutation, which changes after every command.
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const latestRevision = fileRevision ?? props.workspaceMutationId;
  // The HTML frame keeps the URL it loaded, so it moves only once a re-minted URL has arrived.
  const [frame, setFrame] = useState<HtmlPreviewFrame | null>(null);
  const [endingGrant, setEndingGrant] = useState<string | null>(null);
  const grantEnding = frame !== null && endingGrant === frame.url;
  if (
    !pdf &&
    assetUrl._tag === "Success" &&
    (frame === null ||
      (!assetUrl.waiting &&
        (frame.revision !== latestRevision || (grantEnding && frame.url !== assetUrl.url))))
  ) {
    const { url, expiresAt } = assetUrl;
    setFrame(() => htmlPreviewFrame({ revision: latestRevision, url, expiresAt }, Date.now()));
  }
  const renewGrant = useEffectEvent((url: string) => {
    setEndingGrant(url);
    // A command may have minted the next URL already; otherwise ask for it.
    if (assetUrl._tag === "Success" && assetUrl.url === url) {
      void refreshAssetUrl().catch(() => undefined);
    }
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mints a fresh URL shortly before the loaded page's grant expires
  useEffect(() => {
    if (frame === null) return;
    const timer = setTimeout(() => renewGrant(frame.url), frame.renewAt - Date.now());
    return () => clearTimeout(timer);
  }, [frame]);
  const revision = pdf ? latestRevision : (frame?.revision ?? latestRevision);
  const url =
    assetUrl._tag !== "Success" ? null : pdf ? assetUrl.url : (frame?.url ?? assetUrl.url);
  const revisionSuffix =
    revision === null
      ? ""
      : `${url?.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;

  if (assetUrl._tag === "Failure") {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-xs leading-relaxed text-(color:--ex-error)">
        <T>Unable to load file preview.</T>
      </div>
    );
  }
  if (
    assetUrl._tag !== "Success" ||
    (pdf && assetUrl.fileRevision === undefined && assetUrl.waiting)
  ) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-(color:--ex-text-muted)">
        <Spinner size="lg" />
      </div>
    );
  }
  return props.renderDocumentFrame({
    src: `${url}${revisionSuffix}`,
    documentKey: `${documentId}:${revision}${pdf ? "" : `:${frame?.renewAt}`}`,
    documentId,
    title: props.title,
    pdf,
    pdfActions: props.pdfActions,
  });
}

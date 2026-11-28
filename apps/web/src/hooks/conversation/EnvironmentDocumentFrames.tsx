import { toastManager } from "~/components/ui/toast";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { htmlRenderFileName, type HtmlRenderReference } from "@exodus/shared/htmlRender";
import { lazy, Suspense, useState, type ComponentProps } from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { useOpenLink } from "~/browser/useOpenLink";
import { FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { BrowserDocumentFrame } from "~/domains/conversation/html-frame/BrowserDocumentFrame";
import { HtmlRenderFrame } from "~/domains/conversation/html-frame/HtmlRenderFrame";
import { useOpenChangeRequestLink } from "~/lib/openPullRequestLink";

const PdfViewer = lazy(() => import("~/components/files/PdfViewer"));

export function EnvironmentHtmlRenderFrame(props: {
  readonly environmentId: EnvironmentId;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
}) {
  const { attachmentId, title } = props.htmlRender;
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const assetUrl = useLongLivedAssetUrl(loadedSrc === null ? props.environmentId : null, resource);
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const openChangeRequestLink = useOpenChangeRequestLink(props.threadRef);
  const openLink = useOpenLink(props.threadRef);
  const src = loadedSrc ?? (assetUrl._tag === "Success" ? assetUrl.url : null);
  if (loadedSrc === null && src !== null) {
    setLoadedSrc(src);
  }
  return (
    <HtmlRenderFrame
      htmlRender={props.htmlRender}
      src={src}
      onNotify={toastManager.add}
      failed={assetUrl._tag === "Failure"}
      onRequestExpandedSrc={refreshAssetUrl}
      onFullscreenChange={props.onFullscreenChange}
      onOpenLink={(url, modifiers) => {
        const fakeEvent = {
          ...modifiers,
          preventDefault: () => {},
          stopPropagation: () => {},
        };
        if (openChangeRequestLink(fakeEvent, url)) return;
        void openLink(url, { event: modifiers });
      }}
    />
  );
}

export function EnvironmentBrowserDocumentFrame(
  props: ComponentProps<typeof BrowserDocumentFrame> & {
    readonly threadRef?: ScopedThreadRef | undefined;
  },
) {
  const openChangeRequestLink = useOpenChangeRequestLink(props.threadRef);
  const openLink = useOpenLink(props.threadRef);
  const onOpenLink =
    props.onOpenLink ??
    ((url, modifiers) => {
      const fakeEvent = {
        ...modifiers,
        preventDefault: () => {},
        stopPropagation: () => {},
      };
      if (openChangeRequestLink(fakeEvent, url)) return;
      void openLink(url, { event: modifiers });
    });
  const renderPdf =
    props.renderPdf ??
    (({ src, title, positionKey, initialView, onViewChange, actions }) => (
      <Suspense fallback={<FileSurfaceLoading />}>
        <PdfViewer
          src={src}
          title={title}
          positionKey={positionKey}
          {...(initialView !== undefined ? { initialView } : {})}
          {...(onViewChange !== undefined ? { onViewChange } : {})}
          actions={actions}
        />
      </Suspense>
    ));

  return <BrowserDocumentFrame {...props} onOpenLink={onOpenLink} renderPdf={renderPdf} />;
}

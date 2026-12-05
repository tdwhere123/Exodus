import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFrameHeight,
  type HtmlRenderReference,
  type HtmlRenderShortcut,
  type HtmlRenderTheme,
} from "@exodus/shared/htmlRender";
import { T, useGT, Var } from "gt-react";
import { use, useEffect, useState } from "react";

import { observeResize } from "~/ui/dom/observeResize";
import { ArrowsOutSimple } from "~/ui/icons";
import { toastManager } from "~/ui/layout/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import {
  HtmlRenderDocument,
  HtmlRenderHostContext,
  type HtmlRenderHostValue,
} from "./BrowserDocumentFrame";
import { HtmlRenderDialog } from "./HtmlRenderDialog";

const MAX_MEASURED_CONTENT_HEIGHTS = 200;

// The height each render's page last reported, so a remounted frame opens at it before its page loads.
const measuredContentHeights = new Map<string, number>();

function rememberContentHeight(attachmentId: string, height: number) {
  measuredContentHeights.delete(attachmentId);
  measuredContentHeights.set(attachmentId, height);
  if (measuredContentHeights.size > MAX_MEASURED_CONTENT_HEIGHTS) {
    const oldest = measuredContentHeights.keys().next().value;
    if (oldest !== undefined) measuredContentHeights.delete(oldest);
  }
}

export function HtmlRenderFrame(props: {
  readonly htmlRender: HtmlRenderReference;
  readonly src: string | null;
  readonly failed?: boolean | undefined;
  readonly onRequestExpandedSrc?: (() => Promise<string | null>) | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly theme?: HtmlRenderTheme | undefined;
  readonly shortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly blockedShortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly onNotify?: HtmlRenderHostValue["onNotify"];
  readonly onOpenLink?: HtmlRenderHostValue["onOpenLink"];
  readonly onOpenImage?: HtmlRenderHostValue["onOpenImage"];
  readonly renderExpandedImage?: HtmlRenderHostValue["renderExpandedImage"];
}) {
  const gt = useGT();
  const host = use(HtmlRenderHostContext);
  const notify = props.onNotify ?? host?.onNotify ?? toastManager.add;
  const { attachmentId, title } = props.htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  // Client fonts can exceed the server-measured height and cause nested scrolling.
  const [contentHeight, setContentHeight] = useState(() =>
    measuredContentHeights.get(attachmentId),
  );
  const height = htmlRenderFrameHeight(props.htmlRender, width, contentHeight);
  // Keep the first resolved URL while mounted so token renewals do not reload the frame.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(() => props.src);
  if (loadedSrc === null && props.src !== null) {
    setLoadedSrc(props.src);
  }
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const { onFullscreenChange } = props;
  // Tied to the viewer's lifetime: unmounting while expanded must still release
  // the timeline's follow pin, which a close handler alone never reaches.
  const expanded = expandedSrc !== null;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- holds the parent's fullscreen pin while expanded and releases it on collapse or unmount
  useEffect(() => {
    if (!expanded) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expanded, onFullscreenChange]);

  return (
    <div
      ref={observeBox}
      className="group/html-render relative"
      style={unavailable ? undefined : { height }}
    >
      {loadedSrc !== null ? (
        <>
          <HtmlRenderDocument
            src={loadedSrc}
            title={title}
            className="block size-full"
            layoutHeight={height}
            containScroll
            theme={props.theme}
            shortcuts={props.shortcuts}
            blockedShortcuts={props.blockedShortcuts}
            onOpenLink={props.onOpenLink}
            onOpenImage={props.onOpenImage}
            renderExpandedImage={props.renderExpandedImage}
            onContentHeight={(measuredHeight) => {
              rememberContentHeight(attachmentId, measuredHeight);
              setContentHeight(measuredHeight);
            }}
            onFullscreenChange={onFullscreenChange}
            onUnavailable={setUnavailable}
          />
          <div
            className={
              unavailable
                ? "absolute end-2 top-2 z-10 flex gap-1 opacity-100"
                : "pointer-coarse:opacity-100 absolute end-2 top-2 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100"
            }
          >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      aria-label={gt("Open full screen")}
                      size="icon-xs"
                      variant="glass"
                      onClick={async () => {
                        const url = props.onRequestExpandedSrc
                          ? await props.onRequestExpandedSrc().catch(() => null)
                          : loadedSrc;
                        if (url !== null) {
                          setExpandedSrc(url);
                        } else {
                          notify({
                            type: "error",
                            title: gt("Page unavailable"),
                            description: gt("Reconnect to the environment and try again."),
                          });
                        }
                      }}
                    />
                  }
                >
                  <ArrowsOutSimple className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup side="left">
                  <T>Open full screen</T>
                </TooltipPopup>
              </Tooltip>
            </div>
          {expandedSrc !== null ? (
            <HtmlRenderDialog
              src={expandedSrc}
              htmlRender={props.htmlRender}
              onClose={() => setExpandedSrc(null)}
              theme={props.theme}
              shortcuts={props.shortcuts}
              blockedShortcuts={props.blockedShortcuts}
              onOpenLink={props.onOpenLink}
              onOpenImage={props.onOpenImage}
              renderExpandedImage={props.renderExpandedImage}
            />
          ) : null}
        </>
      ) : props.failed ? (
        <p className="flex size-full items-center justify-center text-xs text-(color:--ex-text-muted)">
          <T>
            Unable to load <Var>{title}</Var>
          </T>
        </p>
      ) : null}
    </div>
  );
}

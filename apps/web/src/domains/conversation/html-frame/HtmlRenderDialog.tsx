import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFrameHeight,
  type HtmlRenderReference,
  type HtmlRenderShortcut,
  type HtmlRenderTheme,
} from "@exodus/shared/htmlRender";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { observeResize } from "~/ui/dom/observeResize";
import { Minus, Plus, X } from "~/ui/icons";
import { Dialog, DialogPopup, DialogTitle } from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";

import { HtmlRenderDocument, type HtmlRenderHostValue } from "./BrowserDocumentFrame";

export function HtmlRenderDialog(props: {
  readonly src: string;
  readonly htmlRender: HtmlRenderReference;
  readonly onClose: () => void;
  readonly theme?: HtmlRenderTheme | undefined;
  readonly shortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly blockedShortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly onOpenLink?: HtmlRenderHostValue["onOpenLink"];
  readonly onOpenImage?: HtmlRenderHostValue["onOpenImage"];
  readonly renderExpandedImage?: HtmlRenderHostValue["renderExpandedImage"];
}) {
  const gt = useGT();
  const { title } = props.htmlRender;
  const [zoom, setZoom] = useState(1);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  // A callback ref, since the popup can mount after this component's first commit.
  const measureBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      // Rounded like clientWidth, so the two writes agree at fractional widths.
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
  };
  const [contentHeight, setContentHeight] = useState<number>();
  const [unavailable, setUnavailable] = useState(false);
  // Zoom divides the page's layout width, so the page reflows to fill the card
  // at every level, and the frame is as tall as the page so only the card scrolls.
  const height = htmlRenderFrameHeight(props.htmlRender, width / zoom, contentHeight);
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup
        variant="media"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1"
        initialFocus={closeButtonRef}
      >
        <DialogTitle className="sr-only">{gt("Expanded {title} preview", { title })}</DialogTitle>
        {/* 1144px is the widest the server measures a page; pages are written for the reply column and stretch badly beyond it. */}
        <div className="relative w-[min(92vw,1176px)]">
          <Button
            ref={closeButtonRef}
            aria-label={gt("Close")}
            size="icon-xs"
            variant="glass"
            className="absolute end-0 -top-10 z-20"
            onClick={props.onClose}
          >
            <X />
          </Button>
          <div className="max-h-[min(86vh,calc(100vh-160px))] overflow-y-auto overscroll-contain rounded-(--ex-radius-row) border border-(--ex-border) bg-(--ex-canvas) p-4 shadow-(--ex-shadow-floating)">
            <div ref={measureBox} className="relative">
              <div className="relative" style={unavailable ? undefined : { zoom, height }}>
                <HtmlRenderDocument
                  src={props.src}
                  title={title}
                  className="block size-full"
                  layoutHeight={height}
                  onContentHeight={setContentHeight}
                  onUnavailable={setUnavailable}
                  theme={props.theme}
                  shortcuts={props.shortcuts}
                  blockedShortcuts={props.blockedShortcuts}
                  onOpenLink={props.onOpenLink}
                  onOpenImage={props.onOpenImage}
                  renderExpandedImage={props.renderExpandedImage}
                />
              </div>
            </div>
          </div>
          <div className="mt-2 flex min-w-0 items-center justify-center">
            <div className="ex-surface-glass flex max-w-full min-w-0 items-center gap-3 rounded-(--ex-radius-pill) border border-(--ex-border) bg-(--ex-surface) px-3 py-1 text-xs text-(color:--ex-text-muted)">
              <span className="truncate">{title}</span>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  aria-label={gt("Zoom out")}
                  size="icon-sm"
                  variant="ghost"
                  disabled={zoom === 0.5}
                  onClick={() => setZoom((value) => value - 0.25)}
                >
                  <Minus />
                </Button>
                <Button
                  aria-label={gt("Reset zoom")}
                  size="sm"
                  variant="ghost"
                  onClick={() => setZoom(1)}
                >
                  {Math.round(zoom * 100)}%
                </Button>
                <Button
                  aria-label={gt("Zoom in")}
                  size="icon-sm"
                  variant="ghost"
                  disabled={zoom === 2}
                  onClick={() => setZoom((value) => value + 0.25)}
                >
                  <Plus />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

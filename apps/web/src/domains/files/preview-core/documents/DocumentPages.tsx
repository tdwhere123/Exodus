import DOMPurify from "dompurify";
import {
  Minus as MinusIcon,
  Plus as PlusIcon,
  ArrowCounterClockwise as RotateCcwIcon,
} from "~/ui/icons";
import { FileSurfaceAction } from "~/domains/files/preview-core/fileSurfaceChrome";
import { useGT } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";
import { observeResize } from "~/ui/dom/observeResize";
import {
  isSafeBase64ImageDataUrl,
  isSafeInternalAnchorHref,
  SAFE_DOCUMENT_HTML_ATTRS,
  SAFE_DOCUMENT_HTML_TAGS,
} from "./openxml/docxSanitizer";

function sanitizeDocumentHtml(source: string): string {
  const fragment = DOMPurify.sanitize(source, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [...SAFE_DOCUMENT_HTML_TAGS],
    ALLOWED_ATTR: [...SAFE_DOCUMENT_HTML_ATTRS],
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    SANITIZE_DOM: true,
    SANITIZE_NAMED_PROPS: true,
  });
  for (const image of fragment.querySelectorAll("img")) {
    if (!isSafeBase64ImageDataUrl(image.getAttribute("src") ?? "")) image.remove();
  }
  for (const anchor of fragment.querySelectorAll("a")) {
    const href = anchor.getAttribute("href");
    if (href !== null && !isSafeInternalAnchorHref(href)) anchor.removeAttribute("href");
  }
  const container = document.createElement("div");
  container.append(fragment);
  return container.innerHTML;
}

export default function DocumentPages(props: {
  readonly html: string;
  readonly name: string;
  readonly output?: boolean;
  readonly estimatedOutputHeight?: number;
  readonly details?: string;
  readonly actions?: ReactNode;
}) {
  const gt = useGT();
  const { theme, attachTheme } = useSurfaceTheme();
  const [zoom, setZoom] = useState(1);
  const [outputHeight, setOutputHeight] = useState<number>();
  const stopObserving = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Disconnect the iframe body's resize observer when the document unmounts.
  useEffect(() => () => stopObserving.current?.(), []);
  const html = sanitizeDocumentHtml(props.html);
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>:root{color-scheme:${theme.appearance}}html{background:${theme.canvas};color:${theme.ink};font:${15 * zoom}px/1.65 system-ui,sans-serif}body{box-sizing:border-box;margin:${props.output ? "0" : "20px auto"};padding:${props.output ? "16px" : "32px"};width:${props.output ? "100%" : "calc(100% - 40px)"};max-width:${860 * zoom}px;min-height:${props.output ? "0" : "calc(100vh - 40px)"};display:flow-root;background:${theme.paper};overflow-wrap:anywhere}h1,h2,h3{line-height:1.25}a{color:inherit;text-decoration:underline;text-underline-offset:2px}a:not([href]){text-decoration:none}img{max-width:100%;height:auto}table{border-collapse:collapse;min-width:100%;max-width:100%}td,th{border:1px solid ${theme.border};padding:6px 12px;text-align:left}th{background:${theme.canvas}}tr:nth-child(even){background:${theme.canvas}}pre,span[data-odf-whitespace]{white-space:pre-wrap}*{scrollbar-width:thin}${props.output ? "" : "@media(max-width:420px){body{padding:20px;width:calc(100% - 24px);margin:12px auto}}"}</style></head><body>${html}</body></html>`;
  return (
    <>
      {!props.output ? (
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b border-(--ex-border)/60 px-3 py-1 text-xs text-(color:--ex-text-muted)">
          <span className="min-w-0 flex-1 text-(color:--ex-text-muted) tabular-nums" role="status">
            {props.details}
          </span>
          <FileSurfaceAction
            label={gt("Decrease reading size")}
            disabled={zoom <= 0.5}
            onPress={() => setZoom((value) => Math.max(0.5, value - 0.25))}
          >
            <MinusIcon className="size-3.5" />
          </FileSurfaceAction>
          <span className="min-w-10 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
          <FileSurfaceAction
            label={gt("Increase reading size")}
            disabled={zoom >= 2}
            onPress={() => setZoom((value) => Math.min(2, value + 0.25))}
          >
            <PlusIcon className="size-3.5" />
          </FileSurfaceAction>
          <FileSurfaceAction
            label={gt("Reset reading size")}
            disabled={zoom === 1}
            onPress={() => setZoom(1)}
          >
            <RotateCcwIcon className="size-3.5" />
          </FileSurfaceAction>
          {props.actions}
        </div>
      ) : null}
      <iframe
        ref={attachTheme}
        title={props.name}
        srcDoc={srcDoc}
        // Same-origin access lets the parent measure saved output; scripts remain blocked.
        sandbox={props.output ? "allow-same-origin" : ""}
        onLoad={(event) => {
          if (!props.output) return;
          stopObserving.current?.();
          const body = event.currentTarget.contentDocument?.body;
          if (!body) return;
          const measure = () => {
            const height = Math.ceil(body.getBoundingClientRect().height);
            if (height > 0) setOutputHeight(height);
          };
          stopObserving.current = observeResize(body, measure);
          measure();
        }}
        style={
          props.output ? { height: outputHeight ?? props.estimatedOutputHeight ?? 0 } : undefined
        }
        className={props.output ? "block w-full border-0" : "min-h-0 flex-1 border-0"}
      />
    </>
  );
}

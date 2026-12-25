import { AttachmentImage } from "./AttachmentImage";
import type { RenderExpandedImage } from "../previewRenderers";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Minus as MinusIcon, Plus as PlusIcon } from "~/ui/icons";
import { ArrowsOut as MaximizeIcon, FrameCorners as ScanIcon } from "@phosphor-icons/react";
import { observeResize } from "~/ui/dom/observeResize";
import {
  FileSurfaceAction,
  FileSurfaceFailure,
} from "~/domains/files/preview-core/fileSurfaceChrome";

export default function PreviewImageContent(props: {
  readonly src: string;
  readonly name: string;
  readonly mimeType?: string;
  readonly renderExpandedImage?: RenderExpandedImage;
  readonly onError?: () => void;
}) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Measure the image viewport before paint and observe resizes to keep fit-to-view scaling accurate.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => setViewport({ width: node.clientWidth, height: node.clientHeight });
    update();
    return observeResize(node, update);
  }, []);
  const fit = natural.width
    ? Math.min(
        1,
        Math.max(1, viewport.width - 32) / natural.width,
        Math.max(1, viewport.height - 32) / natural.height,
      )
    : 1;
  const scale = zoom ?? fit;
  const changeZoom = (factor: number) => setZoom(Math.max(0.05, Math.min(8, scale * factor)));
  if (failed) return <FileSurfaceFailure message={gt("Unable to load image.")} />;
  return (
    <>
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-(--ex-border)/60 px-3 py-1 text-xs text-(color:--ex-text-muted)">
        <span className="tabular-nums">
          {natural.width
            ? `${natural.width.toLocaleString()} × ${natural.height.toLocaleString()}`
            : gt("Loading image…")}
        </span>
        <div className="flex items-center gap-1">
          <FileSurfaceAction
            label={gt("Zoom out")}
            disabled={!natural.width || scale <= 0.05}
            onPress={() => changeZoom(1 / 1.25)}
          >
            <MinusIcon className="size-3.5" />
          </FileSurfaceAction>
          <span className="min-w-10 text-center tabular-nums">{Math.round(scale * 100)}%</span>
          <FileSurfaceAction
            label={gt("Zoom in")}
            disabled={!natural.width || scale >= 8}
            onPress={() => changeZoom(1.25)}
          >
            <PlusIcon className="size-3.5" />
          </FileSurfaceAction>
          <FileSurfaceAction
            label={gt("Fit image")}
            pressed={zoom === null}
            onPress={() => setZoom(null)}
          >
            <ScanIcon className="size-3.5" />
          </FileSurfaceAction>
          <FileSurfaceAction
            label={gt("Actual image size")}
            pressed={zoom === 1}
            onPress={() => setZoom(1)}
          >
            <MaximizeIcon className="size-3.5" />
          </FileSurfaceAction>
        </div>
      </div>
      <div ref={ref} className="min-h-0 flex-1 overflow-auto">
        <div
          className="flex min-h-full min-w-full items-center justify-center p-4"
          style={{
            width: natural.width ? natural.width * scale + 32 : undefined,
            height: natural.height ? natural.height * scale + 32 : undefined,
          }}
        >
          <button
            type="button"
            aria-label={gt("Zoom {name}", { name: props.name })}
            disabled={props.renderExpandedImage === undefined}
            className="shrink-0 enabled:cursor-zoom-in"
            onClick={() => setExpanded(true)}
          >
            <AttachmentImage
              name={props.name}
              mimeType={props.mimeType}
              src={props.src}
              alt={props.name}
              className="block max-w-none"
              style={
                natural.width
                  ? { width: natural.width * scale, height: natural.height * scale }
                  : { maxWidth: "100%" }
              }
              onLoad={(event) =>
                setNatural({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                })
              }
              onError={() => {
                setFailed(true);
                props.onError?.();
              }}
            />
          </button>
        </div>
      </div>
      {expanded
        ? props.renderExpandedImage?.({
            src: props.src,
            name: props.name,
            mimeType: props.mimeType,
            onClose: () => setExpanded(false),
          })
        : null}
    </>
  );
}

import type { PreviewStreamElement } from "@exodus/client-runtime/workspace";
import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";

type Point = { x: number; y: number };
type Bounds = Point & { width: number; height: number };

export interface PreviewPick {
  readonly cancel: () => void;
  readonly fail: () => void;
  readonly attach: (file: File, label: string) => void;
}

// The JPEG is object-fit: contain. Ignore the letterbox and crop in bitmap pixels.
function frameBounds(canvas: HTMLCanvasElement) {
  const box = canvas.getBoundingClientRect();
  const scale = Math.min(box.width / canvas.width, box.height / canvas.height);
  const width = canvas.width * scale;
  const height = canvas.height * scale;
  return { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height };
}

type ProbeOptions = {
  pending: RefObject<number | null>;
  queued: RefObject<Point | null>;
  timeout: RefObject<number | undefined>;
  response: RefObject<((id: number, element: PreviewStreamElement | null) => void) | null>;
  inspect: (point: Point, details: boolean) => number | null;
  capture: (bounds: Bounds, label: string) => void;
  show: (rect: Bounds | null) => void;
  fail: () => void;
};

function createProbe({
  pending,
  queued,
  timeout,
  response,
  inspect,
  capture,
  show,
  fail,
}: ProbeOptions) {
  return function probe(point: Point, details: boolean) {
    if (!details && pending.current !== null) {
      queued.current = point;
      return;
    }
    const request = inspect(point, details);
    if (request === null) return fail();
    pending.current = request;
    window.clearTimeout(timeout.current);
    timeout.current = window.setTimeout(fail, 4000);
    response.current = (id, element) => {
      if (id !== pending.current) return;
      window.clearTimeout(timeout.current);
      pending.current = null;
      if (details) {
        if (element) capture(element, element.label);
        else fail();
        return;
      }
      show(element);
      const next = queued.current;
      queued.current = null;
      if (next) probe(next, false);
    };
  };
}

export function PreviewPicker({
  pick,
  canvasRef,
  inspect,
  response,
}: {
  pick: PreviewPick;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  inspect: (point: Point, details: boolean) => number | null;
  response: RefObject<((id: number, element: PreviewStreamElement | null) => void) | null>;
}) {
  const [outline, setOutline] = useState<Bounds | null>(null);
  const start = useRef<Point | null>(null);
  const pending = useRef<number | null>(null);
  const finishing = useRef(false);
  const live = useRef(false);
  const timeout = useRef<number | undefined>(undefined);
  const queued = useRef<Point | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- bind Escape and outstanding stream replies to this mounted gesture.
  useLayoutEffect(() => {
    live.current = true;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      pick.cancel();
    };
    window.addEventListener("keydown", escape, true);
    return () => {
      live.current = false;
      window.clearTimeout(timeout.current);
      response.current = null;
      window.removeEventListener("keydown", escape, true);
    };
  }, [pick, response]);

  function show(rect: Bounds | null) {
    const canvas = canvasRef.current;
    if (!canvas || !rect) return setOutline(null);
    const frame = frameBounds(canvas);
    setOutline({
      x: frame.x + rect.x * frame.width,
      y: frame.y + rect.y * frame.height,
      width: rect.width * frame.width,
      height: rect.height * frame.height,
    });
  }

  function capture(rect: Bounds, label: string) {
    const source = canvasRef.current;
    if (!source) return pick.fail();
    const crop = document.createElement("canvas");
    crop.width = Math.max(1, Math.round(rect.width * source.width));
    crop.height = Math.max(1, Math.round(rect.height * source.height));
    const context = crop.getContext("2d");
    if (!context) return pick.fail();
    context.drawImage(
      source,
      rect.x * source.width,
      rect.y * source.height,
      rect.width * source.width,
      rect.height * source.height,
      0,
      0,
      crop.width,
      crop.height,
    );
    // Encode synchronously: Chromium may defer a toBlob callback until the page is idle,
    // which holds the attachment back while the page stays busy.
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      const dataUrl = crop.toDataURL("image/png");
      const comma = dataUrl.indexOf(",");
      if (comma < 0 || !dataUrl.startsWith("data:image/png")) return pick.fail();
      const binary = atob(dataUrl.slice(comma + 1));
      bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    } catch {
      return pick.fail();
    }
    if (!live.current) return;
    pick.attach(new File([bytes], "preview.png", { type: "image/png" }), label);
  }

  function clearHover() {
    queued.current = pending.current = null;
    window.clearTimeout(timeout.current);
    show(null);
  }

  function pointer(event: PointerEvent<HTMLDivElement>) {
    const canvas = canvasRef.current;
    if (!canvas || !event.isPrimary || finishing.current) return;
    const probe = createProbe({
      pending,
      queued,
      timeout,
      response,
      inspect,
      capture,
      show,
      fail: pick.fail,
    });
    const frame = frameBounds(canvas);
    const box = canvas.getBoundingClientRect();
    const x = (event.clientX - box.left - frame.x) / frame.width;
    const y = (event.clientY - box.top - frame.y) / frame.height;
    const origin = start.current;
    if (!origin && !(x >= 0 && x < 1 && y >= 0 && y < 1)) return clearHover();
    const point = { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
    if (event.type === "pointerdown") {
      if (event.button !== 0) return;
      clearHover();
      event.currentTarget.setPointerCapture(event.pointerId);
      start.current = point;
      return;
    }
    if (!origin) {
      if (event.type === "pointermove") probe(point, false);
      return;
    }
    const rect = {
      x: Math.min(origin.x, point.x),
      y: Math.min(origin.y, point.y),
      width: Math.abs(point.x - origin.x),
      height: Math.abs(point.y - origin.y),
    };
    const region = rect.width * frame.width >= 3 && rect.height * frame.height >= 3;
    if (event.type === "pointermove") return show(region ? rect : null);
    finishing.current = true;
    if (region) capture(rect, "Region");
    else probe(origin, true);
  }

  return (
    <div
      className="absolute inset-0 cursor-crosshair touch-none"
      data-slot="preview-picker"
      onPointerMove={pointer}
      onPointerDown={pointer}
      onPointerUp={pointer}
      onPointerCancel={pick.cancel}
      onPointerLeave={() => {
        if (!start.current) clearHover();
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {outline && (
        <div
          className="pointer-events-none absolute bg-(--ex-accent)/10 outline-2 outline-(--ex-accent) -outline-offset-2"
          style={{ left: outline.x, top: outline.y, width: outline.width, height: outline.height }}
        />
      )}
    </div>
  );
}

import { useLayoutEffect, useRef } from "react";
import { inkTailOverlap, inkTailRange, readInkTail, type InkTail } from "./streamInkTail";
import { roomFadeMs } from "./useRoomReading";
import "./streamInk.css";

const SHADE_COUNT = 16;
const MAX_WET_GLYPHS = 384;
const DRY_TIME_MS = 410;
const MAX_SPREAD_MS = 220;
const GLYPH_INTERVAL_MS = 9;
let segmenter: Intl.Segmenter | undefined;

interface InkMark {
  readonly start: number;
  readonly end: number;
  readonly arrived: number;
}

interface InkBand {
  readonly shade: string;
  readonly range: StaticRange;
}

// CSS Highlights belong to the document. Different replies can share a shade.
// Keep one range for each contiguous band, not one browser mutation per glyph.
function addBand(band: InkBand) {
  let highlight = CSS.highlights.get(band.shade);
  if (!highlight) {
    highlight = new Highlight();
    CSS.highlights.set(band.shade, highlight);
  }
  highlight.add(band.range);
}
function removeBand(band: InkBand) {
  const highlight = CSS.highlights.get(band.shade);
  highlight?.delete(band.range);
  if (highlight?.size === 0) CSS.highlights.delete(band.shade);
}

export interface StreamFrame {
  readonly text: string;
  readonly appended: number;
}

function wetRanges(tail: InkTail, start: number, now: number, previousArrival: number): InkMark[] {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const ranges = tail.segments
    .flatMap((slice) => {
      const begin = Math.max(0, start - slice.start);
      if (begin >= slice.text.length) return [];
      return [...segmenter!.segment(slice.text.slice(begin))].map(({ index, segment }) => {
        const from = slice.start + begin + index;
        return { start: from, end: from + segment.length };
      });
    })
    .slice(-MAX_WET_GLYPHS);
  // Make adjacent packets part of one bounded optical wave. Never delay layout
  // or extend a visual typing queue in proportion to a large provider burst.
  const first = Math.min(now + MAX_SPREAD_MS, Math.max(now, previousArrival + GLYPH_INTERVAL_MS));
  const span = Math.min(
    now + MAX_SPREAD_MS - first,
    Math.max(0, (ranges.length - 1) * GLYPH_INTERVAL_MS),
  );
  return ranges.map((range, index) => ({
    ...range,
    arrived: first + (index / Math.max(1, ranges.length - 1)) * span,
  }));
}

function paintBands(
  tail: InkTail,
  marks: readonly InkMark[],
  time: number,
  old: Map<string, InkBand>,
) {
  const next = new Map<string, InkBand>();
  let leaf = 0;
  let pending: { start: number; end: number; shade: string; leaf: number } | undefined;
  function flush() {
    if (!pending) return;
    const { start, end, shade } = pending;
    const key = `${start}:${end}:${shade}`;
    const existing = old.get(key);
    const range = inkTailRange(tail, start, end);
    if (
      existing &&
      range &&
      existing.range.startContainer === range.startContainer &&
      existing.range.endContainer === range.endContainer &&
      existing.range.startOffset === range.startOffset &&
      existing.range.endOffset === range.endOffset
    ) {
      next.set(key, existing);
    } else {
      if (existing) removeBand(existing);
      if (range) {
        const band = { range, shade };
        addBand(band);
        next.set(key, band);
      }
    }
    pending = undefined;
  }
  for (const mark of marks) {
    const age = Math.max(0, (time - mark.arrived) / DRY_TIME_MS);
    if (age >= 1) continue;
    const shade = "ink-" + (1 + Math.min(SHADE_COUNT - 1, Math.floor(age * SHADE_COUNT)));
    while (
      leaf < tail.segments.length &&
      mark.start >= tail.segments[leaf]!.start + tail.segments[leaf]!.text.length
    )
      leaf++;
    if (pending && pending.end === mark.start && pending.shade === shade && pending.leaf === leaf)
      pending.end = mark.end;
    else {
      flush();
      pending = { start: mark.start, end: mark.end, shade, leaf };
    }
  }
  flush();
  for (const [key, band] of old) if (!next.has(key)) removeBand(band);
  return next;
}

export function useStreamInk(frame: StreamFrame | null) {
  const rootRef = useRef<HTMLElement>(null);
  const trail = useRef<InkMark[]>([]);
  const previous = useRef<InkTail | null>(null);
  // A provider packet changes the active tail, not the whole optical layer.
  // Keep still-valid ranges across commits; Markdown can replace text nodes.
  const activeBands = useRef(new Map<string, InkBand>());

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- document-global highlights must be released when the owner unmounts
  useLayoutEffect(() => {
    const bands = activeBands;
    return () => {
      for (const band of bands.current.values()) removeBand(band);
      bands.current.clear();
    };
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- bind optical ink to the committed text nodes before paint and release on detach
  useLayoutEffect(() => {
    const root = rootRef.current;
    const marks = trail.current;
    if (!root || !frame || !CSS.highlights || typeof Highlight === "undefined") {
      previous.current = null;
      marks.length = 0;
      for (const band of activeBands.current.values()) removeBand(band);
      activeBands.current.clear();
      return;
    }
    const old = previous.current;
    const tail = readInkTail(root);
    previous.current = tail;
    if (frame.appended === 0) {
      // A correction, restored view or initial history is already read.
      marks.length = 0;
      for (const band of activeBands.current.values()) removeBand(band);
      activeBands.current.clear();
      return;
    }
    const now = performance.now();
    const overlap = old ? inkTailOverlap(old.text, tail.text) : 0;
    const removed = (old?.text.length ?? 0) - overlap;
    const kept = marks.flatMap((mark) => {
      if (mark.start < removed || now - mark.arrived >= DRY_TIME_MS) return [];
      const start = mark.start - removed,
        end = mark.end - removed;
      return end <= tail.text.length ? [{ ...mark, start, end }] : [];
    });
    // A Markdown rewrite may obscure the overlap. Never re-ink the whole
    // history: fall back only when the received suffix really matches the DOM.
    const raw = frame.text.slice(-Math.min(frame.appended, tail.text.length)).trimEnd();
    const start =
      old && old.text.length > 0 && overlap === 0
        ? raw && tail.text.endsWith(raw)
          ? tail.text.length - raw.length
          : tail.text.length
        : overlap;
    const next = [
      ...kept,
      ...wetRanges(tail, start, now, kept.at(-1)?.arrived ?? now - GLYPH_INTERVAL_MS),
    ].slice(-MAX_WET_GLYPHS);
    marks.splice(0, marks.length, ...next);
    let animation: number | undefined;
    const paint = (time: number) => {
      activeBands.current = paintBands(tail, marks, time, activeBands.current);
      if (activeBands.current.size) animation = requestAnimationFrame(paint);
      else marks.length = 0;
    };
    paint(now);
    return () => {
      if (animation !== undefined) cancelAnimationFrame(animation);
    };
  }, [frame]);

  return rootRef;
}

// A buffered Room reply is already complete. Settle the rendered Markdown gently
// via GPU-composited opacity and slight vertical rest without per-character throttling.
export function useRoomReplyInk(
  rootRef: React.RefObject<HTMLElement | null>,
  duration: number | undefined,
  text: string,
) {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- optical settle animation must bind before paint and cancel cleanly on skip, recycling or unmount
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!duration || !root || !text || typeof root.animate !== "function") return;
    const settle = root.animate(
      [
        { opacity: 0, transform: "translate3d(0, 4px, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" },
      ],
      {
        duration: Math.min(duration, roomFadeMs, 300),
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
    );
    return () => settle.cancel();
  }, [rootRef, duration, text]);
}

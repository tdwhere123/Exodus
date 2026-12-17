import { useLayoutEffect, useRef } from "react";
import { CARD_TRANSITION } from "~/ui/motion/motionTokens";
import { roomFadeMs } from "./useRoomReading";
import "./streamInk.css";

const shades = ["ink-1", "ink-2", "ink-3", "ink-4", "ink-5", "ink-6"] as const;
const trailLength = shades.length * 2;
const dryTime = CARD_TRANSITION.duration * 1000;
let segmenter: Intl.Segmenter | undefined;

interface InkMark {
  readonly range: StaticRange;
  readonly arrived: number;
  shade?: string;
}

// Highlights belong to the document. Multiple Room replies can share a shade.
function tint(mark: InkMark, shade?: string) {
  if (mark.shade === shade) return;
  if (mark.shade) {
    const previous = CSS.highlights.get(mark.shade);
    previous?.delete(mark.range);
    if (previous?.size === 0) CSS.highlights.delete(mark.shade);
    delete mark.shade;
  }
  if (shade) {
    let highlight = CSS.highlights.get(shade);
    if (!highlight) {
      highlight = new Highlight();
      CSS.highlights.set(shade, highlight);
    }
    highlight.add(mark.range);
    mark.shade = shade;
  }
}

// Follow only the final prose leaf. Code, links and generated Markdown controls
// keep their own colors. Native ranges follow line wraps without layout reads.
function proseTail(root: HTMLElement) {
  let leaf = root.lastElementChild;
  while (leaf?.lastChild instanceof Element) leaf = leaf.lastChild;
  return leaf?.matches("p, li, strong, em") && leaf.lastChild instanceof Text
    ? leaf.lastChild
    : null;
}

export interface StreamFrame {
  readonly text: string;
  readonly appended: number;
}

export function useStreamInk(frame: StreamFrame | null) {
  const rootRef = useRef<HTMLElement>(null);
  const trail = useRef<InkMark[]>([]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- bind browser highlights to the committed Markdown text nodes before paint and release them on detach
  useLayoutEffect(() => {
    const node = frame?.appended && rootRef.current ? proseTail(rootRef.current) : null;
    const marks = trail.current;
    if (!node || !frame || !CSS.highlights || typeof Highlight === "undefined") {
      marks.length = 0;
      return;
    }

    const now = performance.now();
    // Bound segmentation even when a stalled stream delivers a very large burst.
    const added = frame.text.slice(-Math.min(frame.appended, trailLength * 8)).trimEnd();
    const suffix = added.slice(-node.length);
    if (marks.at(-1)?.range.endContainer !== node) marks.length = 0;
    if (suffix && node.data.endsWith(suffix)) {
      segmenter = segmenter ?? new Intl.Segmenter(undefined, { granularity: "grapheme" });
      const glyphs = [...segmenter.segment(suffix)].slice(-trailLength);
      if (marks.length + glyphs.length > trailLength) {
        marks.splice(0, marks.length + glyphs.length - trailLength);
      }
      for (const { index, segment } of glyphs) {
        const startOffset = node.length - suffix.length + index;
        marks.push({
          arrived: now,
          range: new StaticRange({
            startContainer: node,
            endContainer: node,
            startOffset,
            endOffset: startOffset + segment.length,
          }),
        });
      }
    } else if (suffix) {
      marks.length = 0;
    }

    let animation: number | undefined;
    const paint = (time: number) => {
      for (const [index, mark] of marks.entries()) {
        const distance = (marks.length - index - 1) / trailLength;
        const age = (time - mark.arrived) / dryTime;
        tint(mark, shades[Math.floor(Math.max(distance, age) * shades.length)]);
      }
      if (marks.at(-1)?.shade) animation = requestAnimationFrame(paint);
      else marks.length = 0;
    };
    paint(now);
    return () => {
      if (animation !== undefined) cancelAnimationFrame(animation);
      for (const mark of marks) tint(mark);
    };
  }, [frame]);

  return rootRef;
}

// A buffered Room reply is already complete. Tint the real Markdown text in
// place so line wrapping, selection and the list's measured row stay intact.
export function useRoomReplyInk(
  rootRef: React.RefObject<HTMLElement | null>,
  duration: number | undefined,
  text: string,
) {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- CSS highlight ranges must be installed before paint and detached on skip, recycling or unmount
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!duration || !root || !CSS.highlights || typeof Highlight === "undefined" || !text) return;
    const paragraphs = Array.from(root.querySelectorAll("p"));
    // Never hide code, links, controls or embedded content behind a text animation.
    if (
      !paragraphs.length ||
      paragraphs.some((p) => p.childNodes.length !== 1 || !(p.firstChild instanceof Text)) ||
      paragraphs.map((p) => p.textContent).join("") !== root.textContent
    )
      return;
    if (duration === roomFadeMs) {
      const fade = root.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration,
        easing: "ease-out",
      });
      return () => fade.cancel();
    }
    segmenter = segmenter ?? new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const marks: InkMark[] = [];
    let elapsed = 0;
    for (const p of paragraphs) {
      const node = p.firstChild as Text;
      for (const { index, segment } of segmenter.segment(node.data)) {
        marks.push({
          range: new StaticRange({
            startContainer: node,
            startOffset: index,
            endContainer: node,
            endOffset: index + segment.length,
          }),
          arrived: elapsed,
        });
        elapsed += /[。！？.!?]/.test(segment) ? 193 : /[，、,；;]/.test(segment) ? 106 : 39;
      }
      elapsed += 260;
    }
    const start = performance.now();
    const scale = (duration - 240) / (elapsed - 260 + 680);
    const levels = ["room-ink-clear", "room-ink-light", ...shades];
    let frame = 0;
    function paint(now: number) {
      const time = (now - start - 240) / scale;
      for (const mark of marks) {
        const progress = Math.min(1, Math.max(0, (time - mark.arrived) / 680));
        const eased = progress * progress * (3 - 2 * progress);
        tint(mark, levels[Math.floor(eased * levels.length)]);
      }
      if (marks.at(-1)?.shade) frame = requestAnimationFrame(paint);
    }
    paint(start);
    return () => {
      cancelAnimationFrame(frame);
      for (const mark of marks) tint(mark);
    };
  }, [rootRef, duration, text]);
}

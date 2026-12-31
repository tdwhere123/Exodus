const MAX_TAIL_UTF16 = 768;
const MAX_VISITED_NODES = 256;
// The ink follows prose, headings, lists and tables. Code, links, math and
// controls retain their normal semantic paints rather than being recolored.
const PROSE = "p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, strong, em, del";
const SKIP =
  "a, pre, code, button, input, textarea, svg, img, [aria-hidden='true'], [data-thread-find-ignore], [contenteditable='true'], [role='button'], .katex";

interface TailSegment {
  readonly node: Text;
  readonly text: string;
  readonly nodeOffset: number;
  readonly start: number;
}
export interface InkTail {
  readonly text: string;
  readonly segments: readonly TailSegment[];
}

/** Read a bounded suffix of actual rendered prose, not a raw Markdown suffix.
 * Walk backwards, never measuring layout or traversing the completed history.
 */
export function readInkTail(root: HTMLElement): InkTail {
  const reversed: Array<Omit<TailSegment, "start">> = [];
  let remaining = MAX_TAIL_UTF16;
  let visited = 0;
  const previous = (node: Node): Node | null => {
    for (let current: Node | null = node; current && current !== root; current = current.parentNode)
      if (current.previousSibling) return current.previousSibling;
    return null;
  };
  let node: Node | null = root.lastChild;
  while (node && remaining > 0 && ++visited <= MAX_VISITED_NODES) {
    if (node instanceof Element && !node.matches(SKIP) && node.lastChild) {
      node = node.lastChild;
      continue;
    }
    if (
      node instanceof Text &&
      node.parentElement?.closest(PROSE) &&
      !node.parentElement.closest(SKIP)
    ) {
      let offset = Math.max(0, node.length - remaining);
      if (offset > 0 && /[\uDC00-\uDFFF]/u.test(node.data[offset] ?? "")) offset++;
      const text = node.data.slice(offset);
      if (text) {
        reversed.push({ node, text, nodeOffset: offset });
        remaining -= text.length;
      }
    }
    node = previous(node);
  }
  let start = 0;
  const segments = reversed.reverse().map((slice) => {
    const segment = { ...slice, start };
    start += slice.text.length;
    return segment;
  });
  return { text: segments.map((segment) => segment.text).join(""), segments };
}

/** KMP suffix-prefix match: the visible tail window can slide as new text
 * arrives, but only actual new rendered characters deserve fresh ink. O(n).
 */
export function inkTailOverlap(previous: string, next: string): number {
  if (!next.length || !previous.length) return 0;
  if (next.startsWith(previous)) return previous.length;
  const prefix = new Int16Array(next.length);
  for (let i = 1, j = 0; i < next.length; i++) {
    while (j > 0 && next[i] !== next[j]) j = prefix[j - 1]!;
    if (next[i] === next[j]) j++;
    prefix[i] = j;
  }
  let matched = 0;
  for (let i = 0; i < previous.length; i++) {
    while (matched > 0 && (matched === next.length || previous[i] !== next[matched]))
      matched = prefix[matched - 1]!;
    if (previous[i] === next[matched]) matched++;
  }
  return matched;
}

export function inkTailRange(tail: InkTail, start: number, end: number): StaticRange | null {
  const slice = tail.segments.find(
    (segment) => start >= segment.start && end <= segment.start + segment.text.length,
  );
  if (!slice) return null;
  return new StaticRange({
    startContainer: slice.node,
    endContainer: slice.node,
    startOffset: slice.nodeOffset + start - slice.start,
    endOffset: slice.nodeOffset + end - slice.start,
  });
}

import { maskMarkdownFrontmatter } from "@exodus/shared/markdownFrontmatter";
import { parseMarkdownWithMath } from "@exodus/shared/markdownMath";
import {
  boundedExcerpt,
  lineRangeForOffsets,
  type ExcerptSpan,
} from "~/domains/interaction/selection/inlineSelection";

interface SourceNode {
  readonly type: string;
  readonly depth?: number;
  readonly value?: string;
  readonly children?: readonly SourceNode[];
  readonly position?:
    | {
        readonly start: { readonly offset?: number | undefined };
        readonly end: { readonly offset?: number | undefined };
      }
    | undefined;
}

const plain = (node: SourceNode): string =>
  node.children?.map(plain).join("") ?? (node.type === "break" ? "\n" : (node.value ?? ""));

const words = (value: string) => value.trim().replace(/\s+/gu, " ");

const quotedBlockSelector = "p,h1,h2,h3,h4,h5,h6";
const sourceTag = (node: SourceNode) => (node.type === "paragraph" ? "p" : `h${node.depth}`);

function closestBlock(node: Node) {
  return (
    (node instanceof Element ? node : node.parentElement)?.closest(quotedBlockSelector) ?? null
  );
}

/**
 * Words gives links/code their source offsets but not paragraphs/headings.
 * Only assign an offset if the rendered blocks align with parsed source in order.
 * Unmapped selections are still quotable, but without a guessed line number.
 */
export function readRenderedMarkdownSpan(
  root: HTMLElement,
  range: Range,
  source: string,
): ExcerptSpan | null {
  const excerpt = boundedExcerpt(range.toString());
  if (excerpt === null) return null;
  const withoutLine = { excerpt };
  const container = root.querySelector(".chat-markdown");
  const blockElement = closestBlock(range.startContainer);
  if (!container || !blockElement || blockElement !== closestBlock(range.endContainer)) {
    return withoutLine;
  }
  const rendered = Array.from(container.querySelectorAll(quotedBlockSelector));
  const index = rendered.indexOf(blockElement);
  if (index < 0) return withoutLine;

  const blocks: SourceNode[] = [];
  const visit = (node: SourceNode): boolean => {
    if (node.type === "html") return false;
    if (node.type === "paragraph" || node.type === "heading") blocks.push(node);
    return node.children?.every(visit) ?? true;
  };
  if (
    !visit(parseMarkdownWithMath(maskMarkdownFrontmatter(source))) ||
    rendered.length !== blocks.length
  ) {
    return withoutLine;
  }
  if (
    !rendered.every(
      (element, i) =>
        element.tagName.toLowerCase() === sourceTag(blocks[i]!) &&
        words(element.textContent ?? "") === words(plain(blocks[i]!)),
    )
  ) {
    return withoutLine;
  }

  const selected = blocks[index]!;
  const start = selected.position?.start.offset;
  const end = selected.position?.end.offset;
  if (
    start === undefined ||
    end === undefined ||
    start < 0 ||
    end > source.length ||
    end <= start
  ) {
    return withoutLine;
  }
  const authored = source.slice(start, end);
  const first = authored.indexOf(excerpt);
  const last = authored.lastIndexOf(excerpt);
  if (first >= 0 && words(authored) === words(plain(selected))) {
    const a = lineRangeForOffsets(source, start + first, start + first + excerpt.length);
    const b = lineRangeForOffsets(source, start + last, start + last + excerpt.length);
    if (a.startLine === b.startLine && a.endLine === b.endLine) return { excerpt, ...a };
  }
  const block = lineRangeForOffsets(source, start, end);
  // A single mapped line remains exact even across emphasis or entities.
  return block.startLine === block.endLine ? { excerpt, ...block } : withoutLine;
}

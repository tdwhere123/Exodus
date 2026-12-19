import type { Element, ElementContent, Root } from "hast";
import type Katex from "katex";
import rehypeRaw from "rehype-raw";
import { unified } from "unified";

export interface KatexMathMeta {
  readonly tex: string;
  readonly display: boolean;
}

// Styled in apps/web markdown.css too because Tailwind v4 scans apps/web, not packages/shared.
const MATH_SCROLL_CLASSES = [
  "max-w-full",
  "overflow-x-auto",
  "overflow-y-hidden",
  "px-0.5",
  "py-0.75",
  "in-[.chat-markdown-table-container]:max-w-none",
  "in-[.chat-markdown-table-container]:overflow-visible",
];

const katexHtmlParser = unified().use(rehypeRaw).freeze();
const mathMetaByElement = new WeakMap<Element, KatexMathMeta>();

// KaTeX is large, so hosts load it on demand and install it here before compiling math.
let katex: typeof Katex | undefined;

export function installKatex(module: typeof Katex): void {
  katex = module;
}

export function isKatexInstalled(): boolean {
  return katex !== undefined;
}

/** Reads stored TeX/mode metadata from a KaTeX math wrapper element produced by this module. */
export function katexMathMetaOf(element: Element): KatexMathMeta | undefined {
  return mathMetaByElement.get(element);
}

/**
 * Renders LaTeX using KaTeX HTML+MathML (`trust: false`) wrapped in a `[data-markdown-math]`
 * span preserving copyable LaTeX delimiters for markdown-clipboard and assistant citation selection.
 */
export function renderKatexMathElement(rawTex: string, display: boolean): Element {
  if (katex === undefined) throw new Error("Install KaTeX before compiling Markdown math.");
  const tex = rawTex.trim();
  const renderedHtml = katex.renderToString(tex, {
    displayMode: display,
    throwOnError: false,
    output: "htmlAndMathml",
    strict: false,
    trust: false,
  });
  const parsed = katexHtmlParser.runSync({
    type: "root",
    children: [{ type: "raw", value: renderedHtml }],
  } as unknown as Root);

  const element: Element = {
    type: "element",
    tagName: "span",
    properties: display
      ? {
          className: ["chat-markdown-math-display", "block", ...MATH_SCROLL_CLASSES],
          dataMarkdownMath: "display",
          dataMarkdownCopy: `\\[\n${tex}\n\\]\n\n`,
        }
      : {
          className: ["inline-block", "align-middle", ...MATH_SCROLL_CLASSES],
          dataMarkdownMath: "inline",
          dataMarkdownCopy: `\\(${tex}\\)`,
        },
    children: parsed.children as ElementContent[],
  };
  mathMetaByElement.set(element, { tex, display });
  return element;
}

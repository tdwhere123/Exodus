import type { Element, ElementContent, Root } from "hast";
import type { Code, Root as MdastRoot, RootContent as MdastRootContent } from "mdast";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { type PluggableList, type Processor, type Transformer, unified } from "unified";

import { hasHistoryLinks, parseHistoryLinkHref } from "../../orchestration/historyLinks.ts";
import {
  remarkCodexDirectives,
  remarkCodexDirectiveSyntax,
} from "../directives/codexMarkdownDirectives.ts";
import { katexMathMetaOf, renderKatexMathElement } from "./markdownKatex.ts";

export { installKatex, isKatexInstalled } from "./markdownKatex.ts";
import {
  chatMarkdownRehypePlugins,
  chatMarkdownRemarkPlugins,
  rehypeRawWhenPresent,
} from "./markdownPipeline.ts";
import { mathKind } from "./syntax/markdownMath.ts";

export interface MarkdownAutolinkMatch {
  readonly index: number;
  readonly text: string;
  readonly label: string;
  readonly url: string;
  readonly kind: string;
}

export interface ChatMarkdownWebHooks {
  readonly expandEmoji?: ((text: string) => string) | undefined;
  readonly autolinks?: ((text: string) => ReadonlyArray<MarkdownAutolinkMatch>) | undefined;
  readonly resolveImageUrl?: ((src: string) => string) | undefined;
}

export interface ChatMarkdownWebExtensions {
  readonly userMessage?: boolean | undefined;
  readonly leadingWhitespace?: boolean | undefined;
  readonly inert?: boolean | undefined;
  readonly preview?: { readonly fallback: string; readonly maxLength: number } | undefined;
  readonly hooks?: ChatMarkdownWebHooks | undefined;
}

export interface CompileChatMarkdownHastOptions {
  readonly math?: boolean | undefined;
  readonly breaks?: boolean | undefined;
  readonly escapeHtml?: boolean | undefined;
  readonly skipHtml?: boolean | undefined;
  readonly insights?: boolean | undefined;
  readonly directives?: boolean | undefined;
  readonly extensions?: ChatMarkdownWebExtensions | undefined;
}

export interface MarkdownTreeOptions {
  readonly skipHtml?: boolean | undefined;
  readonly singleTilde?: boolean | undefined;
  readonly math?: boolean | undefined;
}

type HtmlMode = "raw" | "escape" | "skip";

interface MathPlaceholderEntry {
  readonly tex: string;
  readonly display: boolean;
}

interface CompileFileState {
  readonly source: string;
  readonly sanitized: boolean;
  readonly mathNonce: string;
  readonly mathEntries: Map<string, MathPlaceholderEntry>;
  readonly historyNonce: string;
  readonly historyEntries: Map<string, string>;
  readonly hooks?: ChatMarkdownWebHooks | undefined;
}

interface ProcessorConfig {
  readonly sanitize: boolean;
  readonly math: boolean;
  readonly breaks: boolean;
  readonly singleTilde: boolean;
  readonly orderedListNumbers: boolean;
  readonly leadingWhitespace: boolean;
  readonly insights: boolean;
  readonly directives: boolean;
  readonly htmlMode: HtmlMode;
}

const PROCESSOR_CACHE = new Map<string, Processor<MdastRoot, MdastRoot, Root>>();

function createRandomNonce(prefix: string): string {
  const bytes = new Uint32Array(2);
  globalThis.crypto.getRandomValues(bytes);
  return `${prefix}-${bytes[0]!.toString(36)}-${bytes[1]!.toString(36)}`;
}

function fileStateOf(file: unknown): CompileFileState | undefined {
  const data = (file as { readonly data?: { readonly exodusWebHast?: CompileFileState } } | null)
    ?.data;
  return data?.exodusWebHast;
}

function isClosedMathCodeBlock(node: Code, source: string): boolean {
  if (node.lang !== "math") return false;
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return false;
  const authored = source.slice(start, end);
  const open = /^[ \t]*(`{3,}|~{3,})/.exec(authored)?.[1];
  const close = /\n[ \t>]*(`{3,}|~{3,})[ \t\r]*$/.exec(authored)?.[1];
  if (!open || !close || open[0] !== close[0] || close.length < open.length) return false;
  return (
    authored.replace(/\r$/, "").split(/\r\n|\r|\n/).length > node.value.split(/\r\n|\r|\n/).length
  );
}

function mathDisplayMode(node: MdastRootContent, source: string): boolean {
  if (node.type === "math" || node.type === "code") return true;
  if (node.type !== "inlineMath") return false;
  const className = node.data?.hProperties?.className;
  const kind = mathKind(Array.isArray(className) ? className.join(" ") : undefined);
  if (kind === "display") return true;
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return false;
  return /^(?:\$\$|\\\[)/.test(source.slice(start, end));
}

function createMathPlaceholderNode(node: MdastRootContent, token: string): MdastRootContent {
  return {
    type: "text",
    value: "",
    ...(node.position === undefined ? {} : { position: node.position }),
    data: {
      hName: "span",
      hProperties: { id: token },
      hChildren: [],
    },
  } as unknown as MdastRootContent;
}

function remarkPrepareMathPlaceholders(): Transformer<MdastRoot> {
  return (tree, file) => {
    const state = fileStateOf(file);
    if (!state) return;

    const visit = (parent: { children?: MdastRootContent[] }) => {
      if (!parent.children) return;
      for (let index = 0; index < parent.children.length; index++) {
        const child = parent.children[index]!;
        if (
          child.type === "inlineMath" ||
          child.type === "math" ||
          (child.type === "code" && isClosedMathCodeBlock(child, state.source))
        ) {
          const tex = "value" in child && typeof child.value === "string" ? child.value : "";
          const token = `${state.mathNonce}-${state.mathEntries.size}`;
          state.mathEntries.set(token, { tex, display: mathDisplayMode(child, state.source) });
          parent.children[index] = createMathPlaceholderNode(child, token);
          continue;
        }
        if ("children" in child) visit(child as { children?: MdastRootContent[] });
      }
    };

    visit(tree as { children?: MdastRootContent[] });
  };
}

const BLOCK_HTML_PARENTS = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

function remarkEscapeRawHtml(): Transformer<MdastRoot> {
  return (tree) => {
    const visit = (node: MdastRoot | MdastRootContent) => {
      if (!("children" in node)) return;
      const isBlockParent = BLOCK_HTML_PARENTS.has(node.type);
      const children = node.children as MdastRootContent[];
      for (let index = 0; index < children.length; index++) {
        const child = children[index]!;
        if (child.type === "html") {
          const textNode: MdastRootContent = {
            type: "text",
            value: child.value,
            ...(child.position === undefined ? {} : { position: child.position }),
          };
          children[index] = isBlockParent
            ? ({
                type: "paragraph",
                children: [textNode],
                ...(child.position === undefined ? {} : { position: child.position }),
              } as MdastRootContent)
            : textNode;
          continue;
        }
        visit(child);
      }
    };

    visit(tree);
  };
}

function linkifiedTextNodes(
  text: string,
  autolinks: NonNullable<ChatMarkdownWebHooks["autolinks"]>,
): ElementContent[] | null {
  const found = autolinks(text);
  if (found.length === 0) return null;
  const parts: ElementContent[] = [];
  let cursor = 0;
  for (const reference of found) {
    if (cursor < reference.index) {
      parts.push({ type: "text", value: text.slice(cursor, reference.index) });
    }
    parts.push({
      type: "element",
      tagName: "a",
      properties: { href: reference.url, dataPullRequestAutolink: reference.kind },
      children: [{ type: "text", value: reference.label }],
    });
    cursor = reference.index + reference.text.length;
  }
  if (cursor < text.length) parts.push({ type: "text", value: text.slice(cursor) });
  return parts;
}

function normalizeRawWindowsHref(href: string): string {
  const withBackslashes = href.replace(/%5C/gi, "\\");
  return /^[A-Za-z]:[\\/]/.test(withBackslashes)
    ? `file:///${withBackslashes.replaceAll("\\", "/")}`
    : href;
}

function transformElementBeforeSanitize(
  element: Element,
  state: CompileFileState,
  trackHistory: boolean,
): void {
  const { tagName, properties } = element;
  if (tagName === "img") {
    const resolveImageUrl = state.hooks?.resolveImageUrl;
    if (resolveImageUrl) {
      for (const key of ["src", "dataDarkSrc", "dataLightSrc"] as const) {
        const current = properties[key];
        if (typeof current === "string") properties[key] = resolveImageUrl(current);
      }
    }
    return;
  }
  if (tagName !== "a" || typeof properties.href !== "string") return;

  const normalizedHref = normalizeRawWindowsHref(properties.href);
  if (normalizedHref !== properties.href) properties.href = normalizedHref;

  if (trackHistory && parseHistoryLinkHref(normalizedHref)) {
    const token = `${state.historyNonce}-${state.historyEntries.size}`;
    state.historyEntries.set(token, normalizedHref);
    properties.href = `#${token}`;
  }
}

function rehypePrepareBeforeSanitize(): Transformer<Root> {
  return (tree, file) => {
    const state = fileStateOf(file);
    if (!state) return;
    const trackHistory = hasHistoryLinks(state.source);
    const { hooks } = state;

    const visit = (node: Root | Element, inLink: boolean, inCode: boolean) => {
      const children = node.children as ElementContent[];
      for (let index = 0; index < children.length; index++) {
        const child = children[index]!;
        if (child.type === "text") {
          if (inCode) continue;
          if (hooks?.expandEmoji && child.value.includes(":")) {
            child.value = hooks.expandEmoji(child.value);
          }
          if (!inLink && hooks?.autolinks) {
            const parts = linkifiedTextNodes(child.value, hooks.autolinks);
            if (parts) {
              children.splice(index, 1, ...parts);
              index += parts.length - 1;
            }
          }
          continue;
        }
        if (child.type !== "element") continue;
        transformElementBeforeSanitize(child, state, trackHistory);
        visit(
          child,
          inLink || child.tagName === "a",
          inCode || child.tagName === "code" || child.tagName === "pre",
        );
      }
    };

    visit(tree, false, false);
  };
}

function rehypeRestoreProtectedNodes(): Transformer<Root> {
  return (tree, file) => {
    const state = fileStateOf(file);
    if (!state || (state.mathEntries.size === 0 && state.historyEntries.size === 0)) return;

    const visit = (node: Root | Element) => {
      const children = node.children as ElementContent[];
      for (let index = 0; index < children.length; index++) {
        const child = children[index]!;
        if (child.type !== "element") continue;

        if (child.tagName === "a" && state.historyEntries.size > 0) {
          const href = child.properties.href;
          if (typeof href === "string" && href.startsWith("#")) {
            const token = href.slice(1);
            const originalHref = state.historyEntries.get(token);
            if (originalHref !== undefined) {
              state.historyEntries.delete(token);
              child.properties.href = originalHref;
            }
          }
        }

        if (child.tagName === "span" && state.mathEntries.size > 0) {
          const rawId = child.properties.id;
          if (typeof rawId === "string") {
            const token = state.sanitized
              ? rawId.startsWith("user-content-")
                ? rawId.slice("user-content-".length)
                : ""
              : rawId;
            const math = token ? state.mathEntries.get(token) : undefined;
            if (math) {
              state.mathEntries.delete(token);
              children[index] = renderKatexMathElement(math.tex, math.display);
              continue;
            }
          }
        }

        visit(child);
      }
    };

    visit(tree);
  };
}

const textOf = (node: ElementContent): string =>
  node.type === "text"
    ? node.value
    : node.type === "element"
      ? node.children.map(textOf).join("")
      : "";

function makeInert(node: Root | Element): void {
  const children = node.children as ElementContent[];
  for (let index = 0; index < children.length; index++) {
    const child = children[index]!;
    if (child.type !== "element") continue;
    if (child.tagName === "a") {
      children.splice(index, 1, ...child.children);
      index--;
      continue;
    }
    if (child.tagName === "img") {
      children[index] = { type: "text", value: String(child.properties.alt ?? "") };
      continue;
    }
    if (child.tagName === "code" && child.properties.dataInlineCode !== undefined) {
      children[index] = { type: "text", value: textOf(child) };
      continue;
    }
    if (
      child.tagName === "code" &&
      String(child.properties.className ?? "").includes("language-mermaid")
    ) {
      child.properties.className = ["language-text"];
    }
    makeInert(child);
  }
}

const PREVIEW_SEPARATED = new Set([
  "blockquote",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tr",
]);

function flattenPreview(
  tree: Root,
  preview: NonNullable<ChatMarkdownWebExtensions["preview"]>,
): Root {
  const children: ElementContent[] = [];
  let remaining = preview.maxLength;
  let fragments: string[] = [];
  const flush = () => {
    if (fragments.length === 0) return;
    children.push({ type: "text", value: fragments.join("").replace(/\s+/g, " ") });
    fragments = [];
  };
  const take = (value: string) => {
    const text = value.slice(0, remaining);
    remaining = text.length < value.length ? 0 : remaining - text.length;
    return text.replace(/[\uD800-\uDBFF]$/, "");
  };
  const visit = (node: Root | ElementContent) => {
    if (remaining === 0) return;
    if (node.type === "text") {
      fragments.push(take(node.value));
      return;
    }
    if (node.type === "element" && node.properties.dataMarkdownMath !== undefined) {
      flush();
      const meta = katexMathMetaOf(node);
      children.push(meta?.display ? renderKatexMathElement(meta.tex, false) : node);
      return;
    }
    if (node.type === "element" && node.tagName === "img") {
      fragments.push(take(String(node.properties.alt ?? "")));
      return;
    }
    if (node.type === "element" && node.tagName === "br") {
      fragments.push(take(" "));
      return;
    }
    if (node.type !== "root" && node.type !== "element") return;
    const separates = node.type === "root" || PREVIEW_SEPARATED.has(node.tagName);
    let first = true;
    for (const child of node.children as ElementContent[]) {
      if (remaining === 0) break;
      if (child.type === "text" && child.value.trim() === "" && separates) continue;
      if (!first && separates) fragments.push(take(" "));
      first = false;
      visit(child);
    }
  };
  visit(tree);
  flush();
  const head = children[0];
  const tail = children.at(-1);
  if (head?.type === "text") head.value = head.value.trimStart();
  if (tail?.type === "text") tail.value = tail.value.trimEnd();
  const visible = children.some((child) => child.type !== "text" || child.value);
  return {
    type: "root",
    children: visible ? children : [{ type: "text", value: preview.fallback }],
  };
}

function getProcessor(config: ProcessorConfig): Processor<MdastRoot, MdastRoot, Root> {
  const key = [
    +config.sanitize,
    +config.math,
    +config.breaks,
    +config.singleTilde,
    +config.orderedListNumbers,
    +config.leadingWhitespace,
    +config.insights,
    +config.directives,
    config.htmlMode,
  ].join(":");
  const existing = PROCESSOR_CACHE.get(key);
  if (existing) return existing;

  const beforeTransforms: PluggableList = [
    ...(config.directives ? [remarkCodexDirectiveSyntax] : []),
    ...(config.math
      ? [[remarkMath, { singleDollarTextMath: true }] satisfies PluggableList[number]]
      : []),
  ];
  const afterListRecovery: PluggableList = config.directives ? [remarkCodexDirectives] : [];
  const afterNormalize: PluggableList = [
    ...(config.htmlMode === "escape" ? [remarkEscapeRawHtml] : []),
    ...(config.math ? [remarkPrepareMathPlaceholders] : []),
  ];

  const processor = unified()
    .use(remarkParse)
    .use(
      chatMarkdownRemarkPlugins({
        singleTilde: config.singleTilde,
        breaks: config.breaks,
        leadingWhitespace: config.leadingWhitespace,
        enableLeadingWhitespace: config.leadingWhitespace,
        orderedListNumbers: config.orderedListNumbers,
        insights: config.insights,
        beforeTransforms,
        afterListRecovery,
        afterNormalize,
      }),
    )
    .use(remarkRehype, { allowDangerousHtml: config.htmlMode === "raw" });

  if (config.sanitize) {
    processor
      .use(chatMarkdownRehypePlugins({ beforeSanitize: [rehypePrepareBeforeSanitize] }))
      .use(rehypeRestoreProtectedNodes);
  } else {
    if (config.htmlMode === "raw") processor.use(rehypeRawWhenPresent);
    if (config.math) processor.use(rehypeRestoreProtectedNodes);
  }

  const frozen = processor.freeze() as unknown as Processor<MdastRoot, MdastRoot, Root>;
  PROCESSOR_CACHE.set(key, frozen);
  return frozen;
}

function runCompiledPipeline(
  source: string,
  config: ProcessorConfig,
  hooks?: ChatMarkdownWebHooks,
): Root {
  const processor = getProcessor(config);
  const state: CompileFileState = {
    source,
    sanitized: config.sanitize,
    mathNonce: createRandomNonce("exodus-math"),
    mathEntries: new Map(),
    historyNonce: createRandomNonce("exodus-history"),
    historyEntries: new Map(),
    hooks,
  };
  return processor.runSync(processor.parse(source), {
    value: source,
    data: { exodusWebHast: state },
  } as never);
}

/**
 * Compiles chat Markdown into sanitized HAST with KaTeX HTML+MathML math elements.
 * Sanitization always completes BEFORE math placeholders and protected history links restore.
 */
export function compileChatMarkdownHast(
  text: string,
  options: CompileChatMarkdownHastOptions = {},
): Root {
  const { extensions } = options;
  const htmlMode: HtmlMode =
    options.skipHtml || extensions?.inert || extensions?.preview
      ? "skip"
      : options.escapeHtml
        ? "escape"
        : "raw";

  const tree = runCompiledPipeline(
    text,
    {
      sanitize: true,
      math: options.math === true,
      breaks: options.breaks === true,
      singleTilde: !extensions?.userMessage,
      orderedListNumbers: extensions?.userMessage === true,
      leadingWhitespace: extensions?.leadingWhitespace === true,
      insights: options.insights === true,
      directives: options.directives !== false,
      htmlMode,
    },
    extensions?.hooks,
  );

  if (extensions?.inert) makeInert(tree);
  if (extensions?.preview) return flattenPreview(tree, extensions.preview);
  return tree;
}

/**
 * Parses Markdown to HAST without sanitization or chat UI additions, preserving source positions
 * and KaTeX math wrappers for structural helpers like clipboard verification and minimap previews.
 */
export function markdownTree(markdown: string, options: MarkdownTreeOptions = {}): Root {
  return runCompiledPipeline(markdown, {
    sanitize: false,
    math: options.math === true,
    breaks: false,
    singleTilde: options.singleTilde !== false,
    orderedListNumbers: false,
    leadingWhitespace: false,
    insights: false,
    directives: false,
    htmlMode: options.skipHtml ? "skip" : "raw",
  });
}

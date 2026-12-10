import { artifactTemplateFromHastProperties } from "@exodus/shared/codexArtifactTemplates";
import type { Element, ElementContent, Properties, Root, RootContent } from "hast";
import { find, html as htmlSchema, svg as svgSchema } from "property-information";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import { createElement, Fragment as ReactFragment, type ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import {
  resolveInlineCodeFileLinkMeta,
  type MarkdownFileLinkMeta,
} from "~/domains/conversation/markdown/syntax/markdown-links";

import { hastPlainTextDeep } from "./markdownFragments";
import { hastClassName, orderedListGutterStyle } from "./markdownHast.logic";

export interface MarkdownIslandOptions {
  readonly components: Partial<Components>;
  /** Elements that need their React component; everything else renders as static HTML. */
  readonly isIsland: (node: Element) => boolean;
  /** What a static element's component would have added, or the node itself when nothing. */
  readonly staticElement: (node: Element) => Element;
  /** Separates static HTML that `staticElement` renders differently, such as a heading offset. */
  readonly variant: string;
}

const VOID_ELEMENTS = new Set(
  "area base br col embed hr img input link meta source track wbr".split(" "),
);

const jsxOptions = (components: Partial<Components>) =>
  ({
    Fragment,
    components,
    ignoreInvalidStyle: true,
    jsx,
    jsxs,
    passKeys: true,
    passNode: true,
  }) as const;

// Static HTML depends only on the cached, immutable tree and the variant.
const innerHtmlCache = new WeakMap<Element, { variant: string; html: string }>();

function transformStatic(
  node: ElementContent,
  staticElement: MarkdownIslandOptions["staticElement"],
): ElementContent {
  if (node.type !== "element") return node;
  const element = staticElement(node);
  let children: ElementContent[] | undefined;
  for (let index = 0; index < element.children.length; index++) {
    const child = element.children[index]!;
    const next = transformStatic(child, staticElement);
    if (next !== child) {
      children ??= element.children.slice();
      children[index] = next;
    }
  }
  return children ? { ...element, children } : element;
}

function innerHtml(node: Element, options: MarkdownIslandOptions): string {
  const cached = innerHtmlCache.get(node);
  if (cached?.variant === options.variant) return cached.html;
  let html = "";
  for (const child of node.children) {
    html += serialize(transformStatic(child, options.staticElement));
  }
  innerHtmlCache.set(node, { variant: options.variant, html });
  return html;
}

interface AttributeInfo {
  readonly name: string;
  readonly boolean: boolean;
  readonly separator: string;
}

const attributeInfo = new Map<string, AttributeInfo>();

// SVG names its attributes differently (`fontSize` is `font-size`), so its lookups key apart.
function infoFor(property: string, inSvg: boolean): AttributeInfo {
  const key = inSvg ? `svg:${property}` : property;
  let info = attributeInfo.get(key);
  if (!info) {
    const found = find(inSvg ? svgSchema : htmlSchema, property);
    info = {
      name: found.attribute,
      boolean: found.boolean || found.overloadedBoolean,
      separator: found.commaSeparated ? ", " : " ",
    };
    attributeInfo.set(key, info);
  }
  return info;
}

const escapeText = (value: string) =>
  value.includes("&") || value.includes("<") || value.includes(">")
    ? value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    : value;
const escapeAttribute = (value: string) =>
  value.includes("&") || value.includes('"')
    ? value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
    : value;

/** HTML for the elements and text this pipeline builds; the DOM matches hast-util-to-html's. */
function serialize(node: ElementContent, inSvg = false): string {
  if (node.type === "text") return escapeText(node.value);
  if (node.type !== "element") return "";
  const svg = inSvg || node.tagName === "svg";
  let html = `<${node.tagName}`;
  const { properties } = node;
  for (const key in properties) {
    const value = properties[key];
    if (value === null || value === undefined || value === false || Number.isNaN(value)) continue;
    const info = infoFor(key, svg);
    if (info.boolean && value) {
      html += ` ${info.name}`;
      continue;
    }
    const text = Array.isArray(value)
      ? value.join(info.separator)
      : value === true
        ? ""
        : String(value);
    html += ` ${info.name}="${escapeAttribute(text)}"`;
  }
  html += ">";
  if (VOID_ELEMENTS.has(node.tagName)) return html;
  for (const child of node.children) html += serialize(child, svg);
  return `${html}</${node.tagName}>`;
}

/** React props for an element, converted as hast-util-to-jsx-runtime converts them. */
function shallowProps(node: Element, components: Partial<Components>): Record<string, unknown> {
  const element = toJsxRuntime(
    { ...node, children: [] },
    { ...jsxOptions(components), components: {}, passNode: false },
  ) as { props: Record<string, unknown> };
  const { children: _children, ...props } = element.props;
  return props;
}

interface Plan {
  readonly islands: Set<Element>;
  /** Elements with an island somewhere below them. */
  readonly ancestors: Set<Element>;
}

function renderContent(
  node: RootContent,
  key: number,
  options: MarkdownIslandOptions,
  plan: Plan,
): ReactNode {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return null;
  if (plan.islands.has(node)) {
    return createElement(
      ReactFragment,
      { key },
      toJsxRuntime(node, jsxOptions(options.components)),
    );
  }
  const element = options.staticElement(node);
  const props: Record<string, unknown> = { ...shallowProps(element, options.components), key };
  if (plan.ancestors.has(node)) {
    return createElement(
      element.tagName,
      props,
      ...element.children.map((child, index) => renderContent(child, index, options, plan)),
    );
  }
  if (element.children.length > 0 && !VOID_ELEMENTS.has(element.tagName)) {
    props.dangerouslySetInnerHTML = { __html: innerHtml(node, options) };
  }
  return createElement(element.tagName, props);
}

/**
 * Renders a hast tree with React only on the path to elements that need a component: subtrees
 * without one become static HTML, which the browser builds without React reconciling each node.
 */
export function renderHastWithIslands(tree: Root, options: MarkdownIslandOptions): ReactNode {
  const cached = renderedTrees.get(tree);
  if (cached?.options === options && cached.components === options.components) {
    return cached.node;
  }
  // The same elements again let React skip the block; islands still follow their context.
  let signature = options.variant;
  const plan: Plan = { islands: new Set(), ancestors: new Set() };
  const visit = (node: Root | Element): boolean => {
    let below = false;
    for (const child of node.children) {
      if (child.type !== "element") continue;
      const island = options.isIsland(child);
      signature += island ? "1" : "0";
      if (island) {
        plan.islands.add(child);
        below = true;
        continue;
      }
      if (visit(child)) {
        plan.ancestors.add(child);
        below = true;
      }
    }
    return below;
  };
  visit(tree);
  if (cached?.signature === signature && cached.components === options.components) {
    return cached.node;
  }
  const node = tree.children.map((child, index) => renderContent(child, index, options, plan));
  renderedTrees.set(tree, { signature, components: options.components, options, node });
  return node;
}

const renderedTrees = new WeakMap<
  Root,
  {
    signature: string;
    components: Partial<Components>;
    options: MarkdownIslandOptions;
    node: ReactNode;
  }
>();

function withProperties(node: Element, properties: Properties): Element {
  return { ...node, properties: { ...node.properties, ...properties } };
}

const HEADING_LEVELS: Record<string, number> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };

function hastTextHasChip(node: Element, hasTextChip: (text: string) => boolean): boolean {
  return node.children.some((child) =>
    child.type === "text"
      ? hasTextChip(child.value)
      : child.type === "element" &&
        child.tagName !== "code" &&
        child.tagName !== "a" &&
        hastTextHasChip(child, hasTextChip),
  );
}

export function createMarkdownIslandOptions(input: {
  readonly components: Partial<Components>;
  readonly headingLevelOffset: number;
  readonly inlineCodeFileLinkMetaByText: ReadonlyMap<string, MarkdownFileLinkMeta>;
  readonly resolveInlineCodeFileLinkMeta: (text: string) => MarkdownFileLinkMeta | null;
  readonly hasTaskListChange: boolean;
  readonly hasParagraphChip: (text: string) => boolean;
  readonly isAlertBlockquote: (alertKind: string) => boolean;
}): MarkdownIslandOptions {
  return {
    components: input.components,
    variant: String(input.headingLevelOffset),
    isIsland: (node) => {
      switch (node.tagName) {
        case "a":
        case "img":
        case "pre":
        case "details":
        case "table":
          return true;
        case "blockquote":
          return input.isAlertBlockquote(String(node.properties.dataAlert ?? ""));
        case "div":
          return artifactTemplateFromHastProperties(node.properties) !== null;
        case "input":
          return node.properties.type === "checkbox" && input.hasTaskListChange;
        case "code": {
          if (node.properties.dataInlineCode == null) return false;
          const codeText = hastPlainTextDeep(node);
          return (
            (input.inlineCodeFileLinkMetaByText.get(codeText.trim()) ??
              input.resolveInlineCodeFileLinkMeta(codeText)) != null
          );
        }
        case "p":
        case "li":
          return hastTextHasChip(node, input.hasParagraphChip);
        default:
          return false;
      }
    },
    staticElement: (node) => {
      const level = HEADING_LEVELS[node.tagName];
      if (level !== undefined) {
        return input.headingLevelOffset > 0
          ? withProperties(node, { ariaLevel: Math.min(level + input.headingLevelOffset, 6) })
          : node;
      }
      switch (node.tagName) {
        case "ol": {
          const itemValues = node.children.flatMap((child) =>
            child.type === "element" && child.tagName === "li" ? [child.properties.value] : [],
          );
          const gutter = orderedListGutterStyle(itemValues, node.properties.start);
          if (!gutter) return node;
          const authored = typeof node.properties.style === "string" ? node.properties.style : "";
          return withProperties(node, {
            style: `${authored}${authored ? ";" : ""}--list-gutter:${gutter["--list-gutter"]}`,
          });
        }
        case "li":
          return hastClassName(node)?.includes("task-list-item")
            ? withProperties(node, { dataListItemOffset: node.position?.start.offset })
            : node;
        case "input":
          return node.properties.type === "checkbox"
            ? withProperties(node, { readOnly: true })
            : node;
        default:
          return node;
      }
    },
  };
}

const EMPTY_INLINE_CODE_LINK_META: ReadonlyMap<string, MarkdownFileLinkMeta> = new Map();
const MAX_ISLAND_INLINE_CODE_CACHE = 256;

export function buildChatMarkdownIslandOptions(input: {
  readonly components: Partial<Components>;
  readonly headingLevelOffset: number;
  readonly cwd: string | undefined;
  readonly imageBaseDir: string | undefined;
  readonly hasTaskListChange: boolean;
  readonly hasParagraphChip: ((text: string) => boolean) | undefined;
}): MarkdownIslandOptions {
  const inlineCodeCache = new Map<string, MarkdownFileLinkMeta | null>();
  const resolveCachedInlineCode = (codeText: string) => {
    if (inlineCodeCache.has(codeText)) return inlineCodeCache.get(codeText) ?? null;
    const meta = resolveInlineCodeFileLinkMeta(
      codeText,
      input.cwd,
      input.imageBaseDir ?? input.cwd,
    );
    if (inlineCodeCache.size >= MAX_ISLAND_INLINE_CODE_CACHE) inlineCodeCache.clear();
    inlineCodeCache.set(codeText, meta);
    return meta;
  };
  return createMarkdownIslandOptions({
    components: input.components,
    headingLevelOffset: input.headingLevelOffset,
    inlineCodeFileLinkMetaByText: EMPTY_INLINE_CODE_LINK_META,
    resolveInlineCodeFileLinkMeta: resolveCachedInlineCode,
    hasTaskListChange: input.hasTaskListChange,
    hasParagraphChip: (paragraphText) => input.hasParagraphChip?.(paragraphText) ?? false,
    // Route both alert callouts and literary blockquotes through MarkdownBlockquoteRenderer
    // so non-alert quotes lazily load reading-fonts.css on demand.
    isAlertBlockquote: () => true,
  });
}

import type { DefaultTreeAdapterMap } from "parse5";
import {
  canonicalNewsFeedUrl,
  NEWS_MAX_RESPONSE_BYTES,
  type NewsSubscriptionConfig,
} from "./definition.ts";
import { resolveLink, staticNewsPage } from "./discovery.ts";
import { finishItem, finishRegion, sha256, type ParsedNewsItem } from "./parse.ts";
import { sanitizeNewsText, visibleNewsExcerpt } from "./text.ts";

type Element = DefaultTreeAdapterMap["element"];
type StaticPage = ReturnType<typeof staticNewsPage>;
type List = {
  readonly container: Element;
  readonly rows: Map<Element, string>;
  readonly items: Map<string, ParsedNewsItem>;
  ambiguous: boolean;
};
type Row = { container: Element; element: Element; path: string };

const nonContent = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "noscript",
  "template",
  "nav",
  "footer",
  "aside",
  "form",
  "button",
  "time",
]);
const attribute = (element: Element, name: string) =>
  element.attrs.find((attr) => attr.name === name)?.value.trim();

function excluded(element: Element) {
  return (
    nonContent.has(element.tagName) ||
    element.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
    element.attrs.some(
      ({ name, value }) =>
        name === "hidden" ||
        name === "inert" ||
        name === "data-ad" ||
        name === "data-sponsored" ||
        (name === "aria-hidden" && value === "true") ||
        (name === "style" &&
          /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(value)) ||
        (name === "role" && /^(navigation|contentinfo|banner)$/i.test(value)) ||
        (name === "rel" && /(?:^|\s)(?:sponsored|next|prev)(?:\s|$)/i.test(value)) ||
        ((name === "class" || name === "id" || name === "aria-label") &&
          /(?:^|[\s_-])(?:ad|ads|advert|advertisement|sponsored|promo|timestamp|pagination)(?:[\s_-]|$)/i.test(
            value,
          )),
    )
  );
}

function visibleText(element: Element): string {
  const parts: string[] = [];
  const pending = [...element.childNodes].reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    if ("value" in node) parts.push(node.value);
    else if ("tagName" in node && !excluded(node)) {
      // Decoration within the title is not an edit to the article.
      if (/(?:^|\s)(?:pin|pinned|sticky|date|time)(?:\s|$)/i.test(attribute(node, "class") ?? ""))
        continue;
      for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]!);
    }
  }
  return parts.join("").trim();
}

function staticLists({ body, base, finalUrl }: StaticPage) {
  const lists = new Map<string, List>();
  const page = canonicalNewsFeedUrl(finalUrl);
  if (!page || !body) return lists;
  const origin = new URL(page).origin;

  function add(anchor: Element, row: Row) {
    const href = attribute(anchor, "href");
    if (!href || href.startsWith("#")) return;
    const link = resolveLink(href, base);
    if (!link || link === page) return;
    const url = new URL(link);
    if (url.origin !== origin || /%(?:2f|5c|25)/i.test(url.pathname)) return;
    const path = url.pathname.replace(/\/$/, "");
    if (!path) return;
    const title = visibleText(anchor);
    if (!title) return;
    const item = finishItem({ title, link });
    if (!item) return;
    const directory = path.slice(0, path.lastIndexOf("/") + 1);
    const listKey = sha256(JSON.stringify([row.path, directory]));
    let list = lists.get(listKey);
    if (!list) {
      list = { container: row.container, rows: new Map(), items: new Map(), ambiguous: false };
      lists.set(listKey, list);
    }
    const prior = list.rows.get(row.element);
    if (list.container !== row.container || (prior !== undefined && prior !== link))
      list.ambiguous = true;
    list.rows.set(row.element, link);
    if (!list.items.has(link)) list.items.set(link, item);
  }

  // Bind to the actual container, never a sibling index. Row IDs, badges and ordering can change.
  function visit(parent: Element, path: string, depth: number, row?: Row) {
    if (depth > 64) return;
    for (const child of parent.childNodes) {
      if (!("tagName" in child) || excluded(child)) continue;
      const tag = child.tagName;
      if (!row && tag === "header") continue;
      if (tag === "a") {
        if (row) add(child, row);
        else if (["main", "section", "div"].includes(parent.tagName)) {
          add(child, { container: parent, element: child, path });
        }
        continue;
      }
      if (row) {
        if (tag === "ul" || tag === "ol" || tag === "table") continue;
        visit(child, path, depth + 1, { ...row, path: row.path + "/" + tag });
      } else if (
        tag === "li" ||
        tag === "article" ||
        tag === "tr" ||
        attribute(child, "role") === "listitem"
      ) {
        visit(child, path, depth + 1, {
          container: parent,
          element: child,
          path: path + "/" + tag,
        });
      } else {
        const shape = sha256(
          JSON.stringify([path, tag, attribute(child, "id"), attribute(child, "class")]),
        );
        visit(child, shape, depth + 1);
      }
    }
  }
  visit(body, sha256(page), 0);
  return lists;
}

export function staticNewsExamples(page: StaticPage): readonly { url: string; title: string }[] {
  const lists = [...staticLists(page).values()].filter((list) => list.items.size >= 2);
  const owners = new Map<string, List | null>();
  for (const list of lists) {
    for (const url of list.items.keys()) owners.set(url, owners.has(url) ? null : list);
  }
  const examples: { url: string; title: string }[] = [];
  for (const list of lists) {
    if (list.ambiguous) continue;
    const start = examples.length;
    for (const [url, item] of list.items) {
      if (owners.get(url) !== list) continue;
      examples.push({ url, title: item.title });
      if (examples.length === 16) break;
    }
    if (examples.length === start + 1) examples.pop();
    if (examples.length >= 15) break;
  }
  return examples;
}

export function parseStaticNewsList(
  body: Uint8Array,
  finalUrl: string,
  scope: readonly [string, string] | string,
):
  | { status: "ready"; listKey: string; items: ParsedNewsItem[] }
  | { status: "invalid_samples" | "ambiguous" | "drift" } {
  if (body.byteLength > NEWS_MAX_RESPONSE_BYTES) return { status: "drift" };
  const lists = staticLists(staticNewsPage(body, finalUrl));
  if (typeof scope === "string") {
    const list = lists.get(scope);
    if (!list || list.items.size < 2) return { status: "drift" };
    if (list.ambiguous) return { status: "ambiguous" };
    return { status: "ready", listKey: scope, items: [...list.items.values()] };
  }
  const first = canonicalNewsFeedUrl(scope[0]);
  const second = canonicalNewsFeedUrl(scope[1]);
  if (!first || !second || first === second) return { status: "invalid_samples" };
  const matches = [...lists].filter(([, list]) => list.items.has(first) && list.items.has(second));
  const selected = matches[0];
  if (!selected) return { status: "invalid_samples" };
  const [listKey, list] = selected;
  if (list.ambiguous || matches.length > 1) return { status: "ambiguous" };
  return { status: "ready", listKey, items: [...list.items.values()] };
}

const regionBlocks = new Set([
  "main",
  "article",
  "section",
  "div",
  "p",
  "pre",
  "blockquote",
  "output",
  "dd",
  "td",
]);

// Keep only independently addressable text blocks. Repeated sibling shapes
// cannot be tracked by position: an insertion would silently retarget the watch.
function staticRegions({ body, finalUrl }: StaticPage) {
  const regions = new Map<string, string | null>();
  const page = canonicalNewsFeedUrl(finalUrl);
  if (!page || !body) return { page, regions };
  function visit(element: Element, path: string, depth: number): boolean {
    if (depth > 64) return true;
    let nested = false;
    for (const child of element.childNodes) {
      if (!("tagName" in child) || excluded(child)) continue;
      const tag = child.tagName;
      if (tag === "ul" || tag === "ol" || tag === "header") {
        nested = true;
        continue;
      }
      const key = sha256(
        JSON.stringify([
          path,
          tag,
          attribute(child, "id"),
          attribute(child, "class"),
          attribute(child, "role"),
        ]),
      );
      const hasBlock = visit(child, key, depth + 1);
      const block = regionBlocks.has(tag) || attribute(child, "role") === "status";
      if (hasBlock || block) nested = true;
      if (!block) continue;
      // Never offer a clipped region: changes below the cutoff would be invisible.
      const text =
        hasBlock || regions.has(key) ? "" : sanitizeNewsText(visibleText(child), 256, "reject");
      regions.set(key, text || null);
    }
    return nested;
  }
  visit(body, sha256(page), 0);
  return { page, regions };
}

export function staticRegionChoices(page: StaticPage) {
  const choices: { regionKey: string; text: string }[] = [];
  for (const [regionKey, text] of staticRegions(page).regions) {
    if (text) choices.push({ regionKey, text });
    if (choices.length === 24) break;
  }
  return choices;
}

function parseStaticRegion(
  body: Uint8Array,
  finalUrl: string,
  scope: { readonly regionKey: string } | { readonly regionText: string },
):
  | { status: "ready"; regionKey: string; items: ParsedNewsItem[] }
  | { status: "drift" | "ambiguous" | "invalid_samples" } {
  if (body.byteLength > NEWS_MAX_RESPONSE_BYTES) return { status: "drift" };
  const { page, regions } = staticRegions(staticNewsPage(body, finalUrl));
  if (!page) return { status: "drift" };
  let regionKey: string | undefined;
  if ("regionKey" in scope) regionKey = scope.regionKey;
  else {
    const quote = visibleNewsExcerpt(scope.regionText);
    if (!quote) return { status: "invalid_samples" };
    for (const [key, text] of regions) {
      if (!text || !visibleNewsExcerpt(text).includes(quote)) continue;
      if (regionKey) return { status: "ambiguous" };
      regionKey = key;
    }
    if (!regionKey) return { status: "invalid_samples" };
  }
  const text = regions.get(regionKey);
  if (!text) return { status: "drift" };
  const item = finishRegion(regionKey, page, text);
  return item ? { status: "ready", regionKey, items: [item] } : { status: "drift" };
}

export type PageExamples = {
  readonly examples?: readonly [string, string];
  readonly regionText?: string;
};

/** Preview, write verification and polling resolve exactly the same HTML selection. */
export function parseStaticSelection(
  body: Uint8Array,
  finalUrl: string,
  config: NewsSubscriptionConfig,
  { examples, regionText }: PageExamples = {},
) {
  const list = examples ?? config.listKey;
  if (list) return parseStaticNewsList(body, finalUrl, list);
  if (config.regionKey) return parseStaticRegion(body, finalUrl, { regionKey: config.regionKey });
  if (regionText) return parseStaticRegion(body, finalUrl, { regionText });
  return undefined;
}

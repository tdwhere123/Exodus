import DOMPurify from "dompurify";
import { decodeHTMLAttribute, decodeHTMLStrict as decodeEntities } from "entities";
import { isSafeBase64ImageDataUrl } from "./officeImage";

export { isSafeBase64ImageDataUrl };

export const SAFE_DOCUMENT_HTML_TAGS = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "div",
  "span",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "ins",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "figure",
  "figcaption",
  "br",
  "hr",
  "sub",
  "sup",
  "dl",
  "dt",
  "dd",
  "img",
  "a",
] as const;

export const SAFE_DOCUMENT_HTML_ATTRS = [
  "src",
  "alt",
  "href",
  "id",
  "colspan",
  "rowspan",
  "data-odf-whitespace",
] as const;

const ALLOWED_TAG_SET = new Set<string>(SAFE_DOCUMENT_HTML_TAGS);
const VOID_TAGS = new Set(["br", "hr", "img"]);
const DROPPED_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "svg",
  "math",
  "noscript",
  "template",
  "textarea",
  "title",
  "xmp",
]);

const SAFE_FRAGMENT_HREF = /^#[A-Za-z0-9_.:-]+$/;
const SAFE_DOM_ID = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
const SAFE_SPAN_COUNT = /^\d{1,4}$/;

export function isSafeInternalAnchorHref(href: string): boolean {
  return SAFE_FRAGMENT_HREF.test(decodeHTMLAttribute(href).trim());
}

function escapeHtmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replaceAll('"', "&quot;");
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let index = 0;
  while (index < source.length) {
    while (index < source.length && /[\s/]/.test(source[index]!)) index++;
    if (index >= source.length) break;
    const nameStart = index;
    while (index < source.length && !/[\s=/>]/.test(source[index]!)) index++;
    const name = source.slice(nameStart, index).toLowerCase();
    if (!name) {
      index++;
      continue;
    }
    while (index < source.length && /\s/.test(source[index]!)) index++;
    let value = "";
    if (source[index] === "=") {
      index++;
      while (index < source.length && /\s/.test(source[index]!)) index++;
      const quote = source[index];
      if (quote === '"' || quote === "'") {
        index++;
        const valueStart = index;
        while (index < source.length && source[index] !== quote) index++;
        value = source.slice(valueStart, index);
        if (source[index] === quote) index++;
      } else {
        const valueStart = index;
        while (index < source.length && !/[\s>]/.test(source[index]!)) index++;
        value = source.slice(valueStart, index);
      }
    }
    if (!Object.hasOwn(attrs, name)) attrs[name] = decodeEntities(value);
  }
  return attrs;
}

function sanitizeAllowedTagAttributes(
  tag: string,
  rawAttrs: Record<string, string>,
): string | null {
  if (tag === "img") {
    const src = (rawAttrs.src ?? "").trim();
    if (!isSafeBase64ImageDataUrl(src)) return null;
    const alt = rawAttrs.alt ?? "";
    return ` src="${escapeHtmlAttr(src)}" alt="${escapeHtmlAttr(alt)}"`;
  }
  let serialized = "";
  if (tag === "a" && rawAttrs.href && isSafeInternalAnchorHref(rawAttrs.href)) {
    serialized += ` href="${escapeHtmlAttr(rawAttrs.href.trim())}"`;
  }
  if (
    (tag === "td" || tag === "th") &&
    rawAttrs.colspan &&
    SAFE_SPAN_COUNT.test(rawAttrs.colspan.trim())
  ) {
    serialized += ` colspan="${rawAttrs.colspan.trim()}"`;
  }
  if (
    (tag === "td" || tag === "th") &&
    rawAttrs.rowspan &&
    SAFE_SPAN_COUNT.test(rawAttrs.rowspan.trim())
  ) {
    serialized += ` rowspan="${rawAttrs.rowspan.trim()}"`;
  }
  if (rawAttrs.id && SAFE_DOM_ID.test(rawAttrs.id.trim())) {
    serialized += ` id="${escapeHtmlAttr(rawAttrs.id.trim())}"`;
  }
  return serialized;
}

/**
 * Pure-JS allowlist HTML sanitizer for worker and Node environments where DOMPurify has no DOM.
 * Drops active/embedded tags with their contents, unwraps non-allowlisted tags, and blocks all
 * event handlers, inline styles, javascript: URLs, and external network URLs.
 */
export function sanitizeDocxHtmlText(source: string): string {
  let output = "";
  const dropStack: string[] = [];
  let cursor = 0;

  while (cursor < source.length) {
    const lt = source.indexOf("<", cursor);
    if (lt < 0) {
      if (dropStack.length === 0) output += escapeHtmlText(decodeEntities(source.slice(cursor)));
      break;
    }
    if (lt > cursor && dropStack.length === 0) {
      output += escapeHtmlText(decodeEntities(source.slice(cursor, lt)));
    }
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      cursor = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source[lt + 1] === "!" || source[lt + 1] === "?") {
      const end = source.indexOf(">", lt + 2);
      cursor = end < 0 ? source.length : end + 1;
      continue;
    }

    // Find the closing '>' while respecting quotes, and reject stray '<' inside tag headers
    // so constructs like `<scr<script>ipt>` cannot smuggle executable markup past tag parsing.
    let end = lt + 1;
    let quote: string | null = null;
    let strayLt = -1;
    while (end < source.length) {
      const ch = source[end]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "<") {
        strayLt = end;
        break;
      } else if (ch === ">") {
        break;
      }
      end++;
    }
    if (strayLt >= 0) {
      if (dropStack.length === 0) output += escapeHtmlText(source.slice(lt, strayLt));
      cursor = strayLt;
      continue;
    }
    if (end >= source.length) {
      if (dropStack.length === 0) output += escapeHtmlText(source.slice(lt));
      break;
    }

    const inner = source.slice(lt + 1, end).trim();
    cursor = end + 1;

    if (inner.startsWith("/")) {
      const tag = /^\/([a-zA-Z][a-zA-Z0-9-]*)/.exec(inner)?.[1]?.toLowerCase();
      if (!tag) continue;
      if (dropStack.length > 0) {
        if (dropStack.at(-1) === tag) dropStack.pop();
        continue;
      }
      if (ALLOWED_TAG_SET.has(tag) && !VOID_TAGS.has(tag)) {
        output += `</${tag}>`;
      }
      continue;
    }

    const nameMatch = /^([a-zA-Z][a-zA-Z0-9-]*)(?:[\s/]([\s\S]*))?$/.exec(inner);
    if (!nameMatch) {
      if (dropStack.length === 0) output += escapeHtmlText(`<${inner}>`);
      continue;
    }
    const tag = nameMatch[1]!.toLowerCase();
    const attrSource = nameMatch[2] ?? "";
    const selfClosing = attrSource.trimEnd().endsWith("/");

    if (DROPPED_CONTENT_TAGS.has(tag)) {
      if (!selfClosing) dropStack.push(tag);
      continue;
    }
    if (dropStack.length > 0) continue;
    if (!ALLOWED_TAG_SET.has(tag)) continue;

    const attrs = sanitizeAllowedTagAttributes(tag, parseAttributes(attrSource));
    if (attrs === null) continue;
    output += `<${tag}${attrs}>`;
  }

  return output;
}

/**
 * Sanitizes DOCX-generated HTML using both the allowlist tokenizer and (in browser contexts)
 * DOMPurify's native HTML5 parser so scripts, event handlers, and external URLs are blocked.
 */
export function sanitizeDocxHtml(source: string): string {
  const preSanitized = sanitizeDocxHtmlText(source);
  if (typeof document === "undefined") return preSanitized;
  const fragment = DOMPurify.sanitize(preSanitized, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [...SAFE_DOCUMENT_HTML_TAGS],
    ALLOWED_ATTR: [...SAFE_DOCUMENT_HTML_ATTRS],
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    FORBID_TAGS: [
      ...DROPPED_CONTENT_TAGS,
      "form",
      "input",
      "button",
      "select",
      "link",
      "meta",
      "base",
    ],
    FORBID_ATTR: ["style", "srcset", "poster", "background", "formaction", "action", "xlink:href"],
    SANITIZE_DOM: true,
    SANITIZE_NAMED_PROPS: true,
  });
  for (const image of fragment.querySelectorAll("img")) {
    if (!isSafeBase64ImageDataUrl(image.getAttribute("src") ?? "")) image.remove();
  }
  for (const anchor of fragment.querySelectorAll("a")) {
    const href = anchor.getAttribute("href");
    if (href !== null && !isSafeInternalAnchorHref(href)) anchor.removeAttribute("href");
  }
  for (const identified of fragment.querySelectorAll("[id]")) {
    const id = identified.getAttribute("id") ?? "";
    if (!SAFE_DOM_ID.test(id)) identified.removeAttribute("id");
  }
  const container = document.createElement("div");
  container.append(fragment);
  return container.innerHTML;
}

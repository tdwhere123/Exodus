// @effect-diagnostics-next-line nodeBuiltinImport:off -- Dedupe keys hash identity and sanitized content.
import * as NodeCrypto from "node:crypto";

import { SaxesParser } from "saxes";

import { safeNewsLink, sanitizeNewsText } from "./text.ts";

export interface ParsedNewsItem {
  readonly dedupeKey: string;
  readonly entityKey: string | undefined;
  readonly title: string;
  readonly link: string | null;
  readonly publishedAt: string | null;
  readonly author: string | null;
  readonly text: string;
  /** Only an explicit publication time can establish an addition across an index gap. */
  readonly publication: string | undefined;
}

const LOCAL_NAME = /^(?:[^:]+:)?(.+)$/;

function localName(name: string): string {
  return (LOCAL_NAME.exec(name)?.[1] ?? name).toLowerCase();
}

export function sha256(value: string): string {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function clip(value: string): string {
  return value.length > 64_000 ? value.slice(0, 64_000) : value;
}

export function finishItem(fields: RawFields): ParsedNewsItem | undefined {
  const title = sanitizeNewsText(fields.title ?? "", 500);
  const text = sanitizeNewsText(fields.html ?? fields.text ?? "", 4_000);
  const summary = sanitizeNewsText(title || text, 256) || "News item";
  return assembleItem(fields, title, text, summary);
}

/** The selected text is already the complete sanitized summary shown during discovery. */
export function finishRegion(regionKey: string, link: string, summary: string) {
  return assembleItem({ id: `region:${regionKey}`, link }, summary, "", summary);
}

function assembleItem(fields: RawFields, title: string, text: string, summary: string) {
  const author = sanitizeNewsText(fields.author ?? "", 200);
  const published = (fields.published ?? fields.updated)?.trim().slice(0, 200);
  const link = safeNewsLink(fields.link);
  const identity = (fields.id ?? fields.link ?? "").trim().slice(0, 2_000);
  if (identity === "" && title === "" && text === "") return undefined;
  const stableIdentity = identity === "" ? sha256(`${title}\n${text}`) : identity;
  // Keep the historical content key intact. Only a source ID or a safe
  // absolute article link can establish identity across edits.
  const entity = fields.id?.trim() ? `id:${fields.id.trim()}` : link && `link:${link}`;
  const content = sha256(`${title}\n${link ?? ""}\n${published ?? ""}\n${text}`);
  return {
    dedupeKey: `news:v1:${sha256(`${stableIdentity}\n${content}`)}`,
    entityKey: entity ? `news:${sha256(entity)}` : undefined,
    title: summary,
    link,
    publishedAt: published === undefined || published === "" ? null : published,
    author: author === "" ? null : author,
    text,
    publication: fields.published === undefined ? undefined : published,
  };
}

interface RawFields {
  title?: string;
  link?: string;
  id?: string;
  published?: string;
  updated?: string;
  author?: string;
  text?: string;
  html?: string;
}

function assignField(fields: RawFields, name: string, value: string, html: boolean) {
  const clipped = clip(value).trim();
  if (clipped === "") return;
  switch (name) {
    case "title":
      fields.title ??= clipped;
      return;
    case "link":
      fields.link ??= clipped;
      return;
    case "guid":
    case "id":
      fields.id ??= clipped;
      return;
    case "pubdate":
    case "published":
    case "date":
      // Publication time wins. `updated` fills in only when none of these is present,
      // matching JSON Feed `date_published ?? date_modified`.
      fields.published ??= clipped;
      return;
    case "updated":
      fields.updated ??= clipped;
      return;
    case "author":
    case "creator":
    case "name":
      fields.author ??= clipped;
      return;
    case "description":
    case "summary":
    case "content":
    case "encoded":
      if (html) fields.html ??= clipped;
      else fields.text ??= clipped;
      return;
    default:
      return;
  }
}

function attribute(attributes: Record<string, string>, name: string): string | undefined {
  if (Object.hasOwn(attributes, name)) return attributes[name];
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(attributes)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

const CAPTURED_FIELDS = new Set([
  "title",
  "link",
  "guid",
  "id",
  "pubdate",
  "published",
  "updated",
  "date",
  "author",
  "creator",
  "name",
  "description",
  "summary",
  "content",
  "encoded",
]);

function parseXmlFeed(xml: string): ReadonlyArray<ParsedNewsItem> | undefined {
  const parser = new SaxesParser({ xmlns: false });
  const items: ParsedNewsItem[] = [];
  const stack: string[] = [];
  let failed = false;
  let root: string | undefined;
  let fields: RawFields | undefined;
  let capture:
    | { readonly name: string; readonly depth: number; text: string; html: boolean }
    | undefined;
  let sawDoctype = false;

  const fail = () => {
    failed = true;
  };
  const appendCapture = (value: string) => {
    if (failed || capture === undefined || capture.text.length >= 64_000) return;
    const room = 64_000 - capture.text.length;
    capture.text += value.length > room ? value.slice(0, room) : value;
  };

  parser.on("error", fail);
  parser.on("doctype", () => {
    sawDoctype = true;
    fail();
  });
  parser.on("opentag", (tag) => {
    if (failed) return;
    const name = localName(tag.name);
    if (stack.length > 32) {
      fail();
      return;
    }
    stack.push(name);
    root ??= name;
    if (name === "item" || name === "entry") fields = {};
    if (fields !== undefined && name === "link") {
      const href = attribute(tag.attributes, "href");
      const rel = attribute(tag.attributes, "rel") ?? "alternate";
      if (href !== undefined && (rel === "alternate" || fields.link === undefined)) {
        fields.link = href;
      }
    }
    if (fields === undefined) return;
    if (capture !== undefined && stack.length > capture.depth) {
      appendCapture(`<${name}>`);
      return;
    }
    if (capture === undefined && CAPTURED_FIELDS.has(name)) {
      const type = attribute(tag.attributes, "type") ?? "";
      capture = { name, depth: stack.length, text: "", html: type.toLowerCase().includes("html") };
    }
  });
  parser.on("text", appendCapture);
  parser.on("cdata", appendCapture);
  parser.on("closetag", (tag) => {
    if (failed) {
      stack.pop();
      return;
    }
    const name = localName(typeof tag === "string" ? tag : tag.name);
    if (
      capture !== undefined &&
      fields !== undefined &&
      capture.name === name &&
      capture.depth === stack.length
    ) {
      assignField(fields, name, capture.text, capture.html || name === "encoded");
      capture = undefined;
    } else if (capture !== undefined && stack.length > capture.depth) {
      appendCapture(`</${name}>`);
    }
    if ((name === "item" || name === "entry") && fields !== undefined) {
      const item = finishItem(fields);
      // The response byte cap bounds the document. Ranking happens after the
      // whole body is read, so an ascending feed is not cut at the first items.
      if (item !== undefined) items.push(item);
      fields = undefined;
      capture = undefined;
    }
    stack.pop();
  });

  try {
    parser.write(xml);
    parser.close();
  } catch {
    fail();
  }
  if (failed || sawDoctype) return undefined;
  if (root !== "rss" && root !== "feed") return undefined;
  return items;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? clip(value) : undefined;
}

function parseJsonFeed(
  body: string,
  requireVersion: boolean,
): ReadonlyArray<ParsedNewsItem> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const version = readString(record.version);
  if (
    requireVersion &&
    version !== "https://jsonfeed.org/version/1" &&
    version !== "https://jsonfeed.org/version/1.1"
  )
    return undefined;
  if (version !== undefined && !version.includes("jsonfeed.org/version/1")) return undefined;
  if (!Array.isArray(record.items)) return undefined;
  const items: ParsedNewsItem[] = [];
  for (const entry of record.items) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const authors = Array.isArray(item.authors) ? item.authors : [];
    const firstAuthor = authors.find((author) => author !== null && typeof author === "object");
    const authorName =
      firstAuthor !== undefined && firstAuthor !== null && typeof firstAuthor === "object"
        ? readString((firstAuthor as Record<string, unknown>).name)
        : readString(
            item.author !== null && typeof item.author === "object"
              ? (item.author as Record<string, unknown>).name
              : undefined,
          );
    const html = readString(item.content_html);
    const text = readString(item.content_text) ?? readString(item.summary);
    const fields: RawFields = {};
    const title = readString(item.title);
    const link = readString(item.url) ?? readString(item.external_url);
    const id = readString(item.id);
    const published = readString(item.date_published);
    const updated = readString(item.date_modified);
    if (title !== undefined) fields.title = title;
    if (link !== undefined) fields.link = link;
    if (id !== undefined) fields.id = id;
    if (published !== undefined) fields.published = published;
    if (updated !== undefined) fields.updated = updated;
    if (authorName !== undefined) fields.author = authorName;
    if (text !== undefined) fields.text = text;
    if (html !== undefined) fields.html = html;
    const finished = finishItem(fields);
    if (finished !== undefined) items.push(finished);
  }
  if (version === undefined && items.length === 0 && record.items.length === 0) return items;
  if (version === undefined && items.length === 0) return undefined;
  return items;
}

export function parseNewsDocument(
  body: Uint8Array,
  contentType: string | undefined,
  requireJsonFeedVersion = false,
): ReadonlyArray<ParsedNewsItem> | undefined {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return undefined;
  }
  text = text.replace(/^\uFEFF/, "").trim();
  if (text === "") return undefined;
  const type = contentType?.toLowerCase() ?? "";
  if (text.startsWith("{") || type.includes("json"))
    return parseJsonFeed(text, requireJsonFeedVersion);
  if (
    text.startsWith("<") ||
    type.includes("xml") ||
    type.includes("rss") ||
    type.includes("atom")
  ) {
    return parseXmlFeed(text);
  }
  return undefined;
}

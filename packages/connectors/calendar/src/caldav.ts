import { SaxesParser } from "saxes";

export interface CalDavEntry {
  readonly href: string;
  readonly etag: string | null;
  readonly status: number | null;
}

export interface CalDavReport {
  readonly incomplete: false;
  readonly syncToken: string | null;
  readonly ctag: string | null;
  readonly entries: ReadonlyArray<CalDavEntry>;
}

const MAX_REPORT_ENTRIES = 64;
const PROPFIND_BODY = `<?xml version="1.0" encoding="UTF-8"?>
<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/">
  <d:prop><cs:getctag /><d:getctag /></d:prop>
</d:propfind>`;

export function calDavPropfindBody(): string {
  return PROPFIND_BODY;
}

export function calDavSyncBody(syncToken: string | null): string {
  const token = syncToken === null ? "" : `<d:sync-token>${escapeXml(syncToken)}</d:sync-token>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<d:sync-collection xmlns:d="DAV:">
  ${token}
  <d:sync-level>1</d:sync-level>
  <d:prop><d:getetag /></d:prop>
</d:sync-collection>`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function localName(name: string): string {
  const colon = name.lastIndexOf(":");
  return (colon === -1 ? name : name.slice(colon + 1)).toLowerCase();
}

function statusCode(value: string): number | null {
  const match = /HTTP\/\d(?:\.\d)?\s+(\d{3})/i.exec(value);
  if (match === null) return null;
  const code = Number(match[1]);
  return Number.isInteger(code) ? code : null;
}

/**
 * Reads a CalDAV multistatus. Doctypes, deep trees, and oversized documents are rejected
 * so entity expansion cannot become a calendar.
 */
export function parseCalDavReport(
  body: Uint8Array,
): CalDavReport | { readonly incomplete: true } | undefined {
  const xml = new TextDecoder().decode(body);
  if (xml.includes("<!DOCTYPE") || xml.includes("<!ENTITY")) return undefined;
  const parser = new SaxesParser({ xmlns: false });
  const entries: CalDavEntry[] = [];
  const stack: string[] = [];
  let failed = false;
  let incomplete = false;
  let href = "";
  let etag: string | null = null;
  let status: number | null = null;
  let syncToken: string | null = null;
  let ctag: string | null = null;
  let capture: { readonly name: string; text: string } | undefined;
  const fail = () => {
    failed = true;
  };
  parser.on("error", fail);
  parser.on("doctype", fail);
  parser.on("opentag", (tag) => {
    if (failed || incomplete) return;
    const name = localName(tag.name);
    stack.push(name);
    if (stack.length > 12) {
      fail();
      return;
    }
    if (name === "response") {
      href = "";
      etag = null;
      status = null;
    }
    if (
      name === "href" ||
      name === "getetag" ||
      name === "status" ||
      name === "sync-token" ||
      name === "getctag"
    ) {
      capture = { name, text: "" };
    }
  });
  parser.on("text", (value) => {
    if (failed || incomplete || capture === undefined || capture.text.length > 4_000) return;
    capture.text += value;
  });
  parser.on("closetag", (tag) => {
    if (failed || incomplete) return;
    const name = localName(tag.name);
    if (capture !== undefined && capture.name === name) {
      const text = capture.text.trim();
      if (name === "href" && href.length === 0) href = text.slice(0, 1024);
      if (name === "getetag") etag = text.slice(0, 256);
      if (name === "status") status = statusCode(text);
      if (name === "sync-token" && text.length > 0) syncToken = text.slice(0, 1024);
      if (name === "getctag" && text.length > 0) ctag = text.slice(0, 256);
      capture = undefined;
    }
    if (name === "response") {
      // sync-collection can also signal a limited response inside a successful multistatus.
      if (status === 507 || (href.length > 0 && entries.length === MAX_REPORT_ENTRIES)) {
        incomplete = true;
        return;
      }
      if (href.length > 0) entries.push({ href, etag, status });
    }
    stack.pop();
  });
  parser.write(xml);
  parser.close();
  if (failed) return undefined;
  return incomplete ? { incomplete: true } : { incomplete: false, syncToken, ctag, entries };
}

/** Resolves a CalDAV href against the collection and refuses a different origin. */
export function sameOriginHref(collectionUrl: string, href: string): string | undefined {
  let collection: URL;
  let target: URL;
  try {
    collection = new URL(collectionUrl);
    target = new URL(href, collectionUrl);
  } catch {
    return undefined;
  }
  if (target.origin !== collection.origin) return undefined;
  if (target.username !== "" || target.password !== "") return undefined;
  if (target.protocol !== "http:" && target.protocol !== "https:") return undefined;
  return target.toString();
}

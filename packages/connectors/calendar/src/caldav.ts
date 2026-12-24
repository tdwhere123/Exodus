import * as Effect from "effect/Effect";
import { normalizeCalendarTarget, type CalendarSubscriptionConfig } from "./definition.ts";
import type { CalendarEvent, CalendarWindow } from "./event.ts";
import {
  authFailed,
  invalidConfig,
  transient,
  transportError,
  type CalendarReadExchange,
} from "./exchange.ts";
import type { CalendarRead } from "./facts.ts";
import { parseIcsDocument } from "./ics.ts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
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
  const token =
    syncToken === null ? "<d:sync-token/>" : `<d:sync-token>${escapeXml(syncToken)}</d:sync-token>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<d:sync-collection xmlns:d="DAV:">
  ${token}
  <d:sync-level>1</d:sync-level>
  <d:prop><d:getetag /></d:prop>
</d:sync-collection>`;
}

function calDavUtcStamp(ms: number): string {
  const parsed = DateTime.make(ms);
  const parts = Option.isSome(parsed)
    ? DateTime.toPartsUtc(parsed.value)
    : { year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0 };
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return (
    `${pad(parts.year, 4)}${pad(parts.month)}${pad(parts.day)}` +
    `T${pad(parts.hour)}${pad(parts.minute)}${pad(parts.second)}Z`
  );
}

/** RFC 4791 §7.8 calendar-query for resources overlapping a newly entered time range. */
export function calDavTimeRangeBody(startMs: number, endMs: number): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag /></d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:time-range start="${calDavUtcStamp(startMs)}" end="${calDavUtcStamp(endMs)}" />
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;
}

// RFC 6578 §3.2: only DAV:error/DAV:valid-sync-token identifies an expired
// cursor. In particular, don't reinterpret a generic 403 as permission to resync.
export function calDavSyncTokenExpired(status: number, body: Uint8Array): boolean {
  if (status === 410) return true;
  if (status !== 403 && status !== 409) return false;
  const xml = new TextDecoder().decode(body);
  if (xml.includes("<!DOCTYPE") || xml.includes("<!ENTITY")) return false;
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0;
  let invalid = false;
  let expired = false;
  parser.on("error", () => {
    invalid = true;
  });
  parser.on("opentag", (tag) => {
    depth++;
    if (depth === 1 && (tag.uri !== "DAV:" || tag.local !== "error")) invalid = true;
    if (depth === 2 && tag.uri === "DAV:" && tag.local === "valid-sync-token") expired = true;
    if (depth > 12) invalid = true;
  });
  parser.on("closetag", () => {
    depth--;
  });
  parser.write(xml).close();
  return !invalid && expired;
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
      if (
        name === "sync-token" &&
        text.length > 0 &&
        stack.length === 2 &&
        stack[0] === "multistatus"
      ) {
        if (syncToken !== null || text.length > 1024) fail();
        else syncToken = text;
      }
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

export const readWebDav = Effect.fn("CalendarCollector.readWebDav")(function* (
  exchange: CalendarReadExchange,
  config: CalendarSubscriptionConfig,
  previousSync: string | null,
  previousCtag: string | null,
  previousHrefs: ReadonlyArray<{ readonly href: string; readonly key: string }>,
  previousExpandedUntil: number | undefined,
  refreshWindow: boolean,
  window: CalendarWindow,
) {
  const url = normalizeCalendarTarget(config);
  const username = config.username;
  const credential = config.credential;
  if (username === undefined || credential === undefined)
    return yield* Effect.fail(invalidConfig("credential"));
  const propfind = yield* exchange
    .perform({
      kind: "webdav",
      url,
      method: "PROPFIND",
      username,
      credential,
      body: calDavPropfindBody(),
      headers: { depth: "0", "content-type": "application/xml; charset=utf-8" },
    })
    .pipe(Effect.mapError((error) => transportError(error, "calendarUrl")));
  if (propfind.status === 401 || propfind.status === 403)
    return yield* Effect.fail(authFailed(`HTTP ${propfind.status}`));
  const probed =
    propfind.status === 207 || propfind.status === 200
      ? parseCalDavReport(propfind.body)
      : undefined;
  const ctag = probed?.incomplete === false ? probed.ctag : null;
  const contentUnchanged = ctag !== null && ctag === previousCtag && previousSync !== null;
  if (contentUnchanged && !refreshWindow) {
    return {
      mode: "incremental",
      unchanged: true,
      events: [],
      removedKeys: [],
      sync: previousSync,
      etag: null,
      modified: null,
      ctag,
      gap: null,
    } satisfies CalendarRead;
  }
  const reportOnce = (token: string | null) =>
    exchange.perform({
      kind: "webdav",
      url,
      method: "REPORT",
      username,
      credential,
      body: calDavSyncBody(token),
      headers: { depth: "0", "content-type": "application/xml; charset=utf-8" },
    });
  const queryRange = (startMs: number, endMs: number) =>
    exchange.perform({
      kind: "webdav",
      url,
      method: "REPORT",
      username,
      credential,
      body: calDavTimeRangeBody(startMs, endMs),
      headers: { depth: "1", "content-type": "application/xml; charset=utf-8" },
    });
  const keysForHref = (target: string, raw: string): string[] => {
    const keys = previousHrefs
      .filter((item) => item.href === target || item.href === raw)
      .map((item) => item.key);
    return [...new Set(keys)];
  };
  const fetchEntries = Effect.fn("CalendarCollector.fetchWebDavEntries")(function* (
    entries: ReadonlyArray<{ readonly href: string; readonly status: number | null }>,
    handled: Set<string>,
  ) {
    const fetchedEvents: CalendarEvent[] = [];
    const fetchedRemoved: string[] = [];
    const fetchedReconciled: string[] = [];
    for (const entry of entries) {
      const target = sameOriginHref(url, entry.href);
      if (target === undefined || handled.has(target)) continue;
      handled.add(target);
      if (entry.status === 404) {
        fetchedRemoved.push(...keysForHref(target, entry.href));
        continue;
      }
      const fetched = yield* exchange
        .perform({
          kind: "webdav",
          url: target,
          method: "GET",
          username,
          credential,
          headers: { accept: "text/calendar" },
        })
        .pipe(Effect.mapError((error) => transportError(error, "calendarUrl")));
      if (fetched.status === 401 || fetched.status === 403)
        return yield* Effect.fail(authFailed(`HTTP ${fetched.status}`));
      if (fetched.status === 404) {
        fetchedRemoved.push(...keysForHref(target, target));
        continue;
      }
      if (fetched.status !== 200) return yield* Effect.fail(transient());
      const document = parseIcsDocument(new TextDecoder().decode(fetched.body), window);
      if (document._tag === "unsupported_datetime")
        return yield* Effect.fail(invalidConfig("datetime"));
      if (document._tag !== "events") return yield* Effect.fail(transient());
      fetchedReconciled.push(target);
      for (const event of document.events) fetchedEvents.push({ ...event, href: target });
    }
    return {
      events: fetchedEvents,
      removedKeys: fetchedRemoved,
      reconciledHrefs: fetchedReconciled,
    };
  });
  const fullSnapshot = Effect.fn("CalendarCollector.webDavFullSnapshot")(function* (
    snapshotGap: CalendarRead["gap"],
  ) {
    const report = yield* reportOnce(null).pipe(
      Effect.mapError((error) => transportError(error, "calendarUrl")),
    );
    if (report.status === 401 || report.status === 403)
      return yield* Effect.fail(authFailed(`HTTP ${report.status}`));
    if (report.status !== 207 && report.status !== 200) return yield* Effect.fail(transient());
    const parsed = parseCalDavReport(report.body);
    // A truncated collection cannot authorize a replacement or promote its sync token.
    if (parsed === undefined || parsed.incomplete || parsed.syncToken === null)
      return yield* Effect.fail(transient());
    const fetched = yield* fetchEntries(parsed.entries, new Set());
    return {
      mode: "snapshot",
      unchanged: false,
      events: fetched.events,
      removedKeys: fetched.removedKeys,
      reconciledHrefs: fetched.reconciledHrefs,
      sync: parsed.syncToken,
      etag: null,
      modified: null,
      ctag: ctag ?? parsed.ctag,
      calDavExpandedUntil: window.endMs,
      gap: snapshotGap,
    } satisfies CalendarRead;
  });

  let gap: CalendarRead["gap"] = null;
  let nextSync: string | null = previousSync;
  let nextCtag: string | null = ctag;
  const handled = new Set<string>();
  const events: CalendarEvent[] = [];
  const removedKeys: string[] = [];
  const reconciledHrefs: string[] = [];

  if (!contentUnchanged) {
    let token = previousSync;
    let report = yield* reportOnce(token).pipe(
      Effect.mapError((error) => transportError(error, "calendarUrl")),
    );
    if (token !== null && calDavSyncTokenExpired(report.status, report.body)) {
      gap = "sync_token_gone";
      token = null;
      report = yield* reportOnce(null).pipe(
        Effect.mapError((error) => transportError(error, "calendarUrl")),
      );
    }
    if (report.status === 401 || report.status === 403)
      return yield* Effect.fail(authFailed(`HTTP ${report.status}`));
    if (report.status !== 207 && report.status !== 200) return yield* Effect.fail(transient());
    const parsed = parseCalDavReport(report.body);
    // A truncated collection cannot authorize a replacement or promote its sync token.
    if (parsed === undefined || parsed.incomplete || parsed.syncToken === null)
      return yield* Effect.fail(transient());
    const fetched = yield* fetchEntries(parsed.entries, handled);
    if (token === null || gap !== null) {
      return {
        mode: "snapshot",
        unchanged: false,
        events: fetched.events,
        removedKeys: fetched.removedKeys,
        reconciledHrefs: fetched.reconciledHrefs,
        sync: parsed.syncToken,
        etag: null,
        modified: null,
        ctag: ctag ?? parsed.ctag,
        calDavExpandedUntil: window.endMs,
        gap,
      } satisfies CalendarRead;
    }
    events.push(...fetched.events);
    removedKeys.push(...fetched.removedKeys);
    reconciledHrefs.push(...fetched.reconciledHrefs);
    nextSync = parsed.syncToken;
    nextCtag = ctag ?? parsed.ctag;
  }

  let expandedUntil: number | undefined;
  if (refreshWindow) {
    const rangeStart =
      previousExpandedUntil === undefined
        ? window.startMs
        : Math.max(window.startMs, Math.min(previousExpandedUntil, window.endMs));
    if (rangeStart < window.endMs) {
      const rangeResp = yield* queryRange(rangeStart, window.endMs).pipe(
        Effect.mapError((error) => transportError(error, "calendarUrl")),
      );
      if (rangeResp.status === 401 || rangeResp.status === 403)
        return yield* Effect.fail(authFailed(`HTTP ${rangeResp.status}`));
      if (rangeResp.status === 400 || rangeResp.status === 405 || rangeResp.status === 501) {
        return yield* fullSnapshot(gap);
      }
      if (rangeResp.status !== 207 && rangeResp.status !== 200)
        return yield* Effect.fail(transient());
      const rangeParsed = parseCalDavReport(rangeResp.body);
      if (rangeParsed === undefined || rangeParsed.incomplete)
        return yield* Effect.fail(transient());
      const rangeFetched = yield* fetchEntries(rangeParsed.entries, handled);
      events.push(...rangeFetched.events);
      removedKeys.push(...rangeFetched.removedKeys);
      reconciledHrefs.push(...rangeFetched.reconciledHrefs);
    }
    expandedUntil = window.endMs;
  }

  return {
    mode: "incremental",
    unchanged: false,
    events,
    removedKeys,
    reconciledHrefs,
    sync: nextSync,
    etag: null,
    modified: null,
    ctag: nextCtag,
    ...(expandedUntil === undefined ? {} : { calDavExpandedUntil: expandedUntil }),
    gap,
  } satisfies CalendarRead;
});

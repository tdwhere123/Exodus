// @effect-diagnostics-next-line nodeBuiltinImport:off -- Fact identities hash the sanitized event.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

// Legacy public-cursor page formats. The durable checkpoint stores plain
// normalized identities separately; these byte layouts remain unchanged.
export interface TrackedCalendarEvent {
  readonly key: string;
  readonly revision: string;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly summary: string;
  readonly allDay: boolean;
  readonly location: string | null;
  readonly sourceId: string | null;
  readonly seenEpoch?: number;
}

export function sha256(value: string): string {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function unixIso(ms: number): string {
  return Option.match(DateTime.make(ms), { onNone: () => "", onSome: DateTime.formatIso });
}

export function revisionKey(eventKey: string): string {
  const compact = sha256(eventKey).slice(0, 16);
  return Buffer.byteLength(eventKey) <= compact.length ? eventKey : compact;
}

export const MAX_TRACKED = 32;
const CURSOR_LIMIT = 3900;
export const REMINDER_PREFIX = "cal:v1:upcoming_reminder:";

function encodePage(
  owed: ReadonlyArray<string>,
  seen: ReadonlyArray<{ readonly key: string; readonly revision: string }>,
): string | null {
  const hashes = owed.map((id) =>
    id.startsWith(REMINDER_PREFIX) ? id.slice(REMINDER_PREFIX.length) : "",
  );
  const rows = seen.map((item) => ({ key: Buffer.from(item.key), revision: item.revision }));
  const invalid =
    owed.length + seen.length === 0 ||
    hashes.some((hex) => !/^[0-9a-f]{32}$/.test(hex)) ||
    rows.some(
      (row) => row.key.length === 0 || row.key.length > 255 || !/^[0-9a-f]{12}$/.test(row.revision),
    );
  if (invalid) return null;
  const count = (size: number) => Buffer.from([(size >> 8) & 0xff, size & 0xff]);
  return Buffer.concat([
    count(hashes.length),
    ...hashes.map((hex) => Buffer.from(hex, "hex")),
    count(rows.length),
    ...rows.map((row) =>
      Buffer.concat([Buffer.from([row.key.length]), row.key, Buffer.from(row.revision, "hex")]),
    ),
  ]).toString("base64url");
}

export function decodePage(tail: string | undefined): {
  readonly owed: string[];
  readonly seen: Array<{ key: string; revision: string }>;
  readonly known: TrackedCalendarEvent[];
} {
  const empty = {
    owed: [] as string[],
    seen: [] as Array<{ key: string; revision: string }>,
    known: [] as TrackedCalendarEvent[],
  };
  if (tail === undefined || tail.length === 0) return empty;
  try {
    const raw = Buffer.from(tail, "base64url");
    if (raw[0] === 0xfe && raw.length >= 5) {
      const count = raw.readUInt16BE(1);
      const packedLength = raw.readUInt16BE(3);
      const packedEnd = 5 + packedLength;
      if (packedEnd > raw.length || count === 0) return empty;
      const identities = NodeZlib.inflateRawSync(raw.subarray(5, packedEnd));
      const revisionByIndex = new Map<number, string>(),
        sourceByKey = new Map<string, string>();
      if (packedEnd + count * 6 === raw.length) {
        for (let index = 0; index < count; index += 1)
          revisionByIndex.set(
            index,
            raw.subarray(packedEnd + index * 6, packedEnd + index * 6 + 6).toString("hex"),
          );
      } else if (raw[packedEnd] === 0xfd) {
        let cursor = packedEnd + 1;
        const read = (size: number) => raw.subarray(cursor, (cursor += size));
        for (let index = 0, revCount = read(2).readUInt16BE(0); index < revCount; index += 1)
          revisionByIndex.set(read(2).readUInt16BE(0), read(6).toString("hex"));
        for (let index = 0, spillCount = read(2).readUInt16BE(0); index < spillCount; index += 1)
          sourceByKey.set(
            read(read(1)[0] ?? 0).toString("utf8"),
            read(read(2).readUInt16BE(0)).toString("utf8"),
          );
        if (cursor < raw.length && raw[cursor] === 0) cursor += 1;
        if (cursor !== raw.length) return empty;
      } else return empty;
      const known: TrackedCalendarEvent[] = [];
      const owed: string[] = [];
      const seen: Array<{ key: string; revision: string }> = [];
      let offset = 0;
      for (let index = 0; index < count; index += 1) {
        const flags = identities[offset] ?? 0;
        const keyLength = identities[offset + 1] ?? 0;
        const sourceLength = identities[offset + 2] ?? 0;
        const timeAt = offset + 3 + keyLength + sourceLength;
        const span = ((flags & 4) === 4 ? 8 : 6) + ((flags & 8) === 8 ? 4 : 0);
        if (keyLength === 0 || timeAt + span > identities.length) return empty;
        const key = identities.subarray(offset + 3, offset + 3 + keyLength).toString("utf8");
        const source =
          sourceByKey.get(key) ??
          identities.subarray(offset + 3 + keyLength, timeAt).toString("utf8");
        const startSec = identities.readUInt32BE(timeAt);
        const startsAt = unixIso(
          startSec * 1000 + ((flags & 8) === 8 ? identities.readUInt16BE(timeAt + span - 4) : 0),
        );
        const endsAt = unixIso(
          ((flags & 4) === 4
            ? identities.readUInt32BE(timeAt + 4)
            : startSec + identities.readUInt16BE(timeAt + 4)) *
            1000 +
            ((flags & 8) === 8 ? identities.readUInt16BE(timeAt + span - 2) : 0),
        );
        const revision = revisionByIndex.get(index) ?? "";
        const confirmed = (flags & 2) === 2 && /^[0-9a-f]{12}$/.test(revision);
        known.push({
          key,
          revision: confirmed ? revision : "",
          startsAt,
          endsAt,
          summary: "",
          allDay: false,
          location: null,
          sourceId: source.length === 0 ? null : source,
        });
        if ((flags & 1) === 1)
          owed.push(`${REMINDER_PREFIX}${sha256(`${key}|${startsAt}`).slice(0, 16)}`);
        if (confirmed)
          seen.push(
            { key: sha256(`${key}|${startsAt}`).slice(0, 16), revision },
            { key: revisionKey(key), revision },
          );
        offset = timeAt + span;
      }
      return offset === identities.length ? { owed, seen, known } : empty;
    }
    if (raw[0] === 0xff) {
      const readRows = (at: number) => {
        const rowCount = at + 2 <= raw.length ? raw.readUInt16BE(at) : -1;
        const end = at + 2 + rowCount * 14;
        if (rowCount < 0 || end > raw.length) return null;
        return {
          end,
          rows: Array.from({ length: rowCount }, (_, index) => ({
            key: raw.subarray(at + 2 + index * 14, at + 10 + index * 14).toString("hex"),
            revision: raw.subarray(at + 10 + index * 14, at + 16 + index * 14).toString("hex"),
          })),
        };
      };
      const owedRows = readRows(1);
      const confirmedRows = owedRows === null ? null : readRows(owedRows.end);
      if (owedRows === null || confirmedRows === null || confirmedRows.end !== raw.length)
        return empty;
      return {
        owed: owedRows.rows.map((item) => `${REMINDER_PREFIX}${item.key}`),
        seen: [...owedRows.rows, ...confirmedRows.rows],
        known: [],
      };
    }
    const owedCount = raw.length >= 4 && raw.length <= CURSOR_LIMIT ? raw.readUInt16BE(0) : -1;
    let offset = 2 + owedCount * 16;
    if (owedCount < 0 || offset + 2 > raw.length) return empty;
    const owed = Array.from(
      { length: owedCount },
      (_, index) =>
        `${REMINDER_PREFIX}${raw.subarray(2 + index * 16, 18 + index * 16).toString("hex")}`,
    );
    const seenCount = raw.readUInt16BE(offset);
    offset += 2;
    const seen: Array<{ key: string; revision: string }> = [];
    for (let index = 0; index < seenCount; index += 1) {
      const keyLength = raw[offset] ?? 0;
      if (keyLength === 0 || offset + 1 + keyLength + 6 > raw.length) return empty;
      seen.push({
        key: raw.subarray(offset + 1, offset + 1 + keyLength).toString("utf8"),
        revision: raw.subarray(offset + 1 + keyLength, offset + 7 + keyLength).toString("hex"),
      });
      offset += 1 + keyLength + 6;
    }
    return offset === raw.length ? { owed, seen, known: [] } : empty;
  } catch {
    return empty;
  }
}

function packEvent(item: TrackedCalendarEvent, detail: "full" | "timed" | "compact") {
  if (detail === "compact") {
    return {
      k: item.key,
      r: item.revision,
      ...(item.startsAt === null ? {} : { s: item.startsAt }),
      ...(item.endsAt === null ? {} : { e: item.endsAt }),
      ...(item.sourceId === null ? {} : { i: item.sourceId }),
    };
  }
  const timed = {
    key: item.key,
    revision: item.revision,
    ...(item.startsAt === null ? {} : { startsAt: item.startsAt }),
    ...(item.endsAt === null ? {} : { endsAt: item.endsAt }),
    ...(item.sourceId === null ? {} : { sourceId: item.sourceId }),
  };
  if (detail === "timed") return timed;
  return {
    ...timed,
    ...(item.summary.length === 0 ? {} : { summary: item.summary }),
    ...(item.allDay ? { allDay: true } : {}),
    ...(item.location === null ? {} : { location: item.location }),
  };
}

function encodeObligations(
  events: ReadonlyArray<TrackedCalendarEvent>,
  owedIds: ReadonlyArray<string>,
  seen: ReadonlyArray<{ readonly key: string; readonly revision: string }>,
  pageAt = 0,
): string | null {
  const prefixOf = (key: string, startsAt: string) => sha256(`${key}|${startsAt}`).slice(0, 16);
  const owedPrefixes = new Set(
    owedIds.flatMap((id) =>
      id.startsWith(REMINDER_PREFIX)
        ? [id.slice(REMINDER_PREFIX.length, REMINDER_PREFIX.length + 16)]
        : [],
    ),
  );
  const seenRevision = new Map(seen.map((item) => [item.key, item.revision]));
  const identities: Buffer[] = [];
  const parked: TrackedCalendarEvent[] = [],
    revisions: Buffer[] = [],
    covered = new Set<string>();
  for (const item of events) {
    if (item.startsAt === null || item.endsAt === null) return null;
    const startMs = Date.parse(item.startsAt);
    const endMs = Date.parse(item.endsAt);
    const startSec = Math.floor(startMs / 1000);
    const endSec = Math.floor(endMs / 1000),
      startMilli = startMs - startSec * 1000,
      endMilli = endMs - endSec * 1000;
    const wide = endSec - startSec > 0xffff;
    const key = Buffer.from(item.key);
    const source = Buffer.from((item.sourceId ?? "").length > 255 ? "" : (item.sourceId ?? ""));
    const exact =
      Number.isFinite(startMs) &&
      Number.isFinite(endMs) &&
      unixIso(startSec * 1000 + startMilli) === item.startsAt &&
      unixIso(endSec * 1000 + endMilli) === item.endsAt;
    if (
      !exact ||
      startSec < 0 ||
      endSec < startSec ||
      startSec > 0xffffffff ||
      endSec > 0xffffffff ||
      key.length === 0 ||
      key.length > 255
    ) {
      parked.push(item);
      continue;
    }
    const prefix = prefixOf(item.key, item.startsAt);
    const remembered = /^[0-9a-f]{12}$/.test(item.revision)
      ? item.revision
      : (seenRevision.get(prefix) ??
        seenRevision.get(revisionKey(item.key)) ??
        seenRevision.get(item.key));
    const confirmed = remembered !== undefined && /^[0-9a-f]{12}$/.test(remembered);
    const times = Buffer.alloc((wide ? 8 : 6) + ((startMilli | endMilli) !== 0 ? 4 : 0));
    times.writeUInt32BE(startSec, 0);
    if (wide) times.writeUInt32BE(endSec, 4);
    else times.writeUInt16BE(endSec - startSec, 4);
    if ((startMilli | endMilli) !== 0) {
      times.writeUInt16BE(startMilli, times.length - 4);
      times.writeUInt16BE(endMilli, times.length - 2);
    }
    identities.push(
      Buffer.concat([
        Buffer.from([
          (owedPrefixes.has(prefix) ? 1 : 0) |
            (confirmed ? 2 : 0) |
            (wide ? 4 : 0) |
            ((startMilli | endMilli) !== 0 ? 8 : 0),
          key.length,
          source.length,
        ]),
        key,
        source,
        times,
      ]),
    );
    revisions.push(confirmed ? Buffer.from(remembered, "hex") : Buffer.alloc(6));
    covered.add(prefix).add(revisionKey(item.key)).add(item.key);
  }
  for (const item of parked)
    if (item.startsAt !== null) covered.add(prefixOf(item.key, item.startsAt));
  if (
    identities.length + parked.length !== events.length ||
    [...owedPrefixes].some((prefix) => !covered.has(prefix))
  )
    return null;
  const packed =
    identities.length === 0 ? Buffer.alloc(0) : NodeZlib.deflateRawSync(Buffer.concat(identities));
  if (packed.length > 0xffff || (identities.length === 0 && parked.length === 0)) return null;
  const finish = (tail: string, at?: number) => {
    const encoded = JSON.stringify({
      sync: null,
      etag: null,
      modified: null,
      ctag: null,
      known: parked.map((item) => packEvent(item, "compact")),
      reminded: [],
      owedReminders: parked.flatMap((item) =>
        item.startsAt !== null && owedPrefixes.has(prefixOf(item.key, item.startsAt))
          ? [`${REMINDER_PREFIX}${prefixOf(item.key, item.startsAt)}`]
          : [],
      ),
      hrefs: [],
      tail,
      trimmed: true,
      ...(at === undefined ? {} : { at }),
    });
    return encoded.length <= CURSOR_LIMIT ? encoded : null;
  };
  const header = Buffer.concat([
    Buffer.from([
      0xfe,
      (identities.length >> 8) & 0xff,
      identities.length & 0xff,
      (packed.length >> 8) & 0xff,
      packed.length & 0xff,
    ]),
    packed,
  ]);
  const longIds = events
    .flatMap((item) => {
      const sourceId = item.sourceId ?? "";
      return sourceId.length > 255 ? [{ key: item.key, sourceId }] : [];
    })
    .sort((left, right) => (left.key < right.key ? -1 : 1));
  if (longIds.length > 1) {
    const start = pageAt % longIds.length;
    const keptRevisions = revisions.flatMap((revision, index) =>
      revision.some((byte) => byte !== 0)
        ? [Buffer.concat([Buffer.from([(index >> 8) & 0xff, index & 0xff]), revision])]
        : [],
    );
    for (let count = Math.min(8, longIds.length - 1); count >= 1; count -= 1) {
      const spill = Buffer.concat(
        Array.from({ length: count }, (_, index) => {
          const item = longIds[(start + index) % longIds.length];
          if (item === undefined) return Buffer.alloc(0);
          const key = Buffer.from(item.key);
          const source = Buffer.from(item.sourceId);
          return Buffer.concat([
            Buffer.from([key.length]),
            key,
            Buffer.from([(source.length >> 8) & 0xff, source.length & 0xff]),
            source,
          ]);
        }),
      );
      let section = Buffer.concat([
        Buffer.from([0xfd, (keptRevisions.length >> 8) & 0xff, keptRevisions.length & 0xff]),
        ...keptRevisions,
        Buffer.from([(count >> 8) & 0xff, count & 0xff]),
        spill,
      ]);
      if (section.length === revisions.length * 6)
        section = Buffer.concat([section, Buffer.from([0])]);
      const encoded = finish(
        Buffer.concat([header, section]).toString("base64url"),
        (start + count) % longIds.length,
      );
      if (encoded !== null) return encoded;
    }
  }
  return finish(Buffer.concat([header, ...revisions]).toString("base64url"));
}

export interface CalendarCursorState {
  readonly rebuilding?: boolean;
  readonly sync: string | null;
  readonly etag: string | null;
  readonly modified: string | null;
  readonly ctag: string | null;
  readonly known: ReadonlyArray<TrackedCalendarEvent>;
  readonly reminded: ReadonlyArray<string>;
  readonly owedReminders: ReadonlyArray<string>;
  readonly hrefs: ReadonlyArray<{ readonly href: string; readonly key: string }>;
  readonly trimmed: boolean;
  readonly sourceIndex: ReadonlyArray<{
    readonly sourceId: string;
    readonly key: string;
    readonly startsAt: string | null;
    readonly endsAt: string | null;
    readonly seenEpoch?: number;
  }>;
  readonly retainKeys?: ReadonlyArray<string>;
  readonly pageAt?: number;
  readonly icsExpandedUntil?: number;
  readonly calDavExpandedUntil?: number;
  readonly seenRevisions?: ReadonlyArray<{ readonly key: string; readonly revision: string }>;
}

export function reminderIdentity(key: string, startsAt: string): string {
  return `${REMINDER_PREFIX}${sha256(`${key}|${startsAt}`).slice(0, 32)}`;
}

function safeToken(value: string | null, maxLength: number): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength || /[^\t\x20-\x7e]/.test(trimmed))
    return null;
  return trimmed;
}

function packCursor(input: {
  readonly icsExpandedUntil?: number;
  readonly calDavExpandedUntil?: number;
  readonly sync: string | null;
  readonly etag: string | null;
  readonly modified: string | null;
  readonly ctag: string | null;
  readonly known: ReadonlyArray<TrackedCalendarEvent>;
  readonly reminded: ReadonlyArray<string>;
  readonly owedReminders: ReadonlyArray<string>;
  readonly hrefs: ReadonlyArray<{ readonly href: string; readonly key: string }>;
  readonly trimmed: boolean;
  readonly detail: "full" | "timed" | "compact";
  readonly sourceIndex: ReadonlyArray<{
    readonly sourceId: string;
    readonly key: string;
    readonly startsAt: string | null;
    readonly endsAt: string | null;
    readonly revision?: string;
  }>;
  readonly queueOwed?: ReadonlyArray<string>;
  readonly seenRevisions?: ReadonlyArray<{ readonly key: string; readonly revision: string }>;
}): string | null {
  const packed = new Set(input.owedReminders);
  const kept = new Set(input.known.map((item) => item.key));
  const keptRevisions = new Set([...kept].map((key) => revisionKey(key)));
  const indexed = new Set(
    input.sourceIndex.flatMap((item) =>
      item.revision === undefined ? [] : [revisionKey(item.key)],
    ),
  );
  const owedTail = (input.queueOwed ?? input.owedReminders).filter((id) => !packed.has(id));
  const seenTail = (input.seenRevisions ?? []).filter(
    (item) => !kept.has(item.key) && !keptRevisions.has(item.key) && !indexed.has(item.key),
  );
  const tail =
    owedTail.length === 0 && seenTail.length === 0 ? null : encodePage(owedTail, seenTail);
  if ((owedTail.length > 0 || seenTail.length > 0) && tail === null) return null;
  return JSON.stringify({
    sync: input.sync,
    etag: input.etag,
    modified: input.modified,
    ctag: input.ctag,
    ...(input.icsExpandedUntil === undefined ? {} : { icsExpandedUntil: input.icsExpandedUntil }),
    ...(input.calDavExpandedUntil === undefined
      ? {}
      : { calDavExpandedUntil: input.calDavExpandedUntil }),
    known: input.known.map((item) => packEvent(item, input.detail)),
    reminded: input.reminded,
    owedReminders: input.owedReminders,
    hrefs: input.hrefs,
    ...(input.sourceIndex.length === 0
      ? {}
      : {
          ids: input.sourceIndex.map((item) => [
            item.sourceId,
            item.key,
            item.startsAt ?? "",
            item.endsAt ?? "",
            ...(item.revision === undefined ? [] : [item.revision]),
          ]),
        }),
    ...(tail === null ? {} : { tail }),
    ...(input.trimmed ? { trimmed: true } : {}),
  });
}

export function owesReminder(
  item: TrackedCalendarEvent,
  owedReminders: ReadonlyArray<string>,
): boolean {
  return (
    item.startsAt !== null && owedReminders.includes(reminderIdentity(item.key, item.startsAt))
  );
}

export function rankTrackedEvents(
  known: ReadonlyArray<TrackedCalendarEvent>,
  owedReminders: ReadonlyArray<string>,
  retainKeys?: ReadonlySet<string>,
): {
  readonly known: ReadonlyArray<TrackedCalendarEvent>;
  readonly owedReminders: ReadonlyArray<string>;
} {
  const keptForLater = (item: TrackedCalendarEvent) =>
    !owesReminder(item, owedReminders) && (retainKeys === undefined || retainKeys.has(item.key));
  const owed = known.filter((item) => owesReminder(item, owedReminders));
  const pending = known.filter((item) => keptForLater(item));
  const rest =
    retainKeys === undefined
      ? []
      : known.filter((item) => !owesReminder(item, owedReminders) && !retainKeys.has(item.key));
  const ordered = [...owed, ...pending, ...rest];
  return {
    known: ordered,
    owedReminders: owedReminders.filter((id) => ordered.some((item) => owesReminder(item, [id]))),
  };
}

function packOwedQueue(
  owedIds: ReadonlyArray<string>,
  events: ReadonlyArray<TrackedCalendarEvent>,
  seenRevisions: ReadonlyArray<{ readonly key: string; readonly revision: string }>,
  pageAt = 0,
): string {
  const owedEvents = events.filter((item) => owesReminder(item, owedIds));
  const held = owedEvents.filter((item) => !/^[0-9a-f]{12}$/.test(item.revision));
  const optional = owedEvents.filter((item) => !held.includes(item));
  const pack = (ids: ReadonlyArray<string>, known: ReadonlyArray<TrackedCalendarEvent>) =>
    packCursor({
      sync: null,
      etag: null,
      modified: null,
      ctag: null,
      known,
      reminded: [],
      owedReminders: ids,
      hrefs: [],
      trimmed: true,
      detail: "compact",
      sourceIndex: [],
      queueOwed: owedIds,
      seenRevisions,
    });
  const fitPage = (encoded: string | null) =>
    encoded !== null && encoded.length <= CURSOR_LIMIT ? encoded : null;
  for (let count = optional.length; count >= 0; count -= 1)
    for (const ids of [owedIds, [] as ReadonlyArray<string>]) {
      const encoded = fitPage(pack(ids, [...held, ...optional.slice(0, count)]));
      if (encoded !== null) return encoded;
    }
  const compact = fitPage(encodeObligations(events, owedIds, seenRevisions, pageAt));
  if (compact !== null) return compact;
  throw new Error("calendar owed page does not fit in the cursor");
}

export function encodeCalendarCursor(state: CalendarCursorState): string {
  const retainKeys = state.retainKeys === undefined ? undefined : new Set(state.retainKeys);
  const ranked = rankTrackedEvents(state.known, state.owedReminders, retainKeys);
  const hrefLimit = state.hrefs.slice(0, MAX_TRACKED);
  const reminded = state.reminded.slice(0, MAX_TRACKED);
  const hrefsIncomplete = hrefLimit.length < state.hrefs.length;
  const remindedSliced = reminded.length < state.reminded.length;
  const tokens = {
    sync: safeToken(state.sync, 2048),
    etag: safeToken(state.etag, 256),
    modified: safeToken(state.modified, 128),
    ctag: safeToken(state.ctag, 256),
  };
  const cleared = { sync: null, etag: null, modified: null, ctag: null };
  const seenByKey = new Map((state.seenRevisions ?? []).map((item) => [item.key, item.revision]));
  const identitiesFor = (kept: ReadonlyArray<TrackedCalendarEvent>) => {
    const keptKeys = new Set(kept.map((item) => item.key));
    const keptSources = new Set(
      kept.flatMap((item) => (item.sourceId === null ? [] : [item.sourceId])),
    );
    const ids = new Map<
      string,
      {
        readonly key: string;
        readonly startsAt: string | null;
        readonly endsAt: string | null;
        readonly revision?: string;
      }
    >();
    const row = (key: string, startsAt: string | null, endsAt: string | null) => {
      const revision = seenByKey.get(revisionKey(key)) ?? seenByKey.get(key);
      return { key, startsAt, endsAt, ...(revision === undefined ? {} : { revision }) };
    };
    for (const item of state.sourceIndex) {
      if (!keptKeys.has(item.key) && !keptSources.has(item.sourceId)) {
        ids.set(item.sourceId, row(item.key, item.startsAt, item.endsAt));
      }
    }
    for (const item of ranked.known) {
      if (item.sourceId === null || keptKeys.has(item.key)) continue;
      ids.set(item.sourceId, row(item.key, item.startsAt, item.endsAt));
    }
    return [...ids.entries()].map(([sourceId, item]) => ({ sourceId, ...item }));
  };
  const fit = (
    known: ReadonlyArray<TrackedCalendarEvent>,
    owedReminders: ReadonlyArray<string>,
    detail: "full" | "timed" | "compact",
    keepTokens: boolean,
    keepHrefs: boolean,
    keepReminded: boolean,
  ): string | null => {
    const hrefs = keepHrefs
      ? hrefLimit.filter((row) => known.some((item) => item.key === row.key))
      : [];
    if (keepTokens && (hrefsIncomplete || hrefs.length < state.hrefs.length)) return null;
    const encoded = packCursor({
      ...(keepTokens ? tokens : cleared),
      ...(keepTokens && state.icsExpandedUntil !== undefined
        ? { icsExpandedUntil: state.icsExpandedUntil }
        : {}),
      ...(keepTokens && state.calDavExpandedUntil !== undefined
        ? { calDavExpandedUntil: state.calDavExpandedUntil }
        : {}),
      known,
      reminded: keepReminded ? reminded : [],
      owedReminders,
      hrefs,
      trimmed:
        state.trimmed ||
        remindedSliced ||
        detail !== "full" ||
        !keepReminded ||
        known.length < ranked.known.length ||
        hrefs.length < state.hrefs.length,
      detail,
      sourceIndex: identitiesFor(known),
      queueOwed: ranked.owedReminders,
      ...(state.seenRevisions === undefined ? {} : { seenRevisions: state.seenRevisions }),
    });
    return encoded !== null && encoded.length <= CURSOR_LIMIT ? encoded : null;
  };
  if (!hrefsIncomplete) {
    for (const attempt of [
      { detail: "full" as const, keepReminded: true },
      { detail: "timed" as const, keepReminded: true },
      { detail: "timed" as const, keepReminded: false },
    ]) {
      const encoded = fit(
        ranked.known,
        ranked.owedReminders,
        attempt.detail,
        true,
        true,
        attempt.keepReminded,
      );
      if (encoded !== null) return encoded;
    }
  }
  for (const keepHrefs of [true, false]) {
    for (const detail of ["full", "timed"] as const) {
      const encoded = fit(ranked.known, ranked.owedReminders, detail, false, keepHrefs, false);
      if (encoded !== null) return encoded;
    }
  }
  const requiredKeys = retainKeys ?? new Set(ranked.known.map((item) => item.key));
  const obligationFloor = packCursor({
    sync: null,
    etag: null,
    modified: null,
    ctag: null,
    known: [],
    reminded: [],
    owedReminders: [],
    hrefs: [],
    trimmed: true,
    detail: "compact",
    sourceIndex: [],
    queueOwed: ranked.owedReminders,
    ...(state.seenRevisions === undefined ? {} : { seenRevisions: state.seenRevisions }),
  });
  if (obligationFloor !== null && obligationFloor.length <= CURSOR_LIMIT) {
    for (let count = ranked.known.length; count >= 0; count -= 1) {
      const kept = ranked.known.slice(0, count);
      const keptOwed = ranked.owedReminders.filter((id) =>
        kept.some((item) => owesReminder(item, [id])),
      );
      const keptKeys = new Set(kept.map((item) => item.key));
      const droppedPending = [...requiredKeys].some((key) => !keptKeys.has(key));
      if (!droppedPending && keptOwed.length === ranked.owedReminders.length && kept.length > 0) {
        const encoded = fit(kept, keptOwed, "compact", true, true, false);
        if (encoded !== null) return encoded;
      }
      const encoded = fit(kept, keptOwed, "compact", false, false, false);
      if (encoded !== null && keptOwed.length === ranked.owedReminders.length) return encoded;
    }
  }
  return packOwedQueue(
    ranked.owedReminders,
    ranked.known,
    state.seenRevisions ?? [],
    state.pageAt ?? 0,
  );
}

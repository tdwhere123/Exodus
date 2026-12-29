import * as NodeBuffer from "node:buffer";

type RecordValue = Readonly<Record<string, unknown>>;
const record = (value: unknown): RecordValue | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;
const entries = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
export const gmailMessageId = (value: unknown): string | undefined =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
export const historyId = (value: unknown): string | undefined =>
  typeof value === "string" && /^[1-9][0-9]{0,29}$/.test(value) ? value : undefined;
const safeText = (value: unknown, length: number): string =>
  typeof value === "string"
    ? value
        .slice(0, length * 4)
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, length)
    : "";

export function gmailPageToken(value: unknown): string | null | undefined {
  if (value === undefined) return null;
  return typeof value === "string" && /^[A-Za-z0-9_+=./-]{1,512}$/.test(value) ? value : undefined;
}

export function parseGmailList(input: unknown) {
  const data = record(input);
  if (!data || (data.messages !== undefined && !Array.isArray(data.messages))) return undefined;
  const next = gmailPageToken(data.nextPageToken);
  const ids = entries(data.messages).map((item) => gmailMessageId(record(item)?.id));
  if (next === undefined || ids.some((value) => value === undefined)) return undefined;
  return { ids: [...new Set(ids.filter((x): x is string => x !== undefined))], next };
}

export type GmailHistoryChange = {
  readonly historyId: string;
  readonly id: string;
  readonly kind: "added" | "match_current" | "deleted";
};

export function parseGmailHistory(input: unknown) {
  const data = record(input);
  if (!data || (data.history !== undefined && !Array.isArray(data.history))) return undefined;
  const next = gmailPageToken(data.nextPageToken);
  const latestHistoryId = historyId(data.historyId);
  if (next === undefined || latestHistoryId === undefined) return undefined;
  const changes: GmailHistoryChange[] = [];
  let last: string | undefined;
  for (const item of entries(data.history)) {
    const row = record(item);
    const rowId = historyId(row?.id);
    if (
      !row ||
      rowId === undefined ||
      BigInt(rowId) > BigInt(latestHistoryId) ||
      (last !== undefined && BigInt(rowId) <= BigInt(last))
    )
      return undefined;
    last = rowId;
    const rowChanges = new Map<string, GmailHistoryChange["kind"]>();
    for (const event of [
      "messagesAdded",
      "labelsAdded",
      "labelsRemoved",
      "messagesDeleted",
    ] as const) {
      if (row[event] !== undefined && !Array.isArray(row[event])) return undefined;
      for (const entry of entries(row[event])) {
        const messageId = gmailMessageId(record(record(entry)?.message)?.id);
        if (messageId === undefined) return undefined;
        // A provider record can list an addition again as a label change.
        if (event === "messagesDeleted") rowChanges.set(messageId, "deleted");
        else if (event === "messagesAdded") rowChanges.set(messageId, "added");
        else if (!rowChanges.has(messageId)) rowChanges.set(messageId, "match_current");
      }
    }
    // Canonicalize the order within a history record. A later record may still
    // contain the same message under a different provider history identity.
    for (const [id, kind] of [...rowChanges].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      changes.push({ historyId: rowId, id, kind });
      if (changes.length > 10_000) return undefined;
    }
  }
  return { changes, next, latestHistoryId };
}

export function parseGmailMessage(input: unknown) {
  const data = record(input);
  const messageId = gmailMessageId(data?.id);
  const threadId = gmailMessageId(data?.threadId);
  const payload = record(data?.payload);
  if (!messageId || !threadId || !payload || !data) return undefined;
  if (data.labelIds !== undefined && !Array.isArray(data.labelIds)) return undefined;
  const labels = entries(data.labelIds);
  if (!labels.every((label): label is string => gmailMessageId(label) !== undefined))
    return undefined;
  if (payload.headers !== undefined && !Array.isArray(payload.headers)) return undefined;
  const allHeaders = entries(payload.headers);
  const header = (key: string, max: number) => {
    const hit = allHeaders.find((item) => {
      const name = record(item)?.name;
      return typeof name === "string" && name.toLowerCase() === key;
    });
    return safeText(record(hit)?.value, max);
  };
  const attachments: Array<{ name: string; mimeType: string; bytes: number | null }> = [];
  let text = "";
  let remainingNodes = 60;
  const walk = (part: RecordValue, depth: number) => {
    if (depth > 8 || remainingNodes-- <= 0) return;
    const mimeType = safeText(part.mimeType, 96).toLowerCase();
    const partHeaders = entries(part.headers);
    const disposition = partHeaders.find(
      (item) =>
        typeof record(item)?.name === "string" &&
        String(record(item)?.name).toLowerCase() === "content-disposition",
    );
    const attachmentDisposition = /^attachment\b/i.test(safeText(record(disposition)?.value, 128));
    const name = safeText(part.filename, 160);
    const body = record(part.body);
    if (attachmentDisposition || name || body?.attachmentId !== undefined) {
      if (attachments.length < 16) {
        const size = body?.size;
        attachments.push({
          name,
          mimeType,
          bytes: typeof size === "number" && Number.isSafeInteger(size) && size >= 0 ? size : null,
        });
      }
      return;
    }
    const encoded = body?.data;
    if (
      !text &&
      mimeType === "text/plain" &&
      typeof encoded === "string" &&
      /^[A-Za-z0-9_-]*={0,2}$/.test(encoded.slice(0, 8192))
    ) {
      text = safeText(
        NodeBuffer.Buffer.from(encoded.slice(0, 8192), "base64url").toString("utf8"),
        1000,
      );
    }
    for (const child of entries(part.parts).slice(0, 60)) {
      const next = record(child);
      if (next) walk(next, depth + 1);
    }
  };
  walk(payload, 0);
  // Never parse HTML, resolve links, or request separately stored attachments.
  const rawDate = data.internalDate;
  const timeMs =
    typeof rawDate === "string" && /^[0-9]{1,15}$/.test(rawDate) ? Number(rawDate) : null;
  return {
    messageId,
    threadId,
    timeMs,
    sender: header("from", 254),
    subject: header("subject", 220),
    text,
    attachments,
    labels,
  };
}

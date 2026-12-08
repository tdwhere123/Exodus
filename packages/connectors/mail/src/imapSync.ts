import { ImapReadError, validUid, type ImapMessage, type ImapReader } from "./imapSession.ts";

export type ImapCursor = { uidValidity: number; nextUid: number };
export function encodeImapCursor(c: ImapCursor) {
  if (!validUid(c.uidValidity) || !validUid(c.nextUid))
    throw new ImapReadError({ kind: "invalid_response" });
  return "imap:v1:" + c.uidValidity + ":" + c.nextUid;
}
export function decodeImapCursor(value: string): ImapCursor | undefined {
  const fields = /^imap:v1:([1-9]\d{0,9}):([1-9]\d{0,9})$/.exec(value);
  if (!fields) return undefined;
  const uidValidity = Number(fields[1]),
    nextUid = Number(fields[2]);
  return validUid(uidValidity) && validUid(nextUid) ? { uidValidity, nextUid } : undefined;
}
export const imapMessageEntityKey = (validity: number, uid: number) => {
  if (!validUid(validity) || !validUid(uid)) throw new ImapReadError({ kind: "invalid_response" });
  return "imap:" + validity + ":" + uid;
};
export type ImapBatch = {
  mode: "snapshot" | "incremental";
  historyGap: "uidvalidity_changed" | null;
  /** Only mailbox arrivals are tracked; UIDNEXT alone cannot prove detection of flag changes or deletes. */
  caughtUp: boolean;
  messages: ImapMessage[];
  next: ImapCursor;
};
export async function readImapBatch(
  reader: ImapReader,
  before: ImapCursor | null,
  maxMessages: number,
): Promise<ImapBatch> {
  const { uidValidity, uidNext } = reader.status;
  if (
    !validUid(uidValidity) ||
    !validUid(uidNext) ||
    !Number.isSafeInteger(maxMessages) ||
    maxMessages < 1 ||
    (before && (!validUid(before.uidValidity) || !validUid(before.nextUid)))
  )
    throw new ImapReadError({ kind: "invalid_response" });
  const limit = Math.min(8, maxMessages),
    reset = before !== null && before.uidValidity !== uidValidity;
  const snapshot = !before || reset;
  if (!snapshot && before.nextUid > uidNext) throw new ImapReadError({ kind: "invalid_response" });
  // Initial/replacement snapshots intentionally include only recent arrivals. Incremental windows never skip
  // unread matching UIDs, including when a run is interrupted or its output fails to commit.
  const first = snapshot ? Math.max(1, uidNext - 512) : before.nextUid;
  const last = Math.min(first + 8191, uidNext - 1);
  const ids = first > last ? [] : await reader.search(first, last);
  const selected = snapshot ? ids.slice(-limit) : ids.slice(0, limit);
  const messages: ImapMessage[] = [];
  for (const id of selected) {
    const message = await reader.read(id);
    if (message) messages.push(message);
  }
  const nextUid = snapshot
    ? uidNext
    : ids.length > limit
      ? selected[selected.length - 1]! + 1
      : last + 1;
  return {
    mode: snapshot ? "snapshot" : "incremental",
    historyGap: reset ? "uidvalidity_changed" : null,
    caughtUp: !snapshot && nextUid === uidNext,
    messages,
    next: { uidValidity, nextUid },
  };
}

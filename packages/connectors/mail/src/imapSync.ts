import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ImapReadError, validUid, type ImapMessage, type ImapReader } from "./imapSession.ts";

const uid = Schema.Int.check(Schema.makeFilter(validUid));
const ImapWindow = Schema.Struct({
  until: uid,
  offline: Schema.Boolean,
  openedAfterVersion: Schema.Int.check(Schema.isGreaterThan(0)),
});
const ImapCursorState = Schema.Struct({
  uidValidity: uid,
  nextUid: uid,
  continuity: Schema.optionalKey(Schema.NonEmptyString),
  window: Schema.optionalKey(ImapWindow),
}).check(Schema.makeFilter(({ nextUid, window }) => !window || window.until > nextUid));
export type ImapCursor = typeof ImapCursorState.Type;
const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(ImapCursorState));
const isCursor = Schema.is(ImapCursorState);
export function encodeImapCursor(c: ImapCursor) {
  if (!isCursor(c)) throw new ImapReadError({ kind: "invalid_response" });
  return "imap:v2:" + JSON.stringify(c);
}
export function decodeImapCursor(value: string): ImapCursor | undefined {
  if (value.startsWith("imap:v2:")) return Option.getOrUndefined(decodeState(value.slice(8)));
  // Existing subscriptions have an anchor but no continuity evidence.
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
  window?: typeof ImapWindow.Type;
  messages: ImapMessage[];
  next: ImapCursor;
};
export async function readImapBatch(
  reader: ImapReader,
  before: ImapCursor | null,
  maxMessages: number,
  poll?: { continuity: string; cursorVersion: number },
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
  // Freeze UIDNEXT once per interruption. Later arrivals must not join the
  // offline group, even when a sparse UID range needs several search windows.
  let window: typeof ImapWindow.Type | undefined;
  if (!snapshot && poll) {
    const offline = before.continuity !== poll.continuity;
    // Another interruption can extend the backlog, but the unfinished
    // offline occurrence still belongs to its original opening checkpoint.
    window =
      !offline && before.window
        ? before.window
        : {
            until: uidNext,
            offline,
            openedAfterVersion: before.window?.offline
              ? before.window.openedAfterVersion
              : poll.cursorVersion,
          };
    if (window.until > uidNext || window.openedAfterVersion > poll.cursorVersion)
      throw new ImapReadError({ kind: "invalid_response" });
  }
  const last = Math.min(first + 8191, (window?.until ?? uidNext) - 1);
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
    ...(window ? { window } : {}),
    next: {
      uidValidity,
      nextUid,
      ...(poll ? { continuity: poll.continuity } : {}),
      ...(window && nextUid < window.until ? { window } : {}),
    },
  };
}

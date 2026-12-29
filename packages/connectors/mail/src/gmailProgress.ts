// @effect-diagnostics-next-line nodeBuiltinImport:off -- Bind resumed progress to the exact ordered page.
import * as NodeCrypto from "node:crypto";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { gmailPageToken, historyId, parseGmailHistory, type GmailHistoryChange } from "./gmail.ts";

const anchor = Schema.String.check(Schema.makeFilter((value) => historyId(value) !== undefined));
const Progress = Schema.Struct({
  start: anchor,
  page: Schema.NullOr(
    Schema.String.check(Schema.makeFilter((value) => gmailPageToken(value) !== undefined)),
  ),
  partial: Schema.NullOr(
    Schema.Struct({
      digest: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
      offset: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })),
    }),
  ),
  continuity: Schema.optionalKey(Schema.NonEmptyString),
  window: Schema.optionalKey(
    Schema.Struct({
      until: anchor,
      openedAfterVersion: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
  ),
}).check(
  Schema.makeFilter(
    ({ start, page, partial, continuity, window }) =>
      !window ||
      (continuity !== undefined &&
        (page !== null || partial !== null) &&
        BigInt(window.until) >= BigInt(start)),
  ),
);
export type GmailProgress = typeof Progress.Type;
const decodeProgress = Schema.decodeUnknownOption(Schema.fromJsonString(Progress));

export function decodeGmailProgress(raw: string): GmailProgress | undefined {
  if (!raw.startsWith("gmail:v2:") || raw.length > 1024) return undefined;
  return Option.getOrUndefined(decodeProgress(raw.slice("gmail:v2:".length)));
}

export function encodeGmailProgress(progress: GmailProgress): string {
  return `gmail:v2:${JSON.stringify(progress)}`;
}

/**
 * A cursor is advanced only with the facts it describes. End-of-page is
 * not end-of-history. Resuming a partly consumed page requires the same
 * already-committed prefix. Later provider events can append without invalidating it.
 */
export function takeGmailHistory(
  current: GmailProgress,
  input: unknown,
  maxChanges: number,
  startOfflineAfter?: number,
):
  | {
      readonly changes: ReadonlyArray<GmailHistoryChange>;
      readonly next: GmailProgress;
      readonly caughtUp: boolean;
    }
  | undefined {
  const parsed = parseGmailHistory(input);
  if (
    parsed === undefined ||
    !Number.isInteger(maxChanges) ||
    maxChanges < 1 ||
    maxChanges > 64 ||
    BigInt(parsed.latestHistoryId) < BigInt(current.start) ||
    (current.window && BigInt(parsed.latestHistoryId) < BigInt(current.window.until)) ||
    (parsed.next !== null && parsed.next === current.page)
  )
    return undefined;
  if (parsed.changes.some((change) => BigInt(change.historyId) <= BigInt(current.start)))
    return undefined;
  // Freeze the mailbox head on the first read after interruption. A later page
  // can include newer arrivals. Read those from the closed anchor next time,
  // so they never share the backlog's eligibility or delivery group.
  const window =
    startOfflineAfter === undefined
      ? current.window
      : {
          until: parsed.latestHistoryId,
          openedAfterVersion: startOfflineAfter,
        };
  const until = window?.until ?? parsed.latestHistoryId;
  const changes = window
    ? parsed.changes.filter((change) => BigInt(change.historyId) <= BigInt(until))
    : parsed.changes;
  const progress = { ...current, ...(window ? { window } : {}) };
  const prefixDigest = (length: number) =>
    NodeCrypto.createHash("sha256")
      // Preserve the v2 checkpoint encoding for the already committed prefix.
      .update(
        JSON.stringify(
          changes
            .slice(0, length)
            .map((change) =>
              change.kind === "added" ? { ...change, kind: "match_current" } : change,
            ),
        ),
      )
      .digest("hex");
  const offset = current.partial?.offset ?? 0;
  if (
    current.partial !== null &&
    (offset > changes.length || current.partial.digest !== prefixDigest(offset))
  )
    return undefined;
  const included = changes.slice(offset, offset + maxChanges);
  const end = offset + included.length;
  if (end < changes.length) {
    return {
      changes: included,
      next: {
        ...progress,
        page: current.page,
        partial: { digest: prefixDigest(end), offset: end },
      },
      caughtUp: false,
    };
  }
  if (parsed.next !== null && changes.length === parsed.changes.length) {
    return {
      changes: included,
      next: { ...progress, page: parsed.next, partial: null },
      caughtUp: false,
    };
  }
  return {
    changes: included,
    next: { start: until, page: null, partial: null },
    caughtUp: until === parsed.latestHistoryId,
  };
}

// @effect-diagnostics-next-line nodeBuiltinImport:off -- Bind resumed progress to the exact ordered page.
import * as NodeCrypto from "node:crypto";
import { gmailPageToken, historyId, parseGmailHistory, type GmailHistoryChange } from "./gmail.ts";

export type GmailProgress = {
  readonly start: string;
  readonly page: string | null;
  readonly partial: { readonly digest: string; readonly offset: number } | null;
};

export function decodeGmailProgress(raw: string): GmailProgress | undefined {
  if (!raw.startsWith("gmail:v2:") || raw.length > 1024) return undefined;
  try {
    const data = JSON.parse(raw.slice("gmail:v2:".length)) as Partial<GmailProgress> | null;
    const start = historyId(data?.start);
    const page = data?.page === null ? null : gmailPageToken(data?.page);
    if (start === undefined || page === undefined || data?.page === undefined) return undefined;
    const partial = data.partial;
    if (partial === null) return { start, page, partial };
    if (
      partial === undefined ||
      typeof partial.digest !== "string" ||
      !/^[0-9a-f]{64}$/.test(partial.digest) ||
      !Number.isSafeInteger(partial.offset) ||
      partial.offset < 1 ||
      partial.offset > 10_000
    ) {
      return undefined;
    }
    return { start, page, partial: { digest: partial.digest, offset: partial.offset } };
  } catch {
    return undefined;
  }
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
    (parsed.next !== null && parsed.next === current.page)
  )
    return undefined;
  const changes = parsed.changes;
  if (changes.some((change) => BigInt(change.historyId) <= BigInt(current.start))) return undefined;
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
      next: { ...current, partial: { digest: prefixDigest(end), offset: end } },
      caughtUp: false,
    };
  }
  if (parsed.next !== null) {
    return {
      changes: included,
      next: { start: current.start, page: parsed.next, partial: null },
      caughtUp: false,
    };
  }
  return {
    changes: included,
    next: { start: parsed.latestHistoryId, page: null, partial: null },
    caughtUp: true,
  };
}

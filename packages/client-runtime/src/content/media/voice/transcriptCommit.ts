import { replaceTextRange } from "@exodus/shared/composerTrigger";

export type VoiceDraftSnapshot = {
  readonly ownerKey: string;
  readonly text: string;
  readonly selection: { readonly start: number; readonly end: number };
};

type TranscriptCommitResult =
  | {
      readonly kind: "commit";
      readonly text: string;
      readonly selection: { readonly start: number; readonly end: number };
    }
  | { readonly kind: "stale" }
  | { readonly kind: "empty" };

const WORD_SPACELESS_LANGUAGES = new Set(["ja", "zh", "yue", "th", "lo", "km", "my"]);

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

// Where `position` in `before` lands in `text`, placed after anything inserted at it.
function mapPosition(before: string, text: string, position: number, suffixFirst: boolean) {
  const shared = Math.min(before.length, text.length);
  const matchesFromEnd = (offset: number) =>
    before[before.length - 1 - offset] === text[text.length - 1 - offset];
  let prefix = 0;
  let suffix = 0;
  // Matching is per UTF-16 unit; never let a boundary split a surrogate pair.
  const scanSuffix = (limit: number) => {
    while (suffix < limit && matchesFromEnd(suffix)) suffix += 1;
    if (suffix > 0 && isLowSurrogate(before.charCodeAt(before.length - suffix))) suffix -= 1;
  };
  if (suffixFirst) scanSuffix(shared);
  while (prefix < shared - suffix && before[prefix] === text[prefix]) prefix += 1;
  if (prefix > 0 && isHighSurrogate(before.charCodeAt(prefix - 1))) prefix -= 1;
  if (!suffixFirst) scanSuffix(shared - prefix);
  if (position < prefix) return position;
  if (position >= before.length - suffix) return position + text.length - before.length;
  return text.length - suffix;
}

export function resolveTranscriptCommit(
  captured: VoiceDraftSnapshot,
  current: VoiceDraftSnapshot | null,
  transcript: string,
  locale: string,
): TranscriptCommitResult {
  if (!current || current.ownerKey !== captured.ownerKey) {
    return { kind: "stale" };
  }

  const replacement = transcript.trim();
  if (replacement.length === 0) {
    return { kind: "empty" };
  }

  const { text } = current;
  // An edit made while recording (a citation, a paste) is never replaced. The edit's position is
  // ambiguous over repeated text, so insert after the selection under both extreme alignments.
  const unchanged = text === captured.text;
  const end = unchanged
    ? captured.selection.end
    : Math.max(
        mapPosition(captured.text, text, captured.selection.end, false),
        mapPosition(captured.text, text, captured.selection.end, true),
      );
  const start = unchanged ? captured.selection.start : end;
  const isEmptySelection = start === end;
  const language = locale.split(/[-_]/)[0]!.toLowerCase();
  let insertion = replacement;
  if (isEmptySelection && !WORD_SPACELESS_LANGUAGES.has(language)) {
    const auto = language === "auto";
    const left = text.slice(Math.max(0, start - 2), start);
    const right = text.slice(start, start + 2);
    const leftEdge = auto ? /[A-Za-z0-9.!?,:;)\]}'"]$/ : /(?:\p{L}|\p{M}|\p{N}|[.!?,:;)\]}'"])$/u;
    const rightEdge = auto ? /^[A-Za-z0-9([{'"]/ : /^[\p{L}\p{M}\p{N}([{'"]/u;
    const leftNeedsBoundary =
      (!auto || /^[\p{Script=Latin}\p{N}]/u.test(replacement)) &&
      leftEdge.test(left) &&
      (!right || /^\s/.test(right));
    const rightNeedsBoundary =
      (!auto || /(?:\p{Script=Latin}|\p{N})$/u.test(replacement)) &&
      rightEdge.test(right) &&
      (!left || /\s$/.test(left));
    insertion = `${leftNeedsBoundary ? " " : ""}${replacement}${rightNeedsBoundary ? " " : ""}`;
  }

  const result = replaceTextRange(text, start, end, insertion);
  return {
    kind: "commit",
    text: result.text,
    selection: { start: result.cursor, end: result.cursor },
  };
}

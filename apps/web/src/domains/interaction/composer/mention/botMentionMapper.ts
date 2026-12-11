import type { BotId } from "@exodus/contracts/protocol/identity";
import {
  collectBotMentionTokens,
  serializeBotMention,
  type BotMention,
} from "../../controls/botMention";

export interface DisplayMentionSpan {
  readonly botId: BotId;
  readonly label: string;
  readonly displayLabel: string;
  readonly source: string;
  readonly rawStart: number;
  readonly rawEnd: number;
  readonly displayStart: number;
  readonly displayEnd: number;
}

export interface DisplayMentionsResult {
  readonly displayText: string;
  readonly spans: readonly DisplayMentionSpan[];
}

export function buildDisplayMentions(serialized: string): DisplayMentionsResult {
  const tokens = collectBotMentionTokens(serialized);
  if (tokens.length === 0) {
    return { displayText: serialized, spans: [] };
  }

  let displayText = "";
  let rawCursor = 0;
  const spans: DisplayMentionSpan[] = [];

  for (const token of tokens) {
    if (token.start < rawCursor) continue;
    displayText += serialized.slice(rawCursor, token.start);
    const displayLabel = `@${token.label}`;
    const displayStart = displayText.length;
    displayText += displayLabel;
    spans.push({
      botId: token.botId,
      label: token.label,
      displayLabel,
      source: token.source,
      rawStart: token.start,
      rawEnd: token.end,
      displayStart,
      displayEnd: displayText.length,
    });
    rawCursor = token.end;
  }

  if (rawCursor < serialized.length) {
    displayText += serialized.slice(rawCursor);
  }

  return { displayText, spans };
}

export function rawOffsetToDisplayOffset(serialized: string, rawOffset: number): number {
  const target = Math.max(0, Math.min(rawOffset, serialized.length));
  const { spans } = buildDisplayMentions(serialized);
  let delta = 0;
  for (const span of spans) {
    if (target <= span.rawStart) {
      return target - delta;
    }
    if (target < span.rawEnd) {
      return span.displayEnd;
    }
    delta += span.rawEnd - span.rawStart - (span.displayEnd - span.displayStart);
  }
  return target - delta;
}

export function displayOffsetToRawOffset(
  serialized: string,
  displayOffset: number,
  display?: DisplayMentionsResult,
): number {
  const resolved = display ?? buildDisplayMentions(serialized);
  const target = Math.max(0, Math.min(displayOffset, resolved.displayText.length));
  let delta = 0;
  for (const span of resolved.spans) {
    if (target <= span.displayStart) {
      return target + delta;
    }
    if (target < span.displayEnd) {
      // Snap clicks inside a pill to the trailing token boundary so @ triggers never re-open inside it.
      return span.rawEnd;
    }
    delta += span.rawEnd - span.rawStart - (span.displayEnd - span.displayStart);
  }
  return target + delta;
}

export function applyDisplayEditToSerialized(
  previousSerialized: string,
  nextDisplay: string,
  nextDisplaySelectionEnd: number,
): { readonly text: string; readonly cursor: number } {
  const prev = buildDisplayMentions(previousSerialized);
  const caret = Math.max(0, Math.min(nextDisplaySelectionEnd, nextDisplay.length));
  if (prev.spans.length === 0) {
    return { text: nextDisplay, cursor: caret };
  }

  const oldDisplay = prev.displayText;
  const lengthDelta = nextDisplay.length - oldDisplay.length;
  const maxPrefix = Math.min(
    oldDisplay.length,
    nextDisplay.length,
    Math.max(0, caret - Math.max(0, lengthDelta)),
  );

  let prefixLen = 0;
  while (prefixLen < maxPrefix && oldDisplay[prefixLen] === nextDisplay[prefixLen]) {
    prefixLen += 1;
  }

  const maxSuffix = Math.min(
    oldDisplay.length - prefixLen,
    nextDisplay.length - prefixLen,
    nextDisplay.length - caret,
  );
  let suffixLen = 0;
  while (
    suffixLen < maxSuffix &&
    oldDisplay[oldDisplay.length - 1 - suffixLen] ===
      nextDisplay[nextDisplay.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const editOldStart = prefixLen;
  const editOldEnd = oldDisplay.length - suffixLen;

  let serialized = "";
  let nextCursor = 0;
  let cursorAssigned = false;
  let nextIndex = 0;

  const advancePlainSegment = (targetEnd: number) => {
    if (targetEnd <= nextIndex) return;
    const slice = nextDisplay.slice(nextIndex, targetEnd);
    if (!cursorAssigned && caret <= targetEnd) {
      nextCursor = serialized.length + (caret - nextIndex);
      cursorAssigned = true;
    }
    serialized += slice;
    nextIndex = targetEnd;
  };

  for (const span of prev.spans) {
    const inUntouchedPrefix = span.displayEnd <= editOldStart;
    const inUntouchedSuffix = span.displayStart >= editOldEnd;
    if (!inUntouchedPrefix && !inUntouchedSuffix) {
      // Editing or deleting inside a mention unwraps it back to plain text instead of mangling raw syntax.
      continue;
    }

    const mappedStart = inUntouchedPrefix ? span.displayStart : span.displayStart + lengthDelta;
    const mappedEnd = inUntouchedPrefix ? span.displayEnd : span.displayEnd + lengthDelta;
    if (mappedStart < nextIndex || mappedEnd > nextDisplay.length) {
      continue;
    }

    advancePlainSegment(mappedStart);
    const rawStart = serialized.length;
    serialized += span.source;
    if (!cursorAssigned && caret <= mappedEnd) {
      nextCursor = caret <= mappedStart ? rawStart : serialized.length;
      cursorAssigned = true;
    }
    nextIndex = mappedEnd;
  }

  advancePlainSegment(nextDisplay.length);
  if (!cursorAssigned) {
    nextCursor = serialized.length;
  }

  return { text: serialized, cursor: nextCursor };
}

export function resolveAtomicMentionRemoval(input: {
  readonly serialized: string;
  readonly key: "Backspace" | "Delete";
  readonly selectionStart: number;
  readonly selectionEnd: number;
}): { readonly text: string; readonly rawCursor: number; readonly displayCursor: number } | null {
  if (input.selectionStart !== input.selectionEnd) return null;
  const caret = input.selectionStart;
  const { spans } = buildDisplayMentions(input.serialized);
  const target = spans.find((span) =>
    input.key === "Backspace"
      ? caret > span.displayStart && caret <= span.displayEnd
      : caret >= span.displayStart && caret < span.displayEnd,
  );
  if (!target) return null;

  return {
    text: input.serialized.slice(0, target.rawStart) + input.serialized.slice(target.rawEnd),
    rawCursor: target.rawStart,
    displayCursor: target.displayStart,
  };
}

export function insertBotMentionAtSelection(input: {
  readonly serialized: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly mention: BotMention;
}): { readonly text: string; readonly rawCursor: number; readonly displayCursor: number } {
  const display = buildDisplayMentions(input.serialized);
  const rawStart = displayOffsetToRawOffset(input.serialized, input.selectionStart, display);
  const rawEnd = Math.max(
    rawStart,
    displayOffsetToRawOffset(input.serialized, input.selectionEnd, display),
  );
  const token = `${serializeBotMention(input.mention)} `;
  const nextSerialized =
    input.serialized.slice(0, rawStart) + token + input.serialized.slice(rawEnd);
  const nextRawCursor = rawStart + token.length;
  return {
    text: nextSerialized,
    rawCursor: nextRawCursor,
    displayCursor: rawOffsetToDisplayOffset(nextSerialized, nextRawCursor),
  };
}

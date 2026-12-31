import type { ResponseStreamingMode } from "@exodus/contracts/host";
import type { RuntimeRunEvent } from "../runtime/providerRuntimeEvents.ts";

// List fences can open at any indentation; closers may be at most three spaces deeper.
// A backtick fence's info string cannot contain a backtick, so "```npm test``` runs" is inline code.
const MARKDOWN_FENCE_PATTERN = /^( *)(`{3,}(?![^`\r\n]*`)|~{3,})/;
// CommonMark blank lines contain only spaces and tabs.
const BLANK_LINE_PATTERN = /^[ \t]*$/;
// Require trailing space so partial list markers cannot match during streaming.
const LIST_ITEM_START_PATTERN = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;
const SECTION_TITLE_PATTERN = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|\*\*(?:[^*]|\*(?!\*))+\*\*:?$)/;
// Unindented ATX headings end preceding paragraphs and lists without blank lines; bold lines do not.
const TOP_LEVEL_HEADING_PATTERN = /^#{1,6}(?:[ \t]|$)/;

// Matches LIST_ITEM_START_PATTERN on the trimmed partial line without copying it.
const PARTIAL_LIST_ITEM_START_PATTERN = /[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t][ \t\r]*[^ \t\r]/y;

interface AssistantTextScan {
  readonly text: string;
  // Start of the partial line; every line before it has been scanned.
  readonly lineStart: number;
  readonly openFence: { readonly marker: string; readonly indent: number } | null;
  readonly boundary: number;
  readonly titleAwaitingContent: boolean;
}

const EMPTY_SCAN: AssistantTextScan = {
  text: "",
  lineStart: 0,
  openFence: null,
  boundary: -1,
  titleAwaitingContent: false,
};

function trimLineEnd(text: string, start: number, end: number): string {
  while (end > start) {
    const char = text.charCodeAt(end - 1);
    if (char !== 32 && char !== 9 && char !== 13) break;
    end--;
  }
  return text.slice(start, end);
}

/** Scans the terminated lines of `text`, resuming after `previous` when `text` extends it. */
function advanceScan(previous: AssistantTextScan, text: string): AssistantTextScan {
  const resumed = text.startsWith(previous.text);
  let { openFence, boundary, lineStart, titleAwaitingContent } = resumed ? previous : EMPTY_SCAN;
  let searchFrom = resumed ? previous.text.length : 0;
  for (;;) {
    const newline = text.indexOf("\n", searchFrom);
    if (newline === -1) break;
    const line = trimLineEnd(text, lineStart, newline);
    if (
      openFence === null &&
      lineStart > 0 &&
      !titleAwaitingContent &&
      LIST_ITEM_START_PATTERN.test(line)
    ) {
      boundary = lineStart;
    }
    const fenceMatch = MARKDOWN_FENCE_PATTERN.exec(line);
    if (fenceMatch) {
      const indent = fenceMatch[1]!.length;
      const marker = fenceMatch[2]!;
      if (openFence === null) {
        openFence = { marker, indent };
        titleAwaitingContent = false;
      } else if (
        marker[0] === openFence.marker[0] &&
        marker.length >= openFence.marker.length &&
        indent <= openFence.indent + 3 &&
        line.length === indent + marker.length
      ) {
        // CommonMark: a closing fence carries no info string.
        openFence = null;
        boundary = newline + 1;
      }
    } else if (openFence === null && BLANK_LINE_PATTERN.test(line) && lineStart > 0) {
      if (!titleAwaitingContent) {
        boundary = newline + 1;
      }
    } else if (openFence === null) {
      if (lineStart > 0 && !titleAwaitingContent && TOP_LEVEL_HEADING_PATTERN.test(line)) {
        boundary = lineStart;
      }
      titleAwaitingContent = SECTION_TITLE_PATTERN.test(line);
    }
    lineStart = newline + 1;
    searchFrom = lineStart;
  }
  return { text, lineStart, openFence, boundary, titleAwaitingContent };
}

// The partial line may still change, so its list item start is checked here, not kept in the scan.
function readyBoundary(scan: AssistantTextScan): number {
  if (scan.openFence === null && scan.lineStart > 0 && !scan.titleAwaitingContent) {
    PARTIAL_LIST_ITEM_START_PATTERN.lastIndex = scan.lineStart;
    if (PARTIAL_LIST_ITEM_START_PATTERN.test(scan.text)) return scan.lineStart;
  }
  return scan.boundary;
}

/** Emit terminated lines only, except partial list-start lookahead for tight lists. Hold section titles until content follows. */
export function splitBufferedAssistantText(text: string): { ready: string; rest: string } {
  const boundary = readyBoundary(advanceScan(EMPTY_SCAN, text));
  if (boundary === -1) {
    return { ready: "", rest: text };
  }
  return { ready: text.slice(0, boundary), rest: text.slice(boundary) };
}

// Long enough to ride out normal gaps between chunks; short enough that text written before a
// long tool call or background wait does not look lost.
const ASSISTANT_IDLE_FLUSH_MS = 800;
const CONTINUOUS_WINDOW_MS = 48;

export type IncompleteContentStatus = "failed" | "interrupted" | "cancelled";

interface StreamTrack {
  readonly open?: PublishedContent;
  readonly text: string;
  readonly at: number;
  // Latest snapshot whose text has not all been delivered yet.
  readonly held: PublishedContent | null;
  readonly dueAt: number;
  readonly scan: AssistantTextScan;
}

type RuntimeContent = Extract<RuntimeRunEvent, { type: "content.updated" }>;
// The provider's delta can contain text beyond the current Markdown boundary.
// Only the Run chooses the cumulative text that may enter the transaction.
type PublishedContent = Omit<RuntimeContent, "text" | "delta"> & {
  readonly publishedText: string;
  readonly endedBy?: IncompleteContentStatus;
};
export type DeliveredRuntimeEvent = Exclude<RuntimeRunEvent, RuntimeContent> | PublishedContent;
const contentKey = (event: Pick<RuntimeContent, "providerTurnId" | "contentIndex">) =>
  `${event.providerTurnId}:${event.contentIndex}`;

function advanceContinuousTrack(
  previous: StreamTrack | undefined,
  open: PublishedContent,
  now: number,
): StreamTrack {
  const delivered = previous?.text ?? "";
  const at = previous?.at ?? Number.NEGATIVE_INFINITY;
  const changed = open.publishedText !== delivered;
  const publish = changed && now - at >= CONTINUOUS_WINDOW_MS;
  return {
    open,
    text: publish ? open.publishedText : delivered,
    at: publish ? now : at,
    held: changed && !publish ? open : null,
    dueAt: at + CONTINUOUS_WINDOW_MS,
    scan: EMPTY_SCAN,
  };
}

// Continuous delivers immediately then coalesces; paragraph waits for Markdown boundaries
// at least 400ms apart, exposing its full tail only after idleFlushMs of silence.
export function makeAssistantStreamingFilter(
  mode: ResponseStreamingMode,
  idleFlushMs = ASSISTANT_IDLE_FLUSH_MS,
) {
  const tracks = new Map<string, StreamTrack>();
  // Earliest deadline of any held snapshot, or earlier: a newer snapshot only pushes its own
  // deadline later, so the cache stays O(1) per event and is recomputed when it comes due.
  let nextDueAt: number | null = null;
  const track = (key: string, value: StreamTrack) => {
    tracks.set(key, value);
    if (value.held !== null && (nextDueAt === null || value.dueAt < nextDueAt))
      nextDueAt = value.dueAt;
  };
  // A continuous window has a fixed deadline from the last delivery, never from the newest
  // incoming chunk. Drain using the real clock even when a lifecycle boundary forces it early.
  const takeHeld = (now: number, force = false) => {
    const due: Array<PublishedContent> = [];
    nextDueAt = null;
    for (const [key, current] of tracks) {
      const event = current.held;
      if (event === null) continue;
      if (!force && current.dueAt > now) {
        if (nextDueAt === null || current.dueAt < nextDueAt) nextDueAt = current.dueAt;
        continue;
      }
      due.push(event);
      tracks.set(key, { ...current, text: event.publishedText, at: now, held: null });
    }
    return due;
  };
  let lastContentKey: string | undefined;
  return {
    // The consumer calls this only for admitted events. The next snapshot of the same item
    // supersedes its tail (including completion); any other item must see that tail first.
    takeBefore(event: RuntimeRunEvent | undefined, now: number): ReadonlyArray<PublishedContent> {
      if (
        mode !== "continuous" ||
        nextDueAt === null ||
        (event?.type === "content.updated" && contentKey(event) === lastContentKey)
      )
        return [];
      return takeHeld(now, true);
    },
    // A dropped stream often has no native content-completed receipt. Close the actual
    // partial snapshot as interrupted/failed, not as a fictional completed answer.
    endOpen(
      endedBy: IncompleteContentStatus,
      timestamp: RuntimeContent["timestamp"],
    ): ReadonlyArray<PublishedContent> {
      if (mode !== "continuous") return [];
      const closed: PublishedContent[] = [];
      for (const { open, at } of tracks.values()) {
        if (open && (open.publishedText || Number.isFinite(at)))
          closed.push({ ...open, endedBy, timestamp });
      }
      tracks.clear();
      nextDueAt = null;
      return closed;
    },
    filter(event: RuntimeRunEvent, now: number): DeliveredRuntimeEvent | null {
      if (event.type === "turn.settled") {
        // Its background tools can keep the consumer alive after the root text is closed.
        tracks.clear();
        nextDueAt = null;
      }
      if (event.type !== "content.updated") return event;
      const key = contentKey(event);
      lastContentKey = key;
      if (event.phase === "completed") {
        tracks.delete(key);
        const { text, ...owner } = event;
        return { ...owner, publishedText: text };
      }
      if (mode === "turn") return null;
      const { text, delta: _delta, ...owner } = event;
      const previous = tracks.get(key);
      const delivered = previous?.text ?? "";
      if (mode === "continuous") {
        const open = { ...owner, publishedText: text };
        const next = advanceContinuousTrack(previous, open, now);
        track(key, next);
        return next.text !== delivered ? open : null;
      }
      const hold = (scan = previous?.scan ?? EMPTY_SCAN) => {
        track(key, {
          text: delivered,
          at: previous?.at ?? Number.NEGATIVE_INFINITY,
          held: text !== delivered ? { ...owner, publishedText: text } : null,
          dueAt: now + idleFlushMs,
          scan,
        });
        return null;
      };
      if (previous && now - previous.at < 400) return hold();
      const scan = advanceScan(previous?.scan ?? EMPTY_SCAN, text);
      const boundary = readyBoundary(scan);
      const ready = boundary === -1 ? "" : text.slice(0, boundary);
      // An idle delivery may already show more than the next boundary; never shrink it. A
      // provider rewrite or truncation is not a prefix and replaces it.
      if (delivered.startsWith(ready)) return hold(scan);
      track(key, {
        text: ready,
        at: now,
        held: ready !== text ? { ...owner, publishedText: text } : null,
        dueAt: now + idleFlushMs,
        scan,
      });
      return { ...owner, publishedText: ready };
    },
    nextIdleFlushAt: (): number | null => nextDueAt,
    /** Returns the held snapshots due by `now` and counts them as delivered. */
    takeIdleFlushes: (now: number): ReadonlyArray<PublishedContent> => takeHeld(now),
  };
}

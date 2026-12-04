import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "../cn";
import { CaretDown, CaretUp, X } from "../icons";
import { Button } from "../primitives/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../primitives/input-group";

export const FIND_HIGHLIGHT_NAME = "exodus-find";
export const FIND_ACTIVE_HIGHLIGHT_NAME = "exodus-find-active";

function clampFindIndex(index: number, total: number): number {
  if (total <= 0 || !Number.isFinite(index) || index < 0) return 0;
  return Math.min(Math.trunc(index), total - 1);
}

export function stepFindIndex(index: number, total: number, delta: number): number {
  if (total <= 0) return 0;
  const clamped = clampFindIndex(index, total);
  return (((clamped + delta) % total) + total) % total;
}

export function formatFindCount(index: number, total: number): string {
  return total <= 0 ? "0/0" : `${clampFindIndex(index, total) + 1}/${total}`;
}

export interface FindAnnouncement {
  readonly navigationId: number;
  readonly text: string;
  readonly settled: boolean;
  readonly provisional: boolean;
}

export function nextFindAnnouncement(
  previous: FindAnnouncement | null,
  next: FindAnnouncement,
): FindAnnouncement {
  if (!next.settled) return previous ?? { ...next, text: "" };
  if (previous?.navigationId !== next.navigationId) return next;
  if (previous.settled && !previous.provisional) return previous;
  return previous.text === next.text ? previous : next;
}

export function collectDomFindRanges(container: HTMLElement, query: string): Range[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [];
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const ranges: Range[] = [];
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && !parent.closest("[hidden], script, style")) {
      const value = node.nodeValue ?? "";
      const haystack = value.toLowerCase();
      let offset = haystack.indexOf(needle);
      while (offset !== -1) {
        const range = doc.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + needle.length);
        ranges.push(range);
        offset = haystack.indexOf(needle, offset + needle.length);
      }
    }
    node = walker.nextNode();
  }
  return ranges;
}

export function syncDomFindHighlights(ranges: readonly Range[], activeIndex: number): void {
  if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight === "undefined") return;
  if (ranges.length === 0) {
    CSS.highlights.delete(FIND_HIGHLIGHT_NAME);
    CSS.highlights.delete(FIND_ACTIVE_HIGHLIGHT_NAME);
    return;
  }
  const active = ranges[clampFindIndex(activeIndex, ranges.length)] ?? null;
  const inactive = new Highlight();
  for (const range of ranges) {
    if (range !== active) inactive.add(range);
  }
  CSS.highlights.set(FIND_HIGHLIGHT_NAME, inactive);
  if (active) {
    CSS.highlights.set(FIND_ACTIVE_HIGHLIGHT_NAME, new Highlight(active));
  } else {
    CSS.highlights.delete(FIND_ACTIVE_HIGHLIGHT_NAME);
  }
}

export interface FindBarProps {
  readonly open: boolean;
  readonly query: string;
  readonly matchCount: number;
  readonly activeIndex: number;
  readonly counting?: boolean;
  readonly status?: "loading" | "error" | null;
  readonly navigationId?: number;
  readonly settled?: boolean;
  readonly focusRequestId?: number;
  readonly ariaLabel?: string;
  readonly placeholder?: string;
  readonly className?: string;
  readonly onRetry?: () => void;
  readonly onQueryChange: (query: string) => void;
  readonly onNext: () => void;
  readonly onPrevious: () => void;
  readonly onClose: () => void;
}

export function FindBar(props: FindBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const gt = useGT();
  const focusRequestId = props.focusRequestId ?? 0;
  const navigationId = props.navigationId ?? 0;
  const settled = props.settled ?? true;
  const status = props.status ?? null;
  const searchLabel = props.ariaLabel ?? gt("Find in thread");
  const placeholderText = props.placeholder ?? gt("Find in thread");

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- focuses and selects the search input when opened or re-invoked
  useEffect(() => {
    if (!props.open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- bumped request id refocuses an already-open bar
    focusRequestId,
    props.open,
  ]);

  const hasQuery = props.query.trim().length > 0;
  const noResults = hasQuery && !status && props.matchCount === 0;
  let label = "";
  if (hasQuery) {
    label = props.counting ? "1/…" : formatFindCount(props.activeIndex, props.matchCount);
  }
  if (status === "loading") label = gt("Searching…");
  if (status === "error") label = gt("Search failed");

  const [storedAnnouncement, setAnnouncement] = useState<FindAnnouncement | null>(null);
  const announcement = nextFindAnnouncement(storedAnnouncement, {
    navigationId,
    text: label,
    settled: settled || status === "loading",
    provisional: status !== null,
  });
  if (announcement !== storedAnnouncement) setAnnouncement(announcement);

  if (!props.open) return null;

  const navigationDisabled =
    props.matchCount === 0 || status === "loading" || props.counting === true;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) props.onPrevious();
      else props.onNext();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    }
  };

  return (
    <div
      data-slot="find-bar"
      className={cn(
        "z-40 w-70 max-w-full transition-[opacity,transform] duration-(--ex-duration-micro) ease-(--ex-ease-crisp) starting:-translate-y-1 starting:opacity-0 motion-reduce:transition-none",
        props.className,
      )}
    >
      <InputGroup
        variant="popover"
        size="lg"
        onContextMenu={(event) => event.stopPropagation()}
        role="search"
        aria-label={searchLabel}
        aria-busy={status === "loading" || props.counting === true}
        className="w-full"
      >
        <InputGroupInput
          ref={inputRef}
          type="search"
          size="sm"
          value={props.query}
          aria-label={searchLabel}
          placeholder={placeholderText}
          maxLength={200}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => props.onQueryChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <InputGroupAddon align="inline-end" inset="pill">
          <span aria-live="polite" className="sr-only">
            {announcement.text}
          </span>
          <span
            aria-hidden
            className={cn(
              "min-w-10 text-center text-xs tabular-nums",
              noResults ? "text-(color:--ex-error)" : "text-(color:--ex-text-muted)",
            )}
          >
            {label}
          </span>
          {status === "error" && props.onRetry ? (
            <Button size="xs" variant="ghost" onClick={props.onRetry}>
              <T>Retry</T>
            </Button>
          ) : null}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Previous match")}
            disabled={navigationDisabled}
            onClick={props.onPrevious}
          >
            <CaretUp aria-hidden />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Next match")}
            disabled={navigationDisabled}
            onClick={props.onNext}
          >
            <CaretDown aria-hidden />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Close find")}
            onClick={props.onClose}
          >
            <X aria-hidden />
          </Button>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

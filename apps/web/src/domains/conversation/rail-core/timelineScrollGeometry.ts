const TIMELINE_MINIMAP_ITEM_SPACING = 8;
export const TIMELINE_MINIMAP_MIN_ITEMS = 2;
export const TIMELINE_MINIMAP_TARGET_OFFSET = 24;
// Match the sticky header + top fade (pt-11 + pb-3) and floating composer reserve at the bottom.
const TIMELINE_MINIMAP_MAX_HEIGHT_CSS = "max(4rem, calc(100% - 14.75rem))";
const TIMELINE_MINIMAP_PERSISTENT_GUTTER = 48;

export interface WorkGroupScrollAnchor {
  readonly entryId: string;
  readonly offset: number;
}

export function resolveWorkGroupScrollIndex(
  entries: ReadonlyArray<{ readonly id: string }>,
  anchor: WorkGroupScrollAnchor | undefined,
): { readonly index: number; readonly viewOffset: number } | undefined {
  if (!anchor) return undefined;
  const index = entries.findIndex((entry) => entry.id === anchor.entryId);
  return index >= 0 ? { index, viewOffset: -anchor.offset } : undefined;
}

export function shouldFollowWorkGroupAppend(
  previousEntries: ReadonlyArray<{ readonly id: string }>,
  nextEntries: ReadonlyArray<{ readonly id: string }>,
  distanceFromBottom = Infinity,
): boolean {
  if (previousEntries.length === 0 || nextEntries.length <= previousEntries.length) {
    return false;
  }
  if (distanceFromBottom > 48) {
    return false;
  }
  return previousEntries.every((entry, index) => nextEntries[index]?.id === entry.id);
}

export interface TimelineEndState {
  readonly isAtEnd?: boolean;
  readonly isNearEnd?: boolean;
  readonly contentLength?: number;
  readonly scroll?: number;
  readonly scrollLength?: number;
}

// Streaming can briefly unset isAtEnd; re-arm near the content bottom.
const TIMELINE_FOLLOW_REARM_THRESHOLD_PX = 40;

export function resolveTimelineIsAtEnd(state: TimelineEndState | undefined): boolean | undefined {
  if (!state) {
    return undefined;
  }
  const { contentLength, scroll, scrollLength } = state;
  if (contentLength === undefined || scroll === undefined || scrollLength === undefined) {
    return state.isAtEnd;
  }
  // LegendList double-subtracts the composer inset, so its isAtEnd is only a fallback.
  return contentLength - scroll - scrollLength <= TIMELINE_FOLLOW_REARM_THRESHOLD_PX;
}

export function resolveTimelineMinimapHeightStyle(itemCount: number): string {
  const naturalHeight = Math.max(1, (itemCount - 1) * TIMELINE_MINIMAP_ITEM_SPACING);
  return `min(${naturalHeight}px, ${TIMELINE_MINIMAP_MAX_HEIGHT_CSS})`;
}

export function resolveTimelineMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) {
    return 0;
  }
  return (index / (itemCount - 1)) * 100;
}

export function resolveTimelineMinimapIndexFromPointer(input: {
  itemCount: number;
  railTop: number;
  railHeight: number;
  pointerY: number;
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) {
    return null;
  }
  if (input.itemCount === 1) {
    return 0;
  }
  const ratio = (input.pointerY - input.railTop) / input.railHeight;
  const clamped = Math.max(0, Math.min(1, ratio));
  return Math.round(clamped * (input.itemCount - 1));
}

export function resolveTimelineMinimapVisibleRange(state: {
  startBuffered: number;
  endBuffered: number;
  scroll: number;
  scrollLength: number;
  positions: { get(index: number): number | undefined };
  sizes: { get(index: number): number | undefined };
}): { start: number; end: number } | null {
  if (state.endBuffered < state.startBuffered || state.scrollLength <= 0) {
    return null;
  }
  const visibleStart = state.scroll;
  const visibleEnd = state.scroll + state.scrollLength;
  let firstVisible: number | null = null;
  let lastVisible: number | null = null;
  for (let index = state.startBuffered; index <= state.endBuffered; index += 1) {
    const position = state.positions.get(index);
    const size = state.sizes.get(index);
    if (position === undefined || size === undefined) {
      continue;
    }
    const itemEnd = position + size;
    if (itemEnd <= visibleStart || position >= visibleEnd) {
      continue;
    }
    firstVisible ??= index;
    lastVisible = index;
  }
  return firstVisible === null || lastVisible === null
    ? null
    : { start: firstVisible, end: lastVisible };
}

export function isTimelineMinimapTurnVisible(
  turnTop: number,
  nextTurnTop: number | undefined,
  visibleStart: number | null,
  visibleEnd: number | null,
): boolean {
  if (visibleStart === null || visibleEnd === null) {
    return false;
  }
  return turnTop <= visibleEnd && (nextTurnTop === undefined || nextTurnTop > visibleStart);
}

export function resolveTimelineMinimapCurrentRowIndex(input: {
  readonly visibleStart: number | null | undefined;
  readonly visibleEnd: number | null | undefined;
  readonly rowIndices: ReadonlyArray<number>;
}): number | null {
  if (input.visibleStart == null || input.visibleEnd == null) {
    return null;
  }
  let precedingIndex: number | null = null;
  for (const [index, rowIndex] of input.rowIndices.entries()) {
    if (rowIndex >= input.visibleStart) {
      return rowIndex <= input.visibleEnd ? index : precedingIndex;
    }
    precedingIndex = index;
  }
  return precedingIndex;
}

export function resolveTimelineMinimapCurrentIndex(input: {
  items: ReadonlyArray<{ readonly rowIndex: number }>;
  visibleRange: { start: number; end: number } | null;
  atEnd: boolean;
  viewportTop: number;
  positions: { get(index: number): number | undefined };
  sizes: { get(index: number): number | undefined };
}): number | null {
  if (input.items.length === 0) {
    return null;
  }
  if (input.atEnd) {
    return input.items.length - 1;
  }
  if (!input.visibleRange) {
    return null;
  }
  let currentIndex: number | null = null;
  for (let index = 0; index < input.items.length; index += 1) {
    const item = input.items[index]!;
    const itemPosition = input.positions.get(item.rowIndex);
    if (itemPosition !== undefined && itemPosition <= input.viewportTop) {
      currentIndex = index;
      continue;
    }
    if (item.rowIndex <= input.visibleRange.start) {
      currentIndex = index;
    } else {
      break;
    }
  }
  return currentIndex;
}

function resolveTimelineSideGutter(viewportWidth: number, contentWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0 || !Number.isFinite(contentWidth)) {
    return 0;
  }
  return Math.max(0, (viewportWidth - Math.min(viewportWidth, contentWidth)) / 2);
}

export function resolveTimelineMinimapHasPersistentGutter(
  viewportWidth: number,
  contentWidth: number,
): boolean {
  return (
    resolveTimelineSideGutter(viewportWidth, contentWidth) >= TIMELINE_MINIMAP_PERSISTENT_GUTTER
  );
}

const TIMELINE_MINIMAP_HIT_STRIP_LEFT = 12;
const TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH = 40;

export function resolveTimelineMinimapHitStripWidth(
  viewportWidth: number,
  contentWidth: number,
): number {
  const sideGutter = resolveTimelineSideGutter(viewportWidth, contentWidth);
  return Math.max(
    0,
    Math.min(
      TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH,
      Math.floor(sideGutter) - TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    ),
  );
}

const TIMELINE_MINIMAP_NAVIGATION_REACH = 14;

export function resolveTimelineMinimapNavigationInteractive(collapsedWidth: number): boolean {
  return collapsedWidth >= TIMELINE_MINIMAP_NAVIGATION_REACH;
}

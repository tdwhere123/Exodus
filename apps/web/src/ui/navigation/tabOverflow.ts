export interface HorizontalOverflowState {
  readonly hasOverflow: boolean;
  readonly canScrollStart: boolean;
  readonly canScrollEnd: boolean;
}

export const NO_HORIZONTAL_OVERFLOW: HorizontalOverflowState = {
  hasOverflow: false,
  canScrollStart: false,
  canScrollEnd: false,
};

/** Reads scroll geometry; `scrollLeft` is negative in RTL scrollers, so only its magnitude counts. */
export function computeHorizontalOverflowState({
  scrollLeft,
  clientWidth,
  scrollWidth,
  epsilon = 1,
}: {
  readonly scrollLeft: number;
  readonly clientWidth: number;
  readonly scrollWidth: number;
  readonly epsilon?: number;
}): HorizontalOverflowState {
  const maxScroll = scrollWidth - clientWidth;
  if (maxScroll <= epsilon) return NO_HORIZONTAL_OVERFLOW;
  const offset = Math.abs(scrollLeft);
  return {
    hasOverflow: true,
    canScrollStart: offset > epsilon,
    canScrollEnd: offset < maxScroll - epsilon,
  };
}

export function isSameOverflowState(a: HorizontalOverflowState, b: HorizontalOverflowState) {
  return (
    a.hasOverflow === b.hasOverflow &&
    a.canScrollStart === b.canScrollStart &&
    a.canScrollEnd === b.canScrollEnd
  );
}

/** Splits tabs, in their original order, into those on screen and those for an overflow menu. */
export function partitionOverflowTabs<Tab extends { readonly id: string }>(
  tabs: ReadonlyArray<Tab>,
  visibleIds: ReadonlySet<string> | ReadonlyArray<string>,
): { readonly visible: Tab[]; readonly overflow: Tab[] } {
  const visibleSet: ReadonlySet<string> =
    visibleIds instanceof Set ? visibleIds : new Set(visibleIds as ReadonlyArray<string>);
  const visible: Tab[] = [];
  const overflow: Tab[] = [];
  for (const tab of tabs) (visibleSet.has(tab.id) ? visible : overflow).push(tab);
  return { visible, overflow };
}

/** Roving-focus target for horizontal tab lists; `null` when the key is not a navigation key. */
export function resolveRovingIndex(key: string, count: number, current: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowRight":
      return current < 0 ? 0 : (current + 1) % count;
    case "ArrowLeft":
      return current < 0 ? count - 1 : (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

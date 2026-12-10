const MAX_UNMOUNTED_SNAPSHOTS = 64;

const KNOWN_SCROLL_CONTAINER_SELECTOR =
  '[data-slot="conversation-timeline-list"], [data-slot="scroll-area-viewport"], [data-ex-scrollable], [style*="overflow"]';

export interface SavedScrollDescriptor {
  readonly target: string;
  readonly top: number;
  readonly left: number;
}

export interface SavedScrollPosition {
  readonly element: HTMLElement;
  readonly top: number;
  readonly left: number;
}

export function isElementMeasurable(element: HTMLElement | null): boolean {
  if (!element?.isConnected) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function encodeScrollTarget(portalEl: HTMLDivElement, element: HTMLElement): string {
  if (element === portalEl) return "self";
  if (element.dataset.slot) return `slot:${element.dataset.slot}`;
  if (element.dataset.testid) return `testid:${element.dataset.testid}`;
  const indices: number[] = [];
  for (
    let cursor: HTMLElement | null = element;
    cursor && cursor !== portalEl;
    cursor = cursor.parentElement
  ) {
    const idx = cursor.parentElement
      ? Array.prototype.indexOf.call(cursor.parentElement.children, cursor)
      : -1;
    if (idx < 0) return "self";
    indices.unshift(idx);
  }
  return `path:${indices.join(".")}`;
}

export function resolveScrollTarget(
  portalEl: HTMLDivElement,
  descriptor: string,
): HTMLElement | null {
  if (descriptor === "self") return portalEl;
  if (descriptor.startsWith("slot:")) {
    return portalEl.querySelector<HTMLElement>(`[data-slot="${CSS.escape(descriptor.slice(5))}"]`);
  }
  if (descriptor.startsWith("testid:")) {
    return portalEl.querySelector<HTMLElement>(
      `[data-testid="${CSS.escape(descriptor.slice(7))}"]`,
    );
  }
  if (!descriptor.startsWith("path:")) return null;
  let cursor: Element | null = portalEl;
  for (const part of descriptor.slice(5).split(".")) {
    const idx = Number.parseInt(part, 10);
    if (!cursor || !Number.isInteger(idx) || idx < 0) return null;
    cursor = cursor.children.item(idx);
  }
  return cursor instanceof HTMLElement ? cursor : null;
}

export function tryRestoreScrollElement(
  portalEl: HTMLDivElement,
  liveScrolls: Map<HTMLElement, { top: number; left: number }>,
  element: HTMLElement,
  top: number,
  left: number,
): boolean {
  element.scrollTop = top;
  element.scrollLeft = left;
  if (top > 0 && Math.max(0, element.scrollHeight - element.clientHeight) < top) return false;
  if (portalEl.contains(element)) liveScrolls.set(element, { top, left });
  return true;
}

/** Reads passive live-scroll tracking plus targeted scroll containers without TreeWalker DOM scans. */
export function captureScrollPositionsFast(
  portalElement: HTMLDivElement,
  liveScrolls: ReadonlyMap<HTMLElement, { top: number; left: number }>,
): SavedScrollPosition[] {
  const seen = new Set<HTMLElement>();
  const positions: SavedScrollPosition[] = [];
  const consider = (el: HTMLElement) => {
    if (seen.has(el) || !el.isConnected) return;
    seen.add(el);
    if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
      positions.push({ element: el, top: el.scrollTop, left: el.scrollLeft });
    }
  };
  consider(portalElement);
  for (const el of liveScrolls.keys()) if (portalElement.contains(el)) consider(el);
  for (const el of portalElement.querySelectorAll<HTMLElement>(KNOWN_SCROLL_CONTAINER_SELECTOR)) {
    consider(el);
  }
  return positions;
}

export function rememberScrollSnapshot(
  snapshots: Map<string, SavedScrollDescriptor[]>,
  identityKey: string,
  entries: SavedScrollDescriptor[],
): void {
  snapshots.delete(identityKey);
  if (entries.length === 0) return;
  snapshots.set(identityKey, entries);
  while (snapshots.size > MAX_UNMOUNTED_SNAPSHOTS) {
    const oldestKey = snapshots.keys().next().value;
    if (oldestKey === undefined) break;
    snapshots.delete(oldestKey);
  }
}

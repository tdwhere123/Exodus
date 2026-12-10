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

function uniqueTarget(portal: HTMLElement, attribute: string, value: string): HTMLElement | null {
  const hits = portal.querySelectorAll<HTMLElement>(`[${attribute}="${CSS.escape(value)}"]`);
  return hits.length === 1 ? hits[0]! : null;
}

export function encodeScrollTarget(portalEl: HTMLDivElement, element: HTMLElement): string {
  if (element === portalEl) return "self";
  for (const [prefix, attribute] of [
    ["slot", "data-slot"],
    ["testid", "data-testid"],
  ] as const) {
    const value = element.getAttribute(attribute);
    if (value && uniqueTarget(portalEl, attribute, value) === element) return `${prefix}:${value}`;
  }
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
    return uniqueTarget(portalEl, "data-slot", descriptor.slice(5));
  }
  if (descriptor.startsWith("testid:")) {
    return uniqueTarget(portalEl, "data-testid", descriptor.slice(7));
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
  // Both axes must fit before writing either. A clamped write fires scroll and can
  // be mistaken for a reader abandoning the pending position. RTL offsets can be negative.
  if (
    !portalEl.contains(element) ||
    Math.abs(top) > Math.max(0, element.scrollHeight - element.clientHeight) + 0.5 ||
    Math.abs(left) > Math.max(0, element.scrollWidth - element.clientWidth) + 0.5
  )
    return false;
  element.scrollTop = top;
  element.scrollLeft = left;
  if (Math.abs(element.scrollTop - top) > 0.5 || Math.abs(element.scrollLeft - left) > 0.5)
    return false;
  liveScrolls.set(element, { top, left });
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

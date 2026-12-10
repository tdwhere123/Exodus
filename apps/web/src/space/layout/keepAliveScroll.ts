const MAX_UNMOUNTED_SNAPSHOTS = 64;

const KNOWN_SCROLL_CONTAINER_SELECTOR =
  '[data-slot="conversation-timeline-list"], [data-slot="scroll-area-viewport"], [data-ex-scrollable], [data-ex-scroll-key], [style*="overflow"]';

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

const SCROLL_IDENTITIES = [
  ["key", "data-ex-scroll-key"],
  ["id", "id"],
  ["testid", "data-testid"],
  ["slot", "data-slot"],
] as const;

export const KEEP_ALIVE_SCROLL_RESET = "exodus:keepalive-scroll-reset";

/** An explicit view reset is distinct from a layout-induced scroll event at (0, 0). */
export function resetKeepAliveScroll(element: HTMLElement): void {
  element.dispatchEvent(new Event(KEEP_ALIVE_SCROLL_RESET, { bubbles: true }));
  element.scrollTop = 0;
  element.scrollLeft = 0;
}

export function encodeScrollTarget(portalEl: HTMLDivElement, element: HTMLElement): string | null {
  if (element === portalEl) return "self";
  for (const [prefix, attribute] of SCROLL_IDENTITIES) {
    const value = element.getAttribute(attribute);
    if (value && uniqueTarget(portalEl, attribute, value) === element) return `${prefix}:${value}`;
  }
  // A DOM index is not an identity. Reordering could put a different scroller there.
  return null;
}

export function resolveScrollTarget(
  portalEl: HTMLDivElement,
  descriptor: string,
): HTMLElement | null {
  if (descriptor === "self") return portalEl;
  const separator = descriptor.indexOf(":");
  if (separator < 0) return null;
  const identity = SCROLL_IDENTITIES.find(([prefix]) => prefix === descriptor.slice(0, separator));
  return identity === undefined
    ? null
    : uniqueTarget(portalEl, identity[1], descriptor.slice(separator + 1));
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

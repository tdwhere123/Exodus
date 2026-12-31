import { observeResize } from "~/ui/dom/observeResize";
import { retainedScrollViewport, type RetainedScrollAnchor } from "~/ui/dom/retainedScrollViewport";

const MAX_UNMOUNTED_SNAPSHOTS = 64;

const KNOWN_SCROLL_CONTAINER_SELECTOR =
  '[data-slot="conversation-timeline-list"], [data-slot="scroll-area-viewport"], [data-ex-scrollable], [data-ex-scroll-key], [style*="overflow"]';

export interface SavedScrollDescriptor {
  readonly target: string;
  readonly top: number;
  readonly left: number;
  readonly anchor?: RetainedScrollAnchor;
  readonly handoff?: true;
}

interface SavedScrollPosition {
  readonly element: HTMLElement;
  readonly top: number;
  readonly left: number;
  readonly anchor?: RetainedScrollAnchor;
  readonly handoff?: true;
}

function isElementMeasurable(element: HTMLElement | null): boolean {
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

const KEEP_ALIVE_SCROLL_RESET = "exodus:keepalive-scroll-reset";

/** An explicit view reset is distinct from a layout-induced scroll event at (0, 0). */
export function resetKeepAliveScroll(element: HTMLElement): void {
  retainedScrollViewport(element)?.cancelPending();
  element.dispatchEvent(new Event(KEEP_ALIVE_SCROLL_RESET, { bubbles: true }));
  element.scrollTop = 0;
  element.scrollLeft = 0;
}

function encodeScrollTarget(portalEl: HTMLDivElement, element: HTMLElement): string | null {
  if (element === portalEl) return "self";
  for (const [prefix, attribute] of SCROLL_IDENTITIES) {
    const value = element.getAttribute(attribute);
    if (value && uniqueTarget(portalEl, attribute, value) === element) return `${prefix}:${value}`;
  }
  // A DOM index is not an identity. Reordering could put a different scroller there.
  return null;
}

function resolveScrollTarget(portalEl: HTMLDivElement, descriptor: string): HTMLElement | null {
  if (descriptor === "self") return portalEl;
  const separator = descriptor.indexOf(":");
  if (separator < 0) return null;
  const identity = SCROLL_IDENTITIES.find(([prefix]) => prefix === descriptor.slice(0, separator));
  return identity === undefined
    ? null
    : uniqueTarget(portalEl, identity[1], descriptor.slice(separator + 1));
}

function tryRestoreScrollElement(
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
function captureScrollPositionsFast(
  portalElement: HTMLDivElement,
  liveScrolls: ReadonlyMap<HTMLElement, { top: number; left: number }>,
): SavedScrollPosition[] {
  const seen = new Set<HTMLElement>();
  const positions: SavedScrollPosition[] = [];
  const consider = (el: HTMLElement) => {
    if (seen.has(el) || !el.isConnected) return;
    seen.add(el);
    const owner = retainedScrollViewport(el);
    // A second warm switch must keep the original reading intent, even when
    // the virtualizer has temporarily moved to a non-zero intermediate top.
    const pendingTop = owner?.pendingTop();
    const top = pendingTop ?? el.scrollTop;
    const left = el.scrollLeft;
    // At the live tail the virtualizer already owns end-following. Do not arm
    // an extra reader-position restore that fights the next native scroll.
    const handoff = Boolean(
      owner && top > 0 && (pendingTop !== undefined || el.scrollHeight - el.clientHeight - top > 2),
    );
    const anchor = handoff ? owner?.captureAnchor?.() : undefined;
    if (top !== 0 || left !== 0)
      positions.push({
        element: el,
        top,
        left,
        ...(anchor ? { anchor } : {}),
        ...(handoff ? { handoff: true as const } : {}),
      });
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

type PendingScrollPosition = Omit<SavedScrollDescriptor, "target"> & {
  readonly element: HTMLElement | null;
  readonly target: string | null;
};

const SCROLL_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageDown",
  "PageUp",
  " ",
]);

/** Tracks one retained portal's scroll independently of its changing outlet. */
export function trackKeepAliveScroll(
  portalEl: HTMLDivElement,
  snapshot: readonly SavedScrollDescriptor[],
  getParkingHost: () => HTMLDivElement | null,
) {
  const liveScrolls = new Map<HTMLElement, { top: number; left: number }>();
  let pendingDescriptors: PendingScrollPosition[] = snapshot.map((descriptor) => ({
    ...descriptor,
    element: null,
  }));
  let stopRestoring: (() => void) | null = null;
  const stopViewportHandoffs: Array<() => void> = [];

  const resolvePending = (pending: PendingScrollPosition): HTMLElement | null =>
    pending.element !== null && portalEl.contains(pending.element)
      ? pending.element
      : pending.target === null
        ? null
        : resolveScrollTarget(portalEl, pending.target);

  const cancelRestore = () => {
    stopRestoring?.();
    stopRestoring = null;
    for (const stop of stopViewportHandoffs.splice(0)) stop();
  };

  const capture = () => {
    const parent = portalEl.parentElement;
    if (!parent || parent === getParkingHost()) return;
    const measurable = isElementMeasurable(parent);
    const collected = measurable
      ? captureScrollPositionsFast(portalEl, liveScrolls)
      : Array.from(liveScrolls, ([element, offsets]) => ({ element, ...offsets }));
    const current = new Map<HTMLElement | string, PendingScrollPosition>();
    for (const position of collected) {
      const { element, top, left } = position;
      if (!portalEl.contains(element)) continue;
      const anchor = "anchor" in position ? position.anchor : undefined;
      const handoff = "handoff" in position && position.handoff;
      current.set(element, {
        element,
        target: encodeScrollTarget(portalEl, element),
        top,
        left,
        ...(anchor ? { anchor } : {}),
        ...(handoff ? { handoff: true as const } : {}),
      });
    }
    // Keep deferred values instead of capturing temporarily clamped offsets.
    for (const pending of pendingDescriptors) {
      const key = resolvePending(pending) ?? pending.target;
      if (key !== null) current.set(key, pending);
    }
    pendingDescriptors = [...current.values()];
    liveScrolls.clear();
  };

  const restore = (outlet: HTMLElement) => {
    cancelRestore();
    if (!pendingDescriptors.length) return;
    const cleanups: Array<() => void> = [];
    const watched = new Set<HTMLElement>();
    const stopAll = () => {
      for (const fn of cleanups) fn();
      cleanups.length = 0;
      watched.clear();
      stopRestoring = null;
    };
    const watch = (el: Element | null | undefined) => {
      if (el instanceof HTMLElement && !watched.has(el)) {
        watched.add(el);
        cleanups.push(observeResize(el, attemptRestore));
      }
    };
    const attemptRestore = () => {
      if (!isElementMeasurable(outlet)) return;
      pendingDescriptors = pendingDescriptors.filter((pending) => {
        const el = resolvePending(pending);
        if (el === null && pending.target === null) return false;
        if (el && tryRestoreScrollElement(portalEl, liveScrolls, el, pending.top, pending.left)) {
          if (
            pending.handoff &&
            pending.top > 0 &&
            (pending.element === el || pending.anchor !== undefined)
          ) {
            const owner = retainedScrollViewport(el);
            if (owner) {
              stopViewportHandoffs.push(
                owner.restoreAfterLayout(
                  pending.top,
                  () =>
                    portalEl.parentElement === outlet &&
                    el.isConnected &&
                    portalEl.contains(el) &&
                    el.closest("[inert]") === null &&
                    retainedScrollViewport(el) === owner,
                  pending.anchor,
                ),
              );
            }
          }
          return false;
        }
        watch(el);
        watch(el?.firstElementChild);
        return true;
      });
      if (!pendingDescriptors.length) stopAll();
    };
    attemptRestore();
    if (!pendingDescriptors.length) return;
    watch(outlet);
    watch(portalEl);
    // A lazy child can mount inside a fixed-size outlet without resizing the outlet.
    const observer = new MutationObserver(attemptRestore);
    observer.observe(portalEl, { childList: true, subtree: true });
    cleanups.push(() => observer.disconnect());
    stopRestoring = stopAll;
  };

  const discardPending = (target: HTMLElement) => {
    if (!pendingDescriptors.length) return;
    pendingDescriptors = pendingDescriptors.filter((pending) => resolvePending(pending) !== target);
    if (!pendingDescriptors.length) stopRestoring?.();
  };
  const onScrollIntent = (event: Event) => {
    if (!(event.target instanceof HTMLElement)) return;
    const origin = event.target;
    if (event.type === KEEP_ALIVE_SCROLL_RESET) {
      liveScrolls.delete(origin);
      discardPending(origin);
      return;
    }
    const parent = portalEl.parentElement;
    if (
      !pendingDescriptors.length ||
      !parent ||
      parent === getParkingHost() ||
      event.defaultPrevented
    )
      return;
    if (event instanceof KeyboardEvent) {
      if (
        !SCROLL_KEYS.has(event.key) ||
        origin.closest('input, textarea, select, [contenteditable="true"]') ||
        (event.key === " " && origin.closest('button, [role="button"]'))
      )
        return;
    }
    if (event instanceof WheelEvent && event.deltaX === 0 && event.deltaY === 0) return;
    if (event instanceof PointerEvent) {
      // Ordinary clicks do not override a deferred restore.
      const rect = origin.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const verticalBar =
        origin.scrollHeight > origin.clientHeight &&
        (x < origin.clientLeft || x >= origin.clientLeft + origin.clientWidth);
      const horizontalBar =
        origin.scrollWidth > origin.clientWidth && y >= origin.clientTop + origin.clientHeight;
      if (verticalBar || horizontalBar) discardPending(origin);
      return;
    }
    for (let el: HTMLElement | null = origin; el !== null; el = el.parentElement) {
      if (pendingDescriptors.some((pending) => resolvePending(pending) === el)) {
        discardPending(el);
        return;
      }
      if (el === portalEl) return;
    }
  };
  const onScroll = (event: Event) => {
    const parent = portalEl.parentElement;
    if (!parent || parent === getParkingHost() || !(event.target instanceof HTMLElement)) return;
    const target = event.target;
    if (target.scrollTop === 0 && target.scrollLeft === 0) {
      if (liveScrolls.has(target) && isElementMeasurable(parent)) liveScrolls.delete(target);
      return;
    }
    discardPending(target);
    if (liveScrolls.size >= 32) {
      for (const el of liveScrolls.keys()) if (!portalEl.contains(el)) liveScrolls.delete(el);
    }
    liveScrolls.set(target, { top: target.scrollTop, left: target.scrollLeft });
  };
  portalEl.addEventListener("scroll", onScroll, { capture: true, passive: true });
  const intentEvents = [KEEP_ALIVE_SCROLL_RESET, "wheel", "touchmove", "keydown", "pointerdown"];
  for (const type of intentEvents) {
    portalEl.addEventListener(type, onScrollIntent, { passive: true });
  }

  return {
    capture,
    restore,
    cancelRestore,
    snapshot: () =>
      pendingDescriptors.flatMap(({ target, top, left, anchor, handoff }) =>
        target === null
          ? []
          : [
              {
                target,
                top,
                left,
                ...(anchor ? { anchor } : {}),
                ...(handoff ? { handoff: true as const } : {}),
              },
            ],
      ),
    dispose: () => {
      portalEl.removeEventListener("scroll", onScroll, { capture: true });
      for (const type of intentEvents) portalEl.removeEventListener(type, onScrollIntent);
      liveScrolls.clear();
      cancelRestore();
    },
  };
}

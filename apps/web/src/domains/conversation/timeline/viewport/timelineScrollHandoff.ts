import type { LegendListRef } from "@legendapp/list/react";

import {
  registerRetainedScrollViewport,
  type RetainedScrollAnchor,
} from "~/ui/dom/retainedScrollViewport";

type RetainedList = Pick<LegendListRef, "getScrollableNode"> &
  Partial<Pick<LegendListRef, "getState" | "scrollToKey" | "cancelScroll">>;

interface Attachment {
  readonly viewport: HTMLElement;
  readonly dispose: () => void;
  list: RetainedList;
  refresh: () => void;
  refEpoch: number;
}

interface PendingHandoff {
  readonly attachment: Attachment;
  readonly top: number;
  readonly anchor: RetainedScrollAnchor | undefined;
  readonly isAttached: () => boolean;
  frame: number | null;
  attempts: number;
  stableFrames: number;
  jumpRequested: boolean;
}

const RESTORE_FRAMES = 12;
const STABLE_FRAMES = 3;

function rowOffset(viewport: HTMLElement, row: HTMLElement): number {
  return row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
}

function captureVisibleRow(viewport: HTMLElement): RetainedScrollAnchor | undefined {
  const bounds = viewport.getBoundingClientRect();
  if (!bounds.height) return undefined;
  let first: { key: string; offset: number } | undefined;
  for (const row of viewport.querySelectorAll<HTMLElement>("[data-timeline-row-key]")) {
    const key = row.dataset.timelineRowKey;
    const rect = row.getBoundingClientRect();
    if (!key || rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom)
      continue;
    const offset = rect.top - bounds.top;
    if (!first || offset < first.offset) first = { key, offset };
  }
  return first;
}

export function createTimelineScrollHandoff() {
  let attachment: Attachment | null = null;
  let pending: PendingHandoff | null = null;

  const clear = (cancelJump = false) => {
    if (!pending) return;
    const request = pending;
    pending = null;
    if (request.frame !== null) window.cancelAnimationFrame(request.frame);
    if (cancelJump && request.jumpRequested) request.attachment.list.cancelScroll?.();
  };

  const isCurrent = (request: PendingHandoff) =>
    attachment === request.attachment &&
    request.isAttached() &&
    request.attachment.list.getScrollableNode() === request.attachment.viewport;

  const refreshAfterHandoff = (request: PendingHandoff) => {
    queueMicrotask(() => {
      if (!pending && isCurrent(request)) request.attachment.refresh();
    });
  };

  const cancel = () => {
    const request = pending;
    clear(true);
    if (request) refreshAfterHandoff(request);
  };

  function schedule(request: PendingHandoff) {
    if (pending !== request || request.frame !== null) return;
    request.frame = window.requestAnimationFrame(() => {
      request.frame = null;
      finish(true);
    });
  }

  /** LegendList may remeasure after a portal reattaches, even at the same height
   * and even if the temporarily adjusted scrollTop is non-zero. Retain the
   * reader's row identity until the actual DOM settles, not merely a successful
   * pixel write. This owner is active only during a bounded warm restore. */
  function finish(afterFrame: boolean) {
    const request = pending;
    if (!request) return;
    const {
      attachment: { viewport, list },
      top,
      anchor,
    } = request;
    if (!isCurrent(request)) {
      clear(true);
      return;
    }
    if (afterFrame) request.attempts++;
    let target = top;
    let waitingForRow = false;
    if (anchor) {
      const row = viewport.querySelector<HTMLElement>(
        `[data-timeline-row-key="${CSS.escape(anchor.key)}"]`,
      );
      if (row && row.getBoundingClientRect().height > 0) {
        target = viewport.scrollTop + rowOffset(viewport, row) - anchor.offset;
      } else if (list.getState?.().indexByKey(anchor.key) !== undefined && list.scrollToKey) {
        waitingForRow = true;
        if (!request.jumpRequested) {
          request.jumpRequested = true;
          void list
            .scrollToKey({
              key: anchor.key,
              viewPosition: 0,
              viewOffset: anchor.offset,
              animated: false,
            })
            .catch(() => {});
        }
      }
    }
    const size = viewport.clientHeight;
    const limit = Math.max(0, viewport.scrollHeight - size);
    if (!waitingForRow && size > 0 && target <= limit + 1 && target >= -1) {
      const expected = Math.max(0, Math.min(limit, target));
      if (Math.abs(viewport.scrollTop - expected) > 1) {
        viewport.scrollTop = expected;
        request.stableFrames = 0;
      } else if (afterFrame) request.stableFrames++;
    } else request.stableFrames = 0;

    if (request.stableFrames >= STABLE_FRAMES || request.attempts >= RESTORE_FRAMES) {
      // When the saved row was removed, keep a measurable pixel fallback,
      // never force an out-of-bounds scroll into a different timeline.
      if (waitingForRow && size > 0 && top <= limit + 1) viewport.scrollTop = top;
      clear(true);
      refreshAfterHandoff(request);
      return;
    }
    schedule(request);
  }

  function bindViewport(viewport: HTMLElement, list: Attachment["list"]): Attachment {
    const onViewportKey = (event: KeyboardEvent) => {
      if (
        event.target === viewport &&
        ["Home", "End", "ArrowUp", "ArrowDown", "PageUp", "PageDown", " "].includes(event.key) &&
        !event.defaultPrevented
      )
        cancel();
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.defaultPrevented && (event.deltaY || event.deltaX)) cancel();
    };
    const onTouch = () => cancel();
    viewport.addEventListener("keydown", onViewportKey);
    viewport.addEventListener("wheel", onWheel, { passive: true });
    viewport.addEventListener("touchmove", onTouch, { passive: true });
    const unregister = registerRetainedScrollViewport(viewport, {
      pendingTop: () => (pending?.attachment === owner ? pending.top : undefined),
      captureAnchor: () =>
        pending?.attachment === owner ? pending.anchor : captureVisibleRow(viewport),
      cancelPending: () => {
        if (pending?.attachment === owner) cancel();
      },
      restoreAfterLayout: (top, isAttached, anchor) => {
        clear(true);
        const request: PendingHandoff = {
          attachment: owner,
          top,
          anchor,
          isAttached,
          frame: null,
          attempts: 0,
          stableFrames: 0,
          jumpRequested: false,
        };
        pending = request;
        schedule(request);
        return () => {
          if (pending === request) clear(true);
        };
      },
    });
    const owner: Attachment = {
      viewport,
      list,
      refresh: () => {},
      refEpoch: 0,
      dispose() {
        if (pending?.attachment === owner) clear(true);
        viewport.removeEventListener("keydown", onViewportKey);
        viewport.removeEventListener("wheel", onWheel);
        viewport.removeEventListener("touchmove", onTouch);
        unregister();
      },
    };
    return owner;
  }

  return {
    cancel,
    onLayout: () => finish(false),
    isClamped: (viewport: HTMLElement) =>
      pending?.attachment.viewport === viewport && isCurrent(pending),
    attach(list: Attachment["list"], refresh?: () => void) {
      const viewport = list.getScrollableNode();
      if (!viewport) return;
      if (attachment?.viewport !== viewport) {
        attachment?.dispose();
        attachment = bindViewport(viewport, list);
      }
      const current = attachment;
      current.list = list;
      if (refresh) current.refresh = refresh;
      const refEpoch = ++current.refEpoch;
      return () => {
        // LegendList can refresh its imperative handle within a React commit
        // without replacing the native scrolling node.
        queueMicrotask(() => {
          if (attachment !== current || current.refEpoch !== refEpoch) return;
          current.dispose();
          attachment = null;
        });
      };
    },
  };
}

import type { LegendListRef } from "@legendapp/list/react";

import { registerRetainedScrollViewport } from "~/ui/dom/retainedScrollViewport";

interface Attachment {
  readonly viewport: HTMLElement;
  readonly dispose: () => void;
  list: Pick<LegendListRef, "getScrollableNode">;
  refresh: () => void;
  refEpoch: number;
}

interface PendingHandoff {
  readonly attachment: Attachment;
  readonly top: number;
  readonly isAttached: () => boolean;
  readonly frame: number;
  readonly stopNativeScroll: () => void;
}

export function createTimelineScrollHandoff() {
  let attachment: Attachment | null = null;
  let pending: PendingHandoff | null = null;

  const clear = () => {
    if (!pending) return;
    window.cancelAnimationFrame(pending.frame);
    pending.stopNativeScroll();
    pending = null;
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
    clear();
    if (request) refreshAfterHandoff(request);
  };

  const finish = (afterFrame: boolean) => {
    const request = pending;
    if (!request) return;
    const {
      attachment: { viewport },
      top,
    } = request;
    if (!isCurrent(request)) {
      clear();
      return;
    }
    const size = viewport.clientHeight;
    if (viewport.scrollTop === 0 && size > 0 && viewport.scrollHeight - size >= top) {
      clear();
      // A deferred LegendList command can run after this attachment is gone.
      // The list already laid out; let its native scroll listener observe this write.
      viewport.scrollTop = top;
      refreshAfterHandoff(request);
    } else if (afterFrame) {
      cancel();
    }
  };

  function bindViewport(viewport: HTMLElement, list: Attachment["list"]): Attachment {
    const onViewportHome = (event: KeyboardEvent) => {
      // LegendList may ignore Home while the clamped viewport is already at zero.
      // A nested control or scroller still owns its own keystrokes.
      if (event.target === viewport && event.key === "Home" && !event.defaultPrevented) cancel();
    };
    viewport.addEventListener("keydown", onViewportHome);
    const unregister = registerRetainedScrollViewport(viewport, {
      pendingTop: () => (pending?.attachment === owner ? pending.top : undefined),
      cancelPending: () => {
        if (pending?.attachment === owner) cancel();
      },
      restoreAfterLayout: (top, isAttached) => {
        clear();
        const onNativeScroll = () => {
          if (pending === request && viewport.scrollTop === 0) finish(false);
        };
        const request = {
          attachment: owner,
          top,
          isAttached,
          frame: window.requestAnimationFrame(() => finish(true)),
          stopNativeScroll: () => viewport.removeEventListener("scroll", onNativeScroll),
        };
        pending = request;
        viewport.addEventListener("scroll", onNativeScroll, { passive: true });
        return () => {
          if (pending === request) clear();
        };
      },
    });
    const owner: Attachment = {
      viewport,
      list,
      refresh: () => {},
      refEpoch: 0,
      dispose() {
        if (pending?.attachment === owner) clear();
        viewport.removeEventListener("keydown", onViewportHome);
        unregister();
      },
    };
    return owner;
  }

  return {
    cancel,
    onLayout: () => finish(false),
    isClamped: (viewport: HTMLElement) =>
      pending?.attachment.viewport === viewport && isCurrent(pending) && viewport.scrollTop === 0,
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

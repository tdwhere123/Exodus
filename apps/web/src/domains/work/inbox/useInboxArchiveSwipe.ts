import { useRef, type MouseEvent, type PointerEvent } from "react";

const SLOP = 10;

export function archiveSwipeIntent(dx: number, dy: number): "undecided" | "vertical" | "archive" {
  const x = Math.abs(dx);
  const y = Math.abs(dy);
  if (y >= SLOP && y > x) return "vertical";
  return x >= SLOP && x >= y * 1.3 ? "archive" : "undecided";
}

export function archiveSwipeThreshold(width: number): number {
  return Math.max(64, Math.min(98, width * 0.24));
}

interface Swipe {
  readonly id: number;
  readonly startX: number;
  readonly startY: number;
  readonly width: number;
  horizontal: boolean;
}

function clearSwipe(node: HTMLElement) {
  delete node.dataset.swipe;
  delete node.dataset.armed;
  delete node.dataset.dragging;
  node.style.removeProperty("--inbox-swipe-x");
}

export function useInboxArchiveSwipe(enabled: boolean, commit: () => Promise<void>) {
  const session = useRef<Swipe | null>(null);
  const swallowClick = useRef(false);

  function onPointerDown(event: PointerEvent<HTMLLIElement>) {
    swallowClick.current = false;
    const target = event.target;
    if (
      !enabled ||
      !event.isPrimary ||
      event.button !== 0 ||
      !(target instanceof Element) ||
      target.closest("[data-notification-text], button:not([data-archive-notification])") ||
      session.current
    )
      return;
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode))
      return;
    session.current = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width: event.currentTarget.getBoundingClientRect().width,
      horizontal: false,
    };
  }

  function onPointerMove(event: PointerEvent<HTMLLIElement>) {
    const drag = session.current;
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.startX;
    const row = event.currentTarget;
    if (!drag.horizontal) {
      const next = archiveSwipeIntent(dx, event.clientY - drag.startY);
      if (next === "vertical") {
        session.current = null;
        return;
      }
      if (next !== "archive") return;
      drag.horizontal = true;
      // Do not capture the pointer until the user is actually moving horizontally.
      try {
        row.setPointerCapture(event.pointerId);
      } catch {
        // A pointer capture can be lost if input stops while the event is bubbling.
      }
      row.dataset.dragging = "";
    }
    const threshold = archiveSwipeThreshold(drag.width);
    const distance = Math.abs(dx);
    const offset = Math.min(
      drag.width * 0.68,
      distance < threshold ? distance : threshold + (distance - threshold) * 0.55,
    );
    row.style.setProperty("--inbox-swipe-x", Math.sign(dx) * offset + "px");
    row.dataset.swipe = dx < 0 ? "left" : "right";
    row.toggleAttribute("data-armed", distance >= threshold);
  }

  function onPointerUp(event: PointerEvent<HTMLLIElement>) {
    const drag = session.current;
    if (!drag || event.pointerId !== drag.id) return;
    session.current = null;
    if (!drag.horizontal) return;
    swallowClick.current = true;
    delete event.currentTarget.dataset.dragging;
    const row = event.currentTarget;
    if (enabled && Math.abs(event.clientX - drag.startX) >= archiveSwipeThreshold(drag.width)) {
      delete row.dataset.armed;
      void commit().finally(() => clearSwipe(row));
    } else clearSwipe(row);
  }

  function onPointerCancel(event: PointerEvent<HTMLLIElement>) {
    if (session.current?.id !== event.pointerId) return;
    session.current = null;
    clearSwipe(event.currentTarget);
  }

  function onLostPointerCapture(event: PointerEvent<HTMLLIElement>) {
    // Touch first captures on its hit child; transferring it to the card is not a cancellation.
    if (event.target === event.currentTarget) onPointerCancel(event);
  }

  function onPointerLeave(event: PointerEvent<HTMLLIElement>) {
    if (session.current?.id === event.pointerId && !session.current.horizontal) {
      session.current = null;
    }
  }

  function onClickCapture(event: MouseEvent<HTMLLIElement>) {
    // Pointer-up must not also activate the Archive button the drag started on.
    if (swallowClick.current && event.detail !== 0) {
      event.preventDefault();
      event.stopPropagation();
      swallowClick.current = false;
    }
  }

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onPointerLeave,
    onLostPointerCapture,
    onClickCapture,
  };
}

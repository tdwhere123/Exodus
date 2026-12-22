import { useRef, useState, type PointerEvent } from "react";

import { DEFAULT_COMPOSER_FLOATING_BOUNDS, type FloatingBounds } from "~/space/spaceLayout";

interface DragOrigin {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly hostRect: DOMRect;
}

const DETACH_UPWARD_PX = 30;
const DETACH_DISTANCE_PX = 48;

export function useDockedComposerDrag(
  onDetach: ((bounds: FloatingBounds) => void) | undefined,
  readHostRect: () => DOMRect | null,
) {
  const drag = useRef<DragOrigin | null>(null);
  const [pullOffsetY, setPullOffsetY] = useState(0);

  function reset() {
    drag.current = null;
    setPullOffsetY(0);
  }

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    if (!onDetach || !event.isPrimary || event.button !== 0) return;
    const hostRect = readHostRect();
    if (!hostRect) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      hostRect,
    };
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const active = drag.current;
    if (!active || !onDetach || event.pointerId !== active.pointerId) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    setPullOffsetY(Math.max(-24, Math.min(6, dy * 0.45)));
    if (dy <= -DETACH_UPWARD_PX || Math.hypot(dx, dy) >= DETACH_DISTANCE_PX) {
      const width = Math.min(
        DEFAULT_COMPOSER_FLOATING_BOUNDS.width,
        Math.max(320, Math.round(active.hostRect.width)),
      );
      const height = DEFAULT_COMPOSER_FLOATING_BOUNDS.height;
      const x = Math.round(event.clientX - width / 2);
      const y = Math.round(event.clientY - 24);
      reset();
      onDetach({ x, y, width, height });
    }
  }

  function onPointerEnd(event: PointerEvent<HTMLElement>) {
    if (drag.current?.pointerId === event.pointerId) reset();
  }

  return {
    pullOffsetY,
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onLostPointerCapture: onPointerEnd,
    },
  };
}

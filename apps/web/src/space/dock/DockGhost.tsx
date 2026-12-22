import "./dock.css";

import { AnimatePresence, motion } from "motion/react";
import { useLayoutEffect, useRef } from "react";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";

import type { DockRect } from "./dockZones";
import type { DragFrameUpdate } from "./useDockDrag";

export interface DockGhostProps {
  readonly rect: DockRect | null;
  readonly settling?: boolean;
  readonly settleKey?: number;
  readonly subscribeDragFrame?:
    | ((listener: (frame: DragFrameUpdate) => void) => () => void)
    | undefined;
}

// The only subtle bounce permitted app-wide: liquid-snap drop settle (220ms, bounce 0.12).
const HOVER_SPRING = { type: "spring", duration: 0.18, bounce: 0 } as const;
const SETTLE_SPRING = { type: "spring", duration: 0.22, bounce: 0.12 } as const;
const INSTANT = { duration: 0 } as const;

// Blend the target slot and moving silhouette on GPU without full-viewport SVG blur filters.
export function DockFusion({
  source,
  slot,
  subscribeDragFrame,
}: {
  readonly source: DockRect;
  readonly slot: DockRect;
  readonly subscribeDragFrame?:
    | ((listener: (frame: DragFrameUpdate) => void) => () => void)
    | undefined;
}) {
  const reducedMotion = useExodusReducedMotion();
  const transition = reducedMotion ? INSTANT : HOVER_SPRING;
  const sourceRectRef = useRef<SVGRectElement>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- tracks fusion source rect imperatively so tab drags avoid full-workspace re-renders
  useLayoutEffect(() => {
    if (!subscribeDragFrame) return;
    return subscribeDragFrame((frame) => {
      const rect = frame.fusionSource;
      const el = sourceRectRef.current;
      if (!rect || !el) return;
      el.setAttribute("x", String(rect.left - 4));
      el.setAttribute("y", String(rect.top - 4));
      el.setAttribute("width", String(rect.width + 8));
      el.setAttribute("height", String(rect.height + 8));
    });
  }, [subscribeDragFrame]);

  return (
    <motion.svg
      aria-hidden="true"
      data-dock="fusion"
      width="100%"
      height="100%"
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 0.18 }}
      transition={transition}
    >
      <motion.rect
        initial={false}
        transition={transition}
        animate={{ attrX: slot.left, attrY: slot.top, width: slot.width, height: slot.height }}
        rx={14}
      />
      <rect
        ref={sourceRectRef}
        x={source.left - 4}
        y={source.top - 4}
        width={source.width + 8}
        height={source.height + 8}
        rx={16}
      />
    </motion.svg>
  );
}

export function DockGhost({
  rect,
  settling = false,
  settleKey = 0,
  subscribeDragFrame,
}: DockGhostProps) {
  const reducedMotion = useExodusReducedMotion();
  const transition = reducedMotion ? INSTANT : settling ? SETTLE_SPRING : HOVER_SPRING;
  const geometry = rect && { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  const ghostRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- moves the floating drop preview directly on the compositor during pointer drag
  useLayoutEffect(() => {
    if (!subscribeDragFrame || settling || !rect) return;
    return subscribeDragFrame((frame) => {
      const next = frame.ghostRect;
      const el = ghostRef.current;
      if (!next || frame.fusionSource || !el) return;
      el.style.transform = `translate3d(${next.left}px, ${next.top}px, 0)`;
    });
  }, [rect, settling, subscribeDragFrame]);

  return (
    <AnimatePresence>
      {rect ? (
        <motion.div
          ref={ghostRef}
          key={settling ? `settle-${settleKey}` : "preview"}
          aria-hidden="true"
          data-dock="ghost"
          data-settling={settling ? "true" : undefined}
          className="rounded-(--ex-radius-card)"
          initial={{
            ...geometry,
            opacity: reducedMotion ? (settling ? 0 : 1) : settling ? 0.9 : 0.4,
            scale: reducedMotion ? 1 : settling ? 1.015 : 0.985,
          }}
          animate={{
            ...geometry,
            opacity: settling ? 0 : 1,
            scale: 1,
          }}
          exit={{ opacity: 0, transition: reducedMotion ? INSTANT : { duration: 0.12 } }}
          transition={transition}
        />
      ) : null}
    </AnimatePresence>
  );
}

import "./dock.css";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import type { DockRect } from "./dockZones";

export interface DockGhostProps {
  readonly rect: DockRect | null;
  readonly settling?: boolean;
  readonly settleKey?: number;
}

// The only subtle bounce permitted app-wide: liquid-snap drop settle (220ms, bounce 0.12).
const HOVER_SPRING = { type: "spring", duration: 0.18, bounce: 0 } as const;
const SETTLE_SPRING = { type: "spring", duration: 0.22, bounce: 0.12 } as const;
const INSTANT = { duration: 0 } as const;

export function DockGhost({ rect, settling = false, settleKey = 0 }: DockGhostProps) {
  const reducedMotion = useReducedMotion() ?? false;
  const transition = reducedMotion ? INSTANT : settling ? SETTLE_SPRING : HOVER_SPRING;

  return (
    <AnimatePresence>
      {rect ? (
        <motion.div
          key={settling ? `settle-${settleKey}` : "preview"}
          aria-hidden="true"
          data-dock="ghost"
          data-settling={settling ? "true" : undefined}
          className="rounded-(--ex-radius-card)"
          initial={
            reducedMotion
              ? {
                  x: rect.left,
                  y: rect.top,
                  width: rect.width,
                  height: rect.height,
                  opacity: settling ? 0 : 1,
                }
              : {
                  x: rect.left,
                  y: rect.top,
                  width: rect.width,
                  height: rect.height,
                  opacity: settling ? 0.9 : 0.4,
                  scale: settling ? 1.015 : 0.985,
                }
          }
          animate={{
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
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

import "./dock.css";

import { AnimatePresence, motion } from "motion/react";
import { useId } from "react";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";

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

// Blend the two silhouettes, never the pane contents or their text.
export function DockFusion({ source, slot }: { source: DockRect; slot: DockRect }) {
  const filterId = useId();
  const reducedMotion = useExodusReducedMotion();
  const transition = reducedMotion ? INSTANT : HOVER_SPRING;
  const left = Math.max(source.left, slot.left);
  const right = Math.min(source.left + source.width, slot.left + slot.width);
  const top = Math.max(source.top, slot.top);
  const bottom = Math.min(source.top + source.height, slot.top + slot.height);
  return (
    <motion.svg
      aria-hidden="true"
      data-dock="fusion"
      width="100%"
      height="100%"
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 0.22 }}
      transition={transition}
    >
      <defs>
        <filter id={filterId} x="-15%" y="-30%" width="130%" height="160%">
          <feGaussianBlur stdDeviation="6" />
          <feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -10" />
        </filter>
      </defs>
      <g filter={`url(#${filterId})`}>
        <motion.rect
          initial={false}
          transition={transition}
          animate={{ attrX: slot.left, attrY: slot.top, width: slot.width, height: slot.height }}
          rx={14}
        />
        <motion.rect
          initial={false}
          transition={transition}
          animate={{
            attrX: source.left - 5,
            attrY: source.top - 5,
            width: source.width + 10,
            height: source.height + 10,
          }}
          rx={18}
        />
        {right > left && top > bottom && top - bottom < 30 && (
          <circle cx={(left + right) / 2} cy={(top + bottom) / 2} r={13} />
        )}
      </g>
    </motion.svg>
  );
}

export function DockGhost({ rect, settling = false, settleKey = 0 }: DockGhostProps) {
  const reducedMotion = useExodusReducedMotion();
  const transition = reducedMotion ? INSTANT : settling ? SETTLE_SPRING : HOVER_SPRING;
  const geometry = rect && { x: rect.left, y: rect.top, width: rect.width, height: rect.height };

  return (
    <AnimatePresence>
      {rect ? (
        <motion.div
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

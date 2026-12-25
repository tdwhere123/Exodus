import { motion, useDragControls, useIsPresent, type PanInfo, type Transition } from "motion/react";
import type { ReactNode } from "react";

import {
  EXODUS_EASE_EXIT,
  EXODUS_EASE_SMOOTH,
  INSTANT_TRANSITION,
  PANEL_TRANSITION,
  SPRING_SNAP,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";

const MOBILE_SHEET_SPRING = {
  type: "spring",
  stiffness: 420,
  damping: 38,
  mass: 0.85,
} as const satisfies Transition;

const MOBILE_OVERLAY_EXIT = {
  duration: 0.16,
  ease: EXODUS_EASE_EXIT,
} as const satisfies Transition;

const MOBILE_BACKDROP_ENTER = {
  duration: 0.18,
  ease: EXODUS_EASE_SMOOTH,
} as const satisfies Transition;

const MOBILE_BACKDROP_EXIT = {
  duration: 0.14,
  ease: EXODUS_EASE_EXIT,
} as const satisfies Transition;

export function MobileOverlayStage({
  direction,
  children,
}: {
  readonly direction: "left" | "right";
  readonly children: ReactNode;
}) {
  const reduced = useExodusReducedMotion();
  const isPresent = useIsPresent();
  const enterOffset = direction === "left" ? "-14%" : "16%";
  const exitOffset = direction === "left" ? "-10%" : "10%";

  return (
    <motion.div
      data-mobile-part="overlay-stage"
      data-exiting={!isPresent || undefined}
      aria-hidden={!isPresent || undefined}
      inert={!isPresent ? true : undefined}
      initial={reduced ? { opacity: 0 } : { opacity: 0, x: enterOffset }}
      animate={reduced ? { opacity: 1 } : { opacity: 1, x: 0 }}
      exit={
        reduced
          ? { opacity: 0, transition: INSTANT_TRANSITION }
          : { opacity: 0, x: exitOffset, transition: MOBILE_OVERLAY_EXIT }
      }
      transition={reduced ? INSTANT_TRANSITION : PANEL_TRANSITION}
    >
      {children}
    </motion.div>
  );
}

export function MobileBottomSheetShell({
  label,
  surfacePart,
  onClose,
  children,
}: {
  readonly label: string;
  readonly surfacePart: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const reduced = useExodusReducedMotion();
  const isPresent = useIsPresent();
  const dragControls = useDragControls();

  const handleDragEnd = (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (info.offset.y > 72 || info.velocity.y > 420) {
      onClose();
    }
  };

  return (
    <motion.div
      role="dialog"
      aria-label={label}
      data-mobile-part="backdrop-bottom"
      data-exiting={!isPresent || undefined}
      aria-hidden={!isPresent || undefined}
      inert={!isPresent ? true : undefined}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: reduced ? INSTANT_TRANSITION : MOBILE_BACKDROP_EXIT }}
      transition={reduced ? INSTANT_TRANSITION : MOBILE_BACKDROP_ENTER}
      onClick={onClose}
    >
      <motion.div
        data-mobile-slot="sheet-surface"
        data-mobile-part={surfacePart}
        initial={reduced ? { opacity: 0 } : { y: "100%" }}
        animate={reduced ? { opacity: 1 } : { y: 0 }}
        exit={
          reduced
            ? { opacity: 0, transition: INSTANT_TRANSITION }
            : { y: "100%", transition: { duration: 0.18, ease: EXODUS_EASE_EXIT } }
        }
        transition={reduced ? INSTANT_TRANSITION : MOBILE_SHEET_SPRING}
        drag={reduced ? false : "y"}
        dragControls={dragControls}
        dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0.04, bottom: 0.42 }}
        onDragEnd={handleDragEnd}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          data-mobile-part="sheet-drag-zone"
          onPointerDown={(event) => {
            if (!reduced) dragControls.start(event);
          }}
        >
          <div data-mobile-part="sheet-handle" />
        </div>
        {children}
      </motion.div>
    </motion.div>
  );
}

export function MobileIslandOverlayShell({
  label,
  onClose,
  children,
}: {
  readonly label: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const reduced = useExodusReducedMotion();
  const isPresent = useIsPresent();

  const handleDragEnd = (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (info.offset.y < -56 || info.velocity.y < -380) {
      onClose();
    }
  };

  return (
    <motion.div
      role="dialog"
      aria-label={label}
      data-mobile-part="backdrop-top"
      data-exiting={!isPresent || undefined}
      aria-hidden={!isPresent || undefined}
      inert={!isPresent ? true : undefined}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: reduced ? INSTANT_TRANSITION : MOBILE_BACKDROP_EXIT }}
      transition={reduced ? INSTANT_TRANSITION : MOBILE_BACKDROP_ENTER}
      onClick={onClose}
    >
      <motion.div
        data-mobile-slot="island-expanded-card"
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: -14, scale: 0.95 }}
        animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
        exit={
          reduced
            ? { opacity: 0, transition: INSTANT_TRANSITION }
            : { opacity: 0, y: -10, scale: 0.97, transition: MOBILE_OVERLAY_EXIT }
        }
        transition={reduced ? INSTANT_TRANSITION : SPRING_SNAP}
        drag={reduced ? false : "y"}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0.28, bottom: 0.05 }}
        onDragEnd={handleDragEnd}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}

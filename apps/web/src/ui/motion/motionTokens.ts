import type { Transition } from "motion/react";

export const EXODUS_EASE_CRISP = [0.22, 0.61, 0.36, 1] as const;

export const EXODUS_EASE_SMOOTH = [0.32, 0.72, 0, 1] as const;

export const CRISP_TRANSITION = {
  duration: 0.16,
  ease: EXODUS_EASE_CRISP,
} as const satisfies Transition;

export const PANEL_TRANSITION = {
  duration: 0.22,
  ease: EXODUS_EASE_SMOOTH,
} as const satisfies Transition;

export const SPRING_SNAP = {
  type: "spring",
  stiffness: 460,
  damping: 36,
  mass: 0.8,
} as const satisfies Transition;

export const SPRING_RING = {
  type: "spring",
  stiffness: 520,
  damping: 38,
  mass: 0.7,
} as const satisfies Transition;

export const SCATTER_TRANSITION = {
  type: "spring",
  stiffness: 420,
  damping: 34,
  mass: 0.75,
} as const satisfies Transition;

export const INSTANT_TRANSITION = {
  duration: 0,
} as const satisfies Transition;

import { useReducedMotionConfig, type Transition } from "motion/react";
import { useSyncExternalStore } from "react";

export const EXODUS_EASE_CRISP = [0.22, 1, 0.36, 1] as const;

export const EXODUS_EASE_SMOOTH = [0.16, 1, 0.3, 1] as const;

export const EXODUS_EASE_SPATIAL = [0.32, 0.72, 0, 1] as const;

export const EXODUS_EASE_EXIT = [0.4, 0, 1, 1] as const;

/** The first arrival is a lower-frequency, slightly slower spatial handoff. */
export const ONBOARDING_PORTRAIT_DURATION_MS = 400;

/** A resolved request shrinks into its already-authoritative receipt. */
export const REQUEST_FOLD_DURATION_MS = 240;

/** A single ink cue for a newly actionable request in the open Inbox. */
export const ATTENTION_ARRIVAL_DURATION_MS = 520;

/** One small, interruptible gesture per real conversation event. */
export const PORTRAIT_TURN_REACTION = {
  ack: { peak: "translateY(-2px)", duration: 420 },
  done: { peak: "translateY(1.5px) scale(0.99)", duration: 600 },
  curious: { peak: "translateY(-1px) rotate(-3deg)", duration: 520 },
} as const;

export const CRISP_TRANSITION = {
  duration: 0.15,
  ease: EXODUS_EASE_CRISP,
} as const satisfies Transition;

export const PAGE_ENTER = { duration: 0.13, delay: 0.05, ease: EXODUS_EASE_SMOOTH } as const;
export const PAGE_EXIT = { duration: 0.07, ease: EXODUS_EASE_EXIT } as const;

export const CARD_TRANSITION = {
  duration: 0.22,
  ease: EXODUS_EASE_SMOOTH,
} as const satisfies Transition;

export const CARD_EXIT_TRANSITION = {
  duration: 0.16,
  ease: EXODUS_EASE_EXIT,
} as const satisfies Transition;

export const PANEL_TRANSITION = {
  duration: 0.26,
  ease: EXODUS_EASE_SPATIAL,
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

const reducedMotionListeners = new Set<() => void>();
let stopReducedMotionObservers: (() => void) | null = null;

export function readDomReducedMotion(): boolean {
  if (typeof document !== "undefined") {
    if (document.documentElement.getAttribute("data-ex-reduced-motion") === "true") {
      return true;
    }
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

function emitReducedMotionChange(): void {
  for (const listener of reducedMotionListeners) listener();
}

function ensureReducedMotionObservers(): void {
  if (stopReducedMotionObservers !== null) return;
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const mediaQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  mediaQuery?.addEventListener("change", emitReducedMotionChange);

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(emitReducedMotionChange);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-ex-reduced-motion"],
    });
  }

  stopReducedMotionObservers = () => {
    mediaQuery?.removeEventListener("change", emitReducedMotionChange);
    observer?.disconnect();
  };
}

function subscribeDomReducedMotion(listener: () => void): () => void {
  reducedMotionListeners.add(listener);
  ensureReducedMotionObservers();
  return () => {
    reducedMotionListeners.delete(listener);
    if (reducedMotionListeners.size === 0) {
      stopReducedMotionObservers?.();
      stopReducedMotionObservers = null;
    }
  };
}

function getDomReducedMotionServerSnapshot(): boolean {
  return false;
}

/**
 * Resolves reduced motion from all three authorities: the active MotionConfig,
 * the in-app `data-ex-reduced-motion="true"` toggle, and OS `prefers-reduced-motion`.
 */
export function useExodusReducedMotion(): boolean {
  const configReduced = useReducedMotionConfig();
  const domReduced = useSyncExternalStore(
    subscribeDomReducedMotion,
    readDomReducedMotion,
    getDomReducedMotionServerSnapshot,
  );
  return configReduced === true || domReduced;
}

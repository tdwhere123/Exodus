import { EXODUS_EASE_SPATIAL, PANEL_TRANSITION } from "./motionTokens";

/** Move the existing decorative destination from a real, measured portrait. */
export function animatePortraitFromRect(
  destination: HTMLElement,
  origin: DOMRect,
  duration = PANEL_TRANSITION.duration * 1000,
): Animation | null {
  const rect = destination.getBoundingClientRect();
  if (!origin.width || !origin.height || !rect.width || !rect.height) return null;
  const dx = origin.left + origin.width / 2 - rect.left - rect.width / 2;
  const dy = origin.top + origin.height / 2 - rect.top - rect.height / 2;
  return destination.animate(
    [
      { transform: `translate(${dx}px, ${dy}px) scale(${origin.width / rect.width})` },
      { transform: "none" },
    ],
    { duration, easing: `cubic-bezier(${EXODUS_EASE_SPATIAL.join(",")})` },
  );
}

import { observeVisibleAnimation } from "../dom/visibleAnimation";

export const BREATH_PERIOD_MS = 2_800;

/** Independent compositor animations share one document clock, even for late mounts. */
function observeBreath(element: HTMLElement | SVGElement | null, dot: boolean) {
  if (!element || typeof element.animate !== "function") return;
  let animation: Animation | null = null;
  return observeVisibleAnimation(element, (running) => {
    if (!running) {
      animation?.cancel();
      animation = null;
      return;
    }
    if (animation) return;
    animation = element.animate(
      [
        { opacity: 0.4, ...(dot ? { scale: 0.94 } : {}), easing: "ease-in-out" },
        { opacity: 1, ...(dot ? { scale: 1 } : {}), easing: "ease-in-out" },
        { opacity: 0.4, ...(dot ? { scale: 0.94 } : {}) },
      ],
      { duration: BREATH_PERIOD_MS, iterations: Infinity },
    );
    animation.id = "exodus-semantic-breath";
    animation.startTime = 0;
  });
}

/** Marks only; don't dim the status text or animate the entire portrait. */
export function observeBreathOpacity(element: HTMLElement | SVGElement | null) {
  return observeBreath(element, false);
}

export function observeBreathDot(element: HTMLElement | SVGElement | null) {
  return observeBreath(element, true);
}

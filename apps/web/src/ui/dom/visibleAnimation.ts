interface ObservedAnimation {
  element: HTMLElement | SVGElement;
  intersecting: boolean;
  onRunning?: ((running: boolean) => void) | undefined;
  lastRunning?: boolean | undefined;
}

const animations = new Map<Element, ObservedAnimation>();
let observer: IntersectionObserver | null = null;
let reducedMotion: MediaQueryList | null = null;
let forcedColors: MediaQueryList | null = null;
let reducedMotionAttrObserver: MutationObserver | null = null;

function isReducedMotionActive(element: HTMLElement | SVGElement): boolean {
  if (reducedMotion?.matches) return true;
  if (document.documentElement.getAttribute("data-ex-reduced-motion") === "true") return true;
  return element.closest?.('[data-ex-reduced-motion="true"]') !== null;
}

function updateAnimation(animation: ObservedAnimation) {
  const running =
    animation.intersecting &&
    document.visibilityState === "visible" &&
    !isReducedMotionActive(animation.element);
  if (animation.onRunning) {
    const allowed = running && !forcedColors?.matches;
    if (animation.lastRunning !== allowed) {
      animation.lastRunning = allowed;
      animation.onRunning(allowed);
    }
    return;
  }
  animation.element.style.setProperty("--visible-animation-state", running ? "running" : "paused");
  animation.element.style.setProperty(
    "--visible-animation-will-change",
    running ? "transform" : "auto",
  );
}

function updateAnimations() {
  for (const animation of animations.values()) updateAnimation(animation);
}

export function observeVisibleAnimation(
  element: HTMLElement | SVGElement | null,
  onRunning?: (running: boolean) => void,
) {
  if (element === null) return;
  if (!onRunning) {
    element.style.setProperty("--visible-animation-state", "paused");
    element.style.setProperty("--visible-animation-will-change", "auto");
  } else {
    onRunning(false);
  }
  if (typeof IntersectionObserver === "undefined") return;

  if (observer === null) {
    reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion.addEventListener("change", updateAnimations);
    forcedColors = window.matchMedia("(forced-colors: active)");
    forcedColors.addEventListener("change", updateAnimations);
    if (typeof MutationObserver !== "undefined") {
      reducedMotionAttrObserver = new MutationObserver(updateAnimations);
      reducedMotionAttrObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-ex-reduced-motion"],
      });
    }
    document.addEventListener("visibilitychange", updateAnimations);
    observer = new IntersectionObserver((entries, source) => {
      if (source !== observer) return;
      for (const entry of entries) {
        const animation = animations.get(entry.target);
        if (!animation) continue;
        animation.intersecting = entry.isIntersecting;
        updateAnimation(animation);
      }
    });
  }

  const animation = { element, intersecting: false, onRunning, lastRunning: false };
  animations.set(element, animation);
  observer.observe(element);

  return () => {
    if (animations.get(element) !== animation) return;
    animations.delete(element);
    observer?.unobserve(element);
    if (onRunning) onRunning(false);
    else {
      element.style.setProperty("--visible-animation-state", "paused");
      element.style.setProperty("--visible-animation-will-change", "auto");
    }
    if (animations.size === 0) {
      observer?.disconnect();
      observer = null;
      reducedMotion?.removeEventListener("change", updateAnimations);
      reducedMotion = null;
      forcedColors?.removeEventListener("change", updateAnimations);
      forcedColors = null;
      reducedMotionAttrObserver?.disconnect();
      reducedMotionAttrObserver = null;
      document.removeEventListener("visibilitychange", updateAnimations);
    }
  };
}

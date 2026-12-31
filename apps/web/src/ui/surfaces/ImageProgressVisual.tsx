import { useEffect, useRef } from "react";
import "./image-progress-visual.css";

/** Visual-only state. The caller owns loading/generation, success and failure.
 * No invented progress, request, timer or model activity is started here. */
export function ImageProgressVisual({ mode }: { readonly mode: "loading" | "generating" }) {
  const ref = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Pause the animated DOM layers when the element or browser page is not visible.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let intersecting = false;
    const sync = () => {
      element.dataset.motionVisible = String(intersecting && !document.hidden);
    };
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry?.isIntersecting ?? false;
      sync();
    });
    observer.observe(element);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return (
    <span
      ref={ref}
      data-slot="chat-image-dots"
      data-mode={mode}
      data-motion-visible="false"
      aria-hidden="true"
    >
      <i />
      <i />
    </span>
  );
}

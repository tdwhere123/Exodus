import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../cn";
import { observeResize } from "../dom/observeResize";
import { useExodusReducedMotion } from "../motion/motionTokens";

export function AnimatedWidth({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const reducedMotion = useExodusReducedMotion();
  const contentRef = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- measures inline width before paint and observes resize changes
  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element) return;
    return observeResize(element, (entries) => {
      const nextWidth = Math.ceil(entries.at(-1)?.contentRect.width ?? 0);
      if (nextWidth > 0) setWidth(nextWidth);
    });
  }, []);

  return (
    <span
      data-slot="animated-width"
      className={cn(
        "inline-block overflow-hidden transition-[width] duration-(--ex-duration-micro) ease-(--ex-ease-crisp) motion-reduce:transition-none",
        reducedMotion && "transition-none",
        className,
      )}
      style={width === null ? undefined : { width }}
    >
      <span ref={contentRef} className="block w-max whitespace-nowrap">
        {children}
      </span>
    </span>
  );
}

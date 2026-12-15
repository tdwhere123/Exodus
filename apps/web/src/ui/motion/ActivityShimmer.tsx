import type { ReactNode } from "react";

import { cn } from "../cn";
import "./motion.css";

export function ActivityShimmer({
  active = true,
  className,
  children,
}: {
  readonly active?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  if (!active) {
    return <span className={className}>{children}</span>;
  }

  return (
    <span
      data-slot="activity-shimmer"
      // oxlint-disable-next-line shadcn/no-unknown-classes -- defined in motion.css
      className={cn("ex-activity-shimmer", className)}
    >
      {children}
    </span>
  );
}

export function ThinkingDots({
  label,
  className,
  floating = false,
}: {
  readonly floating?: boolean;
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <span
      data-slot="thinking-dots"
      data-floating={floating || undefined}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      // oxlint-disable-next-line shadcn/no-unknown-classes -- defined in motion.css
      className={cn("ex-thinking-dots", className)}
    >
      <span />
      <span />
      <span />
    </span>
  );
}

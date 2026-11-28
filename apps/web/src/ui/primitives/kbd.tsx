import type * as React from "react";

import { cn } from "../cn";

function Kbd({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"kbd"> & {
  /** `outline` draws a physical keycap edge so the shortcut stays distinct inside prose. */
  variant?: "default" | "outline";
}) {
  return (
    <kbd
      className={cn(
        "pointer-events-none inline-flex h-5 min-w-5 select-none items-center justify-center gap-1 rounded-(--ex-radius-inline) px-1 font-medium font-sans text-(color:--ex-text-muted) text-xs tabular-nums [&_svg:not([class*='size-'])]:size-3",
        variant === "outline"
          ? "border border-b-2 border-(--ex-control-border) bg-(--ex-surface) px-1.5"
          : "bg-(--ex-surface-subtle)",
        className,
      )}
      data-slot="kbd"
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn("inline-flex items-center gap-1", className)}
      data-slot="kbd-group"
      {...props}
    />
  );
}

export { Kbd, KbdGroup };

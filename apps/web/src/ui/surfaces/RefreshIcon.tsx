import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { cn } from "../cn";
import { ArrowClockwise } from "../icons";

// Omit a default size so enclosing Button svg rules can size embedded icons.
const refreshIconVariants = cva("", {
  variants: {
    size: {
      xs: "size-3",
      sm: "size-3.5",
      md: "size-4",
      lg: "size-5",
    },
  },
});

export function RefreshIcon({
  refreshing = false,
  className,
  size,
  ...props
}: React.ComponentPropsWithoutRef<typeof ArrowClockwise> &
  VariantProps<typeof refreshIconVariants> & { refreshing?: boolean }) {
  return (
    <ArrowClockwise
      aria-hidden="true"
      data-refreshing={refreshing ? "true" : undefined}
      data-slot="refresh-icon"
      ref={refreshing ? observeVisibleAnimation : undefined}
      className={cn(refreshIconVariants({ size }), className)}
      {...props}
    />
  );
}

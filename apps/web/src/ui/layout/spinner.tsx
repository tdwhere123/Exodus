import { cva, type VariantProps } from "class-variance-authority";
import { useGT } from "gt-react";
import type * as React from "react";

import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { cn } from "../cn";
import { CircleNotch } from "../icons";

// Omit a default size so parent Button svg sizing rules can govern embedded spinners.
const spinnerVariants = cva("shrink-0", {
  variants: {
    size: {
      xs: "size-3",
      sm: "size-3.5",
      md: "size-4",
      lg: "size-5",
    },
    tone: {
      current: "",
      muted: "text-(color:--ex-text-muted)",
    },
  },
  defaultVariants: { tone: "current" },
});

function Spinner({
  className,
  size,
  tone,
  ...props
}: React.ComponentPropsWithoutRef<typeof CircleNotch> & VariantProps<typeof spinnerVariants>) {
  const gt = useGT();
  return (
    <CircleNotch
      aria-label={gt("Loading")}
      className={cn(spinnerVariants({ size, tone }), className)}
      data-slot="spinner"
      ref={observeVisibleAnimation}
      role="status"
      {...props}
    />
  );
}

export { Spinner, spinnerVariants };

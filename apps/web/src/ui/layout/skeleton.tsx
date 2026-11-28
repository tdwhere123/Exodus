import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "../cn";

const skeletonVariants = cva("bg-(--ex-text-muted)/18", {
  variants: {
    shape: {
      block: "rounded-(--ex-radius-control)",
      card: "rounded-(--ex-radius-card)",
      pill: "rounded-full",
    },
  },
  defaultVariants: { shape: "block" },
});

function Skeleton({
  className,
  shape,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof skeletonVariants>) {
  return (
    <div className={cn(skeletonVariants({ shape }), className)} data-slot="skeleton" {...props} />
  );
}

export { Skeleton, skeletonVariants };

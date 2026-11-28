import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../cn";

const toggleVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-2 whitespace-nowrap rounded-(--ex-radius-control) border font-medium text-base text-(color:--ex-text) outline-none transition-colors hover:bg-(--ex-hover-fill) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-64 aria-disabled:opacity-64 data-pressed:bg-(--ex-selected-fill) sm:text-sm pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        compact:
          "h-7 min-w-7 rounded-(--ex-radius-control) px-1.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-9 min-w-9 px-2 sm:h-8 sm:min-w-8",
        lg: "h-10 min-w-10 px-2.5 sm:h-9 sm:min-w-9",
        segmented: "h-6 min-w-0 rounded-(--ex-radius-control) px-2.5 text-xs",
        sm: "h-8 min-w-8 px-1.5 sm:h-7 sm:min-w-7",
        xs: "h-7 min-w-7 rounded-(--ex-radius-control) px-1.5 sm:h-6 sm:min-w-6",
      },
      variant: {
        default: "border-transparent",
        pill: "border-transparent rounded-full px-3 font-normal text-(color:--ex-text-muted) data-pressed:text-(color:--ex-text)",
        ghost:
          "border-transparent text-(color:--ex-text) shadow-none data-pressed:bg-(--ex-selected-fill) disabled:opacity-100 disabled:text-(color:--ex-text-muted)",
        outline:
          "border-(--ex-control-border) bg-(--ex-surface) shadow-(--ex-shadow-subtle) data-pressed:bg-(--ex-surface-subtle)",
        segmented:
          "border-transparent text-(color:--ex-text-muted) shadow-none hover:bg-(--ex-surface)/60 hover:text-(color:--ex-text) data-pressed:bg-(--ex-surface) data-pressed:text-(color:--ex-text) data-pressed:shadow-(--ex-shadow-subtle)",
      },
    },
  },
);

function Toggle({
  className,
  variant,
  size,
  ...props
}: TogglePrimitive.Props & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive
      className={cn(toggleVariants({ className, size, variant }))}
      data-slot="toggle"
      {...props}
    />
  );
}

export { Toggle, toggleVariants };

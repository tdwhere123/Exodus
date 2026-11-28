import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../cn";

const badgeVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-(--ex-radius-inline) border border-transparent font-medium tabular-nums outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-64 [&_svg:not([class*='size-'])]:size-3 [&_svg]:pointer-events-none [&_svg]:shrink-0 [button&,a&]:cursor-pointer",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        control:
          "h-7 min-w-7 rounded-(--ex-radius-control) px-2 text-sm sm:h-6 sm:min-w-6 sm:text-xs",
        default: "h-5.5 min-w-5.5 px-1.5 text-sm sm:h-4.5 sm:min-w-4.5 sm:text-xs",
        lg: "h-6.5 min-w-6.5 px-2 text-base sm:h-5.5 sm:min-w-5.5 sm:text-sm",
        sm: "h-5 min-w-5 rounded-(--ex-radius-inline) px-1.5 text-xs leading-none sm:h-4 sm:min-w-4",
      },
      variant: {
        default: "bg-(--ex-action-bg) text-(color:--ex-action-fg) [button&,a&]:hover:opacity-90",
        destructive: "bg-(--ex-error) text-(color:--ex-action-fg) [button&,a&]:hover:opacity-90",
        error: "border-(--ex-error)/25 bg-(--ex-error)/10 text-(color:--ex-error)",
        info: "border-(--ex-accent)/25 bg-(--ex-accent)/10 text-(color:--ex-accent)",
        outline:
          "border-(--ex-control-border) bg-(--ex-surface) text-(color:--ex-text) [button&,a&]:hover:bg-(--ex-surface-subtle)",
        secondary: "bg-(--ex-surface-subtle) text-(color:--ex-text) [button&,a&]:hover:opacity-90",
        success: "border-(--ex-diff-add)/25 bg-(--ex-diff-add)/12 text-(color:--ex-diff-add)",
        warning: "border-(--ex-warning)/25 bg-(--ex-warning)/12 text-(color:--ex-warning)",
      },
    },
  },
);

interface BadgeProps extends useRender.ComponentProps<"span"> {
  variant?: VariantProps<typeof badgeVariants>["variant"];
  size?: VariantProps<typeof badgeVariants>["size"];
}

function Badge({ className, variant, size, render, ...props }: BadgeProps) {
  const defaultProps = {
    className: cn(badgeVariants({ className, size, variant })),
    "data-slot": "badge",
  };

  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(defaultProps, props),
    render,
  });
}

export { Badge, badgeVariants, type BadgeProps };

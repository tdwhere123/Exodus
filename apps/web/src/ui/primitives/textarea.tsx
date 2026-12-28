import { Field as FieldPrimitive } from "@base-ui/react/field";
import { mergeProps } from "@base-ui/react/merge-props";
import type * as React from "react";

import { cn } from "../cn";

type TextareaProps = React.ComponentProps<"textarea"> & {
  size?: "sm" | "default" | "lg" | number;
  unstyled?: boolean;
};

function Textarea({
  className,
  size = "default",
  unstyled = false,
  rows,
  ...props
}: TextareaProps) {
  return (
    <span
      className={
        cn(
          !unstyled &&
            "relative inline-flex w-full rounded-(--ex-field-radius) border border-transparent bg-(--ex-surface) text-base text-(color:--ex-text) transition-shadow has-aria-invalid:ring-1 has-aria-invalid:ring-inset has-aria-invalid:ring-(--ex-error)/55 has-disabled:opacity-55 has-disabled:shadow-none sm:text-sm",
          className,
        ) || undefined
      }
      data-size={size}
      data-slot="textarea-control"
      data-unstyled={unstyled ? "" : undefined}
    >
      <FieldPrimitive.Control
        render={(defaultProps) => (
          <textarea
            className={cn(
              "field-sizing-content max-h-64 w-full rounded-[inherit] border-0 bg-transparent px-3 py-(--ex-textarea-inset) [--ex-textarea-inset:0.625rem] text-(color:--ex-text) outline-none placeholder:text-(color:--ex-text-muted) wrap-anywhere",
              rows === undefined && "min-h-[calc(3lh+2*var(--ex-textarea-inset))]",
              size === "sm" && "px-2.5 [--ex-textarea-inset:0.5rem]",
              size === "lg" && "[--ex-textarea-inset:0.75rem]",
            )}
            style={
              rows === undefined
                ? undefined
                : { minHeight: `calc(${rows}lh + 2 * var(--ex-textarea-inset))` }
            }
            data-slot="textarea"
            rows={rows}
            {...mergeProps(defaultProps, props)}
          />
        )}
      />
    </span>
  );
}

export { Textarea, type TextareaProps };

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
            "relative inline-flex w-full rounded-(--ex-radius-row) border border-(--ex-control-border) bg-(--ex-surface) text-base text-(color:--ex-text) shadow-(--ex-shadow-subtle) ring-(--ex-focus-ring)/25 transition-shadow has-focus-visible:border-(--ex-focus-ring) has-focus-visible:ring-2 has-focus-visible:ring-inset has-aria-invalid:border-(--ex-error)/50 has-focus-visible:has-aria-invalid:border-(--ex-error) has-focus-visible:has-aria-invalid:ring-(--ex-error)/20 has-disabled:opacity-64 has-disabled:shadow-none sm:text-sm",
          className,
        ) || undefined
      }
      data-size={size}
      data-slot="textarea-control"
    >
      <FieldPrimitive.Control
        render={(defaultProps) => (
          <textarea
            className={cn(
              "field-sizing-content max-h-64 w-full rounded-[inherit] bg-transparent px-3 py-1.5 text-(color:--ex-text) outline-none placeholder:text-(color:--ex-text-muted) wrap-anywhere",
              rows === undefined && "min-h-17.5 max-sm:min-h-20.5",
              size === "sm" && "px-2.5 py-1",
              size === "sm" && rows === undefined && "min-h-16.5 max-sm:min-h-19.5",
              size === "lg" && "py-2",
              size === "lg" && rows === undefined && "min-h-18.5 max-sm:min-h-21.5",
            )}
            style={
              rows === undefined
                ? undefined
                : {
                    minHeight: `calc(${rows}lh + 2 * (var(--spacing) * ${size === "sm" ? 1 : size === "lg" ? 2 : 1.5} - 1px))`,
                  }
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

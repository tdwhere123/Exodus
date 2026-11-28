import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";

import { cn } from "../cn";
import { Check, Minus } from "../icons";

const rootClassName =
  "relative inline-flex size-4.5 shrink-0 items-center justify-center rounded-(--ex-radius-control) border border-(--ex-control-border) bg-(--ex-surface) shadow-(--ex-shadow-subtle) outline-none transition-shadow focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-(--ex-focus-ring) aria-invalid:border-(--ex-error)/50 focus-visible:aria-invalid:outline-(--ex-error) data-disabled:opacity-64 sm:size-4";

const indicatorClassName =
  "-inset-px absolute flex items-center justify-center rounded-(--ex-radius-control) text-(color:--ex-action-fg) data-unchecked:hidden data-checked:bg-(--ex-action-bg) data-indeterminate:bg-(--ex-surface-subtle) data-indeterminate:text-(color:--ex-text)";

const variantClassNames = {
  default: "",
  contrast: "border-(--ex-text)/55",
};

type CheckboxVariant = keyof typeof variantClassNames;

function Checkbox({
  className,
  variant = "default",
  ...props
}: CheckboxPrimitive.Root.Props & { variant?: CheckboxVariant }) {
  return (
    <CheckboxPrimitive.Root
      className={cn(rootClassName, variantClassNames[variant], className)}
      data-slot="checkbox"
      {...props}
    >
      <CheckboxPrimitive.Indicator
        className={indicatorClassName}
        data-slot="checkbox-indicator"
        render={(indicatorProps, state) => (
          <span {...indicatorProps}>
            {state.indeterminate ? (
              <Minus aria-hidden className="size-3 text-current" weight="bold" />
            ) : (
              <Check aria-hidden className="size-3 text-current" weight="bold" />
            )}
          </span>
        )}
      />
    </CheckboxPrimitive.Root>
  );
}

// Checkbox geometry without a hidden input, for rows that act as the interactive control.
function CheckboxMark({
  checked,
  variant = "default",
}: {
  checked: boolean;
  variant?: CheckboxVariant;
}) {
  const state = checked ? { "data-checked": "" } : { "data-unchecked": "" };
  return (
    <span
      aria-hidden
      className={cn(rootClassName, variantClassNames[variant])}
      data-slot="checkbox"
      {...state}
    >
      <span className={indicatorClassName} data-slot="checkbox-indicator" {...state}>
        <Check aria-hidden className="size-3 text-current" weight="bold" />
      </span>
    </span>
  );
}

export { Checkbox, CheckboxMark };

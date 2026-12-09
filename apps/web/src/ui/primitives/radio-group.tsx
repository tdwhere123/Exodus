import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";

import { cn } from "../cn";

function RadioGroup({
  className,
  orientation = "vertical",
  ...props
}: RadioGroupPrimitive.Props & { orientation?: "vertical" | "horizontal" }) {
  return (
    <RadioGroupPrimitive
      aria-orientation={orientation}
      className={cn(
        "flex",
        orientation === "horizontal" ? "flex-row gap-4" : "flex-col gap-3",
        className,
      )}
      data-slot="radio-group"
      {...props}
    />
  );
}

function Radio({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      className={cn(
        "relative inline-flex size-4.5 shrink-0 items-center justify-center rounded-full border border-(--ex-control-border) bg-(--ex-surface) shadow-(--ex-shadow-subtle) outline-none transition-shadow focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-(--ex-focus-ring) aria-invalid:border-(--ex-error)/50 focus-visible:aria-invalid:outline-(--ex-error) data-disabled:opacity-64 sm:size-4",
        className,
      )}
      data-slot="radio"
      {...props}
    >
      <RadioPrimitive.Indicator
        className="-inset-px absolute flex size-4.5 items-center justify-center rounded-full before:size-2 before:rounded-full before:bg-(--ex-action-fg) data-unchecked:hidden data-checked:bg-(--ex-action-bg) sm:size-4 sm:before:size-1.5"
        data-slot="radio-indicator"
      />
    </RadioPrimitive.Root>
  );
}

export { RadioGroup, Radio, Radio as RadioGroupItem };

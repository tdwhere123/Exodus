import { Switch as SwitchPrimitive } from "@base-ui/react/switch";

import { cn } from "../cn";

function Switch({
  className,
  size = "default",
  mixed = false,
  ...props
}: SwitchPrimitive.Root.Props & { size?: "default" | "sm"; mixed?: boolean }) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center rounded-full border border-(--ex-border) p-0.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) data-checked:border-(--ex-action-bg) data-checked:bg-(--ex-action-bg) data-unchecked:bg-(--ex-surface-subtle) data-disabled:cursor-not-allowed data-disabled:opacity-64",
        className,
      )}
      data-size={size}
      data-slot="switch"
      data-mixed={mixed ? "" : undefined}
      {...(mixed ? { "aria-checked": "mixed" as const } : {})}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className="pointer-events-none block shrink-0 bg-(--ex-surface) shadow-(--ex-shadow-subtle) in-data-checked:bg-(--ex-action-fg)"
        data-slot="switch-thumb"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };

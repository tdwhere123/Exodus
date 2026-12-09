import { mergeProps } from "@base-ui/react/merge-props";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "../cn";
import { CaretDown, CaretUp } from "../icons";

const Select = SelectPrimitive.Root;

const selectTriggerVariants = cva(
  "relative inline-flex cursor-pointer select-none items-center justify-between gap-2 rounded-(--ex-field-radius) border border-transparent text-left text-base outline-none transition-colors data-disabled:pointer-events-none data-disabled:opacity-55 sm:text-sm pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      variant: {
        default:
          "w-full min-w-36 bg-(--ex-surface) text-(color:--ex-text) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) aria-invalid:ring-1 aria-invalid:ring-inset aria-invalid:ring-(--ex-error)/55 [&_svg:not([class*='text-'])]:text-(color:--ex-text-muted)",
        ghost:
          "border-transparent bg-transparent text-(color:--ex-text-muted) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) hover:bg-(--ex-hover-fill) hover:text-(color:--ex-text) data-pressed:bg-(--ex-hover-fill)",
      },
      size: {
        compact:
          "h-7 gap-1.5 rounded-(--ex-btn-radius-xs) px-3 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        default: "min-h-9 px-3.5 sm:min-h-8.5",
        lg: "min-h-10 rounded-(--ex-radius-card) px-4 sm:min-h-9.5",
        sm: "min-h-7.5 w-auto min-w-34 gap-1.5 rounded-(--ex-btn-radius-sm) px-3.5 sm:min-h-7.5",
        xs: "h-7 w-auto min-w-28 gap-1.5 rounded-(--ex-btn-radius-xs) px-3 text-xs [&_svg:not([class*='size-'])]:size-3.5",
      },
    },
  },
);

function SelectTrigger({
  className,
  size = "default",
  variant = "default",
  children,
  icon,
  ...props
}: SelectPrimitive.Trigger.Props &
  VariantProps<typeof selectTriggerVariants> & { icon?: React.ReactNode }) {
  return (
    <SelectPrimitive.Trigger
      className={cn(selectTriggerVariants({ size, variant }), className)}
      data-slot="select-trigger"
      data-variant={variant ?? "default"}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon data-slot="select-icon">
        {icon ?? (
          <CaretDown
            aria-hidden
            data-slot="select-caret"
            emphasis="subtle"
            className="-me-0.5 size-3.5"
          />
        )}
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

function SelectButton({
  className,
  size = "default",
  children,
  render,
  ...props
}: useRender.ComponentProps<"button"> & Pick<VariantProps<typeof selectTriggerVariants>, "size">) {
  const defaultProps = {
    className: cn(selectTriggerVariants({ size }), className),
    "data-slot": "select-trigger",
    "data-variant": "default",
    type: render ? undefined : ("button" as const),
  };
  return useRender({
    defaultTagName: "button",
    props: {
      ...mergeProps<"button">(defaultProps, props),
      children: (
        <>
          <span className="min-w-0 flex-1 truncate text-left">{children}</span>
          <CaretDown aria-hidden emphasis="subtle" className="-me-0.5 size-3.5 shrink-0" />
        </>
      ),
    },
    render,
  });
}

function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return (
    <SelectPrimitive.Value
      className={cn("flex-1 truncate data-placeholder:text-(color:--ex-text-muted)", className)}
      data-slot="select-value"
      {...props}
    />
  );
}

function SelectPopup({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset = 0,
  alignItemWithTrigger = true,
  matchTriggerWidth = true,
  anchor,
  ...props
}: SelectPrimitive.Popup.Props & {
  side?: SelectPrimitive.Positioner.Props["side"];
  sideOffset?: SelectPrimitive.Positioner.Props["sideOffset"];
  align?: SelectPrimitive.Positioner.Props["align"];
  alignOffset?: SelectPrimitive.Positioner.Props["alignOffset"];
  alignItemWithTrigger?: SelectPrimitive.Positioner.Props["alignItemWithTrigger"];
  matchTriggerWidth?: boolean;
  anchor?: SelectPrimitive.Positioner.Props["anchor"];
}) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        align={align}
        alignItemWithTrigger={alignItemWithTrigger}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-50 select-none"
        data-slot="select-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <SelectPrimitive.Popup
          className="origin-(--transform-origin) rounded-(--ex-radius-row) border text-(color:--ex-text) outline-none"
          data-slot="select-popup"
          {...props}
        >
          <SelectPrimitive.ScrollUpArrow
            className="flex h-6 w-full cursor-default items-center justify-center bg-(--ex-surface)/85 text-(color:--ex-text-muted)"
            data-slot="select-scroll-up-arrow"
          >
            <CaretUp aria-hidden className="size-3.5" />
          </SelectPrimitive.ScrollUpArrow>
          <div
            className={cn(
              "relative h-full rounded-[inherit]",
              matchTriggerWidth && "min-w-(--anchor-width)",
            )}
          >
            <SelectPrimitive.List
              className={cn("max-h-(--available-height) overflow-y-auto p-1", className)}
              data-slot="select-list"
            >
              {children}
            </SelectPrimitive.List>
          </div>
          <SelectPrimitive.ScrollDownArrow
            className="flex h-6 w-full cursor-default items-center justify-center bg-(--ex-surface)/85 text-(color:--ex-text-muted)"
            data-slot="select-scroll-down-arrow"
          >
            <CaretDown aria-hidden className="size-3.5" />
          </SelectPrimitive.ScrollDownArrow>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

function SelectItem({
  className,
  children,
  hideIndicator: _hideIndicator = false,
  ...props
}: SelectPrimitive.Item.Props & {
  hideIndicator?: boolean;
}) {
  return (
    <SelectPrimitive.Item
      className={cn(
        "flex min-h-8 cursor-pointer items-center rounded-(--ex-radius-control) px-2 py-1 text-base text-(color:--ex-text) outline-none data-selected:bg-(--ex-selected-fill) data-highlighted:bg-(--ex-hover-fill) data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-disabled:opacity-64 sm:min-h-7 sm:text-sm [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className,
      )}
      data-slot="select-item"
      {...props}
    >
      <SelectPrimitive.ItemText
        className="min-w-0 flex-1 [&_svg:not([class*='text-'])]:text-(color:--ex-text-muted)"
        data-slot="select-item-text"
      >
        {children}
      </SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

function SelectGroup(props: SelectPrimitive.Group.Props) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />;
}

function SelectGroupLabel(props: SelectPrimitive.GroupLabel.Props) {
  return (
    <SelectPrimitive.GroupLabel
      className="px-2 py-1.5 font-medium text-(color:--ex-text-muted) text-xs"
      data-slot="select-group-label"
      {...props}
    />
  );
}

export {
  Select,
  SelectTrigger,
  SelectButton,
  SelectValue,
  SelectPopup,
  SelectPopup as SelectContent,
  SelectItem,
  SelectGroup,
  SelectGroupLabel,
};

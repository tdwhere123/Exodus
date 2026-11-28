import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "../cn";
import { Input, type InputProps } from "./input";

const inputGroupVariants = cva(
  "relative inline-flex w-full min-w-0 items-center rounded-(--ex-radius-row) border text-base text-(color:--ex-text) ring-(--ex-focus-ring)/25 transition-shadow has-[input:focus-visible,textarea:focus-visible]:border-(--ex-focus-ring) has-[input:focus-visible,textarea:focus-visible]:ring-2 has-[input:focus-visible,textarea:focus-visible]:ring-inset has-[input[aria-invalid],textarea[aria-invalid]]:border-(--ex-error)/50 has-[textarea]:h-auto has-data-[align=block-end]:h-auto has-data-[align=block-start]:h-auto has-data-[align=block-end]:flex-col has-data-[align=block-start]:flex-col has-[input:disabled,textarea:disabled]:opacity-64 sm:text-sm *:[[data-slot=input-control],[data-slot=textarea-control]]:contents has-data-[align=inline-start]:**:[input]:ps-2 has-data-[align=inline-end]:**:[input]:pe-2 has-data-[align=block-end]:**:[input]:pt-1.5 has-data-[align=block-start]:**:[input]:pb-1.5 **:[textarea]:min-h-20.5 **:[textarea]:resize-none **:[textarea]:py-3",
  {
    defaultVariants: {
      variant: "default",
      size: "default",
    },
    variants: {
      size: {
        default: null,
        lg: "h-9",
      },
      variant: {
        default: "border-(--ex-control-border) bg-(--ex-surface) shadow-(--ex-shadow-subtle)",
        popover:
          "rounded-2xl border-(--ex-border) has-[input:focus-visible,textarea:focus-visible]:ring-0 has-[input:focus-visible,textarea:focus-visible]:border-(--ex-control-border)",
        ghost:
          "border-transparent bg-transparent shadow-none hover:bg-(--ex-hover-fill) has-[input:focus-visible,textarea:focus-visible]:bg-(--ex-surface)",
      },
    },
  },
);

function InputGroup({
  className,
  variant = "default",
  size,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof inputGroupVariants>) {
  return (
    <div
      className={cn(inputGroupVariants({ variant, size }), className)}
      data-slot="input-group"
      data-variant={variant}
      role="group"
      {...props}
    />
  );
}

const inputGroupAddonVariants = cva(
  "flex h-auto cursor-text select-none items-center justify-center gap-2 leading-none text-(color:--ex-text-muted) in-[[data-slot=input-group]:has([data-slot=input-control],[data-slot=textarea-control])]:[&_svg:not([class*='size-'])]:size-4",
  {
    defaultVariants: {
      align: "inline-start",
    },
    compoundVariants: [
      {
        align: "inline-end",
        inset: "pill",
        className: "me-0 gap-0.5 pe-1",
      },
      {
        align: "inline-start",
        inset: "pill",
        className: "ms-0 gap-0.5 ps-1",
      },
    ],
    variants: {
      inset: {
        default: null,
        pill: "[&_button]:rounded-full",
      },
      align: {
        "block-end": "order-last w-full justify-start px-3 pb-3",
        "block-start": "order-first w-full justify-start px-3 pt-3",
        "inline-end": "order-last pe-2.5",
        "inline-start": "order-first ps-2.5",
      },
    },
  },
);

function InputGroupAddon({
  className,
  align = "inline-start",
  inset,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof inputGroupAddonVariants>) {
  return (
    <div
      className={cn(inputGroupAddonVariants({ align, inset }), className)}
      data-align={align}
      data-slot="input-group-addon"
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement;
        const isInteractive = target.closest(
          "button, a, input, select, textarea, [role='button'], [role='combobox'], [role='listbox'], [data-slot='select-trigger']",
        );
        if (isInteractive) return;
        e.preventDefault();
        const parent = e.currentTarget.parentElement;
        const input = parent?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
          "input, textarea",
        );
        if (input && !parent?.querySelector("input:focus, textarea:focus")) {
          input.focus();
        }
      }}
      {...props}
    />
  );
}

function InputGroupInput({ className, ...props }: InputProps) {
  return <Input className={className} unstyled {...props} />;
}

export { InputGroup, InputGroupAddon, InputGroupInput };

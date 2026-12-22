import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "../cn";

const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-(--ex-btn-radius-md) border border-transparent font-medium text-base outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-55 aria-disabled:cursor-not-allowed aria-disabled:opacity-55 sm:text-sm pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 [&:not([class*='size-'])_svg:first-child]:-ms-0.5 [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        compact:
          "h-7 gap-1.5 rounded-(--ex-btn-radius-xs) px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-9 rounded-(--ex-btn-radius-md) px-4 sm:h-8.5",
        icon: "size-9 rounded-(--ex-btn-radius-md) sm:size-8.5",
        "icon-lg": "size-10 rounded-(--ex-radius-card) sm:size-9.5",
        "icon-micro":
          "size-5 rounded-(--ex-btn-radius-micro) p-0 [&_svg:not([class*='size-'])]:size-3",
        "icon-tiny":
          "size-4 rounded-(--ex-radius-control) p-0 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8 rounded-(--ex-btn-radius-sm) sm:size-7.5",
        "icon-sm-pill": "size-8 rounded-full sm:size-7.5",
        "icon-xl":
          "size-11 rounded-(--ex-btn-radius-xl) sm:size-10.5 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
        "icon-xs":
          "size-7 rounded-(--ex-btn-radius-xs) sm:size-6.5 not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-4 sm:not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 rounded-(--ex-btn-radius-block) px-4.5 sm:h-9.5",
        "command-footer":
          "h-auto gap-1.5 rounded-(--ex-btn-radius-xs) px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        micro:
          "h-5.5 gap-1 rounded-(--ex-btn-radius-micro) px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3",
        multiline:
          "min-h-9 rounded-(--ex-btn-radius-block) px-3.5 py-1.5 whitespace-normal sm:min-h-8.5",
        sm: "h-7.5 gap-1.5 rounded-(--ex-btn-radius-sm) px-3.5 text-sm sm:text-xs [&_svg:not([class*='size-'])]:size-4 sm:[&_svg:not([class*='size-'])]:size-3.5",
        "sm-pill": "h-7.5 gap-1.5 rounded-full px-3.5 sm:h-7.5",
        "sm-multiline":
          "min-h-8 gap-1.5 rounded-(--ex-btn-radius-block) px-3 py-1 whitespace-normal sm:min-h-7.5",
        xl: "h-11 rounded-(--ex-btn-radius-xl) px-5 text-lg sm:h-10.5 sm:text-base [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
        xs: "h-7 gap-1.5 rounded-(--ex-btn-radius-xs) px-3 text-xs [&_svg:not([class*='size-'])]:size-3.5",
      },
      variant: {
        default: "bg-(--ex-action-bg) text-(color:--ex-action-fg)",
        destructive:
          "bg-(--ex-error) text-(color:--ex-action-fg) shadow-(--ex-shadow-subtle) hover:opacity-92 data-pressed:opacity-92",
        "destructive-outline":
          "border-(--ex-error)/35 bg-(--ex-surface) text-(color:--ex-error) hover:bg-(--ex-error)/8 data-pressed:bg-(--ex-error)/12",
        ghost:
          "border-transparent bg-transparent text-(color:--ex-text) hover:bg-(--ex-hover-fill) data-pressed:bg-(--ex-hover-fill) aria-[pressed=true]:bg-(--ex-selected-fill) aria-[pressed=true]:text-(color:--ex-text)",
        "ghost-muted":
          "border-transparent bg-transparent text-(color:--ex-text-muted) hover:bg-(--ex-hover-fill) hover:text-(color:--ex-text) data-pressed:bg-(--ex-hover-fill) aria-[pressed=true]:bg-(--ex-selected-fill) aria-[pressed=true]:text-(color:--ex-text)",
        "text-muted":
          "border-transparent bg-transparent text-(color:--ex-text-muted) hover:text-(color:--ex-text) data-pressed:bg-(--ex-hover-fill)",
        "ghost-destructive":
          "border-transparent bg-transparent text-(color:--ex-text-muted) hover:bg-(--ex-hover-fill) hover:text-(color:--ex-error) data-pressed:bg-(--ex-hover-fill)",
        glass:
          "rounded-(--ex-btn-radius-sm) border-(--ex-border) bg-(--ex-surface)/85 text-(color:--ex-text) shadow-(--ex-shadow-subtle) backdrop-blur-md hover:border-(--ex-control-border)",
        link: "border-transparent bg-transparent text-(color:--ex-accent) underline-offset-4 hover:underline data-pressed:underline",
        outline: "bg-(--ex-surface) text-(color:--ex-text)",
        secondary: "bg-(--ex-surface-subtle) text-(color:--ex-text)",
        "warning-outline":
          "border-(--ex-warning)/35 bg-(--ex-warning)/10 text-(color:--ex-warning) hover:bg-(--ex-warning)/18 data-pressed:bg-(--ex-warning)/24",
      },
    },
  },
);

type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;

interface ButtonProps extends useRender.ComponentProps<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

function Button({ className, variant, size, render, ...props }: ButtonProps) {
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>["type"] = render
    ? undefined
    : "button";

  const defaultProps = {
    className: cn(buttonVariants({ className, size, variant })),
    "data-slot": "button",
    "data-variant": variant ?? "default",
    type: typeValue,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

const inlineButtonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-64",
  {
    defaultVariants: { tone: "default" },
    variants: {
      touchTarget: {
        padded: "pointer-coarse:min-h-11 pointer-coarse:px-1.5",
      },
      tone: {
        default: "text-(color:--ex-text)",
        muted: "text-(color:--ex-text-muted) hover:text-(color:--ex-text)",
        destructive: "text-(color:--ex-error)/85 hover:text-(color:--ex-error)",
        picker:
          "gap-1 text-(color:--ex-text) decoration-from-font underline-offset-4 data-popup-open:underline",
      },
    },
  },
);

function InlineButton({
  className,
  tone,
  touchTarget,
  render,
  ...props
}: useRender.ComponentProps<"button"> & VariantProps<typeof inlineButtonVariants>) {
  const defaultProps = {
    className: cn(inlineButtonVariants({ tone, touchTarget }), className),
    "data-slot": "inline-button",
    type: render ? undefined : ("button" as const),
  };
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

export {
  Button,
  InlineButton,
  buttonVariants,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
};

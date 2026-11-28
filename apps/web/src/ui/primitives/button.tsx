import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "../cn";

const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-(--ex-radius-control) border font-medium text-base outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-64 aria-disabled:cursor-not-allowed aria-disabled:opacity-64 sm:text-sm pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        compact:
          "h-7 gap-1 rounded-(--ex-radius-control) px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-9 px-3 sm:h-8",
        icon: "size-9 sm:size-8",
        "icon-lg": "size-10 sm:size-9",
        "icon-micro":
          "size-5 rounded-(--ex-radius-control) p-0 [&_svg:not([class*='size-'])]:size-3",
        "icon-tiny": "size-4 p-0 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8 sm:size-7",
        "icon-sm-pill": "size-8 rounded-full sm:size-7",
        "icon-xl":
          "size-11 sm:size-10 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
        "icon-xs":
          "size-7 sm:size-6 not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-4 sm:not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 px-3.5 sm:h-9",
        micro:
          "h-5 gap-1 rounded-(--ex-radius-control) px-1.5 text-xs [&_svg:not([class*='size-'])]:size-3",
        multiline: "min-h-9 px-3 py-1.5 whitespace-normal sm:min-h-8",
        sm: "h-8 gap-1.5 px-2.5 sm:h-7",
        "sm-pill": "h-8 gap-1.5 rounded-full px-2.5 sm:h-7",
        "sm-multiline": "min-h-8 gap-1.5 px-2.5 py-1 whitespace-normal sm:min-h-7",
        xl: "h-11 px-4 text-lg sm:h-10 sm:text-base [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
        xs: "h-7 gap-1 px-2 text-sm sm:h-6 sm:text-xs [&_svg:not([class*='size-'])]:size-4 sm:[&_svg:not([class*='size-'])]:size-3.5",
      },
      variant: {
        default:
          "border-(--ex-action-bg) bg-(--ex-action-bg) text-(color:--ex-action-fg) shadow-(--ex-shadow-subtle) hover:opacity-90 data-pressed:opacity-90",
        destructive:
          "border-(--ex-error) bg-(--ex-error) text-(color:--ex-action-fg) shadow-(--ex-shadow-subtle) hover:opacity-90 data-pressed:opacity-90",
        "destructive-outline":
          "border-(--ex-error)/40 bg-(--ex-surface) text-(color:--ex-error) shadow-(--ex-shadow-subtle) hover:bg-(--ex-error)/8 data-pressed:bg-(--ex-error)/12",
        ghost:
          "border-transparent text-(color:--ex-text) hover:bg-(--ex-hover-fill) data-pressed:bg-(--ex-hover-fill)",
        "ghost-muted":
          "border-transparent text-(color:--ex-text-muted) hover:bg-(--ex-hover-fill) hover:text-(color:--ex-text) data-pressed:bg-(--ex-hover-fill)",
        "ghost-destructive":
          "border-transparent text-(color:--ex-text-muted) hover:bg-(--ex-hover-fill) hover:text-(color:--ex-error) data-pressed:bg-(--ex-hover-fill)",
        glass:
          "rounded-full border-(--ex-border) bg-(--ex-surface)/85 text-(color:--ex-text) shadow-(--ex-shadow-subtle) backdrop-blur-md hover:border-(--ex-control-border)",
        link: "border-transparent text-(color:--ex-accent) underline-offset-4 hover:underline data-pressed:underline",
        outline:
          "border-(--ex-control-border) bg-(--ex-surface) text-(color:--ex-text) shadow-(--ex-shadow-subtle) hover:bg-(--ex-surface-subtle) data-pressed:bg-(--ex-surface-subtle)",
        secondary:
          "border-transparent bg-(--ex-surface-subtle) text-(color:--ex-text) hover:opacity-90 data-pressed:opacity-80",
        "warning-outline":
          "border-(--ex-warning)/40 bg-(--ex-warning)/10 text-(color:--ex-warning) shadow-(--ex-shadow-subtle) hover:bg-(--ex-warning)/18 data-pressed:bg-(--ex-warning)/24",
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

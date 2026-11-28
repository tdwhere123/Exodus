import { Input as InputPrimitive } from "@base-ui/react/input";
import type * as React from "react";

import { cn } from "../cn";

type InputProps = Omit<InputPrimitive.Props & React.RefAttributes<HTMLInputElement>, "size"> & {
  size?: "sm" | "compact" | "default" | "lg" | number;
  font?: "default" | "mono";
  unstyled?: boolean;
  nativeInput?: boolean;
};

function Input({
  className,
  size = "default",
  font = "default",
  unstyled = false,
  nativeInput = false,
  ...props
}: InputProps) {
  const inputClassName = cn(
    "h-8.5 w-full min-w-0 rounded-[inherit] bg-transparent px-3 leading-8.5 text-(color:--ex-text) outline-none placeholder:text-(color:--ex-text-muted) sm:h-7.5 sm:leading-7.5",
    size === "compact" && "h-7 px-2.5 text-xs leading-7 sm:h-7 sm:leading-7",
    size === "sm" && "h-7.5 px-2.5 leading-7.5 sm:h-6.5 sm:leading-6.5",
    size === "lg" && "h-9.5 leading-9.5 sm:h-8.5 sm:leading-8.5",
    props.type === "file" &&
      "text-(color:--ex-text-muted) file:me-3 file:bg-transparent file:font-medium file:text-(color:--ex-text) file:text-sm",
  );
  let inputElement: React.ReactElement;

  if (nativeInput) {
    const { style, onValueChange: _onValueChange, ...nativeInputProps } = props;
    const nativeStyle = typeof style === "function" ? undefined : style;

    inputElement = (
      <input
        className={inputClassName}
        data-slot="input"
        size={typeof size === "number" ? size : undefined}
        style={nativeStyle}
        {...(nativeInputProps as React.ComponentProps<"input">)}
      />
    );
  } else {
    inputElement = (
      <InputPrimitive
        className={inputClassName}
        data-slot="input"
        size={typeof size === "number" ? size : undefined}
        {...props}
      />
    );
  }

  return (
    <span
      className={
        cn(
          !unstyled &&
            "relative inline-flex w-full rounded-(--ex-radius-row) border border-(--ex-control-border) bg-(--ex-surface) text-base text-(color:--ex-text) shadow-(--ex-shadow-subtle) ring-(--ex-focus-ring)/25 transition-shadow has-focus-visible:border-(--ex-focus-ring) has-focus-visible:ring-2 has-focus-visible:ring-inset has-aria-invalid:border-(--ex-error)/50 has-focus-visible:has-aria-invalid:border-(--ex-error) has-focus-visible:has-aria-invalid:ring-(--ex-error)/20 has-disabled:opacity-64 has-disabled:shadow-none sm:text-sm",
          !unstyled && size === "compact" && "rounded-(--ex-radius-control)",
          font === "mono" && "font-mono tabular-nums",
          className,
        ) || undefined
      }
      data-size={size}
      data-slot="input-control"
    >
      {inputElement}
    </span>
  );
}

export { Input, type InputProps };

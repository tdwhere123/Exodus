import { Input as InputPrimitive } from "@base-ui/react/input";
import type * as React from "react";

import { cn } from "../cn";

type InputProps = Omit<InputPrimitive.Props & React.RefAttributes<HTMLInputElement>, "size"> & {
  size?: "sm" | "compact" | "default" | "lg" | "menu-search" | number;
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
    "h-8.5 w-full min-w-0 rounded-[inherit] border-0 bg-transparent px-3 leading-8.5 text-(color:--ex-text) outline-none placeholder:text-(color:--ex-text-muted) sm:h-8 sm:leading-8",
    size === "compact" && "h-7.5 px-3 text-xs leading-7.5 sm:h-7.5 sm:leading-7.5",
    size === "sm" && "h-7.5 px-3 leading-7.5 sm:h-7 sm:leading-7",
    size === "menu-search" && "h-6.5 ps-5 font-sans leading-6.5 sm:h-6.5 sm:leading-6.5",
    size === "lg" && "h-9.5 leading-9.5 sm:h-9 sm:leading-9",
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
            "relative inline-flex w-full rounded-(--ex-field-radius) border border-transparent bg-(--ex-surface) text-base text-(color:--ex-text) transition-shadow has-aria-invalid:ring-1 has-aria-invalid:ring-inset has-aria-invalid:ring-(--ex-error)/55 has-disabled:opacity-55 has-disabled:shadow-none sm:text-sm",
          !unstyled && size === "compact" && "rounded-(--ex-field-radius-sm)",
          size === "menu-search" && "rounded-none bg-transparent text-sm",
          font === "mono" && "font-mono tabular-nums",
          className,
        ) || undefined
      }
      data-size={size}
      data-slot="input-control"
      data-unstyled={unstyled ? "" : undefined}
    >
      {inputElement}
    </span>
  );
}

export { Input, type InputProps };

import type { ReactNode } from "react";

import { cn } from "../cn";
import "./form.css";

export type FormRowLayout = "horizontal" | "stacked";

export interface FormRowProps {
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly control?: ReactNode;
  readonly layout?: FormRowLayout;
  /** Navigable rows render as one button; their `control` must stay non-interactive (value, chevron). */
  readonly interactive?: boolean;
  readonly onClick?: () => void;
  /** Associates the label with a control rendered in `control`; ignored on interactive rows. */
  readonly htmlFor?: string;
  readonly disabled?: boolean;
  readonly className?: string;
}

export function FormRow({
  label,
  description,
  control,
  layout = "horizontal",
  interactive = false,
  onClick,
  htmlFor,
  disabled = false,
  className,
}: FormRowProps) {
  const labelNode =
    htmlFor && !interactive ? (
      <label htmlFor={htmlFor} data-slot="form-row-label">
        {label}
      </label>
    ) : (
      <span data-slot="form-row-label">{label}</span>
    );
  const content = (
    <>
      <span data-slot="form-row-text">
        {labelNode}
        {description ? <span data-slot="form-row-description">{description}</span> : null}
      </span>
      {control ? <span data-slot="form-row-control">{control}</span> : null}
    </>
  );
  const shared = {
    "data-slot": "form-row",
    "data-layout": layout,
    "data-disabled": disabled ? "" : undefined,
    className: cn(className),
  } as const;

  if (interactive) {
    return (
      <button type="button" data-interactive="" disabled={disabled} onClick={onClick} {...shared}>
        {content}
      </button>
    );
  }
  return <div {...shared}>{content}</div>;
}

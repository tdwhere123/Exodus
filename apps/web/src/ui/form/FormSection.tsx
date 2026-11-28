import { useId, type ComponentProps, type ReactNode } from "react";

import { cn } from "../cn";
import "./form.css";

export interface FormSectionProps extends Omit<ComponentProps<"section">, "title"> {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
}

/** Quiet editorial settings section: a semibold title, one optional line of context, then rows. */
export function FormSection({
  title,
  description,
  action,
  className,
  children,
  ...props
}: FormSectionProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      data-slot="form-section"
      className={cn(className)}
      {...props}
    >
      <header data-slot="form-section-header">
        <div data-slot="form-section-heading">
          <h2 id={titleId} data-slot="form-section-title">
            {title}
          </h2>
          {description ? <p data-slot="form-section-description">{description}</p> : null}
        </div>
        {action ? <div data-slot="form-section-action">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

import { useId, type ReactNode } from "react";
import { CaretUp, DotsThree, Plus } from "../icons";
import "./integrations.css";

export function IntegrationGrid({ children }: { children: ReactNode }) {
  return <div data-slot="integration-grid">{children}</div>;
}

/** The editor follows its row and uses the full width, even in a two-column catalog. */
export function IntegrationItem({
  icon,
  title,
  description,
  label,
  installed,
  open,
  disabled,
  onToggle,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  label: string;
  installed: boolean;
  open: boolean;
  disabled?: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  const panel = useId();
  const Action = open ? CaretUp : installed ? DotsThree : Plus;
  return (
    <>
      <button
        type="button"
        data-slot="integration-item"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        disabled={disabled}
        onClick={onToggle}
      >
        <span data-slot="integration-mark">{icon}</span>
        <span>
          <strong>{title}</strong>
          <small>{description}</small>
        </span>
        <Action size={installed && !open ? 18 : 15} aria-hidden />
      </button>
      {open && (
        <div data-slot="integration-detail" id={panel}>
          {children}
        </div>
      )}
    </>
  );
}

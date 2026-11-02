import type { ButtonHTMLAttributes, ReactNode } from "react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "danger";
  children: ReactNode;
};

export function Button({
  variant = "primary",
  children,
  style,
  ...rest
}: Props): React.ReactElement {
  const bg =
    variant === "primary"
      ? "var(--ex-color-accent)"
      : variant === "danger"
        ? "var(--ex-color-danger)"
        : "transparent";
  const fg =
    variant === "ghost" ? "var(--ex-color-text)" : "var(--ex-color-accent-fg)";
  return (
    <button
      type="button"
      {...rest}
      style={{
        background: bg,
        color: fg,
        border:
          variant === "ghost" ? "1px solid var(--ex-color-border)" : "1px solid transparent",
        borderRadius: "var(--ex-radius-sm)",
        padding: "6px 12px",
        cursor: rest.disabled ? "not-allowed" : "pointer",
        opacity: rest.disabled ? 0.55 : 1,
        ...style,
      }}
    >
      {children}
    </button>
  );
}

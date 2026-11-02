import type { ReactNode } from "react";

export function Badge({ children }: { children: ReactNode }): React.ReactElement {
  return (
    <span
      style={{
        display: "inline-block",
        padding: "1px 6px",
        borderRadius: "var(--ex-radius-sm)",
        background: "var(--ex-color-surface-2)",
        border: "1px solid var(--ex-color-border)",
        fontSize: 11,
        color: "var(--ex-color-text-muted)",
      }}
    >
      {children}
    </span>
  );
}

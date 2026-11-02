import type { ReactNode } from "react";

export function Panel({
  title,
  actions,
  children,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}): React.ReactElement {
  return (
    <section
      style={{
        background: "var(--ex-color-surface)",
        border: "1px solid var(--ex-color-border)",
        borderRadius: "var(--ex-radius-md)",
        overflow: "hidden",
      }}
    >
      {(title || actions) && (
        <header
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "10px 12px",
            borderBottom: "1px solid var(--ex-color-border)",
            background: "var(--ex-color-surface-2)",
          }}
        >
          <div style={{ fontWeight: 600 }}>{title}</div>
          <div>{actions}</div>
        </header>
      )}
      <div style={{ padding: 12 }}>{children}</div>
    </section>
  );
}

import type { ReactNode } from "react";
import { Button } from "./Button";

type Props = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
};

/** Narrow-screen inspector drawer. */
export function Drawer({ open, title, onClose, children }: Props): React.ReactElement | null {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 40,
        display: "flex",
        justifyContent: "flex-end",
        background: "rgba(0,0,0,0.35)",
      }}
    >
      <button
        type="button"
        aria-label="关闭遮罩"
        onClick={onClose}
        style={{
          flex: 1,
          border: "none",
          background: "transparent",
          cursor: "default",
        }}
      />
      <aside
        style={{
          width: "min(400px, 100%)",
          height: "100%",
          background: "var(--ex-color-surface)",
          boxShadow: "var(--ex-shadow-drawer)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <header
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 14px",
            borderBottom: "1px solid var(--ex-color-border)",
          }}
        >
          <strong>{title}</strong>
          <Button variant="ghost" onClick={onClose} aria-label="关闭检查器">
            关闭
          </Button>
        </header>
        <div style={{ overflow: "auto", padding: 12, flex: 1 }}>{children}</div>
      </aside>
    </div>
  );
}

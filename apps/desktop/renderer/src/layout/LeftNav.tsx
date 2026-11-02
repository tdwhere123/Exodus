import { setUiState, useUiState, type NavId } from "../state/uiStore";

const ITEMS: { id: NavId; label: string }[] = [
  { id: "inbox", label: "收件/待办" },
  { id: "agents", label: "代理" },
  { id: "rooms", label: "会话" },
  { id: "work-items", label: "工作项" },
  { id: "approvals", label: "批准中心" },
  { id: "artifacts", label: "产物" },
  { id: "automation", label: "自动化" },
  { id: "workspaces", label: "工作区" },
  { id: "settings", label: "设置/诊断" },
  { id: "setup", label: "首次设置" },
];

export function LeftNav(): React.ReactElement {
  const ui = useUiState();
  return (
    <nav
      aria-label="主导航"
      style={{
        width: "var(--ex-sidebar-width)",
        minWidth: 240,
        maxWidth: 280,
        borderRight: "1px solid var(--ex-color-border)",
        background: "var(--ex-color-surface)",
        padding: "8px 0",
        overflow: "auto",
      }}
    >
      {ITEMS.map((item) => {
        const active = ui.nav === item.id;
        return (
          <button
            key={item.id}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => setUiState({ nav: item.id, selectedId: null, demoStateKey: "default" })}
            style={{
              display: "block",
              width: "100%",
              textAlign: "left",
              padding: "10px 16px",
              border: "none",
              borderLeft: active
                ? "3px solid var(--ex-color-accent)"
                : "3px solid transparent",
              background: active ? "var(--ex-color-surface-2)" : "transparent",
              color: "var(--ex-color-text)",
              cursor: "pointer",
            }}
          >
            {item.label}
          </button>
        );
      })}
    </nav>
  );
}

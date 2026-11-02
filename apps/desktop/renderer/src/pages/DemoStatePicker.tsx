import { setUiState, useUiState } from "../state/uiStore";

/** Review-only control to jump §18.3 states in the prototype. */
export function DemoStatePicker({
  options,
}: {
  options: { key: string; label: string }[];
}): React.ReactElement {
  const ui = useUiState();
  return (
    <label style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <span className="ex-muted" style={{ fontSize: 12 }}>
        状态演示（假数据）
      </span>
      <select
        value={ui.demoStateKey}
        aria-label="选择演示状态"
        onChange={(e) => setUiState({ demoStateKey: e.target.value })}
        style={{
          padding: "4px 8px",
          borderRadius: "var(--ex-radius-sm)",
          border: "1px solid var(--ex-color-border)",
          background: "var(--ex-color-surface)",
          color: "var(--ex-color-text)",
        }}
      >
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

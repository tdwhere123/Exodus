import type { ReactNode, KeyboardEvent } from "react";

export type ListItem = {
  id: string;
  primary: ReactNode;
  secondary?: ReactNode;
};

type Props = {
  items: ListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  label: string;
};

export function List({ items, selectedId, onSelect, label }: Props): React.ReactElement {
  function move(delta: number): void {
    const idx = items.findIndex((i) => i.id === selectedId);
    const base = idx < 0 ? 0 : idx;
    const next = items[Math.min(items.length - 1, Math.max(0, base + delta))];
    if (next) onSelect(next.id);
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>): void {
    if (e.nativeEvent.isComposing || e.key === "Process") return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Enter" || e.key === " ") {
      if (selectedId) {
        e.preventDefault();
        onSelect(selectedId);
      }
    }
  }

  return (
    <ul
      role="listbox"
      aria-label={label}
      tabIndex={0}
      onKeyDown={onKeyDown}
      style={{ listStyle: "none", margin: 0, padding: 0 }}
    >
      {items.map((item) => {
        const selected = item.id === selectedId;
        return (
          <li key={item.id} role="option" aria-selected={selected}>
            <button
              type="button"
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(item.id)}
              onKeyDown={onKeyDown}
              style={{
                width: "100%",
                textAlign: "left",
                padding: "10px 12px",
                border: "none",
                borderBottom: "1px solid var(--ex-color-border)",
                background: selected ? "var(--ex-color-surface-2)" : "transparent",
                color: "var(--ex-color-text)",
                cursor: "pointer",
              }}
            >
              <div className="ex-wrap-cjk">{item.primary}</div>
              {item.secondary ? (
                <div className="ex-muted" style={{ fontSize: 12, marginTop: 2 }}>
                  {item.secondary}
                </div>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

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
  function onKeyDown(e: KeyboardEvent<HTMLUListElement>): void {
    if (e.nativeEvent.isComposing) return;
    const idx = items.findIndex((i) => i.id === selectedId);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = items[Math.min(items.length - 1, Math.max(0, idx + 1))];
      if (next) onSelect(next.id);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const next = items[Math.max(0, idx <= 0 ? 0 : idx - 1)];
      if (next) onSelect(next.id);
    } else if (e.key === "Enter" || e.key === " ") {
      if (selectedId) onSelect(selectedId);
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
              onClick={() => onSelect(item.id)}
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

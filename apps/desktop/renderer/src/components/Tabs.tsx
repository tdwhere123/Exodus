type Tab = { id: string; label: string };

type Props = {
  tabs: Tab[];
  value: string;
  onChange: (id: string) => void;
};

export function Tabs({ tabs, value, onChange }: Props): React.ReactElement {
  return (
    <div role="tablist" aria-label="分区" style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
      {tabs.map((t) => {
        const selected = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(t.id)}
            style={{
              padding: "6px 10px",
              borderRadius: "var(--ex-radius-sm)",
              border: selected
                ? "1px solid var(--ex-color-accent)"
                : "1px solid var(--ex-color-border)",
              background: selected ? "var(--ex-color-surface)" : "transparent",
              color: "var(--ex-color-text)",
              cursor: "pointer",
            }}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

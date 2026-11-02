import { Badge, List, Panel, StatusChip } from "../components";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { DemoStatePicker } from "./DemoStatePicker";
import { setUiState, useUiState } from "../state/uiStore";

const OPTIONS = [
  { key: "default", label: "默认" },
  { key: "waiting-approval", label: "等待批准" },
  { key: "waiting-peer", label: "等待同伴" },
  { key: "waiting-resource", label: "等待资源" },
  { key: "unknown-side-effect", label: "未知副作用" },
  { key: "failed", label: "失败" },
];

function tone(
  s: string,
): "pending" | "warning" | "error" | "available" {
  if (s === "failed" || s === "unknown-side-effect") return "error";
  if (s.startsWith("waiting")) return "pending";
  return "available";
}

export function WorkItemsPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const items =
    ui.demoStateKey === "default"
      ? snapshot.workItems
      : snapshot.workItems.filter((w) => w.state === ui.demoStateKey);
  const selected = items.find((w) => w.id === ui.selectedId) ?? items[0];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", gap: 12 }}>
      <Panel title="工作项（假数据）">
        <DemoStatePicker options={OPTIONS} />
        <List
          label="工作项"
          selectedId={selected?.id ?? null}
          onSelect={(id) => setUiState({ selectedId: id })}
          items={items.map((w) => ({
            id: w.id,
            primary: w.goal,
            secondary: w.state,
          }))}
        />
      </Panel>
      {selected && (
        <Panel
          title={
            <>
              {selected.goal} <Badge>{selected.state}</Badge>
            </>
          }
        >
          <StatusChip tone={tone(selected.state)} label={selected.state} />
          <Field label="负责人" value={selected.owner} />
          <Field label="尝试次数" value={String(selected.attempts)} />
          <Field label="Workers" value={selected.workers.join(", ") || "—"} />
          <Field label="产物" value={selected.artifacts.join(", ") || "—"} />
          <Field label="验证" value={selected.verification} />
          <p className="ex-muted" style={{ fontSize: 12 }}>
            原型不把工作项乐观标为成功；批准成功态也不乐观写入。
          </p>
        </Panel>
      )}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <div style={{ margin: "10px 0" }}>
      <div className="ex-muted" style={{ fontSize: 12 }}>
        {label}
      </div>
      <div className="ex-wrap-cjk">{value}</div>
    </div>
  );
}

import { Badge, Button, List, Panel, StatusChip } from "../components";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { DemoStatePicker } from "./DemoStatePicker";
import { setUiState, useUiState } from "../state/uiStore";

const OPTIONS = [
  { key: "default", label: "待处理优先" },
  { key: "pending", label: "待处理" },
  { key: "handled", label: "已处理" },
  { key: "expired", label: "已过期" },
  { key: "revoked", label: "已撤销" },
  { key: "target-changed", label: "目标已变" },
];

function tone(
  s: string,
): "pending" | "success" | "warning" | "error" | "offline" {
  switch (s) {
    case "pending":
      return "pending";
    case "handled":
      return "success";
    case "expired":
      return "offline";
    case "revoked":
    case "target-changed":
      return "error";
    default:
      return "warning";
  }
}

export function ApprovalsPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const items =
    ui.demoStateKey === "default"
      ? snapshot.approvals
      : snapshot.approvals.filter((a) => a.state === ui.demoStateKey);
  const selected = items.find((a) => a.id === ui.selectedId) ?? items[0];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "280px 1fr", gap: 12 }}>
      <Panel title="批准中心（假数据）">
        <DemoStatePicker options={OPTIONS} />
        <List
          label="批准列表"
          selectedId={selected?.id ?? null}
          onSelect={(id) => setUiState({ selectedId: id })}
          items={items.map((a) => ({
            id: a.id,
            primary: a.title,
            secondary: a.state,
          }))}
        />
      </Panel>
      {selected && (
        <Panel
          title={
            <>
              {selected.title} <Badge>{selected.state}</Badge>
            </>
          }
        >
          <StatusChip tone={tone(selected.state)} label={selected.state} />
          <p>
            <strong>精确范围：</strong>
            <span className="ex-mono ex-wrap-cjk"> {selected.scope}</span>
          </p>
          {selected.state === "pending" ? (
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                onClick={() =>
                  window.alert(
                    "假数据：不会乐观写入「已批准」。真实批准须等服务端快照确认。",
                  )
                }
              >
                批准（不乐观）
              </Button>
              <Button variant="ghost">拒绝</Button>
            </div>
          ) : (
            <p className="ex-muted">非 pending 态仅展示，不提供写入动作。</p>
          )}
        </Panel>
      )}
    </div>
  );
}

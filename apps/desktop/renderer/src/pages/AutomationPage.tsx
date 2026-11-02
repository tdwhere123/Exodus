import { Badge, List, Panel, StatusChip } from "../components";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { DemoStatePicker } from "./DemoStatePicker";
import { setUiState, useUiState } from "../state/uiStore";

const OPTIONS = [
  { key: "default", label: "正常" },
  { key: "paused", label: "已暂停" },
  { key: "missed", label: "错过" },
  { key: "coalesced", label: "已合并" },
  { key: "rate-limited", label: "限流" },
  { key: "needs-reauth", label: "需重新授权" },
];

function tone(
  s: string,
): "available" | "offline" | "warning" | "error" | "pending" {
  switch (s) {
    case "paused":
      return "offline";
    case "missed":
    case "rate-limited":
      return "warning";
    case "needs-reauth":
      return "error";
    case "coalesced":
      return "pending";
    default:
      return "available";
  }
}

export function AutomationPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const items =
    ui.demoStateKey === "default"
      ? snapshot.automation
      : snapshot.automation.filter((a) => a.state === ui.demoStateKey);
  const selected = items.find((a) => a.id === ui.selectedId) ?? items[0];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", gap: 12 }}>
      <Panel title="自动化（假数据）">
        <DemoStatePicker options={OPTIONS} />
        <List
          label="规则"
          selectedId={selected?.id ?? null}
          onSelect={(id) => setUiState({ selectedId: id })}
          items={items.map((a) => ({
            id: a.id,
            primary: a.name,
            secondary: a.state,
          }))}
        />
      </Panel>
      {selected && (
        <Panel
          title={
            <>
              {selected.name} <Badge>{selected.state}</Badge>
            </>
          }
        >
          <StatusChip tone={tone(selected.state)} label={selected.state} />
          <p>
            <strong>下次运行：</strong>
            {selected.nextRun}
          </p>
          <div>
            <strong>最近运行：</strong>
            <ul>
              {selected.recentRuns.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        </Panel>
      )}
    </div>
  );
}

import { Panel, StatusChip, Badge } from "../components";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { setUiState } from "../state/uiStore";

export function InboxPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const pending = snapshot.approvals.filter((a) => a.state === "pending");
  const waiting = snapshot.workItems.filter((w) => w.state.startsWith("waiting"));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <h1 style={{ margin: 0, fontSize: 18 }}>收件 / 待办</h1>
      <p className="ex-muted">假数据 · 汇总需用户行动的项（§18 原则）</p>
      <Panel title="待批准">
        {pending.length === 0 ? (
          <span className="ex-muted">无</span>
        ) : (
          pending.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setUiState({ nav: "approvals", selectedId: a.id })}
              style={{
                display: "block",
                width: "100%",
                textAlign: "left",
                padding: 8,
                marginBottom: 4,
                border: "1px solid var(--ex-color-border)",
                borderRadius: 6,
                background: "var(--ex-color-surface)",
                cursor: "pointer",
                color: "var(--ex-color-text)",
              }}
            >
              <StatusChip tone="pending" label="待批准" /> {a.title}
              <div className="ex-muted ex-mono">{a.scope}</div>
            </button>
          ))
        )}
      </Panel>
      <Panel title="等待中的工作项">
        {waiting.map((w) => (
          <div key={w.id} style={{ marginBottom: 6 }}>
            <Badge>{w.state}</Badge> {w.goal}
          </div>
        ))}
      </Panel>
      <Panel title="连接轴提醒">
        <StatusChip
          tone={snapshot.presence.serviceConnected ? "available" : "error"}
          label={snapshot.presence.serviceConnected ? "服务连接正常" : "服务断开（任务未必停止）"}
        />
      </Panel>
    </div>
  );
}

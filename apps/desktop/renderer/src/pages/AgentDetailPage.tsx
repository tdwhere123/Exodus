import { useQuery } from "@tanstack/react-query";
import { List, Panel, StatusChip, Badge } from "../components";
import { queryKeys } from "../cache/keys";
import { getRuntimeClient } from "../cache/runtimeClient";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { DemoStatePicker } from "./DemoStatePicker";
import { setUiState, useUiState } from "../state/uiStore";

const OPTIONS = [
  { key: "default", label: "已配置" },
  { key: "unconfigured", label: "未配置" },
  { key: "archived", label: "已归档" },
  { key: "pending-apply", label: "待应用" },
  { key: "in-flight-drift", label: "运行中配置漂移" },
];

export function AgentDetailPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const client = getRuntimeClient();
  // Adapter path: GET /v1/biz/agents (mock until bootstrap mounts).
  const agentsQuery = useQuery({
    queryKey: queryKeys.agents,
    queryFn: () => client.listAgents(),
  });

  const byId = new Map(snapshot.agents.map((a) => [a.id, a]));
  const fromClient = (agentsQuery.data ?? [])
    .map((s) => byId.get(s.agentId))
    .filter((a): a is NonNullable<typeof a> => Boolean(a));
  const source = fromClient.length > 0 ? fromClient : snapshot.agents;
  const filtered =
    ui.demoStateKey === "default"
      ? source
      : source.filter((a) => a.state === ui.demoStateKey);
  const selected =
    filtered.find((a) => a.id === ui.selectedId) ?? filtered[0] ?? snapshot.agents[0];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "240px 1fr", gap: 12 }}>
      <Panel title="代理列表（假数据）">
        <DemoStatePicker options={OPTIONS} />
        <List
          label="代理"
          selectedId={selected?.id ?? null}
          onSelect={(id) => setUiState({ selectedId: id })}
          items={filtered.map((a) => ({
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
          <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
            <StatusChip
              tone={
                selected.state === "archived"
                  ? "offline"
                  : selected.state === "unconfigured"
                    ? "warning"
                    : selected.state === "in-flight-drift"
                      ? "error"
                      : selected.state === "pending-apply"
                        ? "pending"
                        : "available"
              }
              label={selected.state}
            />
          </div>
          <Field label="指令" value={selected.instructions || "（未配置）"} />
          <Field label="模型" value={selected.model} />
          <Field label="工具" value={selected.tools.join(", ") || "—"} />
          <Field label="工作区" value={selected.workspace} />
          <Field label="预算" value={selected.budget} />
          <Field label="历史" value={selected.historyNote} />
        </Panel>
      )}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <div style={{ marginBottom: 10 }}>
      <div className="ex-muted" style={{ fontSize: 12 }}>
        {label}
      </div>
      <div className="ex-wrap-cjk">{value}</div>
    </div>
  );
}

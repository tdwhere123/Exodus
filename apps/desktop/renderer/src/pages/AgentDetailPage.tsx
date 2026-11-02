import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input, List, Panel, StatusChip, Badge } from "../components";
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
  const qc = useQueryClient();
  const client = getRuntimeClient();
  const http = client.mode === "http";
  const [modelDraft, setModelDraft] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);

  // Adapter path: GET /v1/biz/agents
  const agentsQuery = useQuery({
    queryKey: queryKeys.agents,
    queryFn: () => client.listAgents(),
  });

  const agents = useMemo(() => {
    const rows = agentsQuery.data ?? [];
    if (http) {
      return rows.map((a) => ({
        id: a.agentId,
        name: a.displayName,
        state: a.status === "archived" ? "archived" : "default",
        instructions: a.instructions ?? "",
        model: a.modelRef,
        tools: [] as string[],
        workspace: "",
        budget: "",
        historyNote: `configRevision=${a.configRevision}${a.isDefault ? " · default" : ""}`,
        configRevision: a.configRevision,
        isDefault: a.isDefault,
      }));
    }
    const byId = new Map(snapshot.agents.map((a) => [a.id, a]));
    const fromClient = rows
      .map((s) => byId.get(s.agentId))
      .filter((a): a is NonNullable<typeof a> => Boolean(a));
    const source = fromClient.length > 0 ? fromClient : snapshot.agents;
    return ui.demoStateKey === "default"
      ? source
      : source.filter((a) => a.state === ui.demoStateKey);
  }, [agentsQuery.data, http, snapshot.agents, ui.demoStateKey]);

  const selected =
    agents.find((a) => a.id === ui.selectedId) ?? agents[0] ?? (!http ? snapshot.agents[0] : undefined);

  async function saveModel(): Promise<void> {
    if (!selected || !http || !modelDraft.trim()) return;
    setSaveError(null);
    try {
      const patch: { modelRef?: string; ifMatchRevision?: number } = {
        modelRef: modelDraft.trim(),
      };
      if ("configRevision" in selected && typeof selected.configRevision === "number") {
        patch.ifMatchRevision = selected.configRevision;
      }
      await client.updateAgentModel(selected.id, patch);
      setModelDraft("");
      await qc.invalidateQueries({ queryKey: queryKeys.agents });
      await qc.invalidateQueries({ queryKey: queryKeys.snapshot });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "240px 1fr", gap: 12 }}>
      <Panel title={http ? "代理列表" : "代理列表（假数据）"}>
        {!http && <DemoStatePicker options={OPTIONS} />}
        <List
          label="代理"
          selectedId={selected?.id ?? null}
          onSelect={(id) => setUiState({ selectedId: id })}
          items={agents.map((a) => ({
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
          {"tools" in selected && (
            <Field
              label="工具"
              value={Array.isArray(selected.tools) ? selected.tools.join(", ") || "—" : "—"}
            />
          )}
          {"workspace" in selected && (
            <Field label="工作区" value={String(selected.workspace || "—")} />
          )}
          {"budget" in selected && <Field label="预算" value={String(selected.budget || "—")} />}
          <Field label="历史" value={selected.historyNote} />
          {http && (
            <div style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <Input
                aria-label="模型引用"
                placeholder="modelRef（PATCH /v1/biz/agents/:id）"
                value={modelDraft}
                onChange={(e) => setModelDraft(e.target.value)}
              />
              <Button onClick={() => void saveModel()}>应用模型</Button>
              {saveError && <StatusChip tone="error" label={saveError} />}
            </div>
          )}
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

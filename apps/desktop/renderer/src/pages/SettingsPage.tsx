import { useQuery } from "@tanstack/react-query";
import { Badge, Panel, StatusChip, Tabs } from "../components";
import { queryKeys } from "../cache/keys";
import { getRuntimeClient } from "../cache/runtimeClient";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { DemoStatePicker } from "./DemoStatePicker";
import { useState } from "react";
import { useUiState } from "../state/uiStore";

const OPTIONS = [
  { key: "default", label: "总览" },
  { key: "offline-manageable", label: "离线可管理" },
  { key: "data-conflict", label: "数据冲突" },
  { key: "upgrade-incompatible", label: "升级不兼容" },
];

export function SettingsPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const [tab, setTab] = useState("models");
  const client = getRuntimeClient();
  const http = client.mode === "http";
  // Probe adapter; provider secrets stay on /v1/settings/* + /v1/integrations/:id (008).
  // Renderer must not hold provider secrets or profile credentials.
  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: () => client.health(),
  });
  const agentsQuery = useQuery({
    queryKey: queryKeys.agents,
    queryFn: () => client.listAgents(),
    enabled: http && tab === "models",
  });
  const issues =
    ui.demoStateKey === "default"
      ? snapshot.settings
      : snapshot.settings.filter((s) => s.state === ui.demoStateKey);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <h1 style={{ margin: 0, fontSize: 18 }}>设置 / 诊断</h1>
      {!http && <DemoStatePicker options={OPTIONS} />}
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "models", label: "模型" },
          { id: "tools", label: "工具" },
          { id: "resources", label: "资源" },
          { id: "data", label: "数据" },
          { id: "service", label: "服务" },
          { id: "version", label: "版本" },
        ]}
      />
      <Panel title={http ? `当前分区：${tab}` : `当前分区：${tab}（假数据）`}>
        {http && tab === "models" && (
          <div style={{ marginBottom: 12 }}>
            <p className="ex-muted" style={{ fontSize: 12 }}>
              Agent 模型绑定走 <code>/v1/biz/agents</code>（PATCH modelRef）。供应商密钥只写{" "}
              <code>/v1/integrations/:id</code>；元数据 <code>/v1/settings/providers</code>
              — 密钥永不进 renderer。
            </p>
            {(agentsQuery.data ?? []).map((a) => (
              <div key={a.agentId} style={{ marginBottom: 8 }}>
                <Badge>{a.isDefault ? "default" : "agent"}</Badge> {a.displayName}{" "}
                <StatusChip tone="available" label={a.modelRef || "（无 modelRef）"} />
              </div>
            ))}
          </div>
        )}
        {!http &&
          issues.map((i) => (
            <div key={i.id} style={{ marginBottom: 10 }}>
              <Badge>{i.area}</Badge>{" "}
              <StatusChip
                tone={
                  i.state === "ok"
                    ? "success"
                    : i.state === "upgrade-incompatible" || i.state === "data-conflict"
                      ? "error"
                      : "warning"
                }
                label={i.state}
              />
              <div className="ex-wrap-cjk">{i.detail}</div>
            </div>
          ))}
        <p className="ex-muted">{http ? snapshot.memoryNote : snapshot.memoryNote}</p>
        <p className="ex-muted" style={{ fontSize: 12 }}>
          runtimeClient.mode={client.mode}
          {healthQuery.data
            ? ` · health=${healthQuery.data.ok ? "ok" : "down"}${
                healthQuery.data.writable != null
                  ? ` writable=${healthQuery.data.writable}`
                  : ""
              }`
            : ""}
        </p>
      </Panel>
    </div>
  );
}

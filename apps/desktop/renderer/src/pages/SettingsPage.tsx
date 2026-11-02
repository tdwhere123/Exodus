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
  // Probe adapter; provider secrets stay on /v1/settings/* + /v1/integrations/:id (008).
  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: () => client.health(),
  });
  const issues =
    ui.demoStateKey === "default"
      ? snapshot.settings
      : snapshot.settings.filter((s) => s.state === ui.demoStateKey);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <h1 style={{ margin: 0, fontSize: 18 }}>设置 / 诊断</h1>
      <DemoStatePicker options={OPTIONS} />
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
      <Panel title={`当前分区：${tab}（假数据）`}>
        {issues.map((i) => (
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
        <p className="ex-muted">{snapshot.memoryNote}</p>
        <p className="ex-muted" style={{ fontSize: 12 }}>
          runtimeClient.mode={client.mode}
          {healthQuery.data
            ? ` · health=${healthQuery.data.ok ? "ok" : "down"}`
            : ""}
        </p>
      </Panel>
    </div>
  );
}

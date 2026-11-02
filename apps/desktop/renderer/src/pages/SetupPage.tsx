import { Panel, StatusChip, Badge } from "../components";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { DemoStatePicker } from "./DemoStatePicker";
import { useUiState } from "../state/uiStore";

const OPTIONS = [
  { key: "default", label: "全部步骤（含失败态）" },
  { key: "linux-deps-missing", label: "Linux 依赖缺失" },
  { key: "node-incompatible", label: "Node 不兼容" },
  { key: "invalid-key", label: "无效密钥" },
  { key: "sandbox-unavailable", label: "沙箱不可用" },
];

function toneFor(state: string): "success" | "error" | "warning" {
  if (state === "ok") return "success";
  if (state === "invalid-key" || state === "node-incompatible") return "error";
  return "warning";
}

export function SetupPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const steps =
    ui.demoStateKey === "default"
      ? snapshot.setup
      : snapshot.setup.filter((s) => s.state === ui.demoStateKey);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <h1 style={{ margin: 0, fontSize: 18 }}>首次设置</h1>
      <DemoStatePicker options={OPTIONS} />
      <p className="ex-muted">步骤：环境检查 · 目录 · 模型 · 鉴权 · 试运行（假数据）</p>
      {steps.map((s) => (
        <Panel
          key={s.id}
          title={
            <>
              {s.title} <Badge>{s.state}</Badge>
            </>
          }
        >
          <StatusChip tone={toneFor(s.state)} label={s.state} />
          <p className="ex-wrap-cjk">{s.detail}</p>
        </Panel>
      ))}
    </div>
  );
}

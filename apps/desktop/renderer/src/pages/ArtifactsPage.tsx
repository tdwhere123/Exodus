import { Badge, List, Panel, StatusChip } from "../components";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { DemoStatePicker } from "./DemoStatePicker";
import { setUiState, useUiState } from "../state/uiStore";

const OPTIONS = [
  { key: "default", label: "可预览" },
  { key: "missing", label: "缺失" },
  { key: "too-large", label: "过大" },
  { key: "unverified", label: "未校验" },
  { key: "cannot-preview", label: "无法预览" },
];

function tone(s: string): "available" | "warning" | "error" | "offline" {
  if (s === "default") return "available";
  if (s === "missing" || s === "cannot-preview") return "error";
  if (s === "too-large") return "warning";
  return "offline";
}

export function ArtifactsPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const items =
    ui.demoStateKey === "default"
      ? snapshot.artifacts.filter((a) => a.state === "default")
      : snapshot.artifacts.filter((a) => a.state === ui.demoStateKey);
  const allDefault = ui.demoStateKey === "default" ? snapshot.artifacts : items;
  const list = ui.demoStateKey === "default" ? snapshot.artifacts : items;
  const selected = list.find((a) => a.id === ui.selectedId) ?? list[0];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", gap: 12 }}>
      <Panel title="产物（假数据）">
        <DemoStatePicker options={OPTIONS} />
        <List
          label="产物列表"
          selectedId={selected?.id ?? null}
          onSelect={(id) => setUiState({ selectedId: id })}
          items={(ui.demoStateKey === "default" ? allDefault : list).map((a) => ({
            id: a.id,
            primary: a.title,
            secondary: `${a.kind} · ${a.state}`,
          }))}
        />
      </Panel>
      {selected && (
        <Panel
          title={
            <>
              {selected.title}{" "}
              <Badge>
                {selected.kind}/{selected.state}
              </Badge>
            </>
          }
        >
          <StatusChip tone={tone(selected.state)} label={selected.state} />
          {selected.state === "default" ? (
            <pre
              className="ex-mono ex-wrap-cjk"
              style={{
                marginTop: 12,
                padding: 12,
                background: "var(--ex-color-surface-2)",
                borderRadius: 8,
                overflow: "auto",
              }}
            >
              {selected.preview}
            </pre>
          ) : (
            <p className="ex-wrap-cjk" style={{ marginTop: 12 }}>
              {selected.state === "missing" && "文件缺失，无法读取（假数据）。"}
              {selected.state === "too-large" && "超过预览大小限制（假数据）。"}
              {selected.state === "unverified" && "摘要未校验，暂不展示二进制预览（假数据）。"}
              {selected.state === "cannot-preview" && "类型无法预览，仅可下载元数据（假数据）。"}
            </p>
          )}
        </Panel>
      )}
    </div>
  );
}

import { Panel, StatusChip, Badge } from "../components";
import type { ServerSnapshot } from "../fixtures/snapshot";

export function InspectorBody({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Panel title="目标 / 状态（假数据）">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <StatusChip tone={snapshot.presence.agentAvailability} label="Agent 可用性" />
          <StatusChip
            tone={snapshot.presence.serviceConnected ? "available" : "offline"}
            label="服务连接"
          />
          <StatusChip tone="pending" label="工作项进行中（示例）" />
          <StatusChip tone="busy" label="Worker 忙碌（示例）" />
          <StatusChip tone="info" label="聊天未在生成" />
        </div>
        <p className="ex-muted" style={{ marginTop: 8, fontSize: 12 }}>
          §18.5：以上轴分开展示，不合成「工作中」。SSE 断开 ≠ 任务已停。
        </p>
      </Panel>
      <Panel title="Workers（假数据）">
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          <li>worker-a · busy</li>
          <li>worker-b · idle</li>
        </ul>
      </Panel>
      <Panel title="文件 / Diff / 测试（假数据）">
        <Badge>diff</Badge> <span className="ex-mono">假 · renderer/src/**</span>
      </Panel>
      <Panel title="浏览器 / 用量 / 来源（假数据）">
        <div>用量：假数据 · tokens 12k</div>
        <div>来源：SourceRef 未接线</div>
      </Panel>
      <Panel title="记忆">
        <p className="ex-wrap-cjk">{snapshot.memoryNote}</p>
      </Panel>
    </div>
  );
}

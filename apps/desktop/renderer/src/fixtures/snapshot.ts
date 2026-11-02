/**
 * 假数据 / review-only fixtures for the design prototype.
 * Not wired to Runtime. Do not treat as production truth.
 */

export const MOCK_BANNER = "假数据原型 · review-only · 不计功能接线";

export type MockAgent = {
  id: string;
  name: string;
  state:
    | "default"
    | "unconfigured"
    | "archived"
    | "pending-apply"
    | "in-flight-drift";
  instructions: string;
  model: string;
  tools: string[];
  workspace: string;
  budget: string;
  historyNote: string;
};

export type MockRoom = {
  id: string;
  kind: "private" | "group";
  title: string;
  state:
    | "default"
    | "queued"
    | "generating"
    | "disconnected"
    | "reconnecting"
    | "send-failed"
    | "no-permission";
  recipients: string[];
};

export type MockMessage = {
  id: string;
  roomId: string;
  author: string;
  body: string;
  quote?: string;
  attachment?: string;
  status?: string;
};

export type MockWorkItem = {
  id: string;
  goal: string;
  owner: string;
  state:
    | "default"
    | "waiting-approval"
    | "waiting-peer"
    | "waiting-resource"
    | "unknown-side-effect"
    | "failed";
  attempts: number;
  workers: string[];
  artifacts: string[];
  verification: string;
};

export type MockApproval = {
  id: string;
  title: string;
  scope: string;
  state: "pending" | "handled" | "expired" | "revoked" | "target-changed";
};

export type MockArtifact = {
  id: string;
  title: string;
  kind: "markdown" | "diff" | "log" | "attachment" | "screenshot";
  state: "default" | "missing" | "too-large" | "unverified" | "cannot-preview";
  preview: string;
};

export type MockAutomation = {
  id: string;
  name: string;
  nextRun: string;
  state: "default" | "paused" | "missed" | "coalesced" | "rate-limited" | "needs-reauth";
  recentRuns: string[];
};

export type MockSetupStep = {
  id: string;
  title: string;
  state:
    | "ok"
    | "linux-deps-missing"
    | "node-incompatible"
    | "invalid-key"
    | "sandbox-unavailable";
  detail: string;
};

export type MockSettingsIssue = {
  id: string;
  area: string;
  state: "ok" | "offline-manageable" | "data-conflict" | "upgrade-incompatible";
  detail: string;
};

export type ServerSnapshot = {
  label: "假数据";
  revision: string;
  presence: {
    agentAvailability: "available" | "busy" | "offline" | "error";
    serviceConnected: boolean;
  };
  agents: MockAgent[];
  rooms: MockRoom[];
  messages: MockMessage[];
  workItems: MockWorkItem[];
  approvals: MockApproval[];
  artifacts: MockArtifact[];
  automation: MockAutomation[];
  setup: MockSetupStep[];
  settings: MockSettingsIssue[];
  memoryNote: string;
};

export const FIXTURE_SNAPSHOT: ServerSnapshot = {
  label: "假数据",
  revision: "fixture-rev-1",
  presence: {
    agentAvailability: "available",
    serviceConnected: true,
  },
  agents: [
    {
      id: "agent-ink",
      name: "阿墨（Ink）",
      state: "default",
      instructions: "本地工程助手；展示谁在做什么、授权与结果位置。",
      model: "假数据 · local-mock-model",
      tools: ["fs.read（假）", "shell（假）", "browser（假）"],
      workspace: "假数据 · /review-only/workspace",
      budget: "假数据 · 剩余 82%",
      historyNote: "假数据 · 最近 3 次配置变更",
    },
    {
      id: "agent-unconfigured",
      name: "未配置代理",
      state: "unconfigured",
      instructions: "",
      model: "—",
      tools: [],
      workspace: "—",
      budget: "—",
      historyNote: "尚未完成首次配置",
    },
    {
      id: "agent-archived",
      name: "已归档代理",
      state: "archived",
      instructions: "历史只读",
      model: "假数据 · retired",
      tools: [],
      workspace: "假数据 · archived",
      budget: "0",
      historyNote: "已归档，不可派工",
    },
    {
      id: "agent-pending",
      name: "待应用配置",
      state: "pending-apply",
      instructions: "新指令已保存，等待应用",
      model: "假数据 · pending-model",
      tools: ["fs.read（假）"],
      workspace: "假数据 · pending-ws",
      budget: "假数据 · 待确认",
      historyNote: "有未应用草稿",
    },
    {
      id: "agent-drift",
      name: "配置漂移中",
      state: "in-flight-drift",
      instructions: "运行中检测到远端配置与本地不一致",
      model: "假数据 · drift-model",
      tools: ["shell（假）"],
      workspace: "假数据 · drift-ws",
      budget: "假数据 · 观察中",
      historyNote: "in-flight 配置漂移",
    },
  ],
  rooms: [
    {
      id: "room-private",
      kind: "private",
      title: "与阿墨私聊",
      state: "default",
      recipients: ["user:local", "agent:ink"],
    },
    {
      id: "room-group",
      kind: "group",
      title: "工程组群聊",
      state: "generating",
      recipients: ["user:local", "agent:ink", "agent:peer"],
    },
    {
      id: "room-queued",
      kind: "private",
      title: "排队中会话",
      state: "queued",
      recipients: ["user:local", "agent:ink"],
    },
    {
      id: "room-disc",
      kind: "private",
      title: "连接断开",
      state: "disconnected",
      recipients: ["user:local", "agent:ink"],
    },
    {
      id: "room-re",
      kind: "private",
      title: "重连中",
      state: "reconnecting",
      recipients: ["user:local", "agent:ink"],
    },
    {
      id: "room-fail",
      kind: "private",
      title: "发送失败",
      state: "send-failed",
      recipients: ["user:local", "agent:ink"],
    },
    {
      id: "room-noperm",
      kind: "group",
      title: "无权限房间",
      state: "no-permission",
      recipients: ["user:local"],
    },
  ],
  messages: [
    {
      id: "m1",
      roomId: "room-private",
      author: "user:local",
      body: "请展示工作项状态轴，不要合成一个「工作中」。",
    },
    {
      id: "m2",
      roomId: "room-private",
      author: "agent:ink",
      body: "假数据回复：已分开 agent 可用性 / 生成中 / 工作项 / worker / 服务连接。",
      quote: "请展示工作项状态轴…",
      attachment: "假数据 · notes.md",
      status: "已送达（假）",
    },
    {
      id: "m3",
      roomId: "room-group",
      author: "agent:ink",
      body: "正在生成回复…（假数据 · generating）",
      status: "generating",
    },
  ],
  workItems: [
    {
      id: "wi-1",
      goal: "落地渲染层视觉基础",
      owner: "agent:ink",
      state: "default",
      attempts: 1,
      workers: ["worker-a"],
      artifacts: ["art-md"],
      verification: "假数据 · 待人工点检",
    },
    {
      id: "wi-appr",
      goal: "等待批准的变更",
      owner: "agent:ink",
      state: "waiting-approval",
      attempts: 1,
      workers: [],
      artifacts: [],
      verification: "需批准",
    },
    {
      id: "wi-peer",
      goal: "等待同伴",
      owner: "agent:ink",
      state: "waiting-peer",
      attempts: 2,
      workers: ["worker-b"],
      artifacts: [],
      verification: "peer gate",
    },
    {
      id: "wi-res",
      goal: "等待资源",
      owner: "agent:ink",
      state: "waiting-resource",
      attempts: 1,
      workers: [],
      artifacts: [],
      verification: "resource gate",
    },
    {
      id: "wi-unk",
      goal: "未知副作用",
      owner: "agent:ink",
      state: "unknown-side-effect",
      attempts: 1,
      workers: ["worker-a"],
      artifacts: ["art-log"],
      verification: "EFFECT_UNKNOWN（假）",
    },
    {
      id: "wi-fail",
      goal: "失败示例",
      owner: "agent:ink",
      state: "failed",
      attempts: 3,
      workers: ["worker-a"],
      artifacts: ["art-log"],
      verification: "失败",
    },
  ],
  approvals: [
    {
      id: "ap-1",
      title: "允许写入假路径",
      scope: "path: review-only/** · tools: fs.write",
      state: "pending",
    },
    {
      id: "ap-handled",
      title: "已处理批准",
      scope: "shell: echo",
      state: "handled",
    },
    {
      id: "ap-expired",
      title: "已过期",
      scope: "browser: navigate",
      state: "expired",
    },
    {
      id: "ap-revoked",
      title: "已撤销",
      scope: "fs.write: /tmp",
      state: "revoked",
    },
    {
      id: "ap-changed",
      title: "目标已变更",
      scope: "原目标 A → 现目标 B",
      state: "target-changed",
    },
  ],
  artifacts: [
    {
      id: "art-md",
      title: "设计摘录.md",
      kind: "markdown",
      state: "default",
      preview: "# 假数据\n可预览的 Markdown。",
    },
    {
      id: "art-diff",
      title: "change.diff",
      kind: "diff",
      state: "default",
      preview: "--- a\n+++ b\n+假数据行",
    },
    {
      id: "art-log",
      title: "run.log",
      kind: "log",
      state: "default",
      preview: "[假] worker started",
    },
    {
      id: "art-missing",
      title: "missing.bin",
      kind: "attachment",
      state: "missing",
      preview: "",
    },
    {
      id: "art-large",
      title: "huge.log",
      kind: "log",
      state: "too-large",
      preview: "",
    },
    {
      id: "art-unverified",
      title: "shot.png",
      kind: "screenshot",
      state: "unverified",
      preview: "",
    },
    {
      id: "art-noprev",
      title: "blob.dat",
      kind: "attachment",
      state: "cannot-preview",
      preview: "",
    },
  ],
  automation: [
    {
      id: "auto-1",
      name: "晨间摘要",
      nextRun: "假数据 · 明天 09:00",
      state: "default",
      recentRuns: ["假 · 昨天成功", "假 · 前天成功"],
    },
    {
      id: "auto-paused",
      name: "已暂停规则",
      nextRun: "—",
      state: "paused",
      recentRuns: ["假 · 暂停前一次"],
    },
    {
      id: "auto-missed",
      name: "错过一次",
      nextRun: "假数据 · 补偿窗口",
      state: "missed",
      recentRuns: ["假 · missed"],
    },
    {
      id: "auto-coal",
      name: "合并触发",
      nextRun: "假数据 · coalesced",
      state: "coalesced",
      recentRuns: ["假 · 3 次合并为 1"],
    },
    {
      id: "auto-rate",
      name: "限流中",
      nextRun: "假数据 · 稍后",
      state: "rate-limited",
      recentRuns: ["假 · 429"],
    },
    {
      id: "auto-reauth",
      name: "需重新授权",
      nextRun: "—",
      state: "needs-reauth",
      recentRuns: ["假 · auth expired"],
    },
  ],
  setup: [
    {
      id: "env",
      title: "环境检查",
      state: "linux-deps-missing",
      detail: "假数据 · 缺少 libgtk（示例状态）",
    },
    {
      id: "dirs",
      title: "目录",
      state: "ok",
      detail: "假数据 · 目录可写",
    },
    {
      id: "model",
      title: "模型",
      state: "ok",
      detail: "假数据 · 已选 local-mock-model",
    },
    {
      id: "auth",
      title: "鉴权",
      state: "invalid-key",
      detail: "假数据 · 密钥无效",
    },
    {
      id: "node",
      title: "Node 版本",
      state: "node-incompatible",
      detail: "假数据 · 需要 >=22.19.0",
    },
    {
      id: "trial",
      title: "试运行",
      state: "sandbox-unavailable",
      detail: "假数据 · 沙箱不可用",
    },
  ],
  settings: [
    {
      id: "models",
      area: "模型",
      state: "ok",
      detail: "假数据 · 可离线查看列表",
    },
    {
      id: "tools",
      area: "工具",
      state: "offline-manageable",
      detail: "服务离线仍可管理本地工具开关（假）",
    },
    {
      id: "data",
      area: "数据",
      state: "data-conflict",
      detail: "假数据 · 本地与快照修订冲突",
    },
    {
      id: "upgrade",
      area: "版本",
      state: "upgrade-incompatible",
      detail: "假数据 · 升级包与当前 Runtime 不兼容",
    },
    {
      id: "service",
      area: "服务",
      state: "ok",
      detail: "假数据 · 诊断页可查看连接轴",
    },
  ],
  memoryNote: "长期记忆：未连接…",
};

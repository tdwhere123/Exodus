# FRONTEND-GAP｜桌面聊天纵链（前端侧）

对照墨线：Agent 列表、聊天输入、流式输出、模型配置、断线重连、停止回复；干净数据目录启动可完成输入→回答，重开见原记录；中文 IME 正常。

盘点基线：见同目录 `BASELINE`（main tip）。视觉沿用 048；本表不计视觉大改。

## 短表

| 墨线项 | 已有 UI | 仍 mock | 缺后端 HTTP / 接线 |
| --- | --- | --- | --- |
| Agent 列表 | `AgentDetailPage` 列表+详情字段（指令/模型/工具/工作区/预算/历史）；`snapshot.agents` | 全量 fixture；DemoStatePicker 状态轴 | 领域库有 agents（009），**无** `/v1/agents*`；bootstrap 未挂 |
| 聊天输入 | `ChatPage` 房间列表+消息区+`TextArea` 发送；乐观 pending-send | `fetchMessages` / `enqueuePendingSend` → fixtures；发送不落库 | 消息库有（010 幂等+宿主作者），**无** rooms/messages HTTP；bootstrap 未挂 |
| 流式输出 | 仅 fixture 文案 `generating` / StatusChip「对方生成中」 | 无 token 流、无增量投影消费 | ViewHub SSE 在库内（007：`snapshot`/`gap`/`message.appended`/…）；**未**挂 HTTP；中间 token 可丢，须按领域约定 |
| 模型配置 | Agent 详情只读 `model`；Settings「模型」分区只读假 issue | 无编辑/应用；providers 设置页未接 Runtime | 已挂：`/v1/settings/providers*`（008）；Agent 绑模型待领域定 agents API（非 settings 冒充） |
| 断线重连 | Chat 假状态 `disconnected` / `reconnecting`；文案「SSE 断开 ≠ 任务已停」 | 无真实 SSE / cursor / gap 回流 | ViewHub `subscribe`+cursor/gap 在库；断≠停；路径待领域冻结 |
| 停止回复 | **无**停止控件 | — | 须对齐 runtime/Pi cancel；**禁** UI 假停；路由/命令待领域冻结 |
| 重开见原记录 | 无本地持久化；每次 `structuredClone(FIXTURE_SNAPSHOT)` | 假数据内存 | 依赖 Runtime profile/SQLite + 真实 list/post；干净目录启动验收属后端+接线后 |
| 中文 IME | `TextArea`/`Input` composition / Process 避让（048） | — | **048 实机未核**；接线后须实机证，勿声称 048 已过 |

## 壳与通道（相关）

| 层 | 现状 | 纵链缺口 |
| --- | --- | --- |
| `preload` | 仅 `exodusDesktop.version` | 无 baseUrl / 会话句柄；008 禁密钥进 Renderer；`auth-channel` 明确勿把 token bridge 进 preload/Renderer |
| `main` | 空壳加载 renderer；`auth-channel.ts` 可读 local-auth 文件但未接入窗口 | 未启 Runtime、未注入连接信息、未做认证代理 |
| `cache/mockApi` | 唯一数据口：`fetchSnapshot` / `fetchMessages` / `enqueuePendingSend` / demo patch | App+ChatPage 直 import；无 Runtime 适配层（准备抽 `runtimeClient` 接口，默认仍 mock） |
| bootstrap HTTP | `/health`、`/v1/settings/*`（及 integrations 写密） | ViewHub / biz messages / agents **未**挂路由 |

## 不做 / 已划界

- 不改 048 泡色/壳/token（user `#149484` / assistant `#e8e8e8` / accent `#2f6fed`）；左栏不可拖。
- 不另造执行内核；不发明 HTTP 路径。
- MERGEABLE ≠ 可合；未授权勿 push；本盘点 ≠ 纵链完成。

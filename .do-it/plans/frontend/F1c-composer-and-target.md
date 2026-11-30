# F1c — 液态毛玻璃 Composer：独立交互能力、发送、队列与停止

| 状态 | 依赖 | 实现                                                           | 评审                           |
| ---- | ---- | -------------------------------------------------------------- | ------------------------------ |
| done | F0R3 | Sol（队列与停止处置）+ AGY2/1 Hydrogen xhigh（外壳与控件组装） | `Neon high`（红线评审 + 收口） |

**规范**：[product](../../specs/product.md) D22、D30；[conversations §6](../../specs/conversations.md#6-发送队列插话停止与资源等待)；[space-architecture §8](../../ui-ux/space-architecture.md#8-交互目标与草稿)；[DESIGN.md §4](../../ui-ux/DESIGN.md)。

## 目标

Composer 成为可独立挂载于任意容器与资源旁的极简交互能力：

- 显式绑定目标会话，常显目标身份与当前项目（无项目时零分支/Git/模式控件）；
- 发送、排队、插话、停止完全以原生回执为准；
- 停止后的队列暂停条贴 Composer 上沿就地呈现，不挤进顶栏待处理；
- 草稿按目标会话持久共享，查看资源永不改变目标或工作目录。

## 范围内

- **极简外壳与目标显示**（`domains/interaction/composer/`）：
  - 目标仅由用户显式切换；预留 Room 收件人行顶部扩展位（`F1e` 填充）；
  - 发送回执前只显「发送中」，之后按真实回执显排队或运行；无项目时底栏仅保留附件/提及 + 模型/推理小胶囊 + 可选听写 + 发送/停止。
- **队列、插话与停止**（`domains/interaction/queue/`，D22）：
  - 未开始的纯文本排队项可编辑/取消（带结构化输出 schema 禁纯文本编辑），竞态以回执为准；仅当原项能可靠移除时允许转为插话；
  - 停止只停指定 Run，并在 Composer 上沿呈现柔和暂停条：`已停止 · N 条排队已暂停［继续］［清空］`；
  - 暂停期间新发送强制携带处置选择（`resume_then_send` / `clear_and_send`）；宿主物理资源等待单独展示原因。
- **模型、推理、附件与提及**（`domains/interaction/controls/`）：
  - Main 修改模型/推理回写 Bot 默认；Fork 修改仅影响该 Fork；看旧文件/切资源区绝不改执行配置；
  - 基于 `F0R2` 抽出的编辑器内核提供结构化 Bot 提及与文件提及、粘贴、代码块与中文输入法。
- **语音听写**（`domains/interaction/voice/`，可选）：接入现有听写能力作为输入方式，不另建语音对话。

## 范围外

- Room 收件人行与逐收件人状态（`F1e`）；选区内联指令（后置）。
- 旧 `ChatComposer` 与 `composerDraftStore` 登记到 `F1i`。

## 写入范围

`apps/web/src/domains/interaction/{composer,queue,controls,voice}/`、`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围                    | 内容与自绿检查                                                          |
| -------------- | ------ | ----------------------- | ------------------------------- | ----------------------------------------------------------------------- |
| Wave 1         | `F1c1` | AGY2/1 Hydrogen `xhigh` | `domains/interaction/composer/` | 复用 `F0R2`/`F0R3` 液态毛玻璃浮岛与原语实现极简外壳、目标绑定与发送状态 |
| Wave 2（并行） | `F1c2` | Sol `high`              | `domains/interaction/queue/`    | 队列、插话、停止与暂停版本处置竞态测试                                  |
| Wave 2（并行） | `F1c3` | AGY2/1 Hydrogen `xhigh` | `domains/interaction/controls/` | 模型/推理胶囊、附件、两类结构化提及                                     |
| Wave 2（可选） | `F1c4` | AGY2/1 Hydrogen `xhigh` | `domains/interaction/voice/`    | 语音听写接入                                                            |

## 关键事实与落点

- 按 `B13R2` 从 `@exodus/client-runtime/{conversation,execution}` 与 `@exodus/contracts/conversation` 消费：`makeMainSendEnvelope`、`makeMainStopRunEnvelope`、`makeMainEditQueuedItemEnvelope`、`makeMainCancelQueuedItemEnvelope`、`makeMainPromoteQueuedItemToSteerEnvelope`、`makeMainUpdateModelEnvelope`、`makeSendRoomMessageEnvelope`、`makeSendForkMessageEnvelope`、`makeUpdateForkModelOverrideEnvelope`、`selectPhysicalResourceWaitSummary`；暂停处置字段 `expectedPauseVersion`、`heldQueueDisposition` 位于 `packages/contracts/src/conversation/`。

## 验收

- 停止只暂停该 binding 队列，同 Bot 其他会话照常；重连不改暂停状态；暂停期间发送必带处置选择。
- 打开文件、切资源区、切空间均不改变目标与工作目录；卸载/切空间/刷新后草稿保留。
- 中文输入法、粘贴与两类提及测试通过；**看图审美验收**：`AGY1 Opus 5.5 high`（额度紧回退 `Neon`）审阅画廊五态及无项目/有项目/暂停态截图。
- 分层快门禁 + 隔离浏览器测试（本地可编程模型端点）。

## 完成记录

- 2026-11-30：完成毛玻璃 `ExodusComposer`、原生回执驱动发送状态机、D22 绑定级停止/暂停版本处置/队列抽屉、结构化 Bot/File 提及与中文 IME 防护、纯输入听写控件；经 `Neon high` 红线评审并完成 scratch 项目隔离、暂停处置防重发与传输拒绝兜底修复。
- 验证：`check-repository-structure`、`typecheck`、`knip`、单元测试与 `pnpm --filter @exodus/web build` 全绿。
- `NOT_VERIFIED`：真实服务端联调与全主题看图打磨归 `F2`。

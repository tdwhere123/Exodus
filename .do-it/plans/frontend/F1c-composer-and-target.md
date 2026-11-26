# F1c — Composer：独立交互能力、发送、队列与停止

| 状态    | 依赖                     | 实现                                      | 评审                                 |
| ------- | ------------------------ | ----------------------------------------- | ------------------------------------ |
| planned | F0R；设计门 议题 E（Composer 细则） | AGY2/AGY1 Hydrogen + Sol（队列与停止处置） | Astra 单评审一轮（发送屏障与队列红线） |

**规范**：[product](../../specs/product.md) D22、D30；[conversations §6](../../specs/conversations.md#6-发送队列插话停止与资源等待)；[space-architecture §8](../../ui-ux/space-architecture.md#8-交互目标与草稿)。

## 目标

Composer 成为一项可独立挂载的交互能力，可以挂在任何容器和资源旁。它：
- 显式绑定目标会话，并常显目标身份与当前项目；
- 发送、排队、插话、停止都以原生回执为准；
- 停止后，队列暂停的处置清晰可选；
- 草稿按目标持久保存；
- 查看资源永不改变它的目标或工作目录。

## 范围内

- **外壳与目标显示**：
  - 目标的选择与切换只能由用户显式操作；目标种类的扩展位，用于 Room 收件人行，由 `F1e` 填充。
  - 发送状态：回执前只显示"发送中"，之后按真实回执显示排队或运行。
- **队列、插话与停止**（D22）：
  - 未开始的纯文本排队项可以编辑或取消，并以回执为准处理竞态；可将排队项改为插话；
  - 停止只停指定 Run，并显示"已停止 · N 条排队已暂停［继续］［清空］"；
  - 暂停期间新发送时，必须选择怎样处理旧队列（`resume_then_send` / `clear_and_send`）；
  - 宿主资源等待单独显示原因。
- **模型与推理控件**：Main 中修改会更新 Bot 默认值；Fork 中修改只影响该 Fork；查看旧文件、切资源区不改变执行配置。
- **附件与提及**：Bot 提及与文件提及是两种结构化标记，基于 `F0R` 抽出的编辑器内核；粘贴、代码块、中文输入法。
- **语音听写**（可选）：接入现有听写能力作为输入方式，不另建语音对话。

## 范围外

- Room 收件人行与逐收件人状态（`F1e`）；选区内联指令（后置）。
- 旧 `ChatComposer` 与 `composerDraftStore` 仍被旧外壳使用，登记到 `F1i`。

## 写入范围

`apps/web/src/exodus/interaction/`（Composer、控件、队列 UI）；`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 1 | `F1c1` | AGY2 Hydrogen | `interaction/composer/` | 外壳、目标显示、发送状态；目标不随资源查看改变 |
| Wave 2（并行） | `F1c2` | Sol | `interaction/queue/` | 队列、插话、停止与暂停处置；版本化处置竞态测试 |
| Wave 2（并行） | `F1c3` | AGY1 Hydrogen | `interaction/controls/` | 模型与推理控件、附件、提及 |
| Wave 2（可选） | `F1c4` | AGY1 Hydrogen | `interaction/voice/` | 听写接入 |

## 关键事实与落点

- 命令：
  - Main：`makeMainSendEnvelope`、`makeMainStopRunEnvelope`、`makeMainEditQueuedItemEnvelope`、`makeMainCancelQueuedItemEnvelope`、`makeMainPromoteQueuedItemToSteerEnvelope`、`makeMainUpdateModelEnvelope`；
  - 其他会话：`makeSendRoomMessageEnvelope`、`makeSendForkMessageEnvelope`、`makeUpdateForkModelOverrideEnvelope`。
- 暂停处置字段：`expectedPauseVersion`、`heldQueueDisposition`（`packages/contracts/src/exodus/main/main.ts`）；资源等待：`selectPhysicalResourceWaitSummary`。
- 带结构化输出 schema 的排队项禁止纯文本编辑；插话只有在原项能可靠移除时才允许转换。

## 验收

- 停止只暂停该 binding 的队列，同一 Bot 的其他会话照常；重连不改变暂停状态。
- 暂停期间发送必须携带处置选择；"继续"或"清空"后才改变旧排队项。
- 打开文件、切换资源区、切换空间后，目标与工作目录不变；草稿在卸载、切换空间、刷新后仍在。
- 编辑器中文输入法、粘贴与两类提及的测试通过。
- 分层快门禁，加画廊五态与浏览器测试（本地可编程模型端点）。

## 完成记录

（待填写）

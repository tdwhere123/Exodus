# F1e — Room 与 Fork

| 状态    | 依赖      | 实现                                 | 评审                                   |
| ------- | --------- | ------------------------------------ | -------------------------------------- |
| planned | F1b、F1c | AGY2/AGY1 Hydrogen + Sol（逐收件人状态） | Astra 单评审一轮（终态权威与重试红线） |

**规范**：[product](../../specs/product.md) D15–D17、D20、D21；[conversations §7、§9](../../specs/conversations.md#7-room)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已确认)。

## 目标

Room：
- 成员条、Coordinator 与挂载项目清晰可见；
- Composer 收件人行常驻；用户消息下方显示逐收件人状态；
- Bot 回复按 `seq` 在主时间线排列；
- 成员可单独停止；只重试失败的收件人。

Fork：
- 从可证明的切点分叉；以临时层打开，带"返回原对话"与"带回结论"；
- 原对话显示锚点；失败时提供"带摘要续接"。

## 范围内

- **Room 视图**：
  - 头部：成员纹章叠放、Coordinator 标识、挂载项目。
  - 成员管理：添加；移除时说明会停止其活跃运行；更换 Coordinator，移除 Coordinator 时必须指定继任者；挂载或取消挂载项目。
  - 新建 Room。
- **收件人行与逐收件人状态**：
  - 收件人行：默认"→ Coordinator"；`@` 后显示所选成员；没有有效 Coordinator 时，不带 `@` 的发送被禁用并说明原因。
  - 状态：投递状态 `accepted / dispatching / native_accepted / rejected / unknown / cancelled`，被原生接受后跟随真实 Run。
  - `unknown` 显示为"正在核对"，不可直接重试；只重试确定失败的收件人；成员单独停止。
  - 作者被移出 Room 时，其回复显示"已中断"。
- **Fork**：
  - 消息菜单"从这里分叉"，只对可证明切点可用，否则灰显并说明原因；原生分叉失败时报错，并提供"带摘要续接"；跨项目时直接引导"带摘要续接"。
  - Fork 视图以临时层打开，带面包屑来源；Fork 内的模型覆盖只影响本 Fork。
  - "带回结论"编辑器：在原对话写入引用 Fork 来源的消息，零模型请求。
  - 分叉锚点卡（L1）；会话顶栏的分叉列表。

## 范围外

- Room 中派发 Worker 的委派卡与回报（`F1f`）。
- 旧 Side Chat 与 `useSideChat` 入口，登记到 `F1i` 删除。

## 写入范围

`apps/web/src/exodus/conversation/room/`、`apps/web/src/exodus/conversation/fork/`、`interaction/` 中的收件人行扩展位实现；`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 1（并行） | `F1e1` | AGY2 Hydrogen | `conversation/room/`（头部、成员管理、新建） | 成员增删、更换 Coordinator 与挂载项目 |
| Wave 1（并行） | `F1e2` | Sol | `conversation/room/delivery/`、收件人行扩展 | 逐收件人状态与重试；`unknown` 不可直接重试的测试 |
| Wave 1（并行） | `F1e3` | AGY1 Hydrogen | `conversation/fork/` | 分叉、视图、锚点、带回结论、带摘要续接 |

## 关键事实与落点

- Room：`makeCreateRoomEnvelope`、`makeAddRoomMemberEnvelope`、`makeRemoveRoomMemberEnvelope`、`makeChangeRoomCoordinatorEnvelope`、`makeSetRoomProjectEnvelope`、`makeRetryRoomDeliveryEnvelope`、`makeCancelRoomDeliveryEnvelope`、`makeStopRoomMemberRunEnvelope`、`selectRoomCoordinator`、`selectDeliveriesForMessage`、`canRetryDelivery`、`canCancelDelivery`。
- Fork：`makeCreateNativeForkEnvelope`、`makeCreateSummaryContinuationEnvelope`、`makeBringBackForkConclusionEnvelope`、`selectForksByOrigin`、`selectForkEffectiveModel`。
- 投递状态联合见 `packages/contracts/src/exodus/rooms/room.ts:135`；服务端是终态的唯一权威，客户端不得以独立状态机否决更高版本的事实。

## 验收

- 无 `@` 的消息只投 Coordinator，`@A @B` 只投 A、B；部分失败只重试失败项；`unknown` 先核对。
- 先开始、后完成的回复不重排；停止一个成员不影响其他成员。
- 两类 Fork 失败都明确报错，并提供续接；"带回结论"零模型请求。
- 分层快门禁，加画廊五态与浏览器测试（本地可编程模型端点）。

## 完成记录

（待填写）

# F1e — Room 与 Fork

| 状态 | 依赖     | 实现                                                           | 评审                                                                           |
| ---- | -------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| done | F1b、F1c | Sol（逐收件人状态机）+ AGY2/1 Hydrogen xhigh（Room/Fork 视图） | 代码红线 `Astra high` + 轻量交叉看图 `AGY1 Opus 5.5 high`（额度紧回退 `Neon`） |

**规范**：[product](../../specs/product.md) D15–D17、D20、D21；[conversations §7、§9](../../specs/conversations.md#7-room)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已全部确认含议题-be-结论)；[DESIGN.md §4](../../ui-ux/DESIGN.md)。

## 目标

Room：

- 极简顶栏展示 Room 名、叠放头像与**显式房间伴侣卡开关按钮**（点击开关或对象名轻开 `F0R3e` 落盘的 `RoomCompanionCard`，增删成员/换 Coordinator/挂载项目进「管理聊天室」或右键）；
- 复用 `F0R3e` 落盘的 `RoomHeader`、`RoomRecipientBar`、`RoomDeliveryStrip`、`CreateRoomModal`、`ForkHeaderBar` 与 `ForkAnchorCard`：Composer 收件人行常驻，用户消息下方显逐收件人状态；Bot 回复按 `seq` 排列；成员可单独停止；只重试确定失败的收件人。
  Fork：
- 仅从可证明的已关闭切点分叉；以临时层打开带「返回原对话」与「带回结论」；进化版智能分支轨道与原对话显示锚点；原生失败提供「带摘要续接」。

## 范围内

- **Room 视图与房间信息卡**（`domains/conversation/room/`）：
  - 高频**房间信息小卡**（与单 Bot `280px` `height: auto` 悬浮毛玻璃伴侣卡同构）：成员列表采用 `PortraitStage` 完整头像（多成员 `half-body` 合影仅用于 Room 空态）、Coordinator 标识、挂载项目与各成员实时运行态；成员区直出 `+ 添加成员` 入口，**右键任意成员头像/行即可直接设为/取消 Coordinator、打开 Bot 配置或移出聊天室**；
  - 低频管理（通讯录右键 / 信息卡 `…`）：新建 Room、添加成员、移除成员（说明停止活跃运行）、更换 Coordinator（移除 Coordinator 必选继任者）、挂载/取消挂载项目。
  - 对话流中 Room 逐收件人状态、Fork 分叉锚点与引用回跳可结合 [UI-Vault](https://github.com/tdwhere123/UI-Vault)（如 `kokonut:ai-citations`、`ai-elements:inline-citation`、`motion-primitives:morphing-popover`）按 Exodus Token 精修落地。
- **收件人行与逐收件人状态**（`domains/conversation/room/delivery/` + `interaction/` 收件人扩展位）：
  - 收件人行默认 `→ Coordinator`，`@` 后显所选成员；无有效 Coordinator 时禁用无 `@` 发送并说明原因；
  - 严格对齐 `RecipientDelivery` 终态（`accepted / dispatching / native_accepted / rejected / unknown / cancelled`），原生接受后跟真实 Run；`unknown` 显「正在核对」禁直接重试；只重试确定失败项；成员单独停止；被移出作者回复显「已中断」。
- **Fork**（`domains/conversation/fork/`）：
  - 消息菜单「从这里分叉」仅对可证明切点启用，否则灰显说明原因；原生失败明确报错并提供「带摘要续接」；跨项目直接引导「带摘要续接」；
  - Fork 临时层视图带来源面包屑，内改模型仅影响本 Fork；「带回结论」在原对话生成来源引用消息，零模型请求；L1 分叉锚点卡与进化版智能分支轨道数据联动。

## 范围外

- Room 派发 Worker 委派卡与回报（`F1f`）；旧 Side Chat 与 `useSideChat` 登记到 `F1i` 删除。

## 写入范围

`apps/web/src/domains/conversation/{room,fork}/`、`domains/interaction/` 收件人行扩展实现、`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围                                                 | 内容与自绿检查                                      |
| -------------- | ------ | ----------------------- | ------------------------------------------------------------ | --------------------------------------------------- |
| Wave 1（并行） | `F1e1` | AGY2/1 Hydrogen `xhigh` | `domains/conversation/room/`（头部、房间信息卡、管理与新建） | 房间信息卡、成员增删、换 Coordinator 与挂载项目     |
| Wave 1（并行） | `F1e2` | Sol `high`              | `domains/conversation/room/delivery/`、收件人扩展位          | 逐收件人终态权威、重试与 `unknown` 禁止直接重试测试 |
| Wave 1（并行） | `F1e3` | AGY2/1 Hydrogen `xhigh` | `domains/conversation/fork/`                                 | 严格分叉、临时层、锚点卡、带回结论、带摘要续接      |

## 关键事实与落点

- 按 `B13R2` 从 `@exodus/client-runtime/conversation` 与 `@exodus/contracts/conversation` 消费 Room 与 Fork 全部命令、选择器与投递状态联合；服务端为终态唯一权威，客户端绝不以本地状态机否决更高版本事实。

## 验收

- 无 `@` 只投 Coordinator，`@A @B` 只投 A/B；部分失败只重试失败项；`unknown` 先核对；先开始后完成不重排；停一人不停他员。
- 两类 Fork 失败明确报错并提供续接；「带回结论」零模型请求；**看图审美验收**：`AGY1 Opus 5.5 high`（额度紧回退 `Neon`）核对 Room 叠放头像、收件人行、逐人状态与 Fork 临时层截图。
- 分层快门禁 + 画廊五态 + 隔离浏览器测试（本地可编程模型端点）。

## 完成记录

- 2026-11-30：完成 `F1e1`（`ConnectedRoomHeader`、`ConnectedRoomCompanionCard`、`CreateRoomModal`、`RoomManageDialog` 与 Coordinator 强制继任交接）、`F1e2`（逐收件人终态权威、仅重试 `rejected`、`unknown` 禁直接重试、单成员停止与 `seq` 稳定序）、`F1e3`（严格可证明切点分叉、跨项目摘要续接、Fork 临时层与零模型「带回结论」）。
- 验证：`check-repository-structure`、`typecheck`、`knip`、35/35 单元测试与 `pnpm --filter @exodus/web build` 全绿。
- `NOT_VERIFIED`：真实服务端多成员 Room/Fork E2E 与全主题看图精修归 `F2`。

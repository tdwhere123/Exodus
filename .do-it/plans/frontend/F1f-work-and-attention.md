# F1f — 后台工作、待处理、动态与 Automation 管理

| 状态    | 依赖                                         | 实现                                    | 评审                                     |
| ------- | -------------------------------------------- | --------------------------------------- | ---------------------------------------- |
| planned | F1b、F1c、F1d、B15；设计门 议题 C（环境与 Automation 呈现） | Sol（注意力汇总与审批通道）+ AGY2/AGY1 Hydrogen | Astra 单评审一轮（权限通道与零唤醒红线） |

**规范**：[product](../../specs/product.md) D14、D18、D19、D27、D31；[conversations §8、§10](../../specs/conversations.md#8-worker)；[architecture](../../specs/architecture.md) 受控 Automation 执行；[space-architecture §9](../../ui-ux/space-architecture.md#9-presence-与注意力)。

## 目标

- **Worker 视图**：只读，带自身署名与派发者，显示 Bot 代答的署名记录，可以取消或重试，以临时层打开并可返回。
- **委派卡**：原对话中原地更新状态。
- **后台工作视图**：按"需要你 / 运行中 / 已完成"分组。
- **壳层"待处理"**：只收卡在用户这里的事，可以就地回答或批准，处理即消失。
- **动态视图**：不计数，提醒强度按来源设置。
- **Automation 管理视图**：管理规则、授权与披露。
- **Automation 报告**：送达后在会话中以署名卡片呈现。

## 范围内

- **注意力汇总选择器**（`client-runtime`，唯一权威）：只纳入后端状态为"等用户"的项：
  - 审批通道请求（Main、Room、Fork、Worker）；
  - 升级给用户的提问；
  - `waiting` 的 WorkItem（原因：`failed` / `user_decision` / `unknown_outcome`）；
  - `awaiting_approval` 的 Automation；
  - 项目准入审批（`B15`）。
- **壳层待处理**：
  - 指示器只在有事时显示计数；列表可以就地回答、批准或拒绝，也可以跳回原位置。
  - 会话内卡片与列表指向同一后端请求，任一处处理，两处同步消失。
  - 权限审批在任何界面都只接受用户本人的回答。
- **Worker 视图与委派卡**：
  - 只读时间线复用 `F1b`，头部显示 Worker 署名、派发者（Bot 或 Automation）与负责 Bot；
  - Bot 代答以 Bot 署名显示；审批与提问卡复用 `F1d` 的 L1 宿主；可以取消、重试；
  - 委派卡原地更新状态，不计入 Main 未读，只算"新成果"；"带入对话"把结果引用插入目标 Composer，不自动发送。
- **后台工作视图**：按派发者和负责 Bot 筛选；结果未知时显示"正在核对"。
- **动态视图**：
  - 内容：后台结果、Automation 运行记录、环境事件（PR、Webhook、定时、宿主状态）、`history_gap` 缺口。
  - 可按 Bot、来源、项目筛选；每个来源的提醒强度可设：静默（默认）、亮点提醒、系统通知；系统通知默认关闭。
- **Automation 管理视图**：
  - 规则与状态（`active / paused / awaiting_approval / revoked / unbound`）；
  - 持续执行授权与 `user_private` 披露授权；
  - 暂停、恢复、取消、批准提案；报告送达目标的设置（`B15`）。
- **Automation 报告卡**（L1）：在目标会话中以 Automation 署名呈现，不显示为 Bot 发言。
- **观察空间预设**（可选）：一个不含 Bot、只看动态与环境订阅的系统预置空间。

## 范围外

- 后端派发、回报、提问路由、准入审批与报告送达的语义（`B15`）。
- 旧 `ThreadPullRequestsPanel` 与原生定时任务中的线程选项，登记到 `F1i`，后端路径归 `B17`。

## 写入范围

`apps/web/src/exodus/work/`、`packages/client-runtime/src/exodus/attention/`（新增）、壳层待处理挂载位（`shell/` 的单一挂载点）、`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 1 | `F1f1` | Sol | `client-runtime/src/exodus/attention/`、`work/attention/`、壳层挂载点 | 汇总选择器与待处理列表；Bot 代批被拒、两处同步消失 |
| Wave 2（并行） | `F1f2` | AGY2 Hydrogen | `work/worker/`、`work/background/` | Worker 视图、委派卡、后台工作视图 |
| Wave 2（并行） | `F1f3` | AGY2 Hydrogen | `work/activity/` | 动态视图与提醒设置 |
| Wave 2（并行） | `F1f4` | AGY1 Hydrogen | `work/automation/` | Automation 管理与报告卡 |
| Wave 3（可选） | `F1f5` | AGY1 Hydrogen | 系统预置空间定义 | 观察空间预设 |

## 关键事实与落点

- 工作：`makeAnswerWorkRuntimeRequestEnvelope`、`makeCancelWorkEnvelope`、`makeRetryWorkEnvelope`、`makeMarkWorkUiDeliveredEnvelope`、`makeMarkWorkUserViewedEnvelope`、`selectWorkDelegationRowsL1`、`selectCurrentWorkAttempt`、`selectLatestWorkDeliveryForItem`。
- 环境与 Automation：`selectAwaitingApprovalRules`、`selectAutomationGrants`、`selectDisclosureGrants`、`selectObservationRuleStatusSummary`、`selectSubscriptionsWithHistoryGap`、`buildObservationNotificationFeed`、`selectRecentObservationEvents`。
- 状态联合：`WorkItemStatus`、`WorkWaitingReason`、`WorkAttemptTerminalOutcome`、`WorkDeliveryKind`（`packages/contracts/src/exodus/work/work.ts:49–88`）。
- 规则约束：模型类 Automation 必须有 `responsibleBotId`（`packages/contracts/src/exodus/observation/observation.ts:223`）。

## 验收

- 待处理只出现真实的等待项：处理后两处同步消失；无事时指示器不显示。
- 任何 Bot 经任何入口回答审批通道均被拒，有服务端拒绝测试。
- 打开待处理、动态、后台工作、Worker 视图均零模型请求；打开"新成果"后记录已查看。
- Automation 报告以 Automation 署名呈现，且不启动回合。
- 分层快门禁，加画廊五态与浏览器测试（本地可编程模型端点）。

## 完成记录

（待填写）

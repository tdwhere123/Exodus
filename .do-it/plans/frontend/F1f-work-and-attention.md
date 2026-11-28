# F1f — 待处理、底角收缩图标簇、后台工作、动态与 Automation 管理

| 状态    | 依赖               | 实现                                                             | 评审                                         |
| ------- | ------------------ | ---------------------------------------------------------------- | -------------------------------------------- |
| planned | F1b、F1c、F1d、B15 | Sol（注意力汇总与审批通道）+ AGY2/1 Hydrogen xhigh（视图与入口） | 代码红线 `Astra high` + 看图审美 `Neon high` |

**规范**：[product](../../specs/product.md) D14、D18、D19、D27、D31；[conversations §8、§10](../../specs/conversations.md#8-worker)；[architecture](../../specs/architecture.md) 受控 Automation 执行；[space-architecture §9](../../ui-ux/space-architecture.md#9-presence-与注意力)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已全部确认含议题-be-结论)；[DESIGN.md §4](../../ui-ux/DESIGN.md)。

## 目标

- **顶部极致克制「待处理」**：右上角常态完全留白，仅在有卡在用户这里的事时亮出唯一暖点计数；点开就地审批或回答，处理即消失；
- **导航槽底角收缩微图标簇**：将后台工作、动态、自动化/环境订阅低调收缩在导航槽最底角（悬停浮现名称与一句话摘要），点击在**右栏页签或临时层**打开统一「工作与动态」视图，不污染顶栏；
- **Worker 视图与委派卡**：只读，显自身署名、派发者与 Bot 代答署名记录，以临时层打开并可返回；委派卡原位更新不计 Main 未读；
- **Automation 管理与报告卡**：管理规则、授权、披露与送达目标；报告在会话内以 Automation 署名呈现且零回合启动。

## 范围内

- **注意力汇总选择器**（唯一权威已落在 `packages/client-runtime/src/work/attention/attention.ts` 的 `pendingAttentionItems` / `activityFeedItems`，经 `@exodus/client-runtime/work` 导出且已由 `presence.ts` 消费；按需核对扩展，绝不在 `observation/awareness/` 另建第二套注意力权威）：仅纳入后端状态为“等用户”的项——审批通道请求（Main/Room/Fork/Worker）、升级给用户的提问、`waiting` WorkItem（`failed`/`user_decision`/`unknown_outcome`）、`awaiting_approval` Automation、项目准入审批（`B15` 已完成）。
- **顶部唯一「待处理」与底角收缩入口**（`domains/work/attention/` + 壳层与底角单一挂载点）：
  - 顶部右上待处理暖点无事彻底隐藏；列表支持就地批准/拒绝/回答与跳回原锚点，与会话内卡片同步消失；权限审批在任何界面只接受用户本人回答；
  - 导航槽底角收缩图标组（悬停浮出 `后台运行 N · 动态 · 自动化` 摘要），点击以右栏页签或临时层打开统一「工作与动态」视图（三切页：后台工作 / 动态 / 自动化与环境订阅）。
- **Worker 视图、委派卡与后台工作**（`domains/work/{worker,background}/`）：
  - 只读时间线复用 `F1b`，头部显 Worker 署名、派发者（Bot 或 Automation）与负责 Bot；Bot 代答带署名；审批/提问复用 `F1d` L1 宿主；可取消/重试；
  - 委派卡原地更新，不算 Main 未读只算「新成果」；「带入对话」将结果引用插入目标 Composer，不自动发送；
  - 后台工作按「需要你 / 运行中 / 已完成」分组，支持按派发者/负责 Bot 筛选，未知结果显「正在核对」。
- **动态与 Automation 管理**（`domains/work/{activity,automation}/`）：
  - 动态：后台结果、Automation 记录、环境事件（PR/Webhook/定时/宿主状态）、`history_gap` 缺口；永不打红点；按来源设提醒强度（静默默认 / 亮点 / 系统通知默认关）；
  - Automation 管理：状态（`active / paused / awaiting_approval / revoked / unbound`）、持续执行授权、`user_private` 披露授权、暂停/恢复/取消/批准提案、报告送达目标设置（`B15`）；
  - Automation L1 报告卡：在目标会话内以 Automation 署名呈现，绝不冒充 Bot 发言。
- **观察空间预设**（可选）：不含 Bot、专看动态与环境订阅的系统预置空间。

## 范围外

- 后端派发、回报、提问路由、准入审批与报告送达语义（`B15`）。
- 旧 `ThreadPullRequestsPanel` 与原生定时任务线程选项登记到 `F1i`，后端路径归 `B17`。

## 写入范围

`apps/web/src/domains/work/`、`packages/client-runtime/src/work/attention/`（及 `@exodus/client-runtime/work` 显式导出）、壳层待处理与导航槽底角单一挂载点、`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围                                                                      | 内容与自绿检查                                                       |
| -------------- | ------ | ----------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Wave 1         | `F1f1` | Sol `high`              | `client-runtime/src/work/attention/`、`domains/work/attention/`、壳层待处理挂载点 | 汇总选择器核对、待处理浮层、底角收缩入口；Bot 代批被拒、两处同步消失 |
| Wave 2（并行） | `F1f2` | AGY2/1 Hydrogen `xhigh` | `domains/work/{worker,background}/`                                               | Worker 临时层、委派卡、后台工作切页                                  |
| Wave 2（并行） | `F1f3` | AGY2/1 Hydrogen `xhigh` | `domains/work/activity/`                                                          | 动态切页与按来源提醒设置                                             |
| Wave 2（并行） | `F1f4` | AGY2/1 Hydrogen `xhigh` | `domains/work/automation/`                                                        | Automation 管理切页与 L1 报告卡                                      |
| Wave 3（可选） | `F1f5` | AGY2/1 Hydrogen `xhigh` | 系统预置观察空间定义                                                              | 观察空间预设                                                         |

## 关键事实与落点

- 按 `B13R2` 从 `@exodus/client-runtime/{work,observation,automation}` 与 `@exodus/contracts/{work,observation,automation}` 消费全部工作、环境事实与 Automation 选择器/命令（`makeAnswerWorkRuntimeRequestEnvelope`、`makeCancelWorkEnvelope`、`makeRetryWorkEnvelope`、`makeMarkWorkUiDeliveredEnvelope`、`makeMarkWorkUserViewedEnvelope`、`selectWorkDelegationRowsL1`、`selectAwaitingApprovalRules`、`selectAutomationGrants`、`selectDisclosureGrants`、`selectSubscriptionsWithHistoryGap`、`buildObservationNotificationFeed` 等）。
- 模型类 Automation 必须有 `responsibleBotId`。

## 验收

- 待处理只收真实等待项，处理后两处同步消失，无事时顶栏右上完全留白；任何 Bot 经任何入口回答审批通道均被服务端拒绝。
- 打开待处理、底角悬停、工作/动态/Worker 视图均零模型请求；打开「新成果」记录已查看；Automation 报告以 Automation 署名呈现且零回合启动。
- **看图审美验收**：`Neon high` 审阅顶栏留白态/待处理态、底角收缩图标簇悬停与右栏/临时层多切页截图。
- 分层快门禁 + 画廊五态 + 隔离浏览器测试（本地可编程模型端点）。

## 完成记录

（待填写）

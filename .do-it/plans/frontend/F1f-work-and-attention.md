# F1f — 待处理、统一收件匣、后台工作、动态与全局自动化/订阅

| 状态 | 依赖               | 实现                                                             | 评审                                         |
| ---- | ------------------ | ---------------------------------------------------------------- | -------------------------------------------- |
| done | F1b、F1c、F1d、B15 | Sol（注意力汇总与审批通道）+ AGY2/1 Hydrogen xhigh（视图与入口） | 代码红线 `Astra high` + 看图审美 `Neon high` |

**规范**：[product](../../specs/product.md) D14、D18、D19、D27、D31；[conversations §8、§10](../../specs/conversations.md#8-worker)；[architecture](../../specs/architecture.md) 受控 Automation 执行；[space-architecture §9](../../ui-ux/space-architecture.md#9-presence-与注意力)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已全部确认含议题-be-结论)；[DESIGN.md §4](../../ui-ux/DESIGN.md)。

## 目标

- **右上角收件匣小图标 → 共享右侧悬浮毛玻璃卡槽位**：顶栏右上放一枚安静克制的小图标（无事低对比静息、仅后台运行显微灰环、有待处理项时角上亮一枚暖点；鼠标悬停微展开胶囊显简短文案；**点击在活动区右侧与伴侣小卡共用同一悬浮毛玻璃卡槽位无缝切换呈现 `等你处理 N | 动态`，绝不重叠**；动态顶部含进行中分组，永不打红点、不计数），导航槽底角不再堆叠三行入口；
- **Worker 视图与委派卡**：只读，显自身署名、派发者与 Bot 代答署名记录，以临时层打开并可返回；委派卡原位更新不计 Main 未读；
- **全局「自动化与订阅」管理 + 按 Bot 共享选择器**：为各 Bot 伴侣卡提供 `selectAutomationsByResponsibleBot` 同一权威视图与共享编辑器，同时由全局视图承接跨 Bot 汇总、无负责 Bot 的确定性 Automation 与独立环境订阅（入口挂在设置与 `⌘K`）；报告在会话内以 Automation 署名呈现且零回合启动。

## 范围内

- **注意力汇总选择器**（唯一权威已落在 `packages/client-runtime/src/work/attention/attention.ts` 的 `pendingAttentionItems` / `activityFeedItems`，经 `@exodus/client-runtime/work` 导出且已由 `presence.ts` 消费；按需核对扩展，绝不在 `observation/awareness/` 另建第二套注意力权威）：仅纳入后端状态为“等用户”的项——审批通道请求（Main/Room/Fork/Worker）、升级给用户的提问、`waiting` WorkItem（`failed`/`user_decision`/`unknown_outcome`）、`awaiting_approval` Automation、项目准入审批（`B15` 已完成）。
- **右上角收件匣接线**（复用 `F0R3c4` 落盘的 `domains/work/inbox/` 挂载至 `ShellTrailingSlot` + 共享右侧悬浮毛玻璃卡槽位）：
  - 静息小图标、运行中微灰环、有待处理暖点、悬停轻展开胶囊文案；点击无缝替换/切换右侧悬浮毛玻璃卡槽位（与伴侣卡互斥）；待处理列表支持就地批准/拒绝/回答与跳回原锚点，与会话内卡片及伴侣卡同源审批同步消失；权限审批在任何界面只接受用户本人回答；
  - 动态切页顶部呈现进行中后台工作、下方按时间流呈现动态（零计数、零红点），底部「查看全部」在右栏打开完整 `activity-feed`。
- **Worker 视图、叠合委派栈与后台工作**（复用 `F0R3g` 升级后的 `domains/work/worker/{WorkerDelegationStack,WorkerDelegationCard,WorkerReadOnlyView}` + `ui/motion/HoverScatterStack` 与 `domains/work/background/`）：
  - 只读时间线复用 `F1b`，头部显 Worker 徽标头像、派发者（Bot 或 Automation）、负责 Bot 与独立工作副本跳转；Bot 代答带署名且允许用户追加覆盖；审批/提问复用 `F1d` L1 宿主（并吸收 [UI-Vault](https://github.com/tdwhere123/UI-Vault) 的 `kokonut:ai-tool-approval`、`solidglass:ask-card`、`ai-elements:confirmation`、`ai-elements:question` 与并行执行 `kokonut:ai-agent-lanes` 精雕模式）；显式呈现宿主物理资源等待态（`waiting_resource`）、受限查看说明、取消（含等待中状态）与重试；
  - 委派卡原地更新，不算 Main 未读只算「新成果」；「带入对话」将结果引用插入目标 Composer，不自动发送；
  - 后台工作按「需要你 / 运行中 / 已完成」分组，支持按派发者/负责 Bot 筛选，未知结果显「正在核对」。
- **动态与全局「自动化与订阅」管理**（复用 `F0R3c4` `domains/work/automation/` 展示层 + `domains/work/activity/`）：
  - 动态：后台结果、Automation 记录、环境事件（PR/Webhook/定时/宿主状态）、`history_gap` 缺口；永不打红点、永不计数；按来源设提醒强度（静默默认 / 亮点 / 系统通知默认关）；
  - 全局自动化与订阅：按负责 Bot 分组另设「无负责 Bot」组，提供 `selectAutomationsByResponsibleBot` 供 `F1a` 伴侣卡同源消费；管理状态（`active / paused / awaiting_approval / revoked / unbound`）、持续执行授权、`user_private` 披露授权、共享创建/编辑表单（支持由伴侣卡预填 `responsibleBotId`）、报告送达目标设置（`B15`）；
  - Automation L1 报告卡：在目标会话内以 Automation 署名呈现，绝不冒充 Bot 发言。

## 范围外

- 后端派发、回报、提问路由、准入审批与报告送达语义（`B15`）。
- 旧 `ThreadPullRequestsPanel` 与原生定时任务线程选项登记到 `F1i`，后端路径归 `B17`。

## 写入范围

`apps/web/src/domains/work/`、`packages/client-runtime/src/work/attention/`（及 `@exodus/client-runtime/work` 显式导出）、壳层右上 `ShellTrailingSlot` 与共享右侧悬浮卡槽注册、`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围                                                            | 内容与自绿检查                                                                           |
| -------------- | ------ | ----------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Wave 1         | `F1f1` | Sol `high`              | `client-runtime/src/work/attention/`、`domains/work/{attention,inbox}/` | 汇总选择器核对、右上悬停收件匣与共享右侧卡槽接线；Bot 代批被拒、三处同步消失、动态零打点 |
| Wave 2（并行） | `F1f2` | AGY2/1 Hydrogen `xhigh` | `domains/work/{worker,background}/`                                     | Worker 临时层、委派卡、后台工作视图                                                      |
| Wave 2（并行） | `F1f3` | AGY2/1 Hydrogen `xhigh` | `domains/work/activity/`                                                | 动态视图与按来源提醒设置（零计数、零红点）                                               |
| Wave 2（并行） | `F1f4` | AGY2/1 Hydrogen `xhigh` | `domains/work/automation/`                                              | 全局「自动化与订阅」视图、共享编辑器、`selectAutomationsByResponsibleBot`、报告卡        |

## 关键事实与落点

- 按 `B13R2` 从 `@exodus/client-runtime/{work,observation,automation}` 与 `@exodus/contracts/{work,observation,automation}` 消费全部工作、环境事实与 Automation 选择器/命令（`makeAnswerWorkRuntimeRequestEnvelope`、`makeCancelWorkEnvelope`、`makeRetryWorkEnvelope`、`makeMarkWorkUiDeliveredEnvelope`、`makeMarkWorkUserViewedEnvelope`、`selectWorkDelegationRowsL1`、`selectAwaitingApprovalRules`、`selectAutomationGrants`、`selectDisclosureGrants`、`selectSubscriptionsWithHistoryGap`、`buildObservationNotificationFeed` 等）。
- 模型类 Automation 必须有 `responsibleBotId`。

## 验收

- 待处理只收真实等待项，处理后两处同步消失，无事时顶栏右上仅保留低对比静息收件匣图标且零红点零计数；任何 Bot 经任何入口回答审批通道均被服务端拒绝。
- 打开待处理、收件匣悬停、工作/动态/Worker 视图均零模型请求；打开「新成果」记录已查看；Automation 报告以 Automation 署名呈现且零回合启动。
- **看图审美验收**：`Neon high` 审阅顶栏静息收件匣/待处理暖点、共享右侧悬浮卡槽与右栏/临时层多切页截图。
- 分层快门禁 + 画廊五态 + 隔离浏览器测试（本地可编程模型端点）。

## 完成记录

- 2026-11-30：完成 `F1f1`（统一 `attention.ts` 权威与真实 `ProjectGrantRequest` 校验、`ConnectedInboxHost` 共享右悬浮互斥卡槽、`AttentionResourceView`）、`F1f2`（`ConnectedWorkerDelegation`、`ConnectedWorkerLayerView`、`BackgroundWorkResourceView`）、`F1f3`（`ActivityFeedResourceView`、`history_gap` 与默认静默按源提醒设置，零红点零计数）、`F1f4`（`AutomationResourceView`、`selectAutomationsByResponsibleBot`、`ConnectedAutomationEditorModal` 与零回合启动 L1 `AutomationReportCardL1`），全部注册至 `exodusViewManifests.ts`。
- 验证：`check-repository-structure`、`typecheck`、`knip`、`@exodus/client-runtime` 10/10 + `@exodus/web` 单元与 Chromium 浏览器测试及 `pnpm --filter @exodus/web build` 全绿。
- `NOT_VERIFIED`：真实服务端多端同步消隐 E2E 与看图打磨归 `F2`。

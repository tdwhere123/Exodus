# F1a — 关系与身份：通讯录、Presence、头像、伴侣卡、右键管理与首次启动

| 状态 | 依赖                | 实现                                                                                                            | 评审                           |
| ---- | ------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| done | F0R3、B16（已完成） | Sol（Presence）+ AGY1 Opus 5.5 high（通讯录/悬浮伴侣卡，回退 Neon）+ AGY2/1 Hydrogen xhigh（右键管理/首次启动） | `Neon high`（语义 + 红线收口） |

**规范**：[product](../../specs/product.md) D01、D03–D07、D31、D32；[conversations §1–§2](../../specs/conversations.md#1-bot-与创建)；[space-architecture §5、§9](../../ui-ux/space-architecture.md)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已全部确认含议题-be-结论)；[DESIGN.md §4、§6](../../ui-ux/DESIGN.md)。

## 目标

默认空间的导航槽呈现安静极简的分组 Bot / Room 通讯录（支持经壳层顶栏一键折叠为 `52–54px` 极窄图标轨），主 Bot 置顶，Presence 六维度如实呈现；会话顶栏显式伴侣卡开关按钮或点对象名轻开**高频伴侣卡**，低频编辑、人格安全阀、准入与生命周期操作收进专属 **`BotConfigModal` 浮窗**；首次启动完成“连接模型 → 创建第一个 Bot（允许未就绪）→ 进入 Main”，批量代建结果卡支持只重试失败项。

## 范围内

- **Presence 汇总选择器**（基于 `B13R2`/`B15` 已落盘的 `packages/client-runtime/src/bot/presence/presence.ts` 核对补齐，不另起炉灶）：
  - 汇总六个独立维度：交流（各 binding 运行/排队/暂停/资源等待）、后台工作、等你处理、新成果（`uiDeliveredAt` / `userViewedAt`）、未读（消费 `B16` 真实阅读游标）、生命周期（就绪/模型未就绪/归档/删除中）；
  - 输出主提示（生命周期异常直接替换主提示 > 等你处理 > 失败 > 未读 > 仅后台运行 > 新成果）与可跳转分项。
- **邻居双构图身份头像组件**（`domains/relations/avatar/`）：
  - 消费 `F0R1` 已编译落盘的 `apps/web/src/assets/avatars/` 12 位暖水粉邻居透明 WebP（`< 500 KB`）与 `avatarCatalog.ts`，支持 `variant: "headshot" | "half-body"` 与用户自定义上传图片；
  - 浅色模式默认**裸透明**不强裁发梢，纯黑暗黑模式启用微亮径向后置柔盘（`--ex-avatar-backdrop`）；状态仅由外部微徽标 + 文字表达，永不改头像色；
  - `headshot` 服务通讯录、顶栏与消息流；`half-body` 服务空态/初见（按已定案的 **方案 C 居中精巧留白**）、选邻居与资料页；
  - Room 为 `headshot` 叠放（Coordinator 主位，底色垫边防粘连）；Worker 全站复用 `ui/brand/WorkerAvatar` 中性徽标 + 可选 12px 责任 Bot 角标。
- **通讯录视图**（`contacts`，单例，挂导航槽，复用 `F0R3e` 落盘的 `domains/relations/contacts/`）：
  - 按「邻居 / Bot（主 Bot 置顶）」与「聊天室 / Room」两个可折叠轻分组呈现，组尾配 `+` 打开新建轻浮窗；归档 Bot 弱化或折叠；经壳层顶栏左上按钮一键收起为 `52–54px` 极窄图标轨（两组间以细微横线分隔）；
  - 行尾遵循三层双编码提醒（暖色圆点+阻塞事由 / 提重对象名+真实最新消息摘要+中性灰未读计数 / 仅后台运行极轻旋转微环且零数字零红点），悬停看六维 Presence 明细与快捷跳转；底角仅保留唯一「设置」入口位（`F1h` 填充；待处理与动态收敛至右上收件匣，点击在右侧悬浮毛玻璃卡槽位与伴侣卡互斥切换）；
  - 行右键菜单提供重命名、伴侣卡/Bot 配置浮窗、人格查看、归档/删除入口。
- **Bot 资料分层呈现（`bot-profile` 复用严格 `BotProfileResourceRef { kind: "bot-profile", botId }`，由容器呈现态区分伴侣小卡 vs 专属配置浮窗）**：
  - **高频伴侣小卡接线**（直接复用 `F0R3` 落盘的 `domains/relations/companion/CompanionCard` 与 `domains/work/automation/BotAutomationsSection`，`280–320px` 悬浮 `ex-dropdown-glass rounded-2xl`，`height: auto`，与右上收件匣共用右侧悬浮卡槽位，由顶栏显式伴侣卡开关按钮或点对象名触发）：
    - 接真实投影按频次呈现：头部（含「配置」按钮与 `…`）→ 默认模型（行尾上下文微环）→ 当前项目 → 活跃 Worker（统一 `WorkerAvatar` 中性徽标 + 右下 12px 责任 Bot 角标）→ **「自动化 · N」折叠分组**（过滤 `responsibleBotId === botId` 的 Automation，支持就地暂停/恢复命令、待批准跳收件匣同源审批、`+ 新建` 打开预填该 Bot 的编辑器或仅插入 Composer 草稿不自动发送）→ Skills 折叠行 → 人格只读入口；
  - **专属 Bot 配置浮窗（直接复用 `F0R3e` 落盘的 `domains/relations/bot-config/BotConfigModal`）**：修改名称/头像/默认模型；人格只读正文、改动记录分页与按版本懒加载、回退上一版、重置为空；Skills 逐项开关（按稳定 Skill ID 显式区分加载中/失败/为空/旧缓存）；已授予 Project 准入清单与撤销入口；该 Bot 自动化与四维用量摘要；归档/恢复/永久删除（含影响说明、删除进度；**归档或删除身任 Room Coordinator 的 Bot 时强制同步指定继任 Coordinator**）。一期不建“长期记忆”空壳页签。
- **首次启动与创建 Bot**（`domains/relations/onboarding/`）：
  - 首次启动引导：模型连接（复用 Pi provider 设置能力）→ 创建表单（名称、头像、模型、一句话定位作人格种子，无可用模型保存为未就绪）；
  - L1 批量创建结果卡：逐项回执，只重试失败项。

## 范围外

- “关于我”、模型与连接设置页（`F1h`）；会话时间线（`F1b`）；Room 视图与房间信息卡（`F1e`）。
- 旧欢迎页与 `FirstRunGate` 登记到 `F1i` 删除清单。

## 写入范围

`apps/web/src/domains/relations/`、`packages/client-runtime/src/bot/presence/`（及 `@exodus/client-runtime/bot` 显式导出）、`space/` 注册表登记（单写者，顺序领取）。

## 分片与并行计划

| 波次           | 切片   | 模型                                  | 独占写入范围                                     | 内容与自绿检查                                                                                 |
| -------------- | ------ | ------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Wave 1         | `F1a1` | Sol `high`                            | `packages/client-runtime/src/bot/presence/`      | Presence 六维汇总与主提示优先级纯函数测试                                                      |
| Wave 1（并行） | `F1a2` | **AGY1 Opus 5.5 `high`**（回退 Neon） | `domains/relations/{avatar,contacts,companion}/` | 头像双尺度组件、通讯录（窄轨折叠与右键菜单，底角仅留设置位）、接线 `F0R3c4` 伴侣卡与自动化分组 |
| Wave 2（并行） | `F1a3` | AGY2/1 Hydrogen `xhigh`               | `domains/relations/bot-config/`                  | `BotConfigModal` 接线：人格安全阀分页、Skills 开关、项目准入、生命周期与 Coordinator 继任交接  |
| Wave 2（并行） | `F1a4` | AGY2/1 Hydrogen `xhigh`               | `domains/relations/onboarding/`                  | 首次启动、创建表单、L1 批量创建结果卡                                                          |

## 关键事实与落点

- 按 `B13R2` 12+2 拓扑从 `@exodus/client-runtime/{bot,work,automation,execution,conversation}` 显式子路径消费已有投影与命令（`selectActiveBots`、`selectMainBot`、`selectBotModelReadiness`、`selectAvailableSkillsForBot`、`selectBotBatchCreateCardView`、`selectIsOnboardingRequired`、`selectBotArchiveImpactView`、`selectDeletionJobProgress`、`Persona` 命名空间、`selectWorkItemsByOriginConversation`、`selectAwaitingApprovalRules`、`selectPhysicalResourceWaitSummary`、`selectMainSendEligibility` 等）。
- 本卡是上述投影的首个正式生产 UI 消费者；若发现投影缺字段，回对应后端合同补，绝不在前端推断。
- `B16` 阅读游标已完成，直接接入真实未读计数，不再做不可用占位。

## 验收

- Presence 六维度均来自真实投影：同一 Bot 同时回复中、有 Worker 等审批、有暂停队列时，三项分别可见且不合并忙/闲。
- 点对象名轻开悬浮伴侣小卡零表单零干扰；右键/管理中回退与重置人格生成新版本历史可查；无模型时创建出“未就绪”Bot；批量重试不复制已成功项。
- 打开通讯录、折叠窄轨、悬停、打开伴侣卡与资料管理均零模型请求。
- **看图审美验收**：`Neon high` 审阅画廊五态及浅色（`Ember` 默认 / `Grove` / `Ocean`）+ 纯黑松绿 × 窄轨/展开/悬浮伴侣卡真实截图。
- 分层快门禁 + 隔离浏览器测试。

## 完成记录

- 2026-11-30：完成 6 维独立 Bot Presence、双构图邻居头像、通讯录右键菜单与悬停明细、高频伴侣卡、BotConfigModal（人格分页/Skills 5 态/Coordinator 交接）、首次启动与 L1 批量创建结果卡；经 `Neon high` 红线评审并完成全部 4 P1 / 4 P2 回归修复。
- 验证：`check-repository-structure`（`errors=0 staleRatchets=0`）、`@exodus/client-runtime` + `@exodus/web` typecheck、`knip:check:files`、`knip:check:exports`、`vp test` 与 `pnpm --filter @exodus/web build` 全绿。
- `NOT_VERIFIED`：真实服务端 E2E 联调与跨主题精细看图打磨留待 `F1i` 切流后在 `F2` 统一验收。

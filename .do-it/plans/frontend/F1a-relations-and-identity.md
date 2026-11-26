# F1a — 关系与身份：通讯录、Presence、头像、Bot 资料与首次启动

| 状态    | 依赖                                   | 实现                                   | 评审                     |
| ------- | -------------------------------------- | -------------------------------------- | ------------------------ |
| planned | F0R；未读维度接入依赖 B16；设计门 议题 C、头像素材规范 | AGY2/AGY1 Hydrogen + Sol（Presence 汇总） | Neon 单评审一轮 |

**规范**：[product](../../specs/product.md) D01、D03–D07、D31、D32；[conversations §1–§2](../../specs/conversations.md#1-bot-与创建)；[space-architecture §5、§9](../../ui-ux/space-architecture.md)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已确认)。

## 目标

默认空间的导航槽显示 Bot 与 Room 通讯录：主 Bot 置顶，Presence 按维度如实呈现。Bot 资料页可以查看、回退、重置人格，并管理模型、Skills 与生命周期。首次启动可以完成"连接模型 → 创建第一个 Bot（允许未就绪）→ 进入 Main"。主 Bot 批量代建的结果卡可以只重试失败项。

## 范围内

- **Presence 汇总选择器**（`packages/client-runtime/src/exodus/presence/`，唯一权威）：
  - 从现有投影汇总六个维度：交流（各 binding 的运行、排队、暂停、资源等待）、后台工作、等你处理、新成果（`uiDeliveredAt` / `userViewedAt`）、未读（`B16`）、生命周期（就绪、模型未就绪、归档、删除中）。
  - 输出主提示（等你处理 > 失败 > 进行中 > 新成果 > 未读，生命周期异常直接替换），以及可跳转的分项。
- **身份头像组件**（`relations/`）：
  - 纹章有双尺度：小尺寸显示剪影，32px 以上显示笔触；状态用徽标加文字表达，不改画色。
  - Room 头像为成员纹章叠放，Coordinator 在主位；Worker 用中性标记。
  - 接入设计期制作的纹章素材库；素材的制作与验收归 `DESIGN.md`。
- **通讯录视图**（`contacts`，单例，挂导航槽）：
  - Bot 与 Room 混排，主 Bot 置顶；归档的 Bot 弱化或折叠。
  - 每行显示头像、名字、主提示与计数，悬停卡片显示分维度明细；新建 Bot / Room 的入口。
- **Bot 资料视图**（`bot-profile`）：
  - 身份信息：名称、纹章、默认模型。
  - Skills 开关：按稳定 Skill ID，并显式区分未加载、失败、为空。
  - 人格：只读正文、改动记录分页、回退上一版、重置。
  - 生命周期：归档、恢复、永久删除，附影响说明与删除进度。
- **首次启动与创建 Bot**：
  - 首次启动视图：模型连接引导，复用 Pi provider 设置能力。
  - 创建表单：名称、纹章、模型、一句话定位（作为人格种子），无可用模型时保存为未就绪。
  - L1 批量创建结果卡：逐项回执，只重试失败项。

## 范围外

- "关于我"、模型与连接设置页（`F1h`）。
- 会话时间线（`F1b`）、Room 视图（`F1e`）。
- 旧欢迎页与 `FirstRunGate` 仍被旧外壳使用，登记到 `F1i` 删除清单。

## 写入范围

`apps/web/src/exodus/relations/`、`packages/client-runtime/src/exodus/presence/`（新增）、纹章素材目录（Pre-flight 确定）、`space/` 注册表登记（单写者，与同期 F1 卡顺序领取）。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 1 | `F1a1` | Sol | `client-runtime/src/exodus/presence/` | Presence 汇总与主提示规则；纯函数测试覆盖维度独立与优先级 |
| Wave 1（并行） | `F1a2` | AGY2 Hydrogen | `relations/avatar/`、素材目录 | 头像组件与素材接入；各尺寸、各状态在画廊中呈现五态 |
| Wave 2 | `F1a3` | AGY2 Hydrogen | `relations/contacts/` | 通讯录视图；浏览器测试覆盖主 Bot 置顶、悬停分项跳转 |
| Wave 2（并行） | `F1a4` | AGY1 Hydrogen | `relations/profile/` | Bot 资料视图；回退和重置都生成新版本 |
| Wave 2（并行） | `F1a5` | AGY2 Hydrogen | `relations/onboarding/` | 首次启动、创建 Bot、批量结果卡 |

## 关键事实与落点

- 已有投影与命令（`packages/client-runtime/src/exodus/index.ts`）：
  - Bot：`selectActiveBots`、`selectMainBot`、`selectBotModelReadiness`、`selectAvailableSkillsForBot`、`selectBotBatchCreateCardView`、`makeCreateBotEnvelope`、`makeRetryFailedBotBatchEnvelope`、`makeSetBotSkillEnabledEnvelope`；
  - 生命周期：`selectIsOnboardingRequired`、`selectBotArchiveImpactView`、`selectDeletionJobProgress`；
  - 人格：`Persona` 命名空间；
  - 工作：`selectWorkItemsByOriginConversation`；
  - 其他：`selectAwaitingApprovalRules`、`selectPhysicalResourceWaitSummary`、`selectMainSendEligibility`。
- 生产 UI 目前零消费上述投影（只有调试条在用），所以本卡是首个真实消费者。投影缺字段时，回到对应后端合同补，不在前端推断。
- "未读"在 `B16` 合入前显示为不可用状态，不伪造计数。

## 验收

- Presence 各维度都来自真实投影：同一个 Bot 同时回复中、有 Worker 等审批、有暂停队列时，三项分别可见，且不合并成忙/闲。
- 回退与重置生成新版本，历史可查；首次启动在无模型时创建出"未就绪"Bot，并提示下一步；批量重试不复制已成功的 Bot。
- 打开通讯录、悬停、打开资料页均零模型请求。
- 分层快门禁，加画廊五态与浏览器测试。

## 完成记录

（待填写）

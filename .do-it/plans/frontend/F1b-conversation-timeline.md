# F1b — 会话时间线、进化版智能分支轨道与长历史导航

| 状态 | 依赖                     | 实现                                                                                                                      | 评审                               |
| ---- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| done | F0R3、F1a、B16（已完成） | Sol（跨段连续、锚点与游标）+ AGY1 Opus 5.5 high（分支轨道与阅读节奏，回退 Neon）+ AGY2/1 Hydrogen xhigh（顶栏/搜索/轨迹） | `Neon high`（语义 + 交叉看图审美） |

**规范**：[product](../../specs/product.md) D08–D13、D30、D32；[conversations §3–§5](../../specs/conversations.md#3-main-连续时间线与执行段)；[space-architecture §5、§8](../../ui-ux/space-architecture.md)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已全部确认含议题-be-结论)；[DESIGN.md §4](../../ui-ux/DESIGN.md)。

## 目标

`conversation` 视图（时间线呈现）承载 Main、Room、Fork 与只读 Worker：

- 跨执行段连续显示，段边界可展开“本次带入了什么”；
- **进化版智能分支轨道**（基于 `kokonut:ai-branches` + 鱼眼渐变 + 毛玻璃浮卡）统一承载全历史刻度、章节标记、段边界与 Fork 分叉曲线（永不混入 Worker）；
- 极简会话顶栏只显对象名（点之开伴侣卡）与项目胶囊，搜索按 `⌘/Ctrl+F` 或细轨按需呼出；
- 按 `B16` 规则在视口可见且读到最新正式消息时显式推进阅读游标；
- 工具调用单行折叠 + 左 `1px` gutter 渐进披露。浏览、跳转、搜索全程零模型唤醒。

## 范围内

- **跨段连续时间线与阅读游标**（`domains/conversation/{timeline,handoff}/`）：
  - 基于 `@legendapp/list`，`keepAlive`，按跨段稳定展示顺序排列，旧段晚到结果原位更新；
  - 复用 `F0R3e` `TimelineHandoffDivider` 与 `TurnChangeCapsule`：段边界（切项目、重新开始、上下文不可安全重放）与段内切模型交接可展开“本次带入了什么”并回跳原文；Pi 压缩为轻提示可展开；有代码改动的回复底部附轻量变更胶囊直达右栏对应工作副本与文件 Diff；
  - **`B16` 阅读游标推进**：仅当会话在当前可见窗口、最新正式消息进入视口（停留 ~1 秒或用户发出新消息）时显式发送已读命令；手动翻看早期历史或锚点跳读绝不清除后续未读；另提供手动「全部已读」。
- **进化版智能分支轨道与长历史导航**（复用 `F0R3` 落盘的 `domains/conversation/branch-rail/` + `F0R2` `rail-core`，接真实轨道/章节/Fork 投影）：
  - 基于 `kokonut:ai-branches` SVG 三次贝塞尔曲线分支树 + 边缘渐变淡隐 + 指针靠近鱼眼放大与亮度梯度 + `ex-dropdown-glass` 毛玻璃双行预览浮卡（`<560px` 自动隐藏，永不混入 Worker）；
  - 点击节点经 `windowAround` 锚点跳读并出现「回到最新」；点击 Fork 曲线分支直接切换 Fork 临时层；
  - 章节标记、改名与删除（默认标题为日期+首句截断，零模型调用）；
  - 会话内搜索（`⌘/Ctrl+F` 或轨道顶部触发，复用 `F0R2` 拆出的 `FindBar` 零 DOM 破坏高亮）：已加载前端搜、更早历史由后端返回锚点。
- **极简会话顶栏**（`domains/conversation/header/`）：
  - 左侧对象名/小头像（点之亦可开伴侣卡）与当前项目上下文胶囊（无项目时隐藏；可切换项目、回到无项目、开新段；「重新开始」及「带本段摘要续接」L1 确认）；最右侧置一枚**显式伴侣卡开关图标按钮**（一键开合右侧伴侣卡/房间信息卡）。
- **工具轨迹与对话流组件深化（借鉴 `UI-Vault` 去 AI 味）**（`domains/conversation/{trace,handoff}/`）：
  - 复用 `F0R3g` 升级后的 `ConversationToolTrace`、`WorkLog` 与 `ui/motion/RevealDisclosure`，默认顶部分割线 + 单行折叠，多级清晰披露与流式原位稳定，部分参数从不显示“已完成”；
  - 深化对话流卡片品质时，按需吸收用户精选库 [UI-Vault](https://github.com/tdwhere123/UI-Vault) 中对应模式（如 `ai-elements:chain-of-thought`、`ai-elements:tool`、`solidglass:agent-run`、`kokonut:ai-diff-review`、`ai-elements:checkpoint`、`bencho:context-meter` / `solidglass:context-ring`、`kokonut:ai-citations`），统一改写为 Exodus 语义 Token、Phosphor 图标与 `ui/motion/` 自包含深组件，杜绝泛化模板卡片。

## 范围外

- Composer（`F1c`）；富内容渲染器（`F1d`，本卡只提供行内挂载位）；Room 收件人状态与房间信息卡（`F1e`）；Worker 专有头部与审批卡（`F1f`）。
- 旧 `ChatView` 与旧 `MessagesTimeline` 编排登记到 `F1i`。

## 写入范围

`apps/web/src/domains/conversation/{timeline,history,branch-rail,header,trace}/`、`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次           | 切片   | 模型                                  | 独占写入范围                     | 内容与自绿检查                                                                        |
| -------------- | ------ | ------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------- |
| Wave 1         | `F1b1` | Sol `high`                            | `domains/conversation/timeline/` | 跨段连续、段边界交接、`B16` 视口阅读游标推进规则与长历史虚拟滚动测试                  |
| Wave 2（并行） | `F1b2` | **AGY1 Opus 5.5 `high`**（回退 Neon） | `domains/conversation/history/`  | 进化版智能分支轨道接入真实投影（章节 + 段边界 + Fork 曲线）、锚点跳转与阅读流视觉节奏 |
| Wave 2（并行） | `F1b3` | AGY2/1 Hydrogen `xhigh`               | `domains/conversation/header/`   | 极简会话顶栏、项目切换器、重新开始确认、按需搜索弹层                                  |
| Wave 2（并行） | `F1b4` | AGY2/1 Hydrogen `xhigh`               | `domains/conversation/trace/`    | 工具轨迹单行折叠 + 左 `1px` gutter 渐进披露与流式稳定                                 |

## 关键事实与落点

- 按 `B13R2` 从 `@exodus/client-runtime/conversation`（及 `/conversation/timeline`）消费：`createTimelineQueryInvoker`、`makeTimelineRulerRequest`、`makeTimelineWindowAroundAnchorRequest`、`makeTimelineWindowPageRequest`、`makeTimelineSearchRequest`、`makeChapterCreateMarkEnvelope`/`Rename`/`Delete`、`selectChapterAnchorsForConversation`、`selectForkCutPointAnchors`、`selectWorkerDispatchAnchors`、`selectRulerBucketAtOffset`、`selectSegmentBindingsForConversation`、`makeSegmentSwitchProjectEnvelope`、`makeSegmentRestartEnvelope`、`makeSegmentConfirmRestartSummaryEnvelope`、`selectProjectSwitchTargetState` 及 `B16` 阅读游标命令/选择器。
- 切项目缺准入返回阻塞审批，交 `F1f` 待处理通道。

## 验收

- 仅加载最近十轮时，经智能分支轨道或搜索可直接定位到半年前的某一轮；翻看历史不清除后续未读；回到最新后新消息仍发往当前段。
- 轨道静息克制无遮挡，悬停磁吸放大与毛玻璃预览精准、Fork 曲线清晰且不混入 Worker；`<560px` 自动隐藏；章节创建零模型请求。
- 浏览、跳转、搜索、展开交接均零模型请求；**看图审美验收**：`Neon high` 核对浅色（`Ember` 默认 / `Grove` / `Ocean`）与纯黑松绿下消息流留白、进化版分支轨道静息/悬停与顶栏克制度。
- 分层快门禁 + 画廊五态 + 隔离浏览器测试。

## 完成记录

- 2026-11-30：完成 `F1b1`（跨段连续时间线、`B16` 视口阅读游标控制器与 `ConversationTimelineView`）、`F1b2`（连接智能分支轨道、章节标记与双源会话搜索）、`F1b3`（44px 极简会话顶栏、项目上下文胶囊与重开确认）、`F1b4`（流式安全工具轨迹适配器）并登记 `conversation` 视图至 `exodusViewManifests.ts`。
- 验证：`check-repository-structure`、`typecheck`、`knip`、全部单元与 Chromium 浏览器测试及 `pnpm --filter @exodus/web build` 全绿。
- `NOT_VERIFIED`：真实服务端长历史 E2E 与全主题看图精修归 `F2`。

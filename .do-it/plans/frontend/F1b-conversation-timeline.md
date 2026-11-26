# F1b — 会话时间线与长历史导航

| 状态    | 依赖                          | 实现                                  | 评审                     |
| ------- | ----------------------------- | ------------------------------------- | ------------------------ |
| planned | F0R、F1a（头像）；设计门 议题 B | AGY2 Hydrogen + Sol（跨段连续与锚点） | Neon 单评审一轮 |

**规范**：[product](../../specs/product.md) D08–D13、D30；[conversations §3–§5](../../specs/conversations.md#3-main-连续时间线与执行段)；[space-architecture §5、§8](../../ui-ux/space-architecture.md)。

## 目标

`conversation` 视图（时间线呈现）承载 Main、Room、Fork，以及只读的 Worker。时间线要求：
- 跨执行段连续显示，段边界可展开查看交接内容；
- 项目切换与跨天有路标；
- 章节可以标记、命名、删除；
- 全历史刻度条按整条历史计算；
- 可以通过锚点跳读并回到最新，会话内可以搜索；
- 工具调用与执行轨迹渐进披露。

浏览、跳转、搜索均零模型唤醒。

## 范围内

- **时间线骨架**：基于 `@legendapp/list`，`keepAlive`，按跨段稳定的展示顺序排列，旧段晚到的结果原位更新。
  - 段边界的原因（切项目、重新开始、上下文不可安全重放）显示在时间线上，可展开"本次带入了什么"并回跳原文。
  - Pi 压缩显示为轻提示，可展开。
- **会话顶栏**：对象身份；当前项目上下文切换器（切换项目、回到无项目、开新段）；"重新开始"及"带本段摘要续接"确认（L1）；分叉列表入口（内容由 `F1e` 提供）。
- **长历史导航**：
  - 全历史刻度条：比例不随已加载页数伸缩，叠加章节与段标记；
  - 章节大纲与命名：标题默认为日期加首句截断，不调用模型；
  - 跳转：`windowAround` 跳转，并有"回到最新"；
  - 会话内搜索：已加载部分在前端搜，更早的历史由后端返回锚点。
- **工具轨迹渐进披露**：
  - 复用 `F0R` 抽出的行渲染器；默认折叠为一行摘要，展开逐级显示。
  - 流式输出原位稳定，部分参数从不显示为"已完成"。

## 范围外

- Composer（`F1c`）；富内容渲染器（`F1d`，本卡只提供行内挂载位）。
- Room 收件人状态与成员条（`F1e`）；Worker 专有的头部与审批卡（`F1f`）。
- 旧 `ChatView` 与 `MessagesTimeline` 仍被旧外壳使用，登记到 `F1i`。

## 写入范围

`apps/web/src/exodus/conversation/`（时间线、顶栏、导航、搜索）；`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 1 | `F1b1` | Sol | `conversation/timeline/` | 跨段连续显示、段边界与交接展开、路标；长历史虚拟滚动测试 |
| Wave 2（并行） | `F1b2` | AGY2 Hydrogen | `conversation/header/` | 顶栏与项目切换、重新开始确认卡 |
| Wave 2（并行） | `F1b3` | AGY2 Hydrogen | `conversation/history/` | 刻度条、章节、锚点跳转、搜索 |
| Wave 2（并行） | `F1b4` | AGY1 Hydrogen | `conversation/trace/` | 工具轨迹渐进披露与流式稳定 |

## 关键事实与落点

- 时间线相关：`createTimelineQueryInvoker`、`makeTimelineRulerRequest`、`makeTimelineWindowAroundAnchorRequest`、`makeTimelineWindowPageRequest`、`makeTimelineSearchRequest`。
- 章节与锚点：`makeChapterCreateMarkEnvelope` / `Rename` / `Delete`、`selectChapterAnchorsForConversation`、`selectForkCutPointAnchors`、`selectWorkerDispatchAnchors`、`selectRulerBucketAtOffset`。
- 执行段：`selectSegmentBindingsForConversation`、`makeSegmentSwitchProjectEnvelope`、`makeSegmentRestartEnvelope`、`makeSegmentConfirmRestartSummaryEnvelope`、`selectProjectSwitchTargetState`。
- 切项目时如果没有准入，返回"需授予准入"，这条走 `F1f` 的待处理审批。

## 验收

- 只加载最近十轮时，仍可直接定位到半年前的某一轮；看完回来，新消息仍发往当前段。
- 刻度条比例按整条历史计算；章节创建不改变模型上下文，测试端点零请求。
- 浏览、跳转、搜索、展开交接均零模型请求。
- 长历史滚动与跳转无可见卡顿（定量基线在 `F2` 确定）。
- 分层快门禁，加画廊五态与浏览器测试。

## 完成记录

（待填写）

# FE-01 前端工程边界与性能基线

目的：在现有前端上做一轮可维护性改善和真实体验测量，再进入功能与视觉打磨。不是重建前端框架，也不以文件大小或 hook 数量判缺陷。

基线：`f222ee157e34681ba16c87c51320aac2b3f4c09d`。本地收尾完成后重新核对。规范：[space-architecture](../../ui-ux/space-architecture.md)、[前端准则](../../ui-ux/README.md)、[product D29–D33](../../specs/product.md)。使用现行前端工程 skill 与 do-it 通用流程。

## 两个可独立派发的 Issue

**A. Conversation shell 的业务行为归位。** `apps/web/src/shell/ConnectedConversationWorkspace.tsx:192–331` 同时处理 Fork eligibility、envelope、执行、错误、焦点和 runtime request；394–462 处理 Room recipient，512–639 处理 chapter 交互。按明确职责提取至现有 conversation/interaction 能力域，shell 保留环境、容器和导航注入。不要创建通用 action plugin、新全局状态库或空包装。

保留已有正确行为：218–263 的重复 Fork 防护与晚到结果焦点 guard；`composerSubmission.ts:173–176,239–258,269–320` 的冻结提交、unknown 不重发、同 requestId 重试、仅确认 accepted 后按快照清草稿；Room recipient 的 remount/成员移除语义。后续 FE-02 使用这里确定的请求边界。

**B. 可复验的启动、输入、长列表与保活测量。** 不需要等待 A 的代码修改，可先记录现状，写入不冲突的本地 fixture/报告。测量冷启动至壳可见、至 Composer 可输入、输入与 IME、1000 条以上历史消息滚动、流式输出同时切换面板、1 个活动会话与多个保活视图、反复切换后的内存与订阅回收。样本包含长中英文本、代码/富内容与多 segment，注明硬件、构建模式、视口和数据。

记录时长分布、长任务、React commit、DOM/订阅数、请求数和稳定内存区间；区分网络、数据准备、selector 和渲染成本。首次数据后才确定优化预算，不凭“体感顺滑”关闭。只在定位到瓶颈时改一处路径并同条件复测；没有瓶颈可作为排除结论关闭。

## 已有基础与测量入口

- Compiler 已在 `apps/web/vite.config.ts:390` 启用，`test/reactCompilerCoverage.test.ts:13–34` 已有 coverage gate；不重新接入或批量加 memo。
- `ConversationTimelineContent.tsx:523–599` 已使用 LegendList，`client-runtime/.../threadDetail.ts:320–343,393–416` 已隔离流式文本；不要声称每 token 全表重渲染。
- `ConnectedConversationTimeline.tsx:70–84` 与 `useTimelineWindow.ts:40–55` 的全部 segment detail 订阅是待测入口；`useTimelineWindow.ts:203–227` 已有 visible gate 与 abort，`protocol/projection/subscriptions.ts:144–154` 已共享环境 stream。多个 hook 不等于多个 socket。
- `KeepAliveViewHost.tsx:214–229` 的滚动位置扫描可测；238–324 的 DOM 身份/滚动/parking/inert、342–384 的禁用不加载必须保持。不要为性能猜测重写 KeepAlive。

## 验收

工程抽取以行为等价为准：既有 shell tests 中 Room recipient（450–518）、晚到 Fork（662–703）等按实际变动复验；只针对真实缺口补测试。结构依赖、受影响 typecheck/lint、Compiler coverage 通过。性能 Issue 必须有可重复数据与明确“修复/未证实/留待某环境验证”的结论，负责本轮冷启动、可输入及长列表验证，不能转给视觉卡后遗漏。

涉及 `ConnectedConversationWorkspace`、timeline/request 入口与 interaction store 的改动由当前 Issue 独占，FE-02 在边界确定后接入；测量阶段不改共享生产文件。测试、构建按仓库资源纪律执行。上述真实浏览器与性能结果本包全部 `NOT_VERIFIED`，要由本地实施者实际完成。

范围完成并通过 review、本地验收后删除本卡；保留的性能复现 fixture 与必要预算进入现有测试/手册，不建立第二套监控或状态框架。

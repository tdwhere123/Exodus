# FE-05 — 新架构下冷启动、输入、长列表与保活性能基线实测与热点收敛

| 阶段                       | 依赖            | 单写者共享文件 |
| -------------------------- | --------------- | -------------- |
| Stage 1 · 底层架构重构收尾 | `FE-01`–`FE-04` | —              |

**规范与依据**：[前端准则 §2.9](../../ui-ux/README.md#2-前端工程准则强制基线)、[DESIGN §7](../../ui-ux/DESIGN.md#7-性能与验收预算f2-实测回填)、[web-ui.md](../../../docs/internals/web-ui.md)、`frontend-engineering` + `test-exodus-app` skill。

## 目标

在 `FE-01`–`FE-04` 完成底层状态去重、启动管线合一与 `Connected*` 层瘦身之后，对干净架构进行可复现的全链路真实性能采样（冷启动、输入/IME、1000+ 长会话滚动、流式并发切面板、多保活视图内存与订阅回收），精准定位并消除剩余的底层运行时/订阅/渲染热点，锁死后续设计与功能演进的性能基线。

## 范围内

- **标准化隔离压测夹具**：建立包含长中英文混排、代码块、富内容与多执行段（multi-segment）的可复现本地数据集（≥1000 条消息、多 Bot/Room、多工作台面板），记录固定硬件/WSL2 环境、构建模式（prod preview vs dev）与视口参数。
- **五项核心底层指标采样与剖析**：
  1. 冷启动首包传输体积、至壳层可见时长、至 Composer 可输入时长；
  2. 连续快速打字与中文 IME 组合输入帧耗时；
  3. ≥1000 条消息时间线连续滚动，重点剖析 `ConnectedConversationTimeline.tsx` 与 `useTimelineWindow.ts` 按全量 segment binding 派生 detail 订阅的 selector/commit 成本；
  4. 流式输出（本地可编程模型端点，零付费调用）同时开闭伴侣卡/工作台面板的帧率与长任务；
  5. 1 个活动会话 + 多个 `KeepAliveViewHost` 停放视图反复切换后的滚动扫描成本（`KeepAliveViewHost.tsx:214–229`）、`client-runtime` 活跃订阅数与 GC 后稳定内存区间。
- **实证热点收敛**：针对实测定位到的真实底层瓶颈（如过宽的订阅扇出、隐藏保活视图的无效重算或滚动扫描开销）在同一权威边界内实施精准优化，并给出完全同条件下的前后对比数据；更新 `DESIGN.md §7` / 手册中的现行实测预算。

## 范围外

- 无实测依据的猜测性微优化、破坏 React Compiler 规则的手写 `memo` 或重写 `LegendList` / `KeepAliveViewHost` 核心语义。

## 写入范围

`apps/web/test/` 性能/浏览器压测夹具、实测证实的底层订阅/容器热点文件（如 `useTimelineWindow.ts` / `KeepAliveViewHost.tsx` 等）、以及基线预算文档记录。

## 关键源码事实与必保不变量

- `KeepAliveViewHost.tsx:238–384` 的 DOM 身份、可测量后滚动恢复、`inert` 停放以及「禁用组件零加载/零订阅（D33）」必须严守。
- 多个投影 hook 共享单一环境 WebSocket 流（`subscriptions.ts:144–154`），剖析时须区分网络帧、投影归约、selector 派生、React commit 与浏览器布局重绘。

## 验收门禁

- 交付完整的隔离环境实测报告（含 SHA、复现命令、P50/P95 时长、长任务、React commit、DOM/订阅计数与稳定内存曲线）。
- 任何代码优化均附前后同条件实测收益证明，且不破坏既有单元/浏览器测试；通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

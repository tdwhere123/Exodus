# B6 — 执行段、空闲压缩、交接与轨道投影

| 状态    | 依赖 | 实现                                           | 评审                   |
| ------- | ---- | ---------------------------------------------- | ---------------------- |
| planned | B5   | 2×GPT-6.2 Sol high + Grok 4.6 xhigh → Sol 收口 | 双评审（Astra + Neon） |

**规范**：[conversations §3–§5](../../specs/conversations.md#3-main-连续时间线与执行段)；产品决定 D08–D13。

## 目标

每个 Bot 的 Main 是一条连续时间线：切项目接着该项目最近一段，重新开始可选干净或带摘要，空闲时在缓存过期前自动压缩，切段交接读取摘要，前端能在长历史中快速定位。

## 范围内

- **当前新发送指针**：带版本，与消息接纳原子更新或校验；切换后旧段已接受的队列与运行在原线程、原 cwd 收尾。
- **切项目（D10）**：先校验项目准入。无准入返回“需授予准入”，不切段、不建线程。切回项目或无项目时，继续该范围的最近一段；最近一段不存在或已失效时懒建新段与新 AppThread。回到已有段时，按来源授权与预算带入该段上次作为当前段之后、同一 Main 其他段产生的有界近期交流，不调用模型。提供“开新段”与“恢复指定段”命令，指定段按明确的 binding 恢复并重验准入。
- **重新开始（D11）**：一律新建 AppThread，默认干净上下文，可选“带本段摘要续接”。本卡定义带摘要续接确认的 L1 卡片数据合同。
- **安全失效换段**：B3 标记为不可重放的段，在下一次发送前阻止带旧材料的请求，换干净段，只携带仍合法的材料；原因写入时间线。
- **空闲压缩（D13）**：接管 `IdleCompaction.ts`、`IdleCompactionService.ts` 的调度与设置中的 `idleCompaction` 解析，从 Claude 专用泛化到 Pi。有效期取 Pi `getPromptCacheTtlMs`（Pi `packages/ai/src/cache-warming.ts:55`），为 `undefined` 时跳过，正常 TTL 时在 prompt cache 过期前约 2 分钟发起压缩。阈值按 Pi 模型上下文窗口设定并记录理由，低于阈值跳过。与 Pi 缓存保温（默认 `idle`，最多 30 分钟）协调，不重复压缩。泛化 `@t3tools/shared/claudeCompaction` 的阈值与时机逻辑，命名改为与 provider 无关。
- **摘要记录**：记录 Pi 压缩摘要条目的定位、覆盖范围与来源；时间线投影一条可展开的轻提示。
- **交接材料**：向 B4 的公共上下文装配提供交接材料——最近一份来源均可披露的压缩摘要 + 有界近期交流 + 用户明确引用的原文；切换时不额外调用模型。选材复用 `apps/server/src/orchestration-v2/ContextHandoffService.ts:531`（`packages/provider-core/src/server/handoffBudget.ts:105` 的预算作为材料上限）；最终预算、去重与授权检查由公共装配负责。作为目标段首个 Run 的 handoff 保存，关联 `sourceRef + revision`、省略范围与交付状态；恢复时重验来源，无法拆分的混合摘要整体舍弃。B9 的“带摘要续接”复用本能力。
- **章节**：`exodus_chapter_anchors` 表；用户标记与重命名命令；自动路标仅在项目切换点与跨天日期分隔生成，标题为日期加首句截断，不调用模型。
- **轨道投影**：全线概览（按分辨率聚合的刻度桶，比例按整条历史计算）、章节与段标记、`windowAround(anchorId)`、跨段稳定展示顺序。段内历史复用 T3 分页（`apps/server/src/orchestration-v2/threadHistoryPaging.ts:16`、`:137`）。B9 在此投影中加入 Fork 切点与 Worker 派发点。
- **早期历史检索**：后端检索未加载段的消息，返回可定位的锚点。

## 范围外

- 轨道与章节的界面（F0/F1）。
- Room 成员重建 binding 与历史材料（B7）。
- 装配顺序、预算分配、去重与发送前授权检查（B4 公共装配）。
- Fork 与带摘要续接命令本身（B9）。

## 写入范围

`apps/server/src/exodus/`（segments、handoff、chapters、timeline projections）、`apps/server/src/orchestration-v2/{IdleCompaction,IdleCompactionService}.ts`、`packages/contracts/src/settings.ts`（空闲压缩解析）、Exodus 的交接与轨道合同、`packages/shared` 中压缩时机逻辑、`ContextHandoffService.ts`（如需扩展）、章节迁移（串行）、`packages/client-runtime/src/exodus/` 下的执行段、交接与轨道目录。**`Orchestrator.ts` 与 B8 串行**：B8 在进行时，本卡的 Orchestrator 改动等 B8 集成后再做。

## 分片与并行计划

| 波次           | 切片  | 模型             | 独占写入范围                                                                                                                                       | 负责内容与交接                                                                                                                  |
| -------------- | ----- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行） | `B6a` | GPT-6.2 Sol high | `apps/server/src/exodus/{segments,handoff}/`、`apps/server/src/orchestration-v2/ContextHandoffService.ts`（如需）                                  | 当前新发送指针、D10 切项目与恢复段、D11 重新开始与 L1 确认合同、安全失效换段、交接材料选材并接入 B4 公共装配（S14 段部分、S15） |
| Wave 1（并行） | `B6b` | GPT-6.2 Sol high | `apps/server/src/orchestration-v2/{IdleCompaction,IdleCompactionService}.ts`、`packages/contracts/src/settings.ts`、`packages/shared` 压缩时机逻辑 | D13 空闲压缩泛化到 Pi（`getPromptCacheTtlMs`、`undefined` 跳过、缓存保温协调）、压缩摘要定位记录与时间线轻提示（S16）           |
| Wave 1（并行） | `B6c` | Grok 4.6 xhigh   | `apps/server/src/exodus/{chapters,timeline}/`、章节迁移、轨道/章节合同、`packages/client-runtime/src/exodus/{segments,timeline}/`                  | `exodus_chapter_anchors` 章节与自动路标、全线轨道刻度桶、`windowAround(anchorId)` 跨段定位与早期历史检索（S17）                 |
| Wave 2（合流） | `B6d` | GPT-6.2 Sol high | 基于 `B6a`–`B6c` 合流分支（若涉及 `Orchestrator.ts` 待 B8 合入后落地）                                                                             | 接通空闲压缩摘要到切段交接与轨道投影，完成 S14–S17 联调验证                                                                     |

## 验收

- S14（段部分）：同一 Bot 两个项目段并行，各自队列独立，停止与结果路由到原段。
- S15：无准入时返回“需授予准入”，当前段与线程不变。往返项目 A 与无项目时分别接着两边的最近一段，带入离开期间其他 Main 段的有界近期交流。旧段队列在原 cwd 收尾。重新开始使用新 AppThread，测试端点收到的默认请求不含旧上下文，带摘要续接只带合法材料。
- S16：真实 Pi + 测试端点验证 TTL 为 `undefined` 时跳过，正常 TTL 时空闲至缓存即将过期触发压缩。切段交接读取该摘要，切换时没有额外模型请求。
- S17：构造长历史，只加载最近十轮时 `windowAround` 能定位到早期锚点；之后发送仍进入当前段。

## 完成记录

（待填写）

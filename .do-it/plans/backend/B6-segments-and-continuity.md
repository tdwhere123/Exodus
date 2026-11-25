# B6 — 执行段、Pi 空闲压缩、交接与轨道投影

| 状态 | 依赖 | 实现                                      | 评审                               |
| ---- | ---- | ----------------------------------------- | ---------------------------------- |
| done | B5   | GPT-6.2 Sol high + AGY1 Gemini 4 Hydrogen | Neon 单评审一轮 + 2 P0/P1 实测收口 |

**规范**：[conversations §3–§5](../../specs/conversations.md#3-main-连续时间线与执行段)、[architecture §1](../../specs/architecture.md#1-运行结构与目录)、[architecture §4](../../specs/architecture.md#4-状态域与环境观察六分离)；产品决定 D08–D13、D25、D27。

## 目标

每个 Bot 的 Main 呈现为跨无项目与多项目的连续时间线：切项目默认续接最近有效段，重新开始支持干净或带摘要续接，空闲压缩连同全仓消费者一次性原子替换为 Pi 窗口与缓存 TTL 机制，长历史支持零模型请求的章节与轨道锚点跳读。

## 范围内（功能与局部架构重整）

- **当前新发送指针与段连续性**：带版本原子切换；切换后旧段已接纳队列与运行在原线程、原目录独立收尾，按真实 Run 投影，不捏造 Bot 全局忙闲。
- **切项目与无项目往返（D10、D25）**：切入项目先验 `BotProjectGrant`，无准入返回“需授予准入”，不切段、不建线程。切回已有项目或无项目（`projectId = null`）默认续接最近有效段，否则懒建新段；回到已有段时按授权与预算带入离开期间其他 Main 段的有界近期交流，**切换动作本身零模型请求**。支持“开新段”与重验准入的“恢复指定段”。
- **重新开始与安全失效换段（D09、D11）**：重新开始一律新建底层线程，默认干净上下文，可一键选“带本段摘要续接”（定义 L1 确认卡合同）。不可安全重放段在下次发送前阻断旧材料重放并换干净段，仅携带合法材料并在时间线记录原因。
- **空闲压缩全链路原子去 Claude 化重整（局部重整，D13、D27）**：
  - 一次性原子重整 `IdleCompaction`、`IdleCompactionService`、`packages/shared` 压缩模块及其全部活跃消费者（含 `packages/shared/package.json` 导出、`packages/client-runtime/src/state/contextWindow.ts`、`apps/web/src/components/chat/MessagesTimeline.logic.ts`、**`apps/mobile/src/lib/threadActivity.ts`** 与设置解析）：**彻底删除 `claudeCompaction` 旧模块名、Claude 实例硬编码与过时专属测试**。
  - 缓存 TTL 读取 Pi `getPromptCacheTtlMs`：返回 `undefined`（缓存关闭或模型无 TTL）**或当前上下文 token 未达模型窗口阈值**时直接跳过（零请求）；满足窗口阈值且有正常 TTL 时，在缓存过期前约 2 分钟发起受 `B3` 发送屏障保护的单次维护压缩请求（不产生新对话 Run），并与 Pi 缓存保温（`idle` 模式）协调去重。
  - 记录压缩摘要定位、覆盖范围与来源引用，时间线投影可展开轻提示。
- **交接选材与公共装配对接**：依托 `B4R2` 拆出的交接规划模块与 `ContextHandoffService`，向 `ContextAssembler` 提供交接材料（最近一份全来源可披露的压缩摘要 + 有界近期交流 + 用户显式引用），切换时不调模型；目标段首 Run 持久化 handoff 证据，恢复时重验权限，受污染混合摘要整体舍弃。供 `B9` 复用。
- **章节与跨段轨道投影**：`exodus_chapter_anchors` 表；用户标记/改名与自动路标（仅项目切换点与跨天分隔，零模型调用）。依托 `B4R2` 时间线单事务只读查询模块，提供整线比例刻度桶、`windowAround(anchorId)` 跨段定位与早期历史检索；跳读零模型请求、不改当前发送指针。

## 范围外（零兼容与旧壳边界）

- **本卡直接替换删除（零兼容原子切净）**：在同一切口内跨全部五个活跃包（`shared`/`client-runtime`/`web`/`mobile`/`server`）彻底删除 `claudeCompaction`、Claude 硬编码分支、旧导出及专属测试；同步更新活跃 web/mobile 消费者。
- **暂不动 / 归属他卡**：轨道与章节的新前端视觉界面（`F0/F1`）；Room 成员 binding 重建与 Room 历史材料（`B7`）；严格 Fork 与带摘要续接命令入口（`B9`）。

## 写入范围

`apps/server/src/exodus/{segments,handoff,chapters,timeline}/`、`apps/server/src/orchestration-v2/commands/thread/{contextTransfer,contextTransferState}.ts`、`apps/server/src/orchestration-v2/continuity/{ContextHandoffService,ContextHandoffDelivery}.ts`、`apps/server/src/orchestration-v2/projection/{historyWindow,localTimeline,timelineIndex}.ts`、`apps/server/src/orchestration-v2/policy/IdleCompaction.ts`、`apps/server/src/orchestration-v2/reactions/IdleCompactionService.ts`、`packages/contracts/src/settings/settings.ts`、`packages/shared/src/orchestration/v2/claudeCompaction.ts`（替换及 `packages/shared/package.json` 导出）、活跃消费点 `packages/client-runtime/src/state/contextWindow.ts`、`apps/web/src/components/chat/MessagesTimeline.logic.ts` 与 `apps/mobile/src/lib/threadActivity.ts`、章节迁移（跨卡共享 `apps/server/src/persistence/Migrations.ts` 按协调者单写者领取）、`packages/client-runtime/src/exodus/{segments,timeline}/`。**可与 `B8` 并行推进；路径已按 `B4R2`/`B4R3` 刷新，开工前执行 Pre-flight 模块重审。**

## 分片与并行计划（单切片 15–25 分钟自绿预算）

| 波次                 | 切片             | 模型                                            | 独占写入范围                                                                                                                                                                                                                                                                                                                                                                                                                             | 负责内容与独立自绿检查                                                                                                                                 |
| -------------------- | ---------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wave 1（并行顺序组） | `B6a`（`a1→a2`） | GPT-6.2 Sol high                                | `apps/server/src/exodus/{segments,handoff}/`、`apps/server/src/orchestration-v2/commands/thread/{contextTransfer,contextTransferState}.ts`、`apps/server/src/orchestration-v2/continuity/{ContextHandoffService,ContextHandoffDelivery}.ts`                                                                                                                                                                                              | `a1` 版本化发送指针、项目/无项目往返续接与重新开始/安全失效换段；`a2` 首 Run 授权交接选材与证据（S14 段部分、S15）                                     |
| Wave 1（并行顺序组） | `B6b`（`b1→b2`） | `b1` AGY2 Hydrogen xhigh；`b2` GPT-6.2 Sol high | `apps/server/src/orchestration-v2/policy/IdleCompaction.ts`、`apps/server/src/orchestration-v2/reactions/IdleCompactionService.ts`、`packages/contracts/src/settings/settings.ts`、`packages/shared/src/orchestration/v2/claudeCompaction.ts` 及 `packages/shared/package.json`、`packages/client-runtime/src/state/contextWindow.ts`、`apps/web/src/components/chat/MessagesTimeline.logic.ts`、`apps/mobile/src/lib/threadActivity.ts` | `b1` 原子替换 `claudeCompaction` 共享模块及 `shared`/`client-runtime`/`web`/`mobile`/`server` 五包全部消费者；`b2` 真实 Pi 窗口阈值+TTL 调度与摘要记录 |
| Wave 1（并行）       | `B6c`            | AGY2 Hydrogen xhigh                             | `apps/server/src/exodus/{chapters,timeline}/`、`apps/server/src/orchestration-v2/projection/{historyWindow,localTimeline,timelineIndex}.ts`、章节迁移、轨道合同、`packages/client-runtime/src/exodus/{segments,timeline}/`                                                                                                                                                                                                               | `exodus_chapter_anchors` 与自动路标、单事务一致 `windowAround(anchorId)` 与整线刻度桶、早期历史检索与客户端投影（S17）                                 |
| Wave 2（合流）       | `B6d`            | AGY2 Hydrogen xhigh                             | 基于 `B6a`–`B6c` 合流分支及根装配                                                                                                                                                                                                                                                                                                                                                                                                        | 串联 `B6b` 真实压缩摘要被 `B6a` 交接消费并由 `B6c` 时间线投影轻提示，闭合 S14（段）、S15、S16、S17                                                     |

## 关键事实与落点

- **卡前核心算法审视（开工前 1 页拆解给用户确认）**：审视 `IdleCompaction`（Pi 窗口阈值 + TTL 触发）、`ContextHandoffService` 选材裁剪以及 `historyWindow`/`timelineIndex` 长历史跨段跳读索引算法，确认哪些直接简化重写。
- `B6b1` 必须在同一提交同步更新 `shared`、`client-runtime`、`web`、`mobile`（`threadActivity.ts` 及测试）、`server` 五包的压缩模块导入，保证五包编译与定向单测全绿且全仓零 `claudeCompaction` 残留。

## 验收

- **评审聚焦与分层快门禁（3–5 分钟，不跑全仓旧测试）**：单评审一轮红线快检聚焦五包原子替换零 `claudeCompaction` 残留、真实 Pi TTL/窗口阈值跳过与单次触发、项目准入拒访、授权交接、旧段队列归属与零请求跳读；合并前跑通静态快检 + 五包定向测试 + 核心 Pi 安全红线烟测。
- **S14（段部分）**：同 Bot 两个段并行运行互不阻塞，停止与结果精确归属原段。
- **S15**：无准入切项目被拒且当前段不变；往返项目与无项目续接最近有效段并带入有界近期交流；旧段原目录收尾；重新开始默认干净，带摘要续接仅含合法材料。
- **S16**：真实 Pi + 测试端点验证 **TTL 为 `undefined` 或上下文未达窗口阈值**时测试端点零请求跳过；满足阈值且有正常 TTL 时在缓存过期前触发单次压缩；切段交接直接消费该摘要，切换动作本身测试端点零请求；全仓无 `claudeCompaction` 残留。
- **S17**：长历史仅加载最近十轮时 `windowAround` 准确跳读早期锚点，浏览后新发送仍落入当前段。

## 完成记录

- **代码合流与红线修复提交（本地 `main`）**：
  - `B6b1`（`33ae7e89` / `757a99b4` + `2b96f036`）：五包（`shared`/`client-runtime`/`web`/`mobile`/`server`）一次性原子删除 `claudeCompaction` 与 `compactIdleThreads` 垫片，新建 `packages/shared/src/orchestration/v2/contextCompaction.ts`，对齐 `apps/web/src/lib/contextWindow.test.ts`（12/12），全仓非 `dist` 文件零 `claudeCompaction` 残留。
  - `B6b2`（`302366ed` / `b8c9bfce`）：基于 `@earendil-works/pi-coding-agent` `getPromptCacheTtlMs` 与原生模型窗口阈值实现真 Pi 维护空闲压缩（零新对话 Run、`cache_warming_decision` 去重、B3 `authorizeMaintenance` 维护发送屏障、turnless `compaction_end` + Pi JSONL 对账与 `IdleCompactionSession`），收紧 3 条前端结构棘轮。
  - `B6c`（`fdd9b4d5` / `dc4ca494` + `0605b713`）：新增迁移 `006_ExodusChaptersAndCompaction.ts`（`exodus_chapter_anchors`、`exodus_compaction_records`、`exodus_handoff_evidence`），合同分域归入 `packages/contracts/src/exodus/{segments,timeline,work}/`，落地单只读事务 `windowAround(anchorId)`、比例刻度桶、早期历史检索与 `client-runtime` 投影。
  - `B6a`（`1107826f` / `71f44769`）：落地版本化 Main 段指针（`switchProject`/`openNew`/`restore`/`restart` 干净或确认摘要 L1 卡、不安全重放自动换干净段）、显式 Run ID binding 归属（S14 段部分）与授权交接选材/证据（`ContextHandoffDelivery` + `ProviderTurnStartService`）。
  - `B6d`（`a4f69be7` / `c6c55712` + `3c5cbc09`）：将 `ExodusTimelineRpcGroup` 并入 `ExodusRpcGroup`、在 `CommandDispatch` 接入段与章节命令处理器、在 `runtimeLayer` 挂载真实 `compactionSink` 写回 `exodus_compaction_records` 与 `compaction_hint` 锚点，并交付真实固定 Pi `1.6.0` `segmentsCompactionE2e.integration.test.ts`。
  - **Neon 单轮红线评审（`REQUEST_CHANGES`，2 项发现 → 全部实测闭环）**：
    1. P0（`aaf5c0d7`）：`compactionSink.ts` 补齐覆盖到的助手回复正式 `main-reply:<messageId>` 记录；`dynamicContext.ts`（`authorizeSummaryOriginBinding` + 摘要成分 `derivedFromBot = true`）、`handoffService.ts` 与 `handoffEvidence.ts`（`hasUnsafeHandoffReplay`）在项目撤权后彻底阻断来自含撤权项目依赖 origin binding 的混合摘要重放，即使成分全为 `bot_private` 用户消息亦不泄漏。
    2. P1（`ee521f01`）：修复 `apps/server/src/exodus/timeline/timelineQuery.ts`（共享 `resolveAnchorEntryIndex`），使恢复已有段时的无 `turnItemId` `project_switch` 锚点按 `anchoredAt` 与 `displayOrder` 解析到恢复落点（含回滚后位移与末尾尚无新消息场景），不再回弹至该 binding 的首条历史消息。
- **协调者最终分层门禁（通过，`ee521f01`，WSL2 Linux x64 / Node `26.13.1` / 固定 Pi `1.6.0` / 隔离空 `HOME` + `TMPDIR=/tmp`）**：
  - 定向与真实 Pi 套件全部通过：`timeline.test.ts`（4/4，含恢复锚点与回滚回归）、`piIdleCompaction.integration.test.ts`（7/7）、`segmentsHandoff.integration.test.ts`（1/1）、`segmentsCompactionE2e.integration.test.ts`（2/2）、`chapters`/`segments`/`handoff`/`context`/`ProjectionStream`/`Migrations`/`006_ExodusChaptersAndCompaction`/`contracts`/`client-runtime`/`apps/web/src/lib/contextWindow.test.ts` 共 **17/17 文件、67/67 测试通过**（全套件同批跑批时受 4 并行 worktree CPU 争用影响曾触发 1 次 `piIdleCompaction` TTL 窗口与 `segmentsHandoff` 瞬态抖动，独立隔离复跑 2/2 套件 8/8 与后续 `segmentsHandoff` 复跑均稳定通过）。
  - 全局静态快检：`pnpm typecheck` **28/28**、`pnpm lint` **0 errors**（6,906 文件）、`pnpm check:structure` **PASS**（`6,915` 文件，`errors=0 staleRatchets=0`）、`pnpm run knip:check` **3/3（0 issues）**。
  - **验收闭包**：关闭 **S15、S16、S17**，补齐 **S14**（同 Bot 双项目段并行部分）。
  - 备忘（留待 `B13` 收口）：`apps/web/src/components/settings/ProviderSettingsForm.tsx:159-162` 遗留 200,000-token 旧提示文案与 `pnpm i18n:check` 词条对齐。

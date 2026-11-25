# B9 — 严格原生 Fork 与带摘要续接

| 状态 | 依赖   | 实现                                       | 评审                               |
| ---- | ------ | ------------------------------------------ | ---------------------------------- |
| done | B6, B8 | Sol + AGY1 Hydrogen（三片 + 4 项红线修复） | Neon 单评审一轮 + 4 P0/P1 实测收口 |

**规范**：[conversations §9](../../specs/conversations.md#9-fork)、[conversations §4](../../specs/conversations.md#4-空闲压缩与交接摘要)、[architecture §1](../../specs/architecture.md#1-运行结构与目录)；产品决定 D20、D21、D27。

## 目标

同一个 Bot 能从可证明的已关闭切点严格执行原生分叉；无法原生分叉或原生调用失败时直接明确报错（零 portable history 隐式泄露），由用户显式决定是否走“带摘要续接”，分叉结论按需引用回原对话且零模型唤醒。

## 范围内（功能与局部架构重整）

- **切点可证明性与严格分叉机制重整（局部重整，D20）**：
  - 依托 `B4R2` 从 `provider-pi` 拆出的 fork 切点推导模块与 `orchestration-v2` 分叉规划模块，先封堵两处隐式降级陷阱再开放严格 Fork 命令：① 规划前置条件不足选择 `portable_context` 时直接报错；② 子线程首次实际运行 `native_fork` 失败或重试耗尽时直接报错（不看建线程回执即假报成功，必须等真实 `native_fork` 完成）。
  - 只允许从选定段内已关闭、可证明的 Pi session 切点分叉，父未执行队列绝不复制。
- **同身份 Fork 与显式“带摘要续接”**：一期支持从 Main 或 Fork 发起，保持原 `botId`（继承全局人格与准入，遵守 Bot Skills 配置，不扩大范围）；跨项目分叉直接引导独立命令“带摘要续接”（复用 `B6` 选材与 `B4` 来源重验）；Fork 内独立修改模型/Effort 不回写 Bot 默认。
- **轨道锚点与“带回结论”零唤醒（D21、D27）**：在 `B6` 轨道投影中汇入 Fork 切点与 `B8` Worker 派发点（定义 L1 Fork 锚点合同）；“带回结论”仅在原对话写入带 `SourceRef` 的引用消息，**零模型唤醒**。

## 范围外（零兼容与旧壳边界）

- **本卡直接替换删除（零兼容）**：对严格 Exodus Fork 彻底移除规划期与首次 `native_fork` 运行期的 `portable_context` 隐式降级路径；显式“带摘要续接”直接复用 `B6`；不花精力打磨或扩展遗留 Side Chat（仅维持规范要求的非 Exodus 对照不破，其入口隐藏与替换归 `F1`）。
- **暂不动 / 归属他卡**：Fork 前端界面与隐藏 Side Chat 入口（`F1`）；交接材料选材核心（`B6`）。

## 写入范围

`apps/server/src/exodus/fork/`、`apps/server/src/exodus/timeline/`、`apps/server/src/orchestration-v2/continuity/ThreadForkService.ts`、`apps/server/src/orchestration-v2/commands/thread/{contextTransfer,contextTransferState}.ts`、`apps/server/src/orchestration-v2/policy/CommandPolicy.ts`、`apps/server/src/orchestration-v2/execution/ProviderTurnStartService.ts` 分叉启动段、`packages/provider-pi/src/server/{session/sessionTree,adapter}.ts`、Exodus Fork 合同（`packages/contracts/src/exodus/`）、`packages/client-runtime/src/exodus/{fork,timeline}/`。**可与 `B7` 并行推进；路径已按 `B4R2`/`B4R3` 刷新，开工前执行 Pre-flight 模块重审。**

## 分片与并行计划（单切片 15–25 分钟自绿预算）

| 波次                 | 切片             | 模型                | 独占写入范围                                                                                                                                                                                                                                                                                                                                                               | 负责内容与独立自绿检查                                                                                                |
| -------------------- | ---------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行顺序组） | `B9a`（`a1→a2`） | GPT-6.2 Sol high    | `packages/provider-pi/src/server/{session/sessionTree,adapter}.ts`、`apps/server/src/orchestration-v2/continuity/ThreadForkService.ts`、`apps/server/src/orchestration-v2/commands/thread/{contextTransfer,contextTransferState}.ts`、`apps/server/src/orchestration-v2/policy/CommandPolicy.ts`、`apps/server/src/orchestration-v2/execution/ProviderTurnStartService.ts` | `a1` 已关闭切点边界证明与不复制父队列；`a2` 严格阻断规划期与首次实际 `native_fork` 运行期两处 `portable_context` 降级 |
| Wave 1（并行）       | `B9b`            | AGY2 Hydrogen xhigh | `apps/server/src/exodus/fork/`、轨道投影 Fork/Worker 锚点扩展、Exodus Fork 合同（含 L1 锚点）、`packages/client-runtime/src/exodus/{fork,timeline}/`                                                                                                                                                                                                                       | 显式“带摘要续接”命令与重验、跨项目引导、Fork 独立模型配置、“带回结论”纯引用消息（零请求）与客户端投影                 |
| Wave 2（合流）       | `B9c`            | AGY2 Hydrogen xhigh | 基于 `B9a`+`B9b` 合流分支：开放严格 Fork 正式入口并完成根层接线                                                                                                                                                                                                                                                                                                            | 联调真实 Pi 严格原生 Fork、两类失败测试端点零 portable history 请求，交付 **S27** 与 **S34（Fork 子证据）**           |

## 关键事实与落点

- **卡前核心算法审视（开工前 1 页拆解给用户确认）**：审视 `sessionTree.ts` 切点推导与 `ThreadForkService` 规划树，剥离混杂的便携历史降级分支，让严格原生 Fork 主链保持单线简洁。
- 严格区分“`thread.fork` 目标线程创建回执”与“首次运行 `native_fork` 真实结果”，两类失败都必须在本地测试端点观测到 0 条 portable history 请求。

## 验收

- **评审聚焦与分层快门禁（3–5 分钟，不跑全仓旧测试）**：单评审一轮红线快检聚焦真实固定 Pi 子进程原生 Fork、规划期拒访与运行期失败均 0 条 portable history 请求、已关闭切点证明、不复制父未执行队列与零唤醒“带回结论”；合并前跑通静态快检 + Fork/轨道定向测试 + 核心 Pi 安全红线烟测。
- **S27**：真实 Pi 已关闭切点原生分叉成功；规划期不足与运行期失败两例均明确报错且测试端点收到 0 条 portable history；带摘要续接重验合法材料；跨项目引导续接，Room 发起被拒；轨道定位 Fork 切点与 Worker 派发点；“带回结论”测试端点零请求；非 Exodus Side Chat 维持原行为。
- **S34（Fork 子证据；待并行车道 `B7` 与 `B9` 均合入 `main` 后核对全路径证据正式关闭 S34）**：验证本 Fork 遵守 Bot Skills 禁用与项目隔离。

## 完成记录

- **合流与收口提交**：`e386046a`（含 `B9a` `22e643ee`、`B9b` `0a3d5617`、`B9c` `890105d9` 及 Neon 单评审一轮红线快检全部 1 P0 + 3 P1 + 3 P2 实测收口）。
- **核心落地**：
  - `sessionTree.ts` / `ThreadForkService.ts` / `ProviderTurnStartService.ts` / `CommandPolicy.ts`：严格证明 Pi `1.6.0` 已关闭切点并阻断规划期与首次 `native_fork` 运行期两处 `portable_context` 隐式降级（两类失败本地模型端点均为 0 请求，父未执行队列与 `queuePause` 不复制）；原生 Fork 保持 `pending_native_fork` 直到真实 Pi `native_fork` 结算，成功发布 `active`，失败原子提交 `failed` + 失效 binding + 实时投影增量；规划期失败记录错误回执且零幽灵锚点。
  - `008_ExodusForks.ts`、`packages/contracts/src/exodus/fork/`、`apps/server/src/exodus/fork/`、`packages/client-runtime/src/exodus/fork/`：同身份 Fork（保留原 `botId`、独立模型覆写不回写 Bot 默认、遵守 Bot Skills 过滤）、Room 发起拒绝、跨项目引导显式 `summary_continuation`、`MainService` / `CommandDispatch` 统一经 `ForkService` fail-closed 派发、`ContextHandoffDelivery` + `handoffService` + `dynamicContext` 对 `bot_fork` 摘要与每条 `explicitSources` 均执行 `protectOrigin = true` 来源/依赖/撤权重验、`fork.bringBackConclusion` 校验引文归属本 Fork 且零模型唤醒写入原对话、轨道投影接入 L1 Fork 与 Worker 锚点。
- **协调者分层快门禁验证（`e386046a`，空 `HOME` 隔离 + 固定 Pi `1.6.0`）**：
  - 全部 18 个 Fork/Handoff/Timeline/Context/Continuity/Admission/Authorization 与 Pi 安全红线测试文件 **123/123** 通过（含真实 Pi `forkCollaboration.integration.test.ts` **3/3**、`piStrictFork.integration.test.ts` **4/4**、`segmentsHandoff.integration.test.ts` **1/1**、`piToolCeiling` **7/7**、`piNodeTransportGuard` **7/7**）。
  - `pnpm typecheck` **28/28** 通过；`pnpm lint` **0 errors**（6,970 文件）；`pnpm check:structure` **PASS**（6,979 文件 / 28 包，`errors=0 staleRatchets=0`）；`pnpm run knip:check` **3/3**（0 issues）。
  - 关闭 **S27** 并随 `B7`+`B9` 双线合流正式关闭 **S34**。

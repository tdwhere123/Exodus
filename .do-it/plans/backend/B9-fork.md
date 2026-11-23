# B9 — 严格 Fork 与带摘要续接

| 状态    | 依赖   | 实现                                         | 评审  |
| ------- | ------ | -------------------------------------------- | ----- |
| planned | B6, B8 | GPT-6.2 Sol high + Grok 4.6 xhigh → Sol 收口 | Astra |

**规范**：[conversations §9](../../specs/conversations.md#9-fork)、[conversations §4](../../specs/conversations.md#4-空闲压缩与交接摘要)；产品决定 D20、D21。

## 目标

同一个 Bot 能从可证明的切点原生分叉出独立对话；原生分叉失败时明确报错，用户可另选“带摘要续接”；结果锚点回到原对话。

## 范围内

- **Fork 命令**：一期只从 Main 或 Fork 发起。保持 `botId`，新建 `bot_fork` binding 与 conversation，记录来源 thread、切点、目标与原受众。
- **切点校验**：只允许从选定线程中已关闭的、可证明的切点分叉。Pi 内部 API 支持 `before` 或 `at`（`core/agent-session-runtime.ts:281`），固定版 RPC `fork` 只传 `entryId`，采用默认 `before`（`modes/rpc/rpc-mode.ts:626`）。T3 适配器从原 provider turn、session 文件与后续 entry 推导边界（`packages/provider-pi/src/server/adapter.ts:4024`、`:4235`，原生 fork 在 `:2969`）。缺少可证明的边界时拒绝分叉。不把跨段聚合时间线当成一个原生 session。
- **不复制父队列**：父线程未执行的队列不随 Fork 执行。
- **严格模式**：`thread.fork` 回执只代表目标线程已创建（`apps/server/src/orchestration-v2/ThreadForkService.ts:152`），真正分叉在子线程首次运行时发生（`ProviderTurnStartService.ts:1421`）。两处降级均须对 Exodus 严格 Fork 返回失败：① 规划时直接选择 `portable_context`（`CommandPolicy.ts:438`、`Orchestrator.ts:8971`）；② 原生调用失败或重试耗尽后降级（`ProviderTurnStartService.ts:1435`、`:1438–1525`）。收到 `native_fork` 成功结果后才把 Fork 标为成功。
- **带摘要续接**：独立命令，由用户在失败后另选；新建明确标为“续接”的会话，交接材料复用 B6 的组装并重验来源。跨项目分叉不尝试原生 Fork，直接返回“请使用带摘要续接”。
- **Fork 配置**：可独立修改本分支模型/Effort，不回写 Bot 默认。
- **轨道与锚点**：在 B6 的轨道投影中加入 Fork 切点与 Worker 派发点，Worker 数据来自 B8。本卡定义 L1 Fork 锚点的数据合同。
- **结果（D21）**：Fork 结果留在 Fork 中，原对话显示锚点。用户触发“带回结论”时只在原对话生成一条引用 Fork 来源的消息，不派发给模型。
- T3 Side Chat 的后端能力保持原样（界面隐藏在 F1）。

## 范围外

- Fork 界面（F1）。
- 交接组装逻辑本身（B6）。

## 写入范围

`apps/server/src/exodus/fork/` 与轨道投影、`apps/server/src/orchestration-v2/{CommandPolicy,Orchestrator,ProviderTurnStartService}.ts`（严格 Fork 降级路径）、`ThreadForkService.ts`（如需）、`packages/provider-pi/src/server/adapter.ts`（切点校验部分）、Exodus 合同中 Fork 相关命令与投影、`packages/client-runtime/src/exodus/` 下的 Fork 与轨道目录。共享文件串行修改。

## 分片与并行计划

| 波次           | 切片  | 模型             | 独占写入范围                                                                                                                                                            | 负责内容与交接                                                                                                                   |
| -------------- | ----- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行） | `B9a` | GPT-6.2 Sol high | `packages/provider-pi/src/server/adapter.ts`（切点校验）、`apps/server/src/orchestration-v2/{CommandPolicy,Orchestrator,ProviderTurnStartService,ThreadForkService}.ts` | 已关闭切点边界校验、严格模式拦截规划阶段 `portable_context` 与原生调用失败两处降级、不复制父队列、保留 T3 Side Chat 原有降级行为 |
| Wave 1（并行） | `B9b` | Grok 4.6 xhigh   | `apps/server/src/exodus/fork/`、轨道投影 Fork/Worker 锚点扩展、Exodus Fork 合同（含 L1 Fork 锚点）、`packages/client-runtime/src/exodus/fork/`                          | Fork/带摘要续接命令、跨项目直接引导续接、Fork 独立模型配置不回写 Bot 默认、“带回结论”引用消息与轨道聚合                          |
| Wave 2（合流） | `B9c` | GPT-6.2 Sol high | 基于 `B9a`+`B9b` 合流分支                                                                                                                                               | 联调真实 Pi 严格 Fork、两类降级拒发 portable history、带摘要续接与轨道定位（S27 验收）                                           |

## 验收

- S27：真实 Pi 从已关闭切点分叉，同 `botId`、新原生线程、切点准确，父队列未被复制。分别验证规划阶段无法原生分叉和实际原生调用失败，两例均明确失败且测试端点未收到 portable history。用户另选带摘要续接时只带合法材料，跨项目请求直接引导续接，Room 发起被拒。轨道能定位 Fork 切点与 Worker 派发点，“带回结论”只生成引用消息且测试端点零请求。T3 Side Chat 维持原有降级行为。
- 在交付说明中列出 T3/Pi 核心改动与理由。

## 完成记录

（待填写）

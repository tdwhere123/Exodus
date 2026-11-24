# B4R2 — 服务端五大宿主拆解、12 级无环目录拓扑与 AST 结构守卫

| 状态 | 依赖 | 实现                                                                                      | 评审                   |
| ---- | ---- | ----------------------------------------------------------------------------------------- | ---------------------- |
| done | B4R1 | Sol high + AGY1/2 Gemini 4 Hydrogen xhigh + Grok xhigh（多车道短片 → WS → 纯移动 → 守卫） | 双评审（Astra + Neon） |

**规范**：[product §1–§2](../../specs/product.md#1-产品定位)、[architecture §1–§2](../../specs/architecture.md#1-运行结构与目录)、[architecture §7–§9](../../specs/architecture.md#7-pi-only-与执行适配)、`AGENTS.md`（结构、导出与体量预算）。

## 目标

在 `B4R1` 清空死模块与退役协议后的干净基线上，切断服务端现存 3 条运行时循环依赖，按单切片 ≤800 行语义变更将 `Orchestrator`（17,252 行）、`ProjectionStore`（10,074 行）、`provider-pi/adapter`（4,743 行）、`mcp`（`OrchestratorMcpService` 3,996 行 + `McpHttpServer` 1,442 行）与 `ws`（3,464 行）拆解为清晰的高内聚领域模块；建立 12 级（Rank 0..11）单向无环 `orchestration-v2/` 目录拓扑并归拢 `apps/server/src/` 顶层 43 个散落文件（消除 `utils/`）；并行完成零冲突的早期顶层清理（非 Pi 文档、技能归位、README/品牌残余）；最后落地基于真实 TS/JS AST 与 export-map 解析的 `pnpm check:structure` 守卫与单向棘轮，为 `B4R3` 包边界重整和 `B5–B14` 奠定干净边界。

## 拆解、目录拓扑与并发铁律

- **不造新抽象层**：保持“单一事务/状态/鉴权宿主 + 无多余 Service/Interface 包装的领域决策函数/只读查询模块/静态路由组”。新提取的模块**直接落位到目标领域目录**，避免先平铺再搬家。
- **严格单向无环 DAG（`orchestration-v2/` 12 级，Rank 0..11；`pnpm check:structure` 已核验零环、零向上边、零同级跨目录例外）**：
  - **Rank 0**：`policy/`、`history/`、`workflow-files/`
  - **Rank 1**：`journal/`、`projects/`（`RuntimePolicy` 落在项目域，作为执行前的低层输入）、`live/`
  - **Rank 2**：`projection/`（含 `projection/queries/`、`projection/apply/`、`projection/shell/`）
  - **Rank 3**：`commit/`（`EventSink`、`ThreadCommandExecutor` 锁原语：命令提交与锁和事件同事务，故在 commit 而非 `live/`）、`streams/`（实时流与 commit 同级、低于 sessions）
  - **Rank 4**：`sessions/`（`CommandOutputHub`、`ProviderSessionManager`：会话作用域的输出与适配器，高于 streams/commit）
  - **Rank 5**：`checkpoints/`、`continuity/`（严格低于 Rank 6 `execution/`；`forbiddenEdges` 禁止 `continuity → execution`）
  - **Rank 6**：`execution/`（回合启动/控制/收尾；可依赖 checkpoint 与 continuity，反向禁止）
  - **Rank 7**：`commands/`（`Orchestrator` 宿主 + 拆出的命令域模块 + `ThreadDeletion`）
  - **Rank 8**：`threads/`（调用命令或读服务的上层线程服务）
  - **Rank 9**：`reactions/`（结算/恢复/PR 同步；严格低于 Rank 10 `effects/`，反应读取提交结果但不驱动 effect worker）
  - **Rank 10**：`effects/`（`EffectWorker`、`ResourceCleanupService`；仅 worker 解释 committed outbox）
  - **Rank 11**：`transport/`、`runtimeLayer.ts`（装配根）、`testkit/`（生产零导入）
  - **同级跨目录默认禁止互导**（`forbidSameRankCrossBucket: true`，`allowedSameRankEdges: []`），**零向上边**（`allowedUpwardEdges: []`）。跨边界外部依赖（Exodus 授权、provider 装配、传输入口）只允许显式白名单边。
- **服务端根部归拢（`apps/server/src/`）**：根部仅保留 `bin.ts`、`binMain.ts`、`binCli.ts`、`server.ts`、`config.ts`；其余 38 个散落文件在 `B4R2f` 纯移动提交中按族归入 `cli/`、`host/{startup,service,filesystem}/`、`process/`、`http/`、`ws/`、`attachments/`、`settings/`、`observability/`、`workspace/`、`persistence/maintenance/`（`storageCleanup` 标注为高层维护消费方，底层 SQLite 禁引）、`preview/`（`zipArchive`）、`resourceTelemetry/`（吸收 `utils/subscribeBeforeSnapshot` 并删除 `apps/server/src/utils/`）。
- **单切片预算与内存纪律**：语义切片目标 15–25 分钟、≤800 行（超 1,200 行拆薄），各自在自身 worktree 跑通受影响包定向检查；可同时扇出 5–8 个写集完全互斥的编码 worktree，但 WSL2 11 GB 内存下保持**共享 1 个重型 `effect-tsgo`/测试槽位**。纯目录移动单独提交，零逻辑混改。

## 范围内

1. **切断 3 条现存服务端运行时环依赖**：
   - `ProjectionStore ↔ ThreadFind`：先将读错误类与编解码迁入 `projection/` 底层（在 `B4R2b1` 完成）；
   - `mcp/threadAccess ↔ linkOrigin`：将调用方/链接分类下沉至鉴权判定之下（在 `B4R2d1` 完成）；
   - `Orchestrator → SourceAuthorization → ManagedProjectFolders → GitWorkflowService → GitManager → linkCreatedPullRequest → Orchestrator`：将纯函数 `createdPullRequestKey` 移至 PR 身份归属模块，使 `GitManager` 不再拉入整个 `Orchestrator`（独立短片 `B4R2x`）。
2. **Wave 1 宿主车道（并行推进，单宿主内按子片顺序自绿）**：
   - **`B4R2a`（`a1→a10`，`Orchestrator.ts`）**：保留唯一 `ThreadCommandExecutor.withLock`、回执查重、`ExecutionSnapshot` 绑定与 `EventSink.commitCommand` 提交权威，拆分命令契约/规划边界 → 元数据与 PR/Issue 链接 → fork/merge/handoff 决策 → 队列编辑/重排/取消 → 队列启动/claim → 消息投递/插话 → 中断/Stop 与级联 → 委派请求与远端路由 → 完成 cohort/确认/唤醒顺序 → 提交后/重启响应。
   - **`B4R2b`（`b1→b7`，`ProjectionStore.ts`）**：保留单 `SqlClient` 与 `NodeSqliteClient.readOnly` / 同事务快照序边界，拆出读错误/编解码与 `ThreadFind` 断环 → 本地时间线/索引读 → 历史分页窗口与同事务快照序 → 委派子任务查询 → 恢复候选 → PR/外链快照 → shell 快照解码。
   - **`B4R2c`（`c1→c6`，`provider-pi` / `provider-core` / `server/provider/`）**：保留唯一 session-scoped 事件泵/活跃回合/UI 挂起响应/发送屏障/工具上限/人格注入边界，拆出 native session 树与 fork 切点 → extension UI/审批映射 → 流式块聚合/刷新 → 压缩与 prompt 生命周期；清理实测无生产消费者的 `provider-core/server/providerAuthFlow.ts`、`server/provider/resetCreditCoordinator.ts`（并核实 `ProviderEventLoggers`/`EventNdjsonLogger` 诊断合同）；最后按 `session/`、`protocol/`、`execution/`（Pi）、`adapter/`/`sessions/`/`catalog/`/`maintenance/`/`auth/`/`text-generation/`/`usage/`（`provider-core`）、`registry/`/`installation/`/`credentials/`/`catalog/`/`host/`（`server/provider/`，文档提取与 worker 迁至 `attachments/`）做纯移动。
   - **`B4R2d`（`d1→d7`，`apps/server/src/mcp/`）**：分组为 `mcp/access/`、`mcp/orchestrator/`、`mcp/transport/` 与既有 `mcp/toolkits/<domain>/`；保留 request-local `McpInvocationContext`、`assertLiveCaller` 实时重读与 `McpToolAccess` 包装；按 caller 鉴权与断环 → 线程控制/读 → 委派/等待/跟进 → 定时任务 → 能力/模型目录 → 特殊图片/HTML 注册 → 静态标准 toolkit 清单推进。
   - **Wave 1 并行零冲突上游清理切片（与 `a–d` 写集完全互斥）**：
     - `B4R2x`：纯 PR-key 断环（`GitManager` / `linkCreatedPullRequest`）；
     - `B4R2u1`：退役 7 份非 Pi provider 用户文档与旧编排迁移指南并同步 `docs/README.md` 及入链；
     - `B4R2u2`：整合顶层 `skills/t3-workflows` → `.agents/skills/t3-workflows`（修正上游 home 路径假设、同步 `evals/workflow-authoring/run.ts` 与文档，删顶层 `skills/`；完整保留 `.agents/skills/` 现有 5 个技能）；
     - `B4R2u3`：仓库门面清扫（删除无消费者的 `assets/prod/logo.svg` 与 `.github/readme/hero.webp`，清理 `README.md` 上游下载/宣传段、清理上游 `SECURITY.md` / `.github/SECURITY.md` 联系邮箱及 `CONTRIBUTING.md` 上游规则、移除过时 Cursor Cloud 规则）。
3. **Wave 2（基于 Wave 1 合流）：`B4R2e`（`e1→e6`，`ws.ts` + `pullRequest/`）**：
   - 保留升级前鉴权、惰性 scanner/importer 与单权威 scoped `McpAppRequests`；拆出线程/shell 订阅与重连桥 → 环境发现与 scoped 惰性服务 → PR 变更/失效编排（置于 `PullRequestService` 与 `PullRequestSyncReactor` 之上，不引入新环）→ 分族静态 RPC handler 组。
4. **Wave 3（基于 `B4R2e` 绿灯）：`B4R2f`（纯目录移动提交族，零逻辑改动）**：
   - 按依赖族将 `orchestration-v2/` 存量平铺模块与 `apps/server/src/` 顶层 38 个散落文件 + `utils/` 迁入最终目标目录，同提交改写全仓所有真实 importers 与硬编码路径（含 `evals/thread-titles/run.ts`、根 `package.json` `test:perf:v2-wire`、SEA/document worker 入口）。
5. **Wave 4（基于 `B4R2f` 绿灯）：`B4R2g`（`g1→g3`，AST 级仓库结构守卫与单向棘轮）**：
   - 落地基于真实 TS/JS AST 与 workspace/export-map 解析的 `scripts/ci/check-repository-structure.mjs` 与 `scripts/ci/repository-structure-policy.json`，接入根 `package.json`（`check:structure` / `check:changed`）、`.github/workflows/ci.yml` 与 `docs/handbook/README.md`；覆盖体量阈值（文件 `<500` / `500+` 需理由 / `800+` 禁增混责；函数 `<50` / `80+` 审查 / `120+` 禁扩）、同级目录审查线（10 提示 / 12 必决）、禁建 `utils`/`helpers`/`misc`/`common`/卡号目录与私有 barrel、生产运行时环与类型环分报、跨层方向与浏览器侧禁碰 Node/Electron/Server、`.do-it/` 零生产导入、`B4R1` 退役路径禁回流、以及对比 merge-base 只减不增的棘轮白名单（对 `B4R3` 的 `contracts`/`shared` 及 `F0R` 的 `web`/`client-runtime` 存量例外逐项登记归属与退场卡）。

## 范围外

- `packages/contracts` / `packages/shared` 物理重整、`source-control`/`onepassword` 跨包泄漏修复与上游发布/社区工作流完整收口（紧接本卡在 **`B4R3`** 完成）。
- `B5–B12` 新产品行为与 `B14` `@exodus/*` 命名统一；`apps/web` 重整（`F0R`）。

## 写入范围

`apps/server/src/orchestration-v2/`、`apps/server/src/mcp/`、`apps/server/src/provider/`、`packages/provider-pi/`、`packages/provider-core/`、`apps/server/src/ws.ts` 及 `apps/server/src/ws/`、`apps/server/src/pullRequest/`、`apps/server/src/git/`（仅 `createdPullRequestKey` 断环）、`apps/server/src/` 顶层移动文件及全仓真实 importers（含 `evals/`、根 `package.json`）、Wave 1 并行上游清理涉及的 `docs/`、`.agents/skills/`、`skills/`、`assets/prod/logo.svg`、`.github/readme/hero.webp`、`README.md`、`CONTRIBUTING.md`、`SECURITY.md`、`.github/SECURITY.md`、`.cursor/rules/`、`scripts/ci/*repository-structure*`、`scripts/check-changed.ts`、`.github/workflows/ci.yml`、`docs/handbook/{README,fork-baseline}.md`。

## 分片与并行计划

| 波次                        | 车道 / 切片            | 模型                                        | 独占写入范围                                                                                                            | 派发粒度与独立自绿检查                                                                                                                      |
| --------------------------- | ---------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（最多 8 路并行）     | `B4R2a`（`a1→a10`）    | `a1–a3,a8` Hydrogen；`a4–a7,a9–a10` Sol     | `orchestration-v2/Orchestrator.ts` 及 `orchestration-v2/commands/`                                                      | 10 片按序自绿提取；跑绿 `Orchestrator.receipt-race`、`DelegatedCompletionDelivery`、`ThreadFork.execution`、`executionDispatch.integration` |
| Wave 1（并行）              | `B4R2b`（`b1→b7`）     | `b1,b2,b4,b6,b7` Hydrogen；`b3,b5` Sol      | `orchestration-v2/ProjectionStore.ts`、`ThreadFind.ts` 及 `orchestration-v2/projection/`                                | 7 片按序自绿；先断 `ThreadFind` 环；跑绿 `ProjectionStore`、`ProjectionControlReads`、`ProjectionRecovery`、`threadHistoryPaging`           |
| Wave 1（并行）              | `B4R2c`（`c1→c6`）     | `c1–c3` Hydrogen；`c4` Sol；`c5–c6` Grok    | `packages/provider-pi/`、`packages/provider-core/`、`apps/server/src/provider/`                                         | 拆 `adapter.ts` + 清无消费服务 + 纯移动分组；跑绿真实 Pi 兼容、传输守卫、工具上限、执行许可与人格注入套件                                   |
| Wave 1（并行）              | `B4R2d`（`d1→d7`）     | `d1,d3` Sol；`d2,d4–d6` Hydrogen；`d7` Grok | `apps/server/src/mcp/`                                                                                                  | 先断 `threadAccess↔linkOrigin` 环并锁 `assertLiveCaller`，按域拆 `OrchestratorMcpService` 与 `McpHttpServer`；跑绿 HTTP/race/budget 套件    |
| Wave 1（并行，零冲突清理）  | `B4R2x`                | AGY2 Hydrogen xhigh                         | `apps/server/src/git/{GitManager,linkCreatedPullRequest}.ts` 及 PR 身份模块                                             | 迁出纯函数 `createdPullRequestKey`，切断 6 跳 `Orchestrator↔Git↔SourceAuthorization` 环                                                     |
| Wave 1（并行，零冲突清理）  | `B4R2u1` / `u2` / `u3` | Grok 4.6 xhigh（3 路互斥）                  | `u1` `docs/`；`u2` `skills/`+`.agents/skills/`+`evals/workflow-authoring/`；`u3` 门面文件与孤儿资产                     | 各自独立校验断链、eval 路径与 `knip`                                                                                                        |
| Wave 2（基于 Wave 1 合流）  | `B4R2e`（`e1→e6`）     | `e1,e2,e4–e6` Hydrogen；`e3` Sol            | `apps/server/src/ws.ts`、`apps/server/src/ws/`、`apps/server/src/pullRequest/`                                          | 拆流桥/发现/惰性服务/静态 RPC 组，下沉 PR 刷新编排（零新环）；跑绿 `ws.test.ts`、PR reactor 与 wire-perf 套件                               |
| Wave 3（基于 `B4R2e` 绿灯） | `B4R2f`（按族纯移动）  | Grok 4.6 xhigh                              | `orchestration-v2/` 存量文件、`apps/server/src/` 根部 38 文件 + `utils/` 及全仓真实 importers                           | 零逻辑纯移动提交；跑通受影响包 `typecheck`、`lint`、`knip`、`evals/thread-titles` 与 `test:perf:v2-wire`                                    |
| Wave 4（基于 `B4R2f` 绿灯） | `B4R2g`（`g1→g3`）     | `g1` Hydrogen；`g2–g3` Grok                 | `scripts/ci/*repository-structure*`、`scripts/check-changed.ts`、根 `package.json`、`ci.yml`、`docs/handbook/README.md` | `g1` AST/export-map/DAG 解析器；`g2` 体量/目录/退役规则与正反夹具自测；`g3` 接通 `check:changed` 与 CI；随后双评审 + 独立串行全量门禁       |

## 验收

- **S36（服务端半程闭环，完整 S36 随 `B4R3` 最终关闭）**：
  - 3 条运行时环依赖清零；五大单体完成解耦且零空壳透传层；`orchestration-v2/` 12 级（Rank 0..11）拓扑与 `apps/server/src/` 顶层归拢到位（`apps/server/src/utils/` 清零）；`pnpm check:structure` 全绿并附正反夹具测试。
  - **可独立演进证明**：明确列出 `B5` 改队列 claim、`B6` 改时间线窗口与交接、`B8` 改完成唤醒策略、`B12` 观察 PR 变更各自的独立落点文件，证明均无需改他域命令分支、复制鉴权、另开 SQLite 事务或在 WS 追加后置副作用。
  - `S01–S05`、`S07–S10` 及 `S06`/`S31`/`S34` 已落地前置子场景与保留能力核心回归全绿，独立串行全量门禁全绿。

## 完成记录

- **合并提交**：本地 `main` 合并提交 `98eac36fdba0fde969fbfe4d0d8e68754c77edc9`（`feat/b4r2-integration` `--no-ff` 合入）+ 全量门禁后 3 项服务端测试回归修复 `96a55062fb12ce45d53124662156253cde4b4899`（总变更 `ac24132..96a5506`：`889 files changed, +64,135 / -46,041`；未推送远端）。
- **五大宿主拆解与根部归拢实测体量**：
  - `Orchestrator.ts`：`17,252 → 628` 行（命令域归入 `orchestration-v2/commands/{delegation,execution,stop,thread}/`、`commandRouter.ts`、`readFacade.ts`、`reactions.ts`、`ThreadDeletion.ts`）；
  - `ProjectionStore.ts`：`10,074 → 672` 行（归入 `orchestration-v2/projection/{apply,queries,shell}/`、`historyWindow.ts`、`localTimeline.ts`、`retainedHistory.ts`）；
  - `provider-pi/src/server/adapter.ts`：`4,743 → 2,789` 行 + 拆出 `session/`、`protocol/`、`execution/` 14 个高内聚子模块；同步清理无消费者 `providerAuthFlow`、`resetCreditCoordinator`、`EventNdjsonLogger`，归拢 `provider-core` 与 `apps/server/src/provider/{registry,installation,credentials,catalog,host}/`；
  - `OrchestratorMcpService.ts`：`3,996 → 287` 行、`McpHttpServer.ts`：`1,442 → 390` 行（归入 `mcp/{access,orchestrator,transport,toolkits}/`）；
  - `ws/ws.ts`：`3,464 → 278` 行（拆出流桥、发现、惰性服务、静态 RPC handler 组及 `pullRequest/PullRequestMutationCoordinator.ts`）；
  - `apps/server/src/` 顶层仅保留 5 个非测试入口文件（`bin.ts`、`binMain.ts`、`binCli.ts`、`server.ts`、`config.ts`），删除 `apps/server/src/utils/`；`orchestration-v2/` 根部仅保留 `runtimeLayer.ts`，12 级（Rank 0..11）单向 DAG 实测 **0 环、0 向上边、0 同级跨目录例外**；3 条既定运行时环依赖清零；Wave 1 非 Pi 文档、`skills/t3-workflows → .agents/skills/t3-workflows`、孤儿资产与仓库门面清理完成。
- **AST 结构守卫与棘轮**：`scripts/ci/{check-repository-structure,structureGlobs,structureGraph,structureRules}.mjs`（`773 / 164 / 754 / 673` 行）+ `scripts/ci/repository-structure-policy.json` 已接入 `pnpm check:structure`、`scripts/check-changed.ts`、`.github/workflows/ci.yml` 与 `docs/handbook/README.md`；`check-repository-structure.test.ts`（31/31）与 `check-changed.test.ts`（21/21）全绿；`pnpm check:structure` 及 `--base-ref ac24132` 实测 `PASS: 6766 code files across 29 workspaces | errors=0 staleRatchets=0 warnings=417`。
- **可独立演进证明**：
  - **`B5`（队列 claim、变更与发送入口）**：独立落点 `apps/server/src/orchestration-v2/commands/execution/{queuedRunStart,queuedRunRecovery,queueMutations,messageDispatch}.ts`，直接复用宿主 `Orchestrator.ts` 的唯一 `ThreadCommandExecutor.withLock`、回执校验（`dispatchPlan.ts`）、`ExecutionSnapshot` 绑定与 `EventSink.commitCommand`，无需触碰委托/PR/元数据命令分支或另开 SQLite 事务。
  - **`B6`（时间线窗口、交接与空闲压缩）**：独立落点 `apps/server/src/orchestration-v2/projection/{historyWindow,retainedHistory}.ts`、`commands/thread/contextTransferState.ts`、`continuity/ContextHandoffService.ts` 与 `reactions/IdleCompactionService.ts`，复用 `ProjectionStore.ts` 单 `SqlClient` / `NodeSqliteClient.readOnly` 快照序边界，无需复制投影事务或触碰命令路由。
  - **`B8`（完成唤醒策略与子任务收尾）**：独立落点 `apps/server/src/orchestration-v2/commands/delegation/{completionCohort,subagentFinalization,delegationRequests}.ts`，复用唯一父子锁顺序与 `EventSink.writeWithEffects`，无需改动队列/消息分发或重复实现 MCP 调用者鉴权（单一权威留在 `mcp/access/`）。
  - **`B12`（PR 变更与环境同步观察）**：独立落点 `apps/server/src/pullRequest/PullRequestMutationCoordinator.ts` 与 `orchestration-v2/reactions/{PullRequestSyncReactor,PullRequestWatchReactor}.ts`，处于 `PullRequestService` 之上且零新环，WS 处理器（`ws/handlers/`）仅薄转调服务而不再在 WS 追加后置同步副作用。
- **双评审与独立串行全量门禁**：
  - **双评审**：Round 5 经全新 Astra（`gpt-6.2-astra` `high`）+ Neon（`gemini-4-neon` `high`）双方 `VERDICT: APPROVE`（`5b74da3`）；全量门禁后修复 `96a5506` 再经全新 Astra + Neon 定向双审双方 `VERDICT: APPROVE`。
  - **独立全量门禁（Grok 4.6 `xhigh` @ `98eac36` + 门禁后复验 @ `96a5506`）**：
    - `pnpm install --frozen-lockfile`、`pnpm build`（6/6，0 `.do-it/` 导入）、`pnpm typecheck`（29/29 + `t3` / `@t3tools/desktop` `effect-tsgo`）、`pnpm lint`（7,012 文件，0 errors / 13 warnings）、`pnpm check:structure`（`errors=0 staleRatchets=0`）、`pnpm run knip:check:files` & `knip:check:exports`（均 0 issues）全部通过；
    - 全部 24 个轻包 + `scripts`（45 文件 / 344 passed / 1 skipped）+ 10 份 Web Chromium 浏览器冒烟（单文件隔离全绿）全部通过；
    - `apps/server` 全量（`--maxWorkers 1`）497/500 通过（7,133 passed / 17 skipped，含全部 B1–B4 真实边界与 `exodus/` 套件）；门禁暴露的 3 份因果失败文件（`cliCompileCache.test.ts`、`dispatchPlan.ts` cross-thread 回执冲突优先级、`OrchestratorMcpToolkit.integration.test.ts` Pi 子会话 detach 时序）在 `96a5506` 修复后，19 套件（`orchestration-v2/commands/` + `ThreadLaunchService.test.ts` + `cliCompileCache.test.ts` + `OrchestratorMcpToolkit.integration.test.ts`）293/293 全绿（且 `OrchestratorMcpToolkit.integration.test.ts` 连续 3× 4/4 零抖动）。
- **`NOT_VERIFIED`**：`B4R3` 范围内的 `contracts`/`shared` 物理分域与 `source-control`/`onepassword` 跨包解耦（留待 `B4R3` 关闭 `S36`）；真实商业模型调用与原生桌面/移动端打包运行。

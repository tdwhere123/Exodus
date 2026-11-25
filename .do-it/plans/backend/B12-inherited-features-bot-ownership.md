# B12 — 环境观察解耦、继承能力收口与工具渐进披露

| 状态 | 依赖                                       | 实现                                              | 评审                            |
| ---- | ------------------------------------------ | ------------------------------------------------- | ------------------------------- |
| done | B5, B7, B8（`B12a/b/e` 依赖 `B10a1` 来源） | Sol + AGY1 Hydrogen + Grok（九片 + 4 项红线修复） | Neon 单评审一轮 + 4 P1 实测收口 |

**规范**：[product §1, §4–§6](../../specs/product.md#1-产品定位)、[architecture §4](../../specs/architecture.md#4-状态域与环境观察六分离)、[architecture §9–§12](../../specs/architecture.md#9-工具上限能力解耦渐进披露与发送屏障)；产品决定 D24–D28。登记表见 [backlog §1](../backlog.md#1-继承与外围模块分级登记表)。

## 目标

依托 T3 原生调度、去重、PR 同步/监听与 Workflow 底座，把**独立于 Bot 的通用环境观察（订阅、同步游标、正式事件、关联、交付）**与**需显式授权的确定性 Workflow / Bot 执行**彻底切开（零重复采集、默认零模型唤醒、唤醒仅发极薄索引供按需拉取、离线恢复三态透明记账），同步完成四维用量归因与跨服务端及 Pi 注入侧一致的工具渐进披露，并在 `B10` 合流后按真实双消费者收敛最小共享辅助。

## 范围内（功能与局部架构重整）

- **环境观察基座与定时/Webhook 观察-执行解耦（复用 `Scheduler` / `DueHint` / `ScheduledTaskService` / `webhookDedupe`，D24、D27）**：
  - 拆分“订阅一个环境来源”与“授权对事件采取行动”：支持无 Bot 订阅持续运行、跨重启重建 `DueHint`、按**计划到期点**幂等记录正式环境事件（默认 `user_private` 或项目 `project` 受众，复用 `B10a1` `SourceRef` 权威）并更新视图/通知（零模型请求）；到期与列表扫描改为 SQLite 索引分页查询。
  - 分别记账**已接收环境事实**、**已合并通知/视图更新**与**已准入执行**（`relayReceivedAt` 仅判过期，不充当离线无缺口证明）。
  - **执行主体分类准入与极薄索引按需拉取**：无模型的确定性 Workflow 步骤绑定受权项目/规则范围；**凡发起模型回合或 Agent 执行的规则**必须显式绑定责任 `botId`、预选合法目标会话或 `work.startWorker`、实时权限重验（废除用目标 `threadId` 冒充调用者的旧逻辑）及合并/并发/配额熔断（超额只抑制唤醒，不断观察）。普通对话绝不自动注入未读环境事件；**合并窗口与显式开启的离线补做一律折叠为至多 1 次唤醒，且仅发送极薄 `sourceId` 索引头（禁推塞原始 JSON/长正文，由 Bot 经 `SourceReader` 按需拉取）**。打通全部定时 MCP 入口（含 `run_scheduled_task_now`）与供 `B11` 调用的规则查询/暂停/解绑接口。
- **PR / Issues / Workflows 共享观察、三态游标、空载休眠与受控执行收口（D26、D27）**：
  - 重整 `PullRequestSyncReactor` 与 `PullRequestWatchReactor`（及下游 watch 命令，缓存设容量/TTL 上限）：同一 `(target, credentialOrProjectScope, filter)` 的独立订阅与线程 PR 链接共享宿主读取（禁跨凭据合并）；切开 **watch 状态/变更事实提交** 与 **有权消费者通知或启动会话**。
  - 重整 `WorkflowRuntime` 与 `WorkflowEngine`：**无启用定义且无活跃运行时保持 `WorkflowEngine` 休眠**（历史 `workflow_runs` 只读查询直读 `WorkflowStore`，消除有一条历史记录就常驻引擎的旧问题）；定时与 `issues.opened` / `pullRequests.opened` 游标如实记录 `full_catchup / latest_snapshot / history_gap`（修复单页超 100 项掩盖缺口问题）；`Workflows.deliver`（承接 `webhookRoute` 的 workflow hook 分支）与定时触发统一接入 `exodus/observation` 幂等记账。
  - 收口 `WorkflowAgents`（本地与远端 `environmentId`）及 `WorkflowForge` 外部写操作：Agent 步骤统一走 `B8` `work.startWorker` 或正式会话接纳（绑定责任 `botId` 与冻结快照）；无模型外部写步骤同样重验项目与操作授权；外部 PR/Issue/Webhook 不可信正文永不自选执行者或扩大受众。
- **连接配对核实、零唤醒通知与四维用量归因（D24、D27）**：
  - 核实远程 `environmentId` 与多端配对（同一人类主体，不生新 Bot）；通知与里程碑仅含状态与深链，打开重验当前受众权限且零模型请求。
  - 清理 `usage/` 非 Pi 死代码，实现 `botId` / `runId` / `attemptId` / Pi 实例四维归因（未知不为 0，纯观察与无 Bot 确定性步骤不产生虚构 Bot 用量）。
- **跨服务端与 Pi 侧一致的场景化工具渐进披露（局部重整，D25、D26）**：
  - 同步收口服务端 `apps/server/src/mcp/McpToolExposure.ts`/声明式 toolkit 与 **`packages/provider-pi/src/server/protocol/mcpExtensionSource.ts`** 注入侧直接暴露集：无项目首轮声明精简干净（零仓库/Worktree/PR/终端常驻噪声）；有准入项目经 deferred `tool_search` 按需发现（覆盖开/关双态），全程服从 `B3` `allowedToolIds` 硬上限与 `SourceAuthorization`，策略表登记入 `docs/handbook/fork-baseline.md`。

## 范围外（零兼容与旧壳边界）

- **本卡直接替换删除（零兼容）**：删除以目标 `threadId` 冒充调用者的旧派发逻辑、仅因历史 `workflow_runs` 非空就常驻启动 `WorkflowEngine` 的旧逻辑、`usage/` 中非 Pi 死代码以及无条件全量暴露 ADE 工具的旧声明；保留调度器、`webhookDedupe`、`WorkflowStore` 与受权宿主读取。
- **暂不动 / 归属他卡**：文件变化观察器、外部第三方连接器与二期 Alaya 捕获实现（一期不预建万能事件总线）；新前端界面（`F0R/F1`）；其余非 Pi 历史分支已由 `B4R4` 前置清理。

## 写入范围

`apps/server/src/{scheduledTasks,pullRequest,issue,workflows,usage,peer,milestones}/`、`apps/server/src/orchestration-v2/reactions/{PullRequestSyncReactor,PullRequestWatchReactor}.ts`、`apps/server/src/orchestration-v2/commands/thread/pullRequestLinks.ts`、`apps/server/src/pullRequest/{PullRequestWatchService,PullRequestMutationCoordinator}.ts`、`apps/server/src/exodus/{observation,tool-policy,usage,authorization}/`（含 `apps/server/src/exodus/authorization/McpAccess.ts` 定时规则归属校验）、`apps/server/src/mcp/orchestrator/scheduledTasks.ts` 与 `apps/server/src/mcp/toolkits/{orchestrator,thread}/handlers.ts`（含 `run_scheduled_task_now` 与 `executionMcp.integration.test.ts`）、`apps/server/src/mcp/McpToolExposure.ts`、**`packages/provider-pi/src/server/protocol/mcpExtensionSource.ts`**、环境订阅与执行规则迁移（共享 `apps/server/src/persistence/Migrations.ts` 单写者领取）、Exodus 环境观察/执行规则/用量合同（`packages/contracts/src/exodus/`）、`packages/client-runtime/src/exodus/{observation,usage}/`、`docs/handbook/fork-baseline.md`。**路径已按 `B4R2`/`B4R3` 刷新，开工前执行 Pre-flight 模块重审。**

## 分片与并行计划（表与观察基座先行，写域严格互斥，单子片 15–25 分钟自绿）

| 波次                                   | 切片              | 模型                                             | 独占写入范围                                                                                                                                                                                                                                         | 负责内容与独立自绿检查                                                                                                                                                                                                                                            |
| -------------------------------------- | ----------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（与 `B10` 并行）                | `B12c`（`c1→c2`） | `c1` Grok 4.6 xhigh；`c2` AGY2 Hydrogen xhigh    | `apps/server/src/{usage,peer,milestones}/`、`apps/server/src/exodus/usage/`、`packages/client-runtime/src/exodus/usage/`                                                                                                                             | `c1` 清理 `usage` 非 Pi 残余并实现四维归因（未知不为 0、纯观察零虚构 Bot 用量）；`c2` 核实配对单人类主体/`environmentId` 与通知深链重验权限及零请求                                                                                                               |
| Wave 1（与 `B10` 并行）                | `B12d`（`d1→d2`） | `d1` AGY2 Hydrogen xhigh；`d2` GPT-6.2 Sol high  | `apps/server/src/exodus/tool-policy/`、`apps/server/src/mcp/McpToolExposure.ts`、toolkit 过滤、`packages/provider-pi/src/server/protocol/mcpExtensionSource.ts`、`docs/handbook/fork-baseline.md`                                                    | `d1` 同片打通服务端与 Pi 注入侧无项目首轮精简声明；`d2` 验证有项目 `tool_search` 开/关发现、调用上限、跨 Bot 拒调并写入完整策略表                                                                                                                                 |
| Wave 2a（基于 `B10a1` 先行基座，1 片） | `B12a1`           | GPT-6.2 Sol high                                 | `apps/server/src/exodus/observation/`、环境观察/规则合同与迁移、`apps/server/src/scheduledTasks/`（仅到期扫描索引化与无 Bot 定时事实接口）                                                                                                           | 落地环境订阅/三态游标/正式事实记录公共存储契约，完成无 Bot 定时订阅重启 `DueHint` 恢复、按计划到期点记唯一事实与模型零请求（解锁 `a2..a4` 与 `b1..b5` 并行）                                                                                                      |
| Wave 2b（基于 `a1` 并行，顺序组 A）    | `B12a`（`a2→a4`） | GPT-6.2 Sol high                                 | `a2–a3`：`apps/server/src/scheduledTasks/`、`webhookRoute.ts`（仅 scheduled hook 分支，不动 `workflows/`）；`a4`：`McpAccess.ts`、`apps/server/src/mcp/orchestrator/scheduledTasks.ts` 与 `apps/server/src/mcp/toolkits/`                            | `a2` scheduled webhook 验签/重送/合并及事实-通知-执行分账；`a3` 显式 Bot 执行规则、**合并与离线补做单次极薄索引头唤醒**、配额熔断与 `B11` 接口；`a4` 全定时 MCP（含 `run_now`）归属隔离（拒管他 Bot 与 `user_private` 订阅）                                      |
| Wave 2b（基于 `a1` 并行，顺序组 B）    | `B12b`（`b1→b5`） | `b1,b3` AGY2 Hydrogen xhigh；`b2,b4,b5` Sol high | `apps/server/src/{pullRequest,issue,workflows}/`、`apps/server/src/orchestration-v2/reactions/{PullRequestSyncReactor,PullRequestWatchReactor}.ts`、`apps/server/src/orchestration-v2/commands/thread/pullRequestLinks.ts`（不动 `scheduledTasks/`） | `b1` PR 独立订阅与线程链接同授权域共享读取；`b2` PR watch 状态提交与唤醒解耦；`b3` `WorkflowRuntime` 空载休眠（历史直读 `WorkflowStore`）与超页 `history_gap` 游标；`b4` `Workflows.deliver` 接入 `a1` 观察记账、受权外部写与本地 Agent 接纳；`b5` 远端失权零派发 |
| Wave 3（待 `B10` 与 `a–d` 合流）       | `B12e`（`e1→e2`） | `e1` AGY2 Hydrogen xhigh；`e2` GPT-6.2 Sol high  | 基于 `B10` 与 `B12a–d` 合流基线：`packages/client-runtime/src/exodus/observation/`、根层装配与（仅确有重复时）最小共享校验原语                                                                                                                       | `e1` 实测环境事件 `SourceRef` 读回、`user_private`/跨 Room/撤权拒读与关联非授权隔离；`e2` 真实 SQLite + 生产 `Scheduler` + 本地模型端点核验请求次数**与实际请求载荷**，闭合 **S32**（跨进程恢复由 `B11` 最终闭合）                                                |

## 关键事实与落点

- **卡前核心算法审视（开工前 1 页拆解给用户确认）**：审视 `Scheduler` 扫描分页、Webhook 去重合并窗口、`PullRequestSyncReactor`/`PullRequestWatchReactor` 共享缓存与游标、`WorkflowRuntime`/`WorkflowEngine` 休眠环及 `McpToolExposure`/`mcpExtensionSource` 工具渐进披露算法，能直接简化重写的不背 T3 历史包袱。
- `webhookRoute.ts` 中 workflow hook 已委托 `workflows.deliver`：由先行片 `B12a1` 定好 `exodus/observation` 记账契约后，`B12a2`（独占 `scheduledTasks` 分支）与 `B12b4`（独占 `workflows/` 内部 `deliver`）即可零文件冲突并行推进。
- `WorkflowRuntime.ts` 现行因历史 `workflow_runs` 非空即启动引擎，在 `B12b3` 改为直读 `WorkflowStore` 服务历史查询，仅在有启用定义或活跃运行时启动引擎。

## 验收

- **评审聚焦与分层快门禁（3–5 分钟，不跑全仓旧测试）**：单评审一轮红线快检聚焦凭据隔离采集、三态游标覆盖（含 `history_gap`）、显式执行权威（零 `threadId` 冒充）、真实极薄 `sourceId` 唤醒载荷、服务端/Pi 暴露一致与普通对话零唤醒观察，且严守 `B10a1` 唯一 `SourceRef` 权威；合并前跑通静态快检 + 观察/调度/Workflow/工具披露定向测试 + 核心 Pi 安全红线烟测。
- **S32**：无 Bot 环境订阅持续同步且模型零请求，无启用定义且无活跃运行时不常驻 `WorkflowEngine`（停用最后一个定义时已有活跃 run 照常继续收尾）；同授权域共享采集不重复读宿主、异凭据不混读；三态游标（含超页 `history_gap`）如实记账且离线默认零副作用；**在本地可编程模型端点实测核对输入载荷：普通对话回合零未读环境事件自动注入，合并窗口与显式离线补做均至多产生 1 次请求且载荷仅含极薄 `sourceId` 索引头（零原始 JSON/长正文），Bot 按需经 `SourceReader` 授权拉取**；确定性外部写与 Bot 规则均受实时授权与配额熔断保护（换主 Bot/Coordinator 不改派、外部不可信正文不夺权）；真实 Pi 无项目工具精简与有项目 `tool_search` 按需披露、四维用量归因（未知不为 0）、配对不生新 Bot 全部通过。

## 完成记录

- **合流与收口提交**：`c193c3f1`（含 `B12d` `246221d6`、`B12c` `036a9c4d`、`B12a1` `04d93973`、`B12b3` `eb9181a7`、`B12a2-a4` `79080ece`、`B12b4+b5` `128fcb6a`、`B12b1+b2` `c955ea0d`、`B12e1` `e5748afd`、`B12e2` `dd14a790` 及 Neon 单评审一轮红线快检全部 4 项 P1 + 3 项 P2 实测收口）。
- **核心落地**：
  - `010_ExodusObservation.ts`、`packages/contracts/src/exodus/observation/`、`apps/server/src/exodus/observation/`、`apps/server/src/scheduledTasks/`、`packages/client-runtime/src/exodus/observation/`：六分离环境观察表与索引分页到期扫描、无 Bot 定时/Webhook 持续采集零模型请求、中继离线延迟（`receivedAt < startedAt`）与本地超期批默认 `suppressed_offline`（0 唤醒）、显式离线补做与窗口合并折叠为至多 1 次 `ThinObservationWakeHeader`（仅含 `sourceId` 索引头、零原始正文推塞）、配额熔断只抑唤醒不断观察、固定 `responsibleBotId` 不随换主 Bot/Coordinator 改派、定时超 64 次缺口与中继缺口如实落 `history_gap`、全定时 MCP（含 `run_scheduled_task_now`）归属隔离、`ruleLifecycle.ts`（供 `B11` 调用）及 `exodus_observation_correlations` 非授权隔离。
  - `apps/server/src/pullRequest/observation/`、`PullRequest{Sync,Watch}Reactor.ts`、`pullRequestLinks.ts`、`apps/server/src/workflows/`：同 `(target, credentialOrProjectScope, filter)` 共享宿主读取与有界 LRU/TTL 缓存（异凭据绝不混读）、Phase A 事实提交与 Phase B 授权唤醒分离（Exodus 绑定 PR watch 经正式 `MainService` 接纳生成冻结快照并仅发薄 `sourceId` 唤醒、拒裸 `dispatchMessage`）；`WorkflowRuntime` 空载休眠（历史只读直查 `WorkflowStore`，停用最后定义时允许在途 run 收尾）、`LOOK_AT_MOST` 含同秒边界 `history_gap`、`WorkflowForge` 跨子工作流继承项目限制与 `checkWorkflowBot` 实时 Bot/准入重验、`WorkflowAgents` 本地正式接纳与远端失权零派发。
  - `apps/server/src/usage/`、`apps/server/src/exodus/usage/UsageAttribution.ts`、`packages/client-runtime/src/exodus/usage/`、`packages/provider-pi/src/server/{adapter,execution/streamProjection}.ts`、`apps/server/src/exodus/notifications/milestoneDeepLink.ts`：清理非 Pi 用量死分支，落地真实 Pi 每回合 `turnTokenUsage` 与四维 `(botId, runId, attemptId, providerInstanceId)` 归因（未知严格保留 `null` 不为 `0`，无 Bot 观察零虚构 Bot 用量），配对单人类不生新 Bot，里程碑深链实时重验且零模型唤醒。
  - `apps/server/src/exodus/tool-policy/toolExposurePolicy.ts`、`McpToolExposure.ts`、`McpHttpServer.ts`、`packages/provider-pi/src/server/protocol/mcpExtensionSource.ts`：跨服务端与 Pi 注入侧一致的无项目精简工具与有项目 `tool_search` 渐进披露（策略表已记入 `docs/handbook/fork-baseline.md`）。
- **协调者分层快门禁验证（`c193c3f1`，空 `HOME` 隔离 + 固定 Pi `1.6.0`）**：
  - 全部 33 个观察/定时/Workflow/PR/用量/通知/工具披露/MCP/Pi 用量测试文件 **351/351** 通过（含真实 Pi `observationEndToEnd.integration.test.ts`、`observationExecution.integration.test.ts`、`progressiveToolExposure.integration.test.ts`、`executionMcp.integration.test.ts` 与原始 HTTP 请求体核对）。
  - `pnpm typecheck` **28/28** 通过；`pnpm lint` **0 errors**（6,972 文件）；`pnpm check:structure` **PASS**（6,981 文件 / 28 包，`errors=0 staleRatchets=0`）；`pnpm run knip:check` **3/3**（0 issues）。
  - 关闭 **S32**（跨重启 5 步启动屏障与生命周期联动由 `B11` 闭合 **S29、S30**）。

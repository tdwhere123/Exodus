# B8 — Worker 与完成不唤醒

| 状态    | 依赖 | 实现                                         | 评审                   |
| ------- | ---- | -------------------------------------------- | ---------------------- |
| planned | B5   | Grok 4.6 xhigh + GPT-6.2 Sol high → Sol 收口 | 双评审（Astra + Neon） |

**规范**：[conversations §8](../../specs/conversations.md#8-worker)、[conversations §10](../../specs/conversations.md#10-workitem-与结果归属)、[architecture §4](../../specs/architecture.md#4-状态域)；产品决定 D14、D18、D19。

## 目标

用户或 Bot 都能发起后台 Worker（含空闲 Main、跨项目），Worker 无人格、结果回到原锚点、提问由用户回答，完成与提问都不会自动唤醒父 Bot。

## 范围内

- **WorkItem / WorkAttempt**：表与状态域（迁移串行）；origin 在创建时固定；当前有效 Attempt；迟到结果归档不覆盖；全部失败进入 `waiting` 并写原因。
- **统一接纳器 `work.startWorker`**：UI 命令与 Bot 的受限 MCP 工具共用。同一事务写 WorkItem、Attempt、冻结参数（目标 Project、brief、可带来源、工具上限、模型实例、结果受众、`completionWake: never`）、回执与派发 effect；同键异载荷拒绝；派发与恢复都重验准入。跨项目时 cwd 从目标 Project 解析；Bot 无准入时返回“需授予准入”，用户确认后授予（D14）。
- **裸 `delegate_task` 收口**：Exodus binding 下调用 T3 `delegate_task` 一律路由到接纳器（`apps/server/src/mcp/OrchestratorMcpService.ts:2855`、`apps/server/src/mcp/toolkits/orchestrator/handlers.ts:23`、`tools.ts:89`）。
- **两条执行路径**：
  - 有父 Run：复用 T3 durable delegation；放开本地同项目限制（`OrchestratorMcpService.ts:2855`、`:2874`、`:2957`）；修正子线程构造器展开父 thread 后误带父项目/目录（`packages/provider-core/src/server/subagentProjection.ts:53`）。
  - 无父 Run（空闲 Main，由用户发起）：`ThreadLaunchService` 在目标项目建独立工作线程（`apps/server/src/orchestration-v2/ThreadLaunchService.ts:1338`），Attempt 保存子线程 ID 并订阅原生终态，不伪造父回合，不把 `parentRunId` 改成可空。
- **`completionWake: never`**（只用于 Exodus Worker，其他 T3 委派保留原策略）：

| 文件                                                                                                                                                                                               | 责任                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/orchestrationV2.ts`（`:1046`、`:3775`、`:3783`、`:3924`）                                                                                                                  | 统一 subagent 投影、本地请求、wake-policy、远程请求的策略类型；缺省按旧语义                                                                         |
| `apps/server/src/orchestration-v2/Orchestrator.ts`（`:14878` 完成规划；`:2184–2223` cohort 纳入；`:7751` 队列领取；`:10289` follow-up 强制 `always`；`:10792` 政策修改；`:15666` siblings 再排队） | `never` 的父投递收为 `disposed`，保留子结果、node/turn-item、transfer 与原生收尾；已 claimed/queued 的项只移出本任务，保住同 cohort 的普通 siblings |
| `apps/server/src/mcp/OrchestratorMcpService.ts:2099`（wait 超时/中断升级为 `always`）                                                                                                              | 不改写 Worker 的策略；不用 `acknowledge({observedByRunId: null})` 模拟界面已读（`Orchestrator.ts:3718`）                                            |
| `apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.ts`（`:46`、`:106`、`:206`）                                                                                                        | 即时问题、父回合结束后补发、已排队问题取消：`never` 时保留子请求，不向父线程 `message.dispatch`                                                     |
| `apps/server/src/peer/RemoteDelegation.ts`（`:394` 首次派发按 wait/async 选 `settled_only` / `always`，`:488` follow-up 写死 `always`）                                                            | 两端协商并继承 Worker 的 `never`，不支持的 peer 明确报能力不可用；普通委派保留 wait 与 async 的原有策略                                             |
| `ProviderRuntimeRecoveryService.ts:823`、`RestartBackgroundNote.ts:199`                                                                                                                            | 恢复只升级确切的 `settled_only`；重启提示不把 UI-only 结果当作父模型待处理任务                                                                      |
| `EffectWorker.ts:353`、`ProviderContinuationService.ts:165`、`ProjectionStore.ts:6795`、`ProviderTurnStartService.ts:571`                                                                          | 已失效 effect 在执行前作废；普通下一回合不偷偷收到 UI-only 工作正文；能由现有 `disposed` 检查满足的只加回归                                         |
| `ThreadManagementService.ts:131`、`apps/server/src/ws.ts:2023`                                                                                                                                     | 受信用户命令与投影；WS、MCP、CLI、远端工具采用相同绑定检查，不能通过编辑载荷给 Worker 升级 wake                                                     |

- **Worker 内容**：不加载人格、不继承完整父历史、不注册人格工具；只给 brief、授权来源与项目说明。Skills 为发起 Bot 的启用集合与目标项目可用 Skills 的交集（B5 的配置合同），可由 WorkItem 显式收窄，写入 Worker 的 `allowedSkillIds`。
- **提问与审批（D19）**：保持为子线程真实 runtime request（`apps/server/src/orchestration-v2/RuntimeRequestService.ts:78`），投影到原任务锚点与全局待处理。只有用户主体能按 `childThreadId + requestId` 回答，重复回答不重复提交。父 Bot 或其他 Bot 经 `t3_pending_request` 或线程工具回答入口（`apps/server/src/mcp/toolkits/thread/handlers.ts:265`）提交的答案被拒，同步等待（`OrchestratorMcpService.ts:2018`）只返回状态。
- **结果**：发布时校验原 Attempt、取消状态、来源与目标可见性；超时未知先对账；“界面已送达 / 用户已查看”单独记录。本卡定义 L1 Worker 委派行的数据合同。

## 范围外

- Worker 界面（F1）。
- Fork（B9）。
- 定时任务、PR/Issue 等外部来源发起 Worker 的归属（B12，复用本卡接纳器）。

## 写入范围

上表文件、`apps/server/src/exodus/work/`、`apps/server/src/mcp/toolkits/thread/handlers.ts`、`packages/provider-core/src/server/subagentProjection.ts`、WorkItem 迁移、Exodus MCP toolkit 索引、Exodus 合同中工作相关命令与投影、`packages/client-runtime/src/exodus/` 下的工作投影目录。共享文件串行。**本卡进行期间独占 `Orchestrator.ts`。**

## 分片与并行计划

| 波次           | 切片  | 模型             | 独占写入范围                                                                                                                                                                                                                                                                                                                                                                | 负责内容与交接                                                                                                                                      |
| -------------- | ----- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行） | `B8a` | Grok 4.6 xhigh   | WorkItem/WorkAttempt 迁移、Exodus 工作合同（含 L1 委派行合同）、`packages/client-runtime/src/exodus/work/`                                                                                                                                                                                                                                                                  | WorkItem/WorkAttempt 表与状态域 Schema、独立“界面已送达/已查看”记录与客户端工作投影（S25 合同层）                                                   |
| Wave 1（并行） | `B8b` | GPT-6.2 Sol high | `packages/contracts/src/orchestrationV2.ts`、上表 `Orchestrator.ts` / `DelegatedTaskQuestionReactor.ts` / `RemoteDelegation.ts` / `ProviderRuntimeRecoveryService.ts` / `RestartBackgroundNote.ts` / `EffectWorker.ts` / `ProviderContinuationService.ts` / `ProjectionStore.ts` / `ProviderTurnStartService.ts`、`packages/provider-core/src/server/subagentProjection.ts` | `completionWake: never` 全链路实现（含远端协商与 cohort siblings 保护）及 4 份 T3 原生回归扩展（S24/S25 底层）                                      |
| Wave 2（合流） | `B8c` | GPT-6.2 Sol high | 基于 `B8a`+`B8b` 合流分支：`apps/server/src/exodus/work/`、`OrchestratorMcpService.ts`、`ThreadLaunchService.ts`、`ThreadManagementService.ts`、`ws.ts`、`mcp/toolkits/{orchestrator,thread}/`、Exodus MCP toolkit 索引                                                                                                                                                     | 统一接纳器 `work.startWorker`、裸 `delegate_task` 收口、有/无父 Run 双路径、Skills 交集、D19 提问/审批仅用户回答与取消/迟到结果终态（S23–S26 验收） |

## 验收

- 扩展现有回归：`DelegatedCompletionDelivery.test.ts:574`、`RestartContinuation.test.ts:347`、`OrchestratorMcpService.test.ts:3639`、`RemoteDelegatedTask.test.ts:211`。按引发唤醒的任务归因计数：Worker 子结果只落库一次，Worker 引发的父线程自动新增 Run/消息为零，同批普通 sibling 仍正常唤醒。远程首次派发分别验证普通 wait 保留 `settled_only`、普通 async 保留 `always`，普通 follow-up 保留 `always`，Worker 各路径保持 `never`。
- S23：空闲 Main 用户发起（零父 Run）、对话中 Bot 发起、跨项目发起（无准入时先确认授予）都经过同一接纳器；裸 `delegate_task` 无法绕过。
- S24：覆盖完成、提问、等待超时、follow-up、服务重启及与普通 siblings 混合。用户回答真实审批或提问后 Worker 继续完成，父 Bot 或其他 Bot 回答被拒，重复回答只提交一次。同步等待只返回状态，普通 sibling 的唤醒按任务归因计数。
- S25：代码中不存在用 `observedByRunId: null` 表示已读的路径。
- S26（Worker 部分）：取消后不复活；旧 Attempt 迟到结果不覆盖；全部失败进入 `waiting`。
- 在交付说明中列出 T3/Pi 核心改动与理由。

## 完成记录

（待填写）

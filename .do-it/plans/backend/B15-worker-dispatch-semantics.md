# B15 — Worker 派发、回报、提问路由、准入审批与 Automation 报告送达

| 状态    | 依赖  | 实现                                                                                              | 评审                                         |
| ------- | ----- | ------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| done    | B13R2 | AGY2 Hydrogen（合同与删除）+ Sol（回报与提问路由）+ AGY1 Hydrogen（送达）+ Grok（验收改写与门禁） | Astra 单评审一轮（队列、权限通道与因果红线） |

**规范**：[product](../../specs/product.md) D14、D18、D19、D22、D27；[conversations §3、§8、§10](../../specs/conversations.md#8-worker)；[architecture](../../specs/architecture.md) 权威域表的 Work 与 Automation 行、受控 Automation 执行。来源：F0 产品修订（2026-11-26）。

## 目标

后端行为与修订后的规范一致：

- Worker 与 Bot 身份分离，只能由 Bot 或 Automation/Workflow 派发；
- Bot 派发的 Worker 完成后回报派发 Bot；
- 任务细节提问先路由给派发 Bot，权限审批只认用户；
- 缺项目准入时，以阻塞式审批进入用户待处理；
- 用户明确要求被告知的 Automation 结果以署名报告送达，不启动回合。

## 范围内

1. **删除用户直接派发**：
   - 删除 `origin.initiator.kind = "user"`、`actor.kind === "user"` 的派发分支与 `grantProjectAccessOnConfirm`；
   - 删除 client-runtime `makeStartWorkerEnvelope` 中的用户用法，以及调试条中的对应入口；
   - WorkItem 会话起源只剩 `bot`。
2. **完成回报派发 Bot**：
   - Bot 派发的 Worker 不再强制 `completionWake: "never"`，改为复用原生 durable delegation 的完成唤醒（`always` 或 `settled_only`，在 Pre-flight 选定并记录理由）。
   - 父 Run 已结束时，在原会话该 Bot 的 binding 中排入系统起源的回报项，满足以下约束：
     - 同一 binding 上同时到达终态的多个 Worker 合并为一次回报；
     - 服从 `queuePause` 硬暂停，暂停期间只入队，用户"清空"时一并清除；
     - 继承原因果根，受递归、fan-out 与预算守卫约束；
     - 原会话已归档或负责 Bot 不可用时不回报。
   - Automation / Workflow 派发保持 `never`。
3. **提问路由**：
   - 运行时请求按通道区分，审批通道只认用户主体（保持不变）。
   - 提问通道在 Bot 派发时，先在原会话该 Bot 的上下文中请求回答。Bot 可以回答，也可以声明无法回答并升级给用户；Bot 的回答以 Bot 署名记录，永不作为执行许可，也不冒充用户。
   - Automation / Workflow 派发的提问直接交给用户。
4. **准入阻塞审批**：负责 Bot 缺目标项目准入时，派发不再只返回 `project_grant_required`，而是创建一条用户审批请求，并让派发停在等待状态：
   - 批准则授予持久准入并继续该派发；
   - 拒绝则以可区分的拒绝终止；
   - 主会话切项目缺准入时，复用同一审批类型。
5. **Automation 报告送达**：
   - Automation 策略增加"送达目标会话"，仅在用户明确要求被告知时设置；
   - 结果发表时，向目标会话写入署名为该 Automation 的报告（L1 卡片合同）；
   - 只送达、不启动回合、不唤醒任何 Bot，送达前按目标会话受众重验披露，不可披露时只留在受限工作视图；
   - 报告作为该会话的正式来源，可被 Bot 读取。
6. **验收改写**：按新语义改写 `acceptance.md` 的 S23（Worker 发起）、S24（Worker 不唤醒）、S25（界面已读），以及涉及 D19 的条目；删除专属于已删行为的测试。

## 范围外

- 前端界面（`F1f`）；会话阅读游标（`B16`）；原生编程线程退役（`B17`）。
- 多 Bot 共编与写租约（backlog §4）。

## 写入范围

- 派发与回报：`apps/server/src/work/`、`apps/server/src/execution/`（委派派发模块，原 `executionDispatch.ts`；及 `execution/engine/` 回报接纳，原 `messageAdmission.ts`）、`apps/server/src/transport/mcp/`（委派与控制工具，原 `delegation.ts` / `threadControl.ts`）。
- Automation 送达：`apps/server/src/automation/delivery/` 与 `apps/server/src/observation/`（报告事实写入与送达）、`apps/server/src/conversation/room/`（Room 回报的披露复核，原 `roomWorkerDisclosure.ts`）。
- 合同与客户端：`packages/contracts/src/{work,observation,automation,content}/`（显式导出 `@exodus/contracts/{work,observation,automation,content}`）、`packages/client-runtime/src/{work,observation,automation}/`（显式导出 `@exodus/client-runtime/{work,observation,automation}`）、`apps/web/src/exodus/debug/`（删除用户派发入口）。
- 单写者：SQLite 迁移（`apps/server/src/platform/sqlite/` 及 `apps/server/src/composition/` DDL 注册，对应 `work` 与 `observation`/`automation` 表变更）、`.do-it/plans/acceptance.md`。

## 分片与并行计划

| 波次           | 切片   | 模型          | 独占写入范围                                                                                                                 | 内容与自绿检查                                           |
| -------------- | ------ | ------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Wave 1（基座） | `B15a` | AGY2 Hydrogen | 合同、迁移、用户派发删除                                                                                                     | 第 1 项与第 2、4、5 项所需的合同与表；旧用户派发测试删除 |
| Wave 2（并行） | `B15b` | Sol           | `apps/server/src/work/`（回报）、`apps/server/src/execution/`（派发与 `engine/` 回报接纳）、`apps/server/src/transport/mcp/` | 第 2 项；真实 Pi 回报只出现一次，暂停时不启动            |
| Wave 2（并行） | `B15c` | Sol           | `apps/server/src/work/`（请求路由与回答路径）                                                                                | 第 3 项；审批通道由 Bot 回答被拒                         |
| Wave 2（并行） | `B15d` | AGY2 Hydrogen | `apps/server/src/work/` 准入段、主会话切项目的准入路径（`apps/server/src/conversation/main/`）                               | 第 4 项                                                  |
| Wave 2（并行） | `B15e` | AGY1 Hydrogen | `apps/server/src/automation/` 送达、`apps/server/src/observation/` 与 `content/` 报告 L1 合同的服务端                        | 第 5 项；送达零模型请求、披露拒绝留在受限视图            |
| Wave 3         | `B15f` | Grok          | `acceptance.md`、受影响测试                                                                                                  | 第 6 项与分层快门禁                                      |

`B15b` 与 `B15c` 都改 `apps/server/src/work/`：开工前按文件切分独占范围，或改为顺序执行。

## 关键事实与落点

- 原生委派支持 `completionWake` 取 `always`、`settled_only`、`never`（`packages/contracts/src/execution/`，原 `orchestration/v2/v2Delegation.ts:30`）。
- Exodus 目前在以下位置强制 `never`：`apps/server/src/work/`（原 `workReconciler.ts:153,375,502`）、`apps/server/src/execution/`（原 `executionDispatch.ts:158,166`）、`apps/server/src/transport/mcp/`（原 `delegation.ts:46,53,271` 与 `threadControl.ts:260`）。
- 用户派发与一步授予：`apps/server/src/work/`（原 `workAdmission.ts:69,525,592,648` 与 `workService.ts:85,95,152`）；回答入口为 `WorkService.answerRuntimeRequest`（原 `workService.ts:175`）。
- 模型类 Automation 必须有 `responsibleBotId`（`packages/contracts/src/automation/`，原 `observation/observation.ts:223`）；投递渠道 `notification_view / worker_execution / deterministic_execution` 位于 `apps/server/src/automation/`（原 `observationExecution.ts` 与 `observationStore.ts`）。
- 开工前出 1 页核心算法拆解，交用户确认：说明回报项如何进入原生 FIFO 而不另建队列，如何合并，如何与 `queuePause` 版本交互。

## 验收

- **真实边界**：固定 Pi 1.6.0，使用本地可编程模型端点。
  - **派发与回报**：
    - Bot 派发的 Worker 完成后，原会话恰好出现一次 Bot 回报回合；
    - 两个 Worker 同时完成合并为一次；
    - 该 binding 暂停时回报入队不启动，"清空"后消失；
    - Automation 派发零 Bot 请求。
  - **提问与审批**：
    - 提问先由派发 Bot 回答并署名；
    - 由 Bot 回答审批通道被拒；
    - 缺准入时派发停在审批，批准后继续，拒绝可区分。
  - **报告送达**：Automation 报告零模型请求送达；披露被拒时只留在受限视图。
  - **入口**：用户派发命令已不存在。
- 分层快门禁，加核心红线烟测；改写后的 S23–S25 通过。

## 完成记录

- **提交范围与基线**：本地 `main` 提交 `6e981d90`..`d4e219ec`（贯穿 `B15a`..`B15f` `6e981d90`–`6fbef2f2` + Astra 单评审一轮红线修复 `843a5047`..`d4e219ec`）及本收口提交，合入基线为 `B16`（`ff7a1480`），零远程推送。
- **核心交付**：
  - **契约、迁移与用户直接派发清零**：删除 `WorkStartWorkerCommand`（`work.startWorker`）、`origin.initiator.kind = "user"`、`actor.kind === "user"` 分支、`grantProjectAccessOnConfirm`、`client-runtime` 用户派发封装及 `apps/web/src/exodus/debug/` 用户派发入口，将受信任派发统一收敛至 `WorkService` 内部 `InternalStartWorkerCommand`（`internal.work.startWorker`）；新增 SQLite 迁移 `019_WorkerDispatchAndReports.ts`（`BUILD_MIGRATION_HEAD = 19`），重建 `exodus_work_items`（仅保留 `bot` / `automation` / `workflow_step`，将未终态历史 `'user'` 行与 attempt 置为 `'cancelled'` 使零迁移行获得 Bot 路由或唤醒权，新增 `waiting_reason = 'project_grant_approval'`、`status = 'rejected'` / `rejection_reason`、`causal_root_id` / `causal_depth`）、重建 `exodus_source_refs`（纳入 `native_kind = 'automation_report'`）、新建 `exodus_project_grant_requests` 与 `exodus_automation_reports` 并在 `exodus_observation_rules` 新增 `report_target_conversation_id`。
  - **Pre-flight 核心算法、Bot 完成回报与因果守卫**：Bot 派发 Worker 采用 `completionWake: "always"`（Automation / Workflow 维持 `completionWake: "never"`，且已取消或被替代 Automation Worker 晚到完成零发送报告）；同一 binding 上多个 Worker 终态合并进原生 FIFO（零并行队列），严格服从 `queuePause` 硬暂停及 `queue.clear` 原子 cohort 清理（含 `ProviderContinuationService` 尚未物化 FIFO Run 的开放 cohort），跨所有贡献因果根继承并扣减因果根 / 深度（`MAX_WORKER_CAUSAL_DEPTH = 4`）/ fan-out（`MAX_WORKER_CAUSAL_FAN_OUT = 16`）/ 唤醒预算（`MAX_COMPLETION_WAKES_PER_CAUSAL_ROOT = 12`），并在 Bot / 会话 / 目标项目准入不可用（含跨项目撤权）时清理唤醒，同时在切换 Main 执行段时保留原 binding 合法唤醒。
  - **提问路由、通道分离与人类追加覆盖**：运行时请求按通道分离，权限/安全审批严格仅认用户主体；Bot 派发 `user_input` 提问经 `mcp__exodus__exodus_pending_request` 路由给原会话派发 Bot 署名回答（未升级前不触发人类 `waiting(user_decision)` / `PendingAttention`）或升级到用户待处理并原子取消排队的 Bot 提问唤醒，无项目 Bot 仅在提问唤醒期内获授 `mcp__exodus__task_status`（普通无项目回合保持禁用），用户可随时追加覆盖 Bot 原答且保留 Bot 原始回答；Automation / Workflow 提问直达用户。
  - **共享阻塞式项目准入审批**：新增 `@exodus/contracts/access` `ProjectGrantRequest`（`access.approveProjectGrantRequest` / `access.rejectProjectGrantRequest`）与 `projectGrantRequestStore.ts`，由 `worker_dispatch`（缺准入停在 `waiting(project_grant_approval)`，批准后保留 `parent_run_delegation`、回报路由、提问路由与因果守卫续跑；`work.retry` 拒绝 `currentAttemptId === null` 与 `waiting(project_grant_approval)`；pre-flight/commit 准入 TOCTOU 竞态无脏状态干净重试，无头 Automation 失败返回 `permission_denied`）和 `main_project_switch`（冲突旧待批请求自动作废让位给最新人类选择）共享。
  - **Automation L1 报告送达与正式来源**：仅在配置 `reportTargetConversationId` 时向目标会话零模型请求、零唤醒写入署名 `AutomationReportCardL1` 并注册 `automation_report` 正式来源（可经 `SourceReader` 读取）；投递发生项将 `reportTargetConversationId` 冻结进 `sealed_action_json` 并严格按 `delivery_id` 去重（规则修改目标不回溯重发历史已完成 workflow run），送达时按实时 `DateTime.now` 重验披露过期与受众（Room 严格要求 `roomProjectId === projectId`，Main `restricted_work` 证据附加不可变 `origin.audience` 与项目准入校验），不满足则留在 `withheld_disclosure`。
  - **验收改写**：重写并闭环 [acceptance.md](../acceptance.md) 中 `S15`、`S23`、`S24`、`S25`、`S32`。
- **Astra 单评审一轮闭环（`gpt-6.2-astra` high on `ff7a1480..e1e1b738`）**：
  - 评审返回 `CHANGES_REQUESTED`，含 5 P0 + 13 P1；其中全部 **5 P0 + 12 P1** 具体缺陷均已修复并补齐真实边界回归测试（`843a5047`、`6a10312f`、`9bcf621c`、`b09db0fe`、`d4e219ec`）：
    - `P0-1`：Room 目标严格要求 `roomProjectId === projectId`（未挂载 Room 扣留项目级报告）；
    - `P0-2`：延迟 Workflow 报告按投递实时 `DateTime.now` 评估披露过期而非历史 `endedAt`；
    - `P0-3`：Main 目标 `restricted_work` 证据除实时披露外附加不可变 `origin.audience` 与项目准入校验；
    - `P0-4`：`work.retry` 拒绝 `currentAttemptId === null` 与 `waiting(project_grant_approval)`；
    - `P0-5`：Migration `019` 取消未终态历史 `'user'` 行与 attempt，确保零迁移行获得 Bot 路由/唤醒权；
    - `P1-1`：`queue.clear` 在 `ProviderContinuationService` 物化 FIFO Run 前亦清理开放 Worker cohort；
    - `P1-2`：原父 Run 完成后恢复准入审批继续保留 `parent_run_delegation`、回报路由、提问路由与因果守卫，独立重试亦强制因果守卫；
    - `P1-3`：切换 Main 执行段不再丢弃原 binding 合法 Worker 完成唤醒；
    - `P1-4`：跨项目撤权清理完成与提问唤醒；
    - `P1-5`：多根合并唤醒向所有贡献根扣减并校验深度 / fan-out / 唤醒预算；
    - `P1-6`：提问唤醒快照授予精确工具 ID `mcp__exodus__exodus_pending_request`；
    - `P1-7`：无项目 Bot 仅在获唤醒授权时可调 `mcp__exodus__task_status`，普通无项目回合保持禁调；
    - `P1-8`：未升级的 Bot 路由 `user_input` 提问不触发人类 `waiting(user_decision)` / `PendingAttention`；
    - `P1-9`：pre-flight/commit 准入 TOCTOU 竞态无脏 `target_invalidated` / 已退役 `project_grant_required` 落库并干净重试（无头 Automation 以 `permission_denied` 失败）；
    - `P1-10`：冲突待批 `main_project_switch` 意图作废旧请求并持久化最新人类选择；
    - `P1-11`：投递发生项将 `reportTargetConversationId` 冻结进 `sealed_action_json` 并严格按 `delivery_id` 去重，避免规则修改目标后回溯重发历史完成 run；
    - `P1-12`：已取消或被替代 Automation Worker 晚到完成发表零会话报告；
    - `P1-13`（按设计保留）：Exodus 绑定上裸 `delegate_task` 返回 `capability_denied` 引导使用 `exodus_start_worker`，有意保留为已定稿 `B8` fail-closed 边界（绝不在旧 `delegate_task` 伪造 WorkItem `goal` / `completionCondition`）。
- **验证记录（最终代码 SHA `d4e219ec`，未改动套件沿用同源 `b09db0fe` / `9bcf621c` / `60ad310e` 零 src 差异验证）**：
  - 结构与静态构建门禁：`node scripts/ci/check-repository-structure.mjs` PASS（`7,447` 代码文件 / `32` 工作区，`errors=0 staleRatchets=0`）；`pnpm lint` PASS（`0` errors）；`pnpm knip:check:files` 与 `pnpm knip:check:exports` PASS（`0 / 0`）；`vp run -r --cache --concurrency-limit 1 typecheck` PASS（**32/32** 工作区）；`pnpm --filter @exodus/server build:bundle` PASS（`exodus v0.1.11`）；`pnpm --filter @exodus/web build` PASS（`60ad310e`，其后零 web 差异）。
  - 真实 Pi `1.6.0` 边界（隔离本地可编程端点，零付费调用，零访问 `~/.t3`/`~/.pi`/`~/.codex`/`~/.claude`）：`workerCompletionWake.integration.test.ts`（**10/10**）、`workerQuestionRouting.integration.test.ts`（**5/5**，含人类追加覆盖保留 Bot 原答）、`workerExecution.integration.test.ts`（**1/1**），以及核心红线烟测（`CommandAdmission`、`SourceAuthorization` **15/15**、`piToolCeiling`、`piNodeTransportGuard`、`executionMcp`、`personaMcp`、`personaInjection` **6/6**、`progressiveToolExposure`、`verify-isolated-coexistence` **8/8**）。
  - 单元与集成套件：`automationReportDelivery`（**11/11**）、`observationExecution`（**6/6**）、`projectGrantRequest`（**8/8**）、`toolExposurePolicy`（**10/10**）、`workService`（**6/6**）、`workStore`（**8/8**）、`workCausalGuards`（**4/4**）、`DelegatedCompletionDelivery`（**74/74**）、`runtimeRequests`（**5/5**）、`DelegatedTaskQuestionReactor`（**2/2**）、`segments`（**3/3**）、`roomWorker`（**4/4**）、`recovery`（**15/15**）、`workerAndRichContent.e2e`（**3/3**）、`Migrations`（**27/27**）、`003_ExodusBaseline`、`domain/work`、`readCursor`（**9/9**）、`ProjectionStream`（**9/9**）、`packages/contracts`（**4/4** 文件 / **11/11**）、`packages/client-runtime`（**3/3** 文件 / **6/6**）、`apps/web/src/exodus/debug/exodusDebugInspector.test.ts`（**6/6**）。
  - **`NOT_VERIFIED`**：正式前端界面（`F1f` / `F1b` / `F1c`）、原生移动端、桌面/SEA 发行包与商业付费模型端点。

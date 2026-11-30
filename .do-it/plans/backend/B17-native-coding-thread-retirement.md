# B17 — 原生编程线程临时遗留路径退役

| 状态 | 依赖 | 实现                       | 评审                       |
| ---- | ---- | -------------------------- | -------------------------- |
| done | F1i  | Hydrogen xhigh + Neon high | 协调者自检 + Neon 定点快检 |

**规范**：[product](../../specs/product.md) D24、D29；[B13-architecture-decisions §3.4](../../reviews/B13-architecture-decisions.md#34-temporary-native-coding-thread-registry-zero-permanent-dual-track)。

## 目标

原生编程线程不再是产品概念。`F1i` 移除最后的前端使用方后，按退出条件删除后端的临时遗留路径与隔离栅栏，不保留双轨。

## 范围内

- **原生定时任务**：
  - 删除 `bindToCurrentThread`、`freshSession` 选项；
  - 删除原生线程启动分支与原生定时任务存储；
  - 删除只为隔离它们而存在的栅栏与测试。
- **原生编程线程的 PR 看护**：
  - 删除原生唤醒状态、命令与控制；
  - 保留普通 PR 链接、共享 PR 读取与 Workflow 等待。
- **登记表**：在 `B13-architecture-decisions.md` §3.4 记录退役完成与对应提交。

## 范围外

- PR 采集、`PullRequestSyncReactor`、Automation 与 Workflow 的现有能力。

## 写入范围

`apps/server/src/legacy-ade/`（原 `ScheduledTaskService.ts` 与 `pullRequestWatchDelivery.ts` 中的原生线程定时任务/PR 看护遗留路径）、`apps/server/src/transport/mcp/`（原生定时任务控制入口，原 `mcp/orchestrator/scheduledTasks.ts`）、`packages/contracts/src/legacy-ade/` 与 `packages/client-runtime/src/legacy-ade/` 相关遗留合同/出口及对应 `test/legacy-ade/` 测试、`.do-it/reviews/B13-architecture-decisions.md` §3.4。

## 分片与并行计划

单片纯删除，可按定时任务与 PR 看护分两次提交。

## 关键事实与落点

- 登记的使用方：`apps/server/src/transport/mcp/`（原 `mcp/orchestrator/scheduledTasks.ts:449`）、`ScheduledTasksSettings.tsx`、`apps/server/src/legacy-ade/`（原 `ScheduledTaskService.ts:1303` 与 `pullRequestWatchDelivery.ts:295` 对应原生遗留路径）、`ThreadPullRequestsPanel.tsx`（前端两项由 `F1i` 删除）。
- 开工前确认已无已登记的原生配置；如有，先报告，不直接改动。

## 验收

- 全仓不再出现上述选项、分支与原生唤醒状态；普通 PR 链接、共享读取与 Workflow 等待的测试通过。
- 分层快门禁，加核心红线烟测。

## 完成记录

- **实现与退役内容**：
  - 删除 `apps/server/src/legacy-ade/pull-request-watch/`（8 文件）与 `apps/server/src/legacy-ade/scheduled-tasks/`（15 文件）及对应全部 `test/legacy-ade/` 测试、`PullRequestWatchPort`、`scheduledTaskObservation.ts`、`McpAccess.ts` 定时任务栅栏、`legacyRoutes.ts`、`transport/mcp/access/legacyExtensions.ts`；
  - 退役 `watch_pull_request`、`unwatch_pull_request`、`schedule_task`、`list_scheduled_tasks`、`delete_scheduled_task`、`run_scheduled_task_now` MCP 工具，`bindToCurrentThread` 与定时任务 `freshSession` 合同字段，`thread.pull-request.watch`、`thread.pull-request-watch.sync`、`thread.pull-request-watch.checks-reopen` 命令，`pullRequestWatchTasks` 后台等待投影与 `PullRequestSyncReactor.reopenWatchedChecks`，`watchThreadPullRequest` 客户端命令与移动端子菜单；
  - 抽出存活的核心 Webhook 入口至 `apps/server/src/transport/http/routes/webhookRoute.ts` + `apps/server/src/automation/delivery/RelayDeliveryProof.ts`，并将核心一等 Observation/Automation 定时调度注册（`makeScheduledObservation` + `observation-execution` drain）直接迁入 `apps/server/src/composition/runtime/runtimeLayer.ts`；
  - 完整保留普通 PR 链接、`PullRequestSyncReactor`、`PullRequestSharedObservation` 与 Workflow PR 等待；二期 `apps/mobile` 仍声明的 `WS_METHODS.scheduledTasks*` 通过 `composition/legacy/legacyTransportHandlers.ts` 返回空流 + 明确 `ScheduledTaskError` 退役错误（`collaborationHandlers.ts` 零 `@exodus/contracts/legacy-ade` 导入）；
  - 登记表 `.do-it/reviews/B13-architecture-decisions.md` §3.4、`apps/server/src/legacy-ade/INVENTORY.md`、`packages/client-runtime/src/legacy-ade/INVENTORY.md` 与 `scripts/ci/repository-structure-policy.json`（清除 7 条 `no-target-imports-legacy` 例外与失效棘轮）均已收口。
- **评审收口**：`Neon high` 定点快检提出 2 P1 + 2 P2（`webhookRoute.ts` `Context.merge(observationContext, requestContext)` 保留 relay tracer 优先级；彻底清除 `pullRequestWatchTasks` / `checks-reopen` / `threadListings` `$.watch` 避免历史遗留 watch 锁死 `waiting`；MCP 读侧固定投影 `watching: false`；WS 退役写接口补充 `ScheduledTaskError` 断言），已全部修复复验通过。
- **验证结果**：
  - `node scripts/ci/check-repository-structure.mjs`：PASS（6,584 files，errors=0，staleRatchets=0）；
  - `vp run knip:check:files` & `knip:check:exports`：0 issues；
  - 串行 typecheck：`@exodus/contracts`、`@exodus/shared`、`@exodus/connector-webhook`、`@exodus/client-runtime`、`@exodus/provider-core`、`@exodus/provider-pi`、`@exodus/server`、`@exodus/web`、`@exodus/desktop`、`@exodus/mobile` 全部退出码 `0`；
  - 串行单测/集成/红线烟测（`--maxWorkers 1`）：`webhookRoute.test.ts` (7/7)、`PullRequestSyncReactor.test.ts` (67/67)、`PullRequestSharedObservation.test.ts` (3/3)、`pullRequestLinks.test.ts` (2/2)、`runtimeLayer.lifecyclePullRequests.test.ts` (4/4)、`pullRequests/handlers.test.ts` (12/12)、`ws/handlers/handlers.test.ts` (5/5)、`rpcSessionSetup.test.ts` (2/2)、`ProjectionStore.test.ts` (62/62)、`ThreadSettlementService.test.ts` (51/51)、`ThreadStop.test.ts` (50/50)、`SourceAuthorization.test.ts`、`observationEndToEnd.integration.test.ts` (8/8)、`automationAndDisclosure.e2e.test.ts`、`workerAndRichContent.e2e.test.ts`、`observation.test.ts`、`McpHttpServer.test.ts` (44/44)、`core.test.ts`、`executionMcp.integration.test.ts`、`piNodeTransportGuard.integration.test.ts`、`piToolCeiling.integration.test.ts`、`personaMcp.integration.test.ts`、`personaInjection.integration.test.ts` (6/6)、`OrchestratorMcpAuthorization.test.ts` (2/2)、`exodusMcpToolPresentation.test.ts` (4/4)、`orchestrationV2PendingBackgroundWork.test.ts` (18/18)、`commands.test.ts` (21/21)、`threadPullRequestCompatibility.test.ts` (4/4)、`runtimeInstructions.test.ts` (4/4) 全部通过。
  - `NOT_VERIFIED`：`apps/server/test/execution/binding/CommandAdmission.test.ts` 的 3 条 SIGKILL 子进程用例因既有的 `admission-crash.fixture.ts` 独立进程未注册 `SqliteMigrator` 失败（与 `B17` 无关）；服务端全量测试集推迟至 `F2` 串行全量封板门禁。

# B17 — 原生编程线程临时遗留路径退役

| 状态        | 依赖 | 实现                       | 评审                       |
| ----------- | ---- | -------------------------- | -------------------------- |
| in_progress | F1i  | Hydrogen xhigh + Neon high | 协调者自检 + Neon 定点快检 |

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

（待填写）

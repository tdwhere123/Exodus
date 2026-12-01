# FE-01 — 客户端状态去 legacy-ade 化与唯一投影权威收敛

| 阶段                   | 依赖 | 单写者共享文件                                                        |
| ---------------------- | ---- | --------------------------------------------------------------------- |
| Stage 1 · 底层架构重构 | —    | `scripts/ci/repository-structure-policy.json`（合流时单写者收紧棘轮） |

**规范与依据**：[AGENTS.md（One semantic authority & Structure ratchet）](../../../AGENTS.md)、[前端准则 §2.2](../../ui-ux/README.md#2-前端工程准则强制基线)、[space-architecture §2](../../ui-ux/space-architecture.md#2-依赖方向)、[web-ui.md](../../../docs/internals/web-ui.md)。

## 目标

切断 `apps/web/src/state/` 对 `@exodus/client-runtime/legacy-ade/*` 的残留依赖，清理 36 个历史 T3 原子状态文件与 Exodus 领域投影并存导致的双轨状态读取，使 Web 客户端全部业务视图统一以 `@exodus/client-runtime` 正式领域子路径为唯一状态权威，并在结构守卫中锁死防回流。

## 范围内

- **清除 `legacy-ade` 状态桥**：
  - 移除 `apps/web/src/state/orchestration.ts` 对 `@exodus/client-runtime/legacy-ade/thread-controls` 的导入，以及 `apps/web/src/state/threads.ts` 对 `@exodus/client-runtime/legacy-ade/{thread-shell,thread-controls}` 的导入；
  - 逐一迁移当前依赖 `state/{threads,orchestration,shell}.ts` 旧线程壳快照的 14 个消费点（含 `useAttentionController.ts`、`ConnectedConversationTimeline.tsx`、`useTimelineWindow.ts`、`ConnectedExodusComposer.tsx`、`ConnectedRoomDeliveryStrip.tsx`、`ConnectedWorkerLayerView.tsx`、`BackgroundWorkResourceView.tsx`、`FilesResourceView.tsx`、`DiffResourceView.tsx`、`useWorkspaceFork.ts`、`useSettingsActions.ts`、`EnvironmentMarkdownProvider.tsx`、`DesktopWebLinkCoordinator.tsx`、以及根路由挂载的 `RunningThreadKeepAlive.tsx`），统一改用 `@exodus/client-runtime/{execution,conversation,work,host,protocol}` 正式导出与投影流。
- **精简与归口 `apps/web/src/state/`（当前 36 文件 / 3,276 行）**：
  - 盘点 `entities.ts`、`session.ts`、`queries.ts`、`query.ts`、`revisionedQuery.ts`、`vcs.ts`、`git.ts`、`review.ts` 等继承模块，删除无活消费者或与 `exodus.ts` 重复包装的死状态分支；
  - 确保所有写操作均经 `createEnvironmentRpcCommand` 统一出口，不在组件或旧 state 辅助模块私自拼装命令、缓存终态或复制第二份状态。
- **收紧结构棘轮**：在 `scripts/ci/repository-structure-policy.json` 的 `no-target-imports-legacy` 规则中补入 `"apps/web/src/**"`，禁止前端重新引入任何 `legacy-ade` 子路径。

## 范围外

- 修改后端协议或重写 `packages/client-runtime` 核心投影实现（仅在确缺显式正式子路径导出时按 12+2 域规则补最小纯转发导出）。
- 视觉样式或布局重设计。

## 写入范围

`apps/web/src/state/**`、上述 14 个状态消费点的读取接线、`apps/web/src/components/desktop/RunningThreadKeepAlive.tsx`（退役或改接正式投影）、`scripts/ci/repository-structure-policy.json` 及受影响单测。

## 关键源码事实

- 当前 `no-target-imports-legacy` 仅约束了 `contracts`、`shared`、`client-runtime` 与 `server`，漏掉了 `apps/web/src/**`，导致 `state/threads.ts:13–14` 与 `state/orchestration.ts:1` 仍在拉起旧 `thread-shell` / `thread-controls` 投影树。
- `useAttentionController.ts:75–115` 当前仍通过 `environmentShell` 过滤 `shellThread` 再拼装待处理，需对齐正式投影与执行详情权威。

## 验收门禁

- `rg 'legacy-ade' apps/web/src/` 结果为零，且 `pnpm check:structure` 锁死该约束并通过。
- 时间线加载与流式隔离、Room 投递条、待处理计数、Worker 只读层、Diff/Files 资源视图及设置操作全部行为等价并通过既有测试。
- 通过 `reactCompilerCoverage.test.ts`、受影响包 `vp run typecheck`、`knip` 与 `pnpm check:changed`。验收通过后删卡。

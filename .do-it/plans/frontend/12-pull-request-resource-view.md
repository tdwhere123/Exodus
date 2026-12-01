# FE-12 — PullRequestResourceView 最小真实只读闭环

| 阶段                                                | 依赖                      | 单写者共享文件                                                          |
| --------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------- |
| Stage 3 · 核心功能闭环（可与 `FE-10`/`FE-11` 并行） | `FE-01`、`FE-04`、`FE-07` | `apps/web/src/space/exodusViewManifests.ts`（切换默认开关时单写者修改） |

**规范与依据**：[product D24–D26、D29–D33](../../specs/product.md)、[space-architecture §§4–8](../../ui-ux/space-architecture.md)、[DESIGN.md](../../ui-ux/DESIGN.md)。

## 目标

基于整理后的客户端状态与升级版 `ui/` 原语，将 `PullRequestResourceView` 从静态 metadata 占位升级为接入 `client-runtime` 真实数据源、可查看详情/状态/Checks、可联动打开文件/`DiffSurface` 并可向当前活动会话安全写入稳定引用的只读生产资源视图。

## 范围内

- **真实查询与状态复用**：通过 `apps/web/src/state/sourceControl.ts` 与 `@exodus/client-runtime/workspace/source-control`（`pullRequests.ts`、`pullRequestQuery.ts`、`pullRequestChecks.ts`、`pullRequestReferences.ts`）按环境、仓库、host 与 PR 编号订阅真实只读数据，不在 Web 层另建 PR 缓存。
- **只读详情、Diff 联动与会话引用**：
  - 采用新北极星工作台视觉规范展示标题、分支、状态、正文摘要、Checks 汇总与变更文件列表，支持直跳资源区文件或 `DiffSurface`；
  - 提供「带入当前对话」轻动作，将稳定资源引用写入当前 `InteractionTarget` 草稿，严守 D30（查看或引用 PR 绝不偷换目标会话、绝不改 `cwd`、绝不自动发送）。
- **显式多态与 D33 生命周期**：清晰区分 `loading`、`not_found`、`unauthorized`、`offline`、`error`（带重试）与 `partial`；禁用组件零懒加载/零订阅，关闭视图绝不终止任何 Bot 或后台工作。

## 范围外

- PR 评论、Approve、Merge、重跑 CI 等写操作；`Issue`、`Workflow`、`Device` 三个次级资源视图（留存 [backlog.md](../backlog.md)）。

## 写入范围

`apps/web/src/domains/environment/secondary/PullRequestResourceView.tsx`（及本子域只读展示模块）、`apps/web/src/space/exodusViewManifests.ts`、`apps/web/src/gallery/DomainEnvironmentExhibit.tsx` 及对应测试。

## 验收门禁

- 经受控只读 fixture/adapter 实测从资源入口打开 → 真实 runtime 数据渲染 → 跳文件/Diff → 带入活动会话草稿的完整闭环。
- 切换环境/仓库/PR 编号不串旧数据、晚到响应不覆盖新目标；禁用不加载、Space 保活与窄屏 Sheet 行为正确。通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

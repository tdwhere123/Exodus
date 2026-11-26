# F1i — 默认外壳切换与旧 ADE 外壳删除

| 状态    | 依赖      | 实现                                  | 评审                       |
| ------- | --------- | ------------------------------------- | -------------------------- |
| planned | F1a–F1h | AGY2 Hydrogen（切换）+ Grok（纯删除与门禁） | Neon 单评审一轮（删净核对） |

**规范**：[product](../../specs/product.md) D21、D24、D29；[space-architecture §11–§12](../../ui-ux/space-architecture.md#11-结构守卫)；[plans §4.3](../README.md#43-纪律) 零兼容纪律。

## 目标

新外壳成为唯一默认入口。旧 ADE 外壳和 F1 各卡登记的替代件全部删除，包括组件、状态、样式、路由、i18n 键、依赖声明与专属测试。界面语言收缩为中文与英文。原生编程线程的前端使用方随之移除，为 `B17` 解锁。

## 范围内

- **默认入口切换**：根路由指向新外壳。删除 ADE 路由树：
  - `_chat` 布局及其线程、草稿、新线程链接；
  - `projects.$projectKey`、`threads.$environmentId.$threadId`；
  - 各设置子路由。

  保留并接入新外壳的路由：`pair`、`connect`、`connect-agent`、`approve-agent`。
- **删除旧外壳与 D 桶**：
  - 外壳：`ChatView`（含 `.logic`）、`ChatComposer` 外壳、`composerDraftStore`、`rightPanelStore`、`RightPanelTabs`、`RightPanelSheet`、`Sidebar` 与 `components/sidebar/`、`AppSidebarLayout`、`ThreadRouteView`；
  - 旧时间线：旧 `MessagesTimeline` 编排；
  - 工具条：`BranchToolbar*`、`GitActionsControl` 的默认外壳；
  - 侧聊：Side Chat 入口与 `useSideChat` / `SideThreadPane`；
  - 其他旧件：旧 `CommandPalette`、旧 `SettingsPanels` 外壳、`closedViewStore`、`reopenClosedView`，以及 `uiStateStore`、`threadSelectionStore` 等 ADE 状态，旧欢迎页与 `FirstRunGate`；
  - 原生编程线程的前端使用方：`ScheduledTasksSettings` 中的线程选项、`ThreadPullRequestsPanel`、`useLinkedPullRequestActions`。
- **样式、i18n 与依赖**：
  - 删除 `index.css` 中不再使用的变量与 T3 专属样式；
  - 剪除无用 i18n 键（`gt generate`），locale 只保留 `zh` 与 `en`；
  - 删除只剩旧外壳使用的依赖。
- **测试**：删除专属于已删行为的旧测试；保留并改写有效能力的测试。

## 范围外

- D24 次级能力的域代码（已由 `F1h` 视图化，保留）。
- 后端原生线程路径（`B17`）；视觉精修与全局审计（`F2`）。

## 写入范围

`apps/web/src/`（被删文件及其引用点）、`apps/web/src/routes/`、`apps/web/src/i18n/`、`apps/web/gt.config.json`、`apps/web/src/index.css`；单写者：`apps/web/package.json` 与 `pnpm-lock.yaml`、`scripts/ci/repository-structure-policy.json`（白名单收紧）。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 1 | `F1i1` | AGY2 Hydrogen | 根路由、`__root.tsx`、保留路由接入 | 默认入口切换；核心旅程浏览器测试通过 |
| Wave 2 | `F1i2` | Grok | 旧外壳与 D 桶文件（纯删除提交） | 删除并修复引用；`typecheck` 通过 |
| Wave 3（并行） | `F1i3` | Grok | `index.css`、i18n、`gt.config.json`、依赖声明 | 样式、键与 locale 收缩 |
| Wave 3（并行） | `F1i4` | Grok | 测试目录 | 删除旧测试、改写有效测试，跑全量快门禁 |

## 关键事实与落点

- 盘点（`R5`）：`components/` 约 13.2 MB / 1,385 个文件，D 桶约 8 个 50–180 KB 的巨石加约 40 个编排文件；需删除的 `t3code:*` 持久键所在 store 随文件删除即可。
- 每张 F1 卡的"登记到 F1i"条目是本卡的删除清单；开工前汇总核对，缺项回溯原卡。

## 验收

- `pnpm run knip:check:files && pnpm run knip:check:exports` 零未使用；`pnpm check:structure` 的旧目录白名单清零或只剩登记的存续项；构建产物不含旧外壳模块。
- 核心旅程浏览器测试通过：首次启动、Main 对话、Room、Fork、后台工作与待处理、工作台、设置、空间切换。
- 分层快门禁，加 `pnpm build`。

## 完成记录

（待填写）

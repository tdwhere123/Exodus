# F1g — 专业工作台：文件、Diff、Git、终端、预览与项目文件编辑

| 状态    | 依赖                            | 实现                                         | 评审                     |
| ------- | ------------------------------- | -------------------------------------------- | ------------------------ |
| planned | F0R、F1c；设计门 议题 D（工作台与单写者呈现） | AGY2/AGY1 Hydrogen + Sol（编辑冲突与写者在场） | Neon 单评审一轮 |

**规范**：[product](../../specs/product.md) D25、D26、D30、D33；[rich-content §5](../../specs/rich-content.md#5-文件与产物引用)；[space-architecture §4–§6](../../ui-ux/space-architecture.md)；[ui-ux README §4](../../ui-ux/README.md#4-候选方向不锁定) 资源区与 Git 候选。

## 目标

- 资源区的页签宿主承载文件树与预览、Diff、Git 工作台、终端、浏览器预览与项目文件编辑。
- 所有编程视图只在项目作用域出现，无项目会话零编程界面。
- 打开或阅读资源不改变任何交互目标或工作目录；拉宽阅读时保留对话最小宽度。
- 编辑时如实提示外部变更冲突与活跃写者。

## 范围内

- **资源区页签宿主**：连接式页签；窄态显示列表，宽态阅读；可折叠；`identityKey` 保证同一资源不重复打开。
- **文件**：项目文件树与预览（代码、PDF、Office、图片），复用 `F0R` 抽出的预览器；源文件变化、缺失或撤权时显示失效。
- **Diff**：工作区范围与回合范围；默认合并视图，分栏视图记住用户选择；虚拟化。
- **Git 工作台**：
  - 仅在项目作用域、且目录是仓库时出现。
  - 文件分冲突、已暂存、未暂存三段，未跟踪的并入未暂存；提交框置顶；没有暂存内容时，提交按钮变为"暂存全部并提交"；拉取、推送、同步。
  - 空状态提示是否有未推送提交，并列出最近提交；提交图只在宽态显示。
- **终端**：复用 `F0R` 抽出的 Ghostty 终端，`keepAlive`；关闭视图不终止 PTY。
- **浏览器预览**：复用现有预览能力，注册为 `preview` 视图。
- **项目文件编辑**：Markdown 与代码；保存走版本校验；外部变更冲突提示；显示正在写该文件的 Bot 或 Worker（单写者呈现，不伪造 OS 锁）。
- **专注模式**（可选）：单个资源全屏，加底部轻量 Composer，作为临时层进入与退出。

## 范围外

- PR、Issue、Workflow、设备的次级视图（`F1h`）；多 Bot 共编受管资源与写租约接管（backlog §4）；无项目个人文档（后置，需后端资源合同）。
- 旧 `DiffPanel`、`FilePreviewPanel` 外壳、`RightPanelTabs`、`rightPanelStore`、`ThreadTerminalDrawer`、`BranchToolbar`、`GitActionsControl` 默认外壳，登记到 `F1i`。

## 写入范围

`apps/web/src/exodus/{files,git,environment,editing}/`（视图层；内核已由 `F0R` 迁入）、`space/` 资源区页签宿主（与 `F0R` 外壳交接后由本卡独占），以及注册表登记（单写者）。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 1 | `F1g1` | AGY2 Hydrogen | 资源区页签宿主、`files/` 视图 | 页签宿主与文件树、预览；无项目时零编程页签 |
| Wave 2（并行） | `F1g2` | AGY2 Hydrogen | `git/` 视图 | Diff 与 Git 工作台 |
| Wave 2（并行） | `F1g3` | AGY1 Hydrogen | `environment/` 视图 | 终端与浏览器预览视图化 |
| Wave 2（并行） | `F1g4` | Sol | `editing/` | 项目文件编辑、冲突提示、写者在场 |
| Wave 3（可选） | `F1g5` | AGY1 Hydrogen | 专注模式临时层 | 专注模式 |

## 关键事实与落点

- 现状（`R5`）：`DiffPanel.tsx`（78 KB）、`FilePreviewPanel.tsx`（80 KB，188–1233 为预览器，1233–2112 为工作区路径与外部编辑器）、`PullRequestCodeTab.tsx`、`ThreadTerminalDrawer.tsx`（76 KB）、`GitActionsControl.tsx`（85 KB）、`BranchToolbar*.tsx`；右栏 PR、Issue、终端目前同步加载。
- 版式参考（`R6`）：Open Vetta 的连接式页签、窄态 360px、宽态阅读 ≥520–560px、Git 三段与提交框置顶。它采用 Apache-2.0 许可，借鉴模式不复制代码；提交图泳道参数源自 Zed（GPL），只借参数。
- `@pierre/diffs` 已是现有依赖；专用依赖可以只属于本能力域，不外溢到全局。

## 验收

- 无项目会话不出现任何编程页签与分支信息；切进项目后才出现。
- 打开、关闭、拉宽资源都不改变 Composer 的目标与工作目录；关闭终端视图后 PTY 仍在，重新打开时恢复。
- 编辑冲突与写者在场如实显示；未暂存时的提交流程按单一判定执行。
- 分层快门禁，加画廊五态与浏览器测试（隔离状态的临时仓库）。

## 完成记录

（待填写）

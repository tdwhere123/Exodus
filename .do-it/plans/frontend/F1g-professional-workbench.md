# F1g — 专业工作台：凹弧连接右栏、文件、Diff、Git、终端、预览与项目文件编辑

| 状态 | 依赖      | 实现                                                               | 评审                             |
| ---- | --------- | ------------------------------------------------------------------ | -------------------------------- |
| done | F0R3、F1c | Sol（编辑冲突与写者在场）+ AGY2/1 Hydrogen xhigh（工作台视图组装） | `Neon high`（宽窄屏看图 + 语义） |

**规范**：[product](../../specs/product.md) D25、D26、D30、D33；[rich-content §5](../../specs/rich-content.md#5-文件与产物引用)；[space-architecture §4–§6](../../ui-ux/space-architecture.md)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已全部确认含议题-be-结论)；[DESIGN.md §4](../../ui-ux/DESIGN.md)。

## 目标

- 右栏连接式页签宿主统一承载文件树与预览、Diff、Git 工作台（含主工作区/独立副本切换）、终端、浏览器预览、项目文件编辑，以及按需打开的工作/动态视图；
- 所有编程视图只在项目作用域出现，无项目会话零编程界面；
- 拉宽阅读文件/Diff/提交图至窗宽 `50–55%`（≥`520px`）时**硬保底对话区 ≥`420px`**，深度阅读用「专注模式」全屏临时层；
- 打开或阅读资源永不改变任何交互目标或工作目录；编辑遇活跃写者默认柔和只读提示（可一键解锁强编），保存遇外部修改冲突提供三选一。

## 范围内

- **右栏凹弧连接页签宿主接线**（直接复用 `F0R3c2` 落盘的 `space/connected-panel/` + `ui/navigation/` 三层页签系统）：
  - L1 凹弧连接页签（横向滚动渐隐、`⌄` 溢出、`+` 视图池、按类型分组如「文件 · N」内嵌 L3 `TabStrip`、中键关闭与液体吸附拖拽）；
  - 接入 `ViewManifest.widthHint` 自动拉宽/收窄（窄态列表约 `360px`，阅读型视图自动拉宽至窗宽 `50–55%` 且硬保底对话区 ≥`420px`，关闭最后一个阅读型页签退回 `360px`，关空自动折叠；窄视口转底部 Sheet）；`identityKey` 保证同一资源不重复打开。
- **文件**（`domains/files/`）：项目文件树与预览（代码、Markdown 预览/源码切换、PDF、Office、图片），复用 `F0R2` 拆洗的预览积木；源文件变化、缺失或撤权显失效。
- **Cursor 极简 Diff 与 Open Vetta 模式 Git 工作台接线**（直接复用 `F0R3` 落盘的 `domains/git/{diff-surface,changes,graph,commit-detail,workbench}/`，接入真实 Git/Diff 投影与命令）：
  - **三处共用 `DiffSurface`**（回合/工作区 Diff、`Git Changes` 右栏、`Git Graph` Commit 详情）：彻底去除 T3 蓝红大点与臃肿 `ChangedFilesCard`，纯 `--ex-diff-*` 柔底 + 2px 侧边色条 + 28px 极简文件头（含统一 **`带入当前对话`** 轻动作，遵循 D30 只写草稿不自动发）+ `rail / headers / none` 导航，默认合并视图，分栏/换行收进文件头 `…` 菜单；
  - **Open Vetta 模式 Git 工作台 &「工作副本」选择器**（只借模式不抄源码，仅在项目仓库出现）：顶栏提供可切换的**工作副本选择器**（**`主工作区 · <branch>`** 与 **`独立副本 · Worker: <任务> · <branch>`**，底层 `Git worktree` 路径仅在详情/tooltip 注明）+ L2 分段 `更改 N | 图谱` + 刷新；选中独立副本时顶部展示来源 Worker 徽标与 `查看来源 Worker` / `合并回主工作区` / `清理副本` 轻操作条；
    - **`更改` 视图**：CSS 容器查询宽度门控（`≥560px` 左栏分支条/自动增高提交框/冲突·已暂存·未暂存三段列表 + 右栏单文件 `DiffSurface`，`<560px` 单栏点击自动拉宽或下钻）；主按钮按单一纯函数在「提交 / 暂存全部并提交」间切换，「修订提交」收进主按钮下拉；支持拉取/推送/同步；空态显示未推送与近 5 条提交；
    - **`图谱` 视图**：`≥460px` 主从双栏（左栏 `本地 | 远程` + `全部分支 ∨` + Zed 泳道复用 `computeCommitLanes` 逐行切片虚拟化提交图与分支胶囊；右栏可关闭 `CommitDetailPane`：上半完整提交详情、**`带入当前对话`** 与 `…` 操作，下半文件树/平铺切换 + 单文件 `DiffSurface`；`<460px` 点击下钻）。
- **终端与浏览器预览**（`domains/environment/`）：复用 `F0R2` 抽出的 Ghostty 终端（`keepAlive`，关视图不停 PTY）与现有预览能力注册为 `preview` 视图。
- **项目文件编辑与单写者呈现**（复用 `F0R3e` 落盘的 `domains/files/writer-status/FileWriterBanner.tsx` + `domains/editing/`，议题 D 定稿）：
  - 仅限项目内 Markdown 与代码；保存走版本校验；
  - 当 Bot 或 Worker 正在写当前文件时，顶栏显柔和提示条（`[身份] 正在写入此文件 · [停止执行]`）并**默认切只读态**（不伪造 OS 锁，提供「仍要编辑」一键解锁），L3 文件页签同步显示 12px 写者头像角标；
  - 保存检测到磁盘版本变化时，弹出轻量三选一冲突条：**对比 Diff / 重新加载最新 / 覆盖保存**。
- **专注模式**（可选）：单资源全屏 + 底部极简 Composer，作为临时层进出。

## 范围外

- PR、Issue、Workflow、设备次级视图（`F1h`）；多 Bot 共编与写租约接管（backlog §4）；无项目个人文档（后置）。
- 旧 `DiffPanel`、`ChangedFilesCard`、`lib/diffRendering.ts` 旧 T3 主题 CSS、`FilePreviewPanel` 外壳、`RightPanelTabs`、`rightPanelStore`、`ThreadTerminalDrawer`、`BranchToolbar`、`GitActionsControl` 默认外壳登记到 `F1i` 删除清单。

## 写入范围

`apps/web/src/domains/{files,git,environment,editing}/`（视图层接线）、`space/` 右栏连接式页签宿主与注册表登记（单写者）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围                             | 内容与自绿检查                                                                    |
| -------------- | ------ | ----------------------- | ---------------------------------------- | --------------------------------------------------------------------------------- |
| Wave 1         | `F1g1` | AGY2/1 Hydrogen `xhigh` | 右栏连接式页签宿主接线、`domains/files/` | 复用 `F0R3c2` 三层页签/`+` 视图池/`widthHint` 自动拉宽、文件树与预览              |
| Wave 2（并行） | `F1g2` | AGY2/1 Hydrogen `xhigh` | `domains/git/` 投影与命令接线            | 复用 `F0R3c3` Cursor `DiffSurface` 与 Open Vetta 模式 `Changes \| Graph` 真实接线 |
| Wave 2（并行） | `F1g3` | AGY2/1 Hydrogen `xhigh` | `domains/environment/` 视图              | 终端（关视图不停 PTY）与浏览器预览视图化                                          |
| Wave 2（并行） | `F1g4` | Sol `high`              | `domains/editing/`                       | 项目文件编辑、活跃写者只读提示条与一键解锁、保存三选一冲突条                      |
| Wave 3（可选） | `F1g5` | AGY2/1 Hydrogen `xhigh` | 专注模式临时层                           | 全屏资源 + 极简 Composer 临时层                                                   |

## 关键事实与落点

- `@pierre/diffs` 已为现有依赖；工作台专用依赖限本能力域不外溢全局。
- 右栏连接式页签、左上描边框与 Git 版式借鉴 Open Vetta（Apache-2.0），只借模式不抄源码；提交图泳道参数参考 Zed（GPL），不抄源码。

## 验收

- 无项目会话零编程页签与分支信息；切入项目后出现；打开/拉宽/关闭资源均不改变 Composer 目标与工作目录，对话区保底 ≥`420px`。
- 关闭终端视图后 PTY 仍在、重开恢复；活跃写者只读提示与三选一冲突条如实工作；未暂存时提交按钮按单一判定切换。
- **看图审美验收**：`Neon high` 审阅凹弧连接页签、窄/宽屏 Git & Diff、冲突条在浅色（`Ember` 默认 / `Grove` / `Ocean`）与纯黑松绿下的真实截图。
- 分层快门禁 + 画廊五态 + 隔离浏览器测试（临时隔离仓库）。

## 完成记录

- 2026-11-30：完成 `F1g1`（`FilesResourceView` 项目文件树/预览/失效提示）、`F1g2`（`GitWorkbenchView` + `DiffResourceView` + 工作副本选择器 + 仅写草稿「带入对话」）、`F1g3`（保活 PTY `TerminalResourceView` + `PreviewResourceView`）、`F1g4`（`ProjectFileEditor` 活跃写者柔和只读门控、一键解锁与版本校验三选一冲突条），全部带 `widthHint` / `keepAlive` 注册至 `exodusViewManifests.ts`。
- 验证：`check-repository-structure`、`typecheck`、`knip`、全部单元与 Chromium 浏览器测试及 `pnpm --filter @exodus/web build` 全绿。
- `NOT_VERIFIED`：真实仓库/PTY 实时联调与宽窄屏看图打磨归 `F2`。

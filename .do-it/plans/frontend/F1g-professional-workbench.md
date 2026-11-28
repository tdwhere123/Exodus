# F1g — 专业工作台：凹弧连接右栏、文件、Diff、Git、终端、预览与项目文件编辑

| 状态    | 依赖      | 实现                                                               | 评审                             |
| ------- | --------- | ------------------------------------------------------------------ | -------------------------------- |
| planned | F0R3、F1c | Sol（编辑冲突与写者在场）+ AGY2/1 Hydrogen xhigh（工作台视图组装） | `Neon high`（宽窄屏看图 + 语义） |

**规范**：[product](../../specs/product.md) D25、D26、D30、D33；[rich-content §5](../../specs/rich-content.md#5-文件与产物引用)；[space-architecture §4–§6](../../ui-ux/space-architecture.md)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已全部确认含议题-be-结论)；[DESIGN.md §4](../../ui-ux/DESIGN.md)。

## 目标

- 右栏连接式页签宿主统一承载文件树与预览、Diff、Git 工作台、终端、浏览器预览、项目文件编辑，以及从底角按需打开的工作/动态视图；
- 所有编程视图只在项目作用域出现，无项目会话零编程界面；
- 拉宽阅读文件/Diff/提交图至窗宽 `50–55%`（≥`520px`）时**硬保底对话区 ≥`380–420px`**，深度阅读用「专注模式」全屏临时层；
- 打开或阅读资源永不改变任何交互目标或工作目录；编辑遇活跃写者默认柔和只读提示（可一键解锁强编），保存遇外部修改冲突提供三选一。

## 范围内

- **右栏凹弧连接页签宿主接线**（直接复用 `F0R3` 落盘的 `exodus/space/connected-panel/`，SVG 外展凹弧连接页签 + `motion/react` `layoutId` 滑块 + 仅左/上 `1px` 描边 `rounded-tl-xl` 卡片框 + 窄屏底部 Sheet）：窄态列表约 `360px`，宽态阅读 ≥`520px` 且保底对话 ≥`380–420px`；可折叠；`identityKey` 保证同一资源不重复打开。
- **文件**（`exodus/files/`）：项目文件树与预览（代码、PDF、Office、图片），复用 `F0R2` 拆洗的预览积木；源文件变化、缺失或撤权显失效。
- **Diff 与 Git 工作台**（`exodus/git/`）：
  - 工作区与回合范围 Diff，复用 `F0R2` 拆洗的 Diff 全套积木（`@pierre/diffs` + `DiffWorkerPool` + `ChangedFilesTree`），默认合并视图，分栏视图记住选择，虚拟化；
  - Git 仅在项目作用域且目录为仓库时出现；分冲突、已暂存、未暂存三段（未跟踪并入未暂存），提交框置顶，无暂存时主按钮变为「暂存全部并提交」，支持拉取/推送/同步；
  - 空状态提示未推送提交并列出近 5 条提交；提交图仅宽态显示（Zed 泳道布局参数，不复制源码）。
- **终端与浏览器预览**（`exodus/environment/`）：复用 `F0R2` 抽出的 Ghostty 终端（`keepAlive`，关视图不停 PTY）与现有预览能力注册为 `preview` 视图。
- **项目文件编辑与单写者呈现**（`exodus/editing/`，议题 D 定稿）：
  - 仅限项目内 Markdown 与代码；保存走版本校验；
  - 当 Bot 或 Worker 正在写当前文件时，顶栏显柔和提示条（`[身份] 正在写入此文件 · [停止执行]`）并**默认切只读态**（不伪造 OS 锁，提供「仍要编辑」一键解锁）；
  - 保存检测到磁盘版本变化时，弹出轻量三选一冲突条：**对比 Diff / 重新加载最新 / 覆盖保存**。
- **专注模式**（可选）：单资源全屏 + 底部极简 Composer，作为临时层进出。

## 范围外

- PR、Issue、Workflow、设备次级视图（`F1h`）；多 Bot 共编与写租约接管（backlog §4）；无项目个人文档（后置）。
- 旧 `DiffPanel`、`FilePreviewPanel` 外壳、`RightPanelTabs`、`rightPanelStore`、`ThreadTerminalDrawer`、`BranchToolbar`、`GitActionsControl` 默认外壳登记到 `F1i`。

## 写入范围

`apps/web/src/exodus/{files,git,environment,editing}/`（视图层）、`exodus/space/` 右栏连接式页签宿主与注册表登记（单写者）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围                             | 内容与自绿检查                                               |
| -------------- | ------ | ----------------------- | ---------------------------------------- | ------------------------------------------------------------ |
| Wave 1         | `F1g1` | AGY2/1 Hydrogen `xhigh` | 右栏连接式页签宿主、`exodus/files/` 视图 | 连接页签、宽窄态保底对话宽度、文件树与预览；无项目零编程页签 |
| Wave 2（并行） | `F1g2` | AGY2/1 Hydrogen `xhigh` | `exodus/git/` 视图                       | Diff 与 Git 三段式工作台、提交框、宽态提交图                 |
| Wave 2（并行） | `F1g3` | AGY2/1 Hydrogen `xhigh` | `exodus/environment/` 视图               | 终端（关视图不停 PTY）与浏览器预览视图化                     |
| Wave 2（并行） | `F1g4` | Sol `high`              | `exodus/editing/`                        | 项目文件编辑、活跃写者只读提示条与一键解锁、保存三选一冲突条 |
| Wave 3（可选） | `F1g5` | AGY2/1 Hydrogen `xhigh` | 专注模式临时层                           | 全屏资源 + 极简 Composer 临时层                              |

## 关键事实与落点

- `@pierre/diffs` 已为现有依赖；工作台专用依赖限本能力域不外溢全局。
- 右栏连接式页签、左上描边框与 Git 版式借鉴 Open Vetta（Apache-2.0），只借模式不抄源码；提交图泳道参数参考 Zed（GPL），不抄源码。

## 验收

- 无项目会话零编程页签与分支信息；切入项目后出现；打开/拉宽/关闭资源均不改变 Composer 目标与工作目录，对话区保底 ≥`380–420px`。
- 关闭终端视图后 PTY 仍在、重开恢复；活跃写者只读提示与三选一冲突条如实工作；未暂存时提交按钮按单一判定切换。
- **看图审美验收**：`Neon high` 审阅凹弧连接页签、窄/宽屏 Git & Diff、冲突条在浅色（`Ember` 默认 / `Grove` / `Ocean`）与纯黑松绿下的真实截图。
- 分层快门禁 + 画廊五态 + 隔离浏览器测试（临时隔离仓库）。

## 完成记录

（待填写）

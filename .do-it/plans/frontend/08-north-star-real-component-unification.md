# FE-08 — 北极星样板「真组件同源化」重构与视觉定标收口

| 阶段                               | 依赖                      | 单写者共享文件 |
| ---------------------------------- | ------------------------- | -------------- |
| Stage 2 · 北极星与设计底座重塑收口 | `FE-04`、`FE-06`、`FE-07` | —              |

**规范与依据**：[DESIGN.md](../../ui-ux/DESIGN.md)、[前端准则 §§2.1、2.5、2.9](../../ui-ux/README.md)、[space-architecture §§1–3](../../ui-ux/space-architecture.md)、`frontend-design` + `frontend-engineering` skill。

## 目标

将 `/_gallery` 北极星样板全面升级到 `FE-06` / `FE-07` 确认的高标准视觉与交互水平（含全新设计的模型提供商登录/API Key/自定义端点配置体验），**同时彻底根除 `gallery/specimen/*` 手写平行假组件与假样式表导致的“样板好看但生产脱节 / 改样板不生效于真页面”顽疾**——用真实的 `ui/` + `shell/` + `space/` + `domains/` 纯展示组件配合高保真数据夹具直接驱动北极星样板，并经用户全屏定标验收后锁死为 Stage 3–4 的 1:1 实施标尺。

## 范围内

- **清除平行假组件与私造样式，实现真组件同源挂载**：
  - 替换并清理 `apps/web/src/gallery/specimen/` 中绕开生产组件私自手写的平行实现与重复 CSS（如 `SpecimenComposer.tsx` / `SpecimenModelPicker.tsx` / `specimen/composer/{composer,modelPicker}.css` 改由真实 `ExodusComposerView` + `ProviderModelPicker` 纯展示契约承载；`SpecimenFilesExplorer.tsx` 内置正则着色 `CODE_TOKEN_RE` / `specimen/workbench/workbench.css` 改由真实 `domains/files` + `domains/git` 展示组件承载；`RoomConversation.tsx` / `WorkerDetail.tsx` / `HistoryDetails.tsx` 改由真实 `domains/conversation` + `domains/work` 展示组件承载）；
  - 清理 `FE-06` 探索期淘汰的候选代码，仅保留一套唯一权威的升级版北极星场景，使 `gallery/specimen/` 只负责提供高保真业务夹具（fixtures）、场景编排与状态切换控件。
- **全场景新北极星高标准精雕与压力态覆盖**：
  - 在真组件基础上将主书房会话（含空态方案 C、工具轨迹、分支轨道、暂停队列条）、分组通讯录与顶栏、伴侣小卡 ↔ 收件匣互斥浮卡、Room/Fork/Worker 视图、精密工作台（三层凹弧页签、Git 工作副本、`DiffSurface`、文件与写作帷幕）以及设置覆盖层/`BotConfigModal` 全部打磨至 `FE-06` 拍板水准；
  - 每个北极星场景支持正常态、加载态、空态、错误/部分失败态、超长中英文/长路径压力态、四主题及宽窄断点切换。

## 范围外

- 在 `gallery/` 中接入真实 WebSocket / RPC 连接（`gallery/` 严格保持纯内存夹具驱动、离线瞬开、零后端依赖）。
- 尚未开发的模型登录/请求/PR 生产运行时接线（归 Stage 3 `FE-09`–`FE-12`）。

## 写入范围

`apps/web/src/gallery/**`、以及为对齐新北极星而同步精修的 `apps/web/src/{shell,space,domains}/` 纯展示组件（不含 `Connected*` 运行时命令逻辑）。

## 关键源码事实

- 由于展示组件与生产共享同一套源码，本卡对纯展示组件的精雕将直接同步提升生产界面质感，后续 Stage 4 各卡只需专注验证真实数据流接线、边缘状态与端到端交互细节。

## 验收门禁

- `apps/web/src/gallery/specimen/` 零平行私造业务控件与重复组件 CSS，100% 复用 `ui/` 与各能力域公开纯展示组件。
- 在隔离浏览器下全屏渲染全部北极星场景（四主题 + 中英双语 + 压力态 + `reducedMotion`），经用户最终看图/交互确认达到理想北极星水准。
- 通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`knip`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡（北极星代码永久保留在 `apps/web/src/gallery/` 作为活标尺）。

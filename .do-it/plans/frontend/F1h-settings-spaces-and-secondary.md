# F1h — 设置覆盖层、空间与组件管理、命令面板与 D24 次级入口

| 状态 | 依赖      | 实现                                                                                        | 评审                           |
| ---- | --------- | ------------------------------------------------------------------------------------------- | ------------------------------ |
| done | F0R3、F1a | AGY2/1 Hydrogen xhigh（核心设置/命令面板/D24 视图化）+ AGY2/1 Hydrogen high（常规设置迁移） | `Neon high`（语义 + 看图审美） |

**规范**：[product](../../specs/product.md) D07、D24、D29、D33；[space-architecture §4、§7](../../ui-ux/space-architecture.md)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已全部确认含议题-be-结论)；[DESIGN.md §1–§4](../../ui-ux/DESIGN.md)。

## 目标

- **设置覆盖层**：由导航槽底角唯一设置入口打开，盖住活动区与资源区，导航槽保持可见；通用外观仅提供浅色 **`Ember`（暖纸默认）/ `Grove`（林间）/ `Ocean`（海雾）** + 唯一**纯黑暗黑（松绿强调）**与中/英切换，不保留 OpenVSX 主题导入入口；
- **空间与组件管理**：全局启停组件（明示不影响 Bot 权限）、配置空间视图组合；
- **命令面板**：全局快捷键呼出的搜索与操作入口，不改变任何交互目标；
- **D24 次级视图注册**：PR、Issue、Workflow、设备、用量作为可选注册视图接入，可通过设置与 `⌘K` 命令面板在右栏或临时层打开，禁用即零加载零订阅。

## 范围内

- **≥T3 Code 基准精炼的设置覆盖层 & 类 ChatGPT 个人中心接线**（直接复用 `F0R3g` 升级后的 `domains/settings/` 与 `ui/form/`，默认自动保存 + 轻闪「已保存」）：
  - 通用与外观：语言中文 / 英文，主题（4 套精选线框预览卡 `Ember` 默认 / `Grove` / `Ocean` + 纯黑暗黑松绿 + **改造复用自 T3 Code 的实时主题编辑器** `ThemeEditorDrawer`，整窗实时推导 `--ex-*` 生效），全量 6 档字号缩放，推理强度展示样式（英文标签 / 自适应圆点）；
  - **个人中心（关于我，`Persona` 命名空间，D07）**：类 ChatGPT 个人档案美学——顶部极简编辑与 Google 登录状态、居中圆形大头像（支持 Google 账号头像同步与自定义上传）+ 称呼 + `@handle`/Google 邮箱、单行轻横向数据条（加入日期/相伴天数/连续天数/协作与累计 Token，未知显 `—` 绝不显 `0`）、居中内联可编辑「关于我」自我介绍与沟通偏好（自动保存）、底部主题色圆点活动热力图（每天/每周切换）；
  - **模型与 Pi 运行时**（Pi 为唯一运行时，动态拉取各 Provider 模型列表）：按 Provider 折叠展开模型明细，支持逐模型切换可见性、星标收藏、设默认模型、推理强度与自定义模型 slug；项目与准入；
  - **自动化与订阅**（挂载 `F1f4` 全局视图，承接跨 Bot 汇总与无负责 Bot 订阅/确定性 Automation）；
  - **空间与视图（应用商店式目录）**（接入 `F0R3c2` 单默认空间起点、自由拖拽液体吸附布局持久化、新建/重命名/复制/删除/默认恢复；视图能力以“已启用 / 浏览视图”商店卡片网格呈现图标、分类、简介与启停开关，严格保证禁用即零代码分片与零订阅，且不影响 Bot 执行权限）；
  - 用量（四维归因，`UsageCompleteness` 区分未知绝不显 0）；
  - 设备与连接（配对/Relay/SSH/Tailscale）、语音、浏览器、快捷键、诊断与维护（含宿主机物理资源压力状态 `HostResources` 与有界操作流观测）、开源许可。
- **命令面板**（`shell/command-palette/`）：搜索 Bot、Room、空间、已打开资源、自动化与订阅、设置项与命令；切换空间与交流对象；呼出/关闭不改交互目标。
- **D24 次级视图接入与原语迁移**：将 PR、Issue、Workflow、设备、用量页面改为注册视图，去线程路由与旧外壳耦合，可在右栏或临时层承载；同步将其内部对 `~/components/ui/*` 的导入迁移至 `ui/*`（不重绘内部交互流程，只换原语导入为 `F1i` 删旧 `components/ui/` 扫清障碍）。

## 范围外

- 不重绘 PR/Issue/Workflow 页面内部交互（视觉统一精修归 `F2`）；保留路由（`pair`/`connect`/`connect-agent`/`approve-agent`）与 `__root.tsx` 宿主协调器（`auth/`、`clerk/`、`cloud/`、`desktop/`）的 `ui/` 迁移归 `F1i1` 切流前完成。
- 旧 `SettingsPanels`、`CommandPalette`、`_chat.settings.*` 路由与 `vscodeThemeImport` 登记到 `F1i` 删除。

## 写入范围

`apps/web/src/domains/settings/`、`shell/command-palette/`、D24 各域视图接入与原语迁移（`components/{pullRequest,issue,workflows,device,usage}/`）、`space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围                                                                        | 内容与自绿检查                                                                         |
| -------------- | ------ | ----------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Wave 1         | `F1h1` | AGY2/1 Hydrogen `xhigh` | `domains/settings/`（接线 `F0R3c5` 覆盖层、通用、个人中心、模型、项目、自动化入口） | 复用 `ui/form/` 精炼设置 + ChatGPT 风格个人中心接线；自动保存、4 双色片主题与中/英切换 |
| Wave 2（并行） | `F1h2` | AGY2/1 Hydrogen `xhigh` | `domains/settings/spaces-components/`                                               | 接入 `F0R3c2` 真实空间持久化/液体吸附与组件启停；禁用组件零代码分片、零订阅测试        |
| Wave 2（并行） | `F1h3` | AGY2/1 Hydrogen `xhigh` | `shell/command-palette/`                                                            | 新命令面板（复用 `ui/` Command 原语，去除 ADE 动作）                                   |
| Wave 2（并行） | `F1h4` | AGY2/1 Hydrogen `xhigh` | D24 各域视图接入层与 `components/ui/*` → `ui/*` 导入迁移                            | PR、Issue、Workflow、设备、用量注册为可选视图且脱离旧 `components/ui/`                 |
| Wave 2（并行） | `F1h5` | AGY2/1 Hydrogen `high`  | `domains/settings/` 其余分组                                                        | 用量、设备与连接、语音、浏览器、快捷键、诊断维护、开源许可迁移                         |

## 关键事实与落点

- 按 `B13R2` 从 `@exodus/client-runtime/{bot,execution,host,access,workspace}` 消费 `Persona`、`aggregateAttributedUsage`、`selectBotUsageSummary`、`UsageCompleteness` 等。
- `AboutSettingsPanel` 仅含版本与 T3 法律信息，绝不混同于「关于我」。

## 验收

- 全局仅导航槽底角一个设置入口，顶栏无设置图标；设置覆盖层打开时导航槽可见，关闭复原布局。
- 禁用 Git 组件后代码分片不加载、无订阅，Bot 仍可执行 Git 操作并以通用资源卡呈现结果；用量未知不显 0；主题与中/英切换即时生效。
- **看图审美验收**：`Neon high` 审阅设置覆盖层、命令面板与空间/组件管理在浅色（`Ember` 默认 / `Grove` / `Ocean`）与纯黑松绿下的截图。
- 分层快门禁 + 画廊五态 + 隔离浏览器测试。

## 完成记录

- 2026-11-30：完成 `F1h1+2+5`（`ConnectedSettingsOverlay`、个人中心 `Persona` 与未知显 `—` 的 `UsageCompleteness`、Pi 模型、`SpacesController` 禁用即零加载零订阅且不改 Bot 权限、`HostResources` 诊断与 `ThemeEditorDrawer` 持久化）、`F1h3`（基于 `~/ui/overlays/command` 的零 ADE 新 `ExodusCommandPalette`）、`F1h4`（92 个 D24 次级文件全部从 `~/components/ui/*` 迁移至 `~/ui/*` 并新增零旧耦合可选视图 `pr`/`issue`/`workflow`/`device` 注册至 `exodusViewManifests.ts`）。
- 验证：`check-repository-structure`、`typecheck`、`knip`、单元测试与 `pnpm --filter @exodus/web build` 全绿（`useDeviceControls.browser.test.tsx` 存在基线既有 mock 路径不匹配问题，未受本卡改动影响）。
- `NOT_VERIFIED`：真实服务端 Persona/用量联调与全主题看图打磨归 `F2`。

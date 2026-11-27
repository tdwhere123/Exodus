# F1h — 设置覆盖层、空间与组件管理、命令面板与 D24 次级入口

| 状态    | 依赖            | 实现                                                                                        | 评审                           |
| ------- | --------------- | ------------------------------------------------------------------------------------------- | ------------------------------ |
| planned | F0R1、F0R2、F1a | AGY2/1 Hydrogen xhigh（核心设置/命令面板/D24 视图化）+ AGY2/1 Hydrogen high（常规设置迁移） | `Neon high`（语义 + 看图审美） |

**规范**：[product](../../specs/product.md) D07、D24、D29、D33；[space-architecture §4、§7](../../ui-ux/space-architecture.md)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已全部确认含议题-be-结论)；[DESIGN.md §1–§4](../../ui-ux/DESIGN.md)。

## 目标

- **设置覆盖层**：由导航槽底角唯一设置齿轮打开，盖住活动区与资源区，导航槽保持可见；通用外观仅提供浅色 **`Grove`（默认）/ `Ember`（暖纸）/ `Ocean`（清蓝）** + 唯一**纯黑暗黑模式**与中/英切换，不保留 OpenVSX 主题导入入口；
- **空间与组件管理**：全局启停组件（明示不影响 Bot 权限）、配置空间视图组合；
- **命令面板**：全局快捷键呼出的搜索与操作入口，不改变任何交互目标；
- **D24 次级视图注册**：PR、Issue、Workflow、设备、用量作为可选注册视图接入，可通过底角入口/命令面板在右栏或临时层打开，禁用即零加载零订阅。

## 范围内

- **设置覆盖层与分组**（`exodus/settings/`）：
  - 通用：语言中文 / 英文，主题：浅色 **`Grove / Ember / Ocean`** + 唯一**纯黑暗黑**（无有色深色变体、无第三方主题导入入口）；
  - 关于我（`Persona` 命名空间，D07；默认类 Google 账号的姓名首字圆形字标头像，支持上传自定义头像，并预留外部账号头像同步能力）；模型与连接（Pi provider）；项目与准入；
  - 空间与组件（空间新建/重命名/复制/删除/默认恢复；组件全局启停并明示「关闭界面组件不影响 Bot 执行权限」；空间挂载视图配置）；
  - 用量（四维归因，`UsageCompleteness` 区分未知绝不显 0）；
  - 设备与连接（配对/Relay/SSH/Tailscale）、语音、浏览器、快捷键、诊断与维护、开源许可。
- **命令面板**（`exodus/shell/command-palette/`）：搜索 Bot、Room、空间、已打开资源、设置项与命令；切换空间与交流对象；呼出/关闭不改交互目标。
- **D24 次级视图接入**：将 PR、Issue、Workflow、设备、用量页面改为注册视图，去线程路由与旧外壳耦合，可在右栏或临时层承载。

## 范围外

- 不重绘 PR/Issue/Workflow 页面内部交互（视觉统一精修归 `F2`）。
- 旧 `SettingsPanels`、`CommandPalette`、`_chat.settings.*` 路由与 `vscodeThemeImport` 登记到 `F1i` 删除。

## 写入范围

`apps/web/src/exodus/settings/`、`exodus/shell/command-palette/`、D24 各域视图接入层（`components/{pullRequest,issue,workflows,device,usage}/` 中解耦路由与外壳部分）、`exodus/space/` 注册表登记（单写者）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围                                                       | 内容与自绿检查                                                       |
| -------------- | ------ | ----------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Wave 1         | `F1h1` | AGY2/1 Hydrogen `xhigh` | `exodus/settings/`（覆盖层、通用、关于我、模型与连接、项目与准入） | 覆盖层与核心分组；浅色（Grove/Ember/Ocean）+ 纯黑暗黑与中/英即时切换 |
| Wave 2（并行） | `F1h2` | AGY2/1 Hydrogen `xhigh` | `exodus/settings/spaces-components/`                               | 空间与组件管理；禁用组件零代码分片、零订阅测试                       |
| Wave 2（并行） | `F1h3` | AGY2/1 Hydrogen `xhigh` | `exodus/shell/command-palette/`                                    | 新命令面板（`CommandDialog` 可复用，去除 ADE 动作）                  |
| Wave 2（并行） | `F1h4` | AGY2/1 Hydrogen `xhigh` | D24 各域视图接入层                                                 | PR、Issue、Workflow、设备、用量注册为可选视图                        |
| Wave 2（并行） | `F1h5` | AGY2/1 Hydrogen `high`  | `exodus/settings/` 其余分组                                        | 用量、设备与连接、语音、浏览器、快捷键、诊断维护、开源许可迁移       |

## 关键事实与落点

- 按 `B13R2` 从 `@exodus/client-runtime/{bot,execution,host,access,workspace}` 消费 `Persona`、`aggregateAttributedUsage`、`selectBotUsageSummary`、`UsageCompleteness` 等。
- `AboutSettingsPanel` 仅含版本与 T3 法律信息，绝不混同于「关于我」。

## 验收

- 全局仅导航槽底角一个设置入口，顶栏无设置图标；设置覆盖层打开时导航槽可见，关闭复原布局。
- 禁用 Git 组件后代码分片不加载、无订阅，Bot 仍可执行 Git 操作并以通用资源卡呈现结果；用量未知不显 0；主题与中/英切换即时生效。
- **看图审美验收**：`Neon high` 审阅设置覆盖层、命令面板与空间/组件管理在浅色（`Grove / Ember / Ocean`）与纯黑暗黑下的截图。
- 分层快门禁 + 画廊五态 + 隔离浏览器测试。

## 完成记录

（待填写）

# F1h — 设置、空间与组件管理、命令面板与次级入口

| 状态    | 依赖                               | 实现                 | 评审                     |
| ------- | ---------------------------------- | -------------------- | ------------------------ |
| planned | F0R、F1a；设计门 议题 E（设置分组与组件管理） | AGY2/AGY1 Hydrogen + Grok（设置迁移） | Neon 单评审一轮 |

**规范**：[product](../../specs/product.md) D07、D24、D29、D33；[space-architecture §4、§7](../../ui-ux/space-architecture.md)；[ui-ux README §3](../../ui-ux/README.md#3-默认空间与核心交互已确认)。

## 目标

- **设置**：以壳层覆盖层打开，盖住活动区与资源区，导航槽保持可见；全局只有一个设置入口。
- **空间与组件管理**：可以全局启停组件、配置每个空间挂载的视图，并说明临时展开状态的含义。
- **命令面板**：成为全局搜索与操作入口。
- **次级入口**：D24 的继承能力作为可选视图注册，可关闭，关闭后不加载、不订阅。

## 范围内

- **设置覆盖层与分组**：
  - 通用：语言中文 / 英文，主题浅色 / 深色；
  - 关于我；
  - 模型与连接：Pi provider；
  - 项目与准入；
  - 空间与组件；
  - 用量：四维归因，未知不显示为 0；
  - 设备与连接：配对、Relay、SSH、Tailscale；
  - 语音、浏览器、快捷键；
  - 诊断与维护；
  - 开源许可。
- **空间与组件管理**：
  - 空间管理：新建、重命名、复制、删除，默认空间可恢复；
  - 组件全局启停：明示"关闭界面组件不影响 Bot 执行权限"；
  - 每个空间挂载的视图与组织方式。
- **命令面板**：搜索 Bot、Room、空间、已打开资源、设置项与命令；切换空间与交流对象；命令面板本身不改变任何交互目标。
- **次级视图注册**：把现有 PR、Issue、Workflow、设备、用量页面改为注册视图；它们复用现有域代码，去掉对线程路由与旧外壳的依赖。

## 范围外

- 本卡不重新设计 PR、Issue、Workflow 的页面内部，只做外壳接入与解耦；其视觉精修归 `F2`。
- 旧 `SettingsPanels`、`CommandPalette`、`_chat.settings.*` 路由，登记到 `F1i`。

## 写入范围

`apps/web/src/exodus/settings/`、`shell/` 中的命令面板实现、D24 各域的视图接入层（`components/{pullRequest,issue,workflows,device,usage}/` 中与路由、外壳耦合的部分），以及注册表登记（单写者）。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 1 | `F1h1` | AGY2 Hydrogen | `settings/`（覆盖层、通用、关于我、模型与连接、项目与准入） | 覆盖层与核心分组 |
| Wave 2（并行） | `F1h2` | AGY2 Hydrogen | `settings/spaces-components/` | 空间与组件管理；禁用后不加载、不订阅 |
| Wave 2（并行） | `F1h3` | AGY1 Hydrogen | `shell/command-palette/` | 新命令面板 |
| Wave 2（并行） | `F1h4` | AGY1 Hydrogen | D24 各域视图接入层 | PR、Issue、Workflow、设备、用量注册为可选视图 |
| Wave 2（并行） | `F1h5` | Grok | `settings/` 其余分组 | 设备与连接、语音、浏览器、快捷键、诊断维护、许可的迁移 |

## 关键事实与落点

- 现状（`R5`）：
  - 26 个设置子路由；`SettingsPanels.tsx`（101 KB）中 General 与 Chat 两块属于 ADE，Maintenance 可复用；
  - `AboutSettingsPanel` 是应用版本与 T3 法律信息，不是"关于我"。
  - `CommandPalette.tsx`（116 KB）中 325–360 的 `CommandDialog` 可复用，其余是 ADE 动作。
- 用量：`aggregateAttributedUsage`、`selectBotUsageSummary`，`UsageCompleteness` 区分未知；人格与关于我用 `Persona` 命名空间。

## 验收

- 全局只有一个设置入口；设置覆盖层打开时导航槽可见，关闭后布局复原。
- 禁用 Git 组件后，Git 视图代码不加载、无订阅，Bot 仍可执行 Git 操作（结果以通用资源卡呈现）。
- 用量未知时不显示为 0；切换语言即时生效。
- 分层快门禁，加画廊五态与浏览器测试。

## 完成记录

（待填写）

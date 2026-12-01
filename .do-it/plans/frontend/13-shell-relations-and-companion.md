# FE-13 — 壳层顶栏、分组通讯录、伴侣浮卡与首次进入旅程收口

| 阶段                                                          | 依赖                      | 单写者共享文件 |
| ------------------------------------------------------------- | ------------------------- | -------------- |
| Stage 4 · 核心页面与旅程对标收口（可与 `FE-14`–`FE-18` 并行） | `FE-05`、`FE-08`、`FE-09` | —              |

**规范与依据**：[product D06、D27、D29–D32](../../specs/product.md)、[前端准则 §3](../../ui-ux/README.md)、[space-architecture §§1、6–9](../../ui-ux/space-architecture.md)、升级后的 [DESIGN.md](../../ui-ux/DESIGN.md)。

## 目标

以 Stage 2 真组件化的新北极星（`FE-08`）为 1:1 标尺，对真实连接态下的壳层顶栏、分组通讯录、右侧互斥伴侣浮卡、命令面板以及首次进入/空态旅程完成端到端生产收口与真实运行验收。

## 范围内

- **壳层顶栏与命令面板生产收口（`shell/`）**：核验真实窗口拖拽区与 `no-drag` 边界、左栏折叠开关 + 手写字标 + 空间切换下拉、右上 `[收件匣] [伴侣卡] [工作台]` 控制簇与平台窗口控制预留槽、右侧互斥浮卡切换焦点衔接及 `⌘K` 命令面板真实跳转。
- **分组通讯录与三层注意力生产收口（`domains/relations/contacts/`、`shell/ConnectedContactsWorkspace.tsx`）**：验证真实投影驱动下的「邻居 / Bot」与「聊天室 / Room」分组、`54px` 折叠轨、三层注意力双编码（等你处理 > 未读正式消息 > 静默后台微环）与悬停六维 Presence 明细跳转。
- **伴侣浮卡、创建浮窗与首次进入（`domains/relations/{companion,onboarding,avatar}/`）**：验证伴侣小卡中实时模型/上下文微环、活跃 Worker、就地自动化开关、新建 Bot/Room 浮窗，以及首次启动/缺模型未就绪时的空态方案 C 就地恢复引导。

## 范围外

- 会话时间线与 Composer 主体（归 `FE-14`）；`BotConfigModal` 与设置覆盖层内部（归 `FE-18`）。

## 写入范围

`apps/web/src/shell/{ExodusShell,ShellTopBar,ShellBottomCluster,SpaceSwitcher,DesktopWindowControls,ConnectedContactsWorkspace,shell.css,command-palette,workspace/WorkspaceBot*,workspace/WorkspaceCreationDialogs.tsx}`、`apps/web/src/domains/relations/{contacts,companion,onboarding,avatar}/` 及端到端浏览器测试。

## 验收门禁

- 隔离真实运行环境下走通首次进入、缺模型恢复、创建 Bot/Room、空间切换与恢复默认、折叠左栏、六维 Presence 悬停与伴侣卡交互，视觉与新北极星 1:1 对齐，全程零额外模型唤醒（D27、D29）。
- 对照 `FE-05` 确认冷启动与壳层切换零性能退化；通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

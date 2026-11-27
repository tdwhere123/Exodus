# F0R1 — 空间底座、视觉原语翻新、五态画廊与包袱清理

| 状态    | 依赖              | 实现                                                                                                         | 评审                                             |
| ------- | ----------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| planned | F0（定稿）、B13R2 | Sol（布局验证）+ AGY1 Opus 5.5 high（原语与样板，回退 Neon）+ AGY2/1 Hydrogen xhigh/high（骨架、画廊、删旧） | 代码边界 `Astra high` + 交叉看图审美 `Neon high` |

**规范**：[DESIGN.md](../../ui-ux/DESIGN.md)（全文）、[space-architecture.md](../../ui-ux/space-architecture.md)（§1–§7、§10）、[ui-ux README §2–§4](../../ui-ux/README.md)、[product](../../specs/product.md) D29、D33。

## 目标

先立住新外壳的**空间骨架与统一审美底座**：布局引擎完成真 DOM 选型；可创建/切换/恢复默认空间与自定义空间，视图注册表、懒加载与两层临时层布局就位；浅色 `Grove`（默认）/ `Ember`（暖纸）/ `Ocean`（清蓝）+ 纯黑暗黑主题、中文字体本地切片管线与核心 `components/ui/` 原语统一翻新到位；开发期五态画廊可独立验收全站组件并输出视觉样板；删除 T3 纯包袱。旧 ADE 路由在 `F1i` 前保持可用。

## 范围内

1. **布局引擎技术验证（Wave 0 先行，约半天真 DOM）**：在 `.local/` 原型中对比 Dockview 与 `react-resizable-panels`。验证项：
   - 终端与 `@legendapp/list` 长时间线在切页签、跨容器移动、进出临时层时不重挂、滚动位置保留；
   - `DESIGN.md` Token 完全接管引擎样式，无默认主题残留；
   - 导航槽不可被拖走或关闭；切换空间时同一会话实例不重挂；React Compiler 下无误编译。
     结论（选型与 `LayoutEngine` 适配层边界）回填本卡完成记录与 `space-architecture.md` §6；原型不合入。
2. **纯包袱删除（与 Wave 0 并行）**：
   - `GitHubStarPrompt` 与 `canvas-confetti`（含 `useComposerSend` 中的 `recordPromptSent`）；
   - `InstallT3Commands`；
   - `components/mcp/` 的 MCP 应用目录与 `UseInAnotherAppDialog`，及其在 `__root.tsx`、`CommandPalette.tsx`、`AuthorizedClientsSettings.tsx` 中的入口（Pre-flight 核实 `mcpGate` 无其他用途后同删）；
   - T3 Chat 账户页 `T3ChatUserProfilePage`、`useT3ChatLink`（`ClerkUserProfilePage` 仍被 Connect 使用，保留）；
   - `branding.ts` 与 `vite.config.ts` 中的 T3 名称与链接；空的设置别名路由 `beta`、`integrations`、`storage`；
   - 存续模块的 `t3code:` 持久键改为 `exodus:`，零迁移（随 `F1i` 删除的旧 store 不动）。
3. **主题、中文字体管线与核心 `components/ui/` 原语翻新（审美基线）**：
   - **主题**：复用 `packages/shared/src/appearance/themePalettes.ts`——浅色取 `GROVE_THEME.colors`（默认）、`EMBER_THEME.colors`、`OCEAN_THEME.colors`，暗黑模式统一取纯黑中性底座 `T3_CODE_DARK_THEME_COLORS`（不做有色深绿/深棕/深蓝暗底），注入 `DESIGN.md` 扩展语义变量（左缘细轨、静音 Diff、纯黑底微亮头像柔盘、三层动效时长与曲线），删 `index.css` 中 Clerk 层与无用旧样式；**确保移动端 `apps/mobile/scripts/generate-uniwind-themes.mts` 与桌面 Electron 窗口标题栏不回归**。
   - **字体**：`Noto Sans SC` 可变字体 8105 字子集（去拉丁）经 `cn-font-split` 切片本地打包，配 `Inter Variable` + `JetBrains Mono Variable` + 懒加载 `LXGW WenKai Lite`；仅 preload Inter 与中文首片，`font-display: optional`，附 OFL 许可。
   - **`components/ui/` 原语翻新与视觉样板**：梳理 60 个继承文件，将真正的通用原语（Button、Input、Textarea、Dialog、Popover、Tooltip、Menu、Tabs、Badge、Switch、Select、ScrollArea、Skeleton、Empty 等）统一到 `DESIGN.md` 的圆角/1px 描边/无重阴影/焦点环/Lucide `1.6` 描边规范（将旧业务件如 `sidebar.tsx`、`wizard.tsx` 标记归 `F1i` 退役）；在画廊中产出一份覆盖顶部极简壳、窄/宽导航槽、左缘细轨、消息流、伴侣卡、Composer、连接式右栏的**静态视觉样板（Golden Reference）**供用户与后续 `F1` 卡对齐。
4. **壳层、空间骨架与开发期五态画廊**（`apps/web/src/exodus/{shell,space,gallery}/`）：
   - 顶部极致清空壳层（左上字标 + 紧凑空间下拉默认带 Home 标记；右上仅留待处理挂载位，无事隐身；导航槽底角收缩微图标与唯一设置挂载位）；命令面板宿主与设置覆盖层宿主；
   - Space 模型（默认空间创建/恢复、自定义空间增删改复制）、两层布局与临时层栈、本地 `exodus:` 持久化、`LayoutEngine` 适配器、容器宿主、视图注册表与懒加载、组件禁用标志、通用资源卡；
   - **开发期五态画廊路由**（仅 dev/test 挂载）：统一注册各能力域组件的「正常 / 加载 / 空 / 错误 / 交互」五态，内置 **浅色（`Grove / Ember / Ocean`）+ 纯黑暗黑 × 中 / 英 × 宽屏 1440 / 窄屏** 一键切换器，作为 `F1a–F2` 视觉看图评审的标准截屏入口；
   - 新外壳挂载在独立前缀路由树（Pre-flight 确定），不静态导入任何旧 ADE 外壳；旧 ADE 路由在 `F1i` 前保持默认入口。

## 范围外

- `InteractionTarget`/草稿权威、7 大可复用内核抽取与结构守卫（`F0R2`）。
- 业务能力视图（`F1a–F1h`）；旧 ADE 外壳与 OpenVSX 主题导入删除（`F1i`）。
- 自由拖拽、浮动、多窗口；移动端字体与原生布局重塑。

## 写入范围

- 新增：`apps/web/src/exodus/{shell,space,gallery}/`、`apps/web/src/fonts/` 与字体切片构建脚本。
- 修改：`apps/web/src/components/ui/`（核心原语样式与语义变体）、`apps/web/src/routes/`（新外壳与画廊路由）、`apps/web/src/index.css`、`packages/shared/src/appearance/`、包袱文件及其调用点。
- 单写者：`apps/web/package.json`、`pnpm-lock.yaml`、`apps/web/vite.config.ts`。

## 分片与并行计划

| 波次           | 切片    | 模型                                  | 独占写入范围                                                       | 内容与自绿检查                                                                                           |
| -------------- | ------- | ------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Wave 0         | `F0R1a` | Sol `high`                            | `.local/` 原型（不合入）                                           | 布局引擎真 DOM 验证，回填选型与适配器边界                                                                |
| Wave 0（并行） | `F0R1b` | AGY2/1 Hydrogen `high`                | 包袱文件与调用点、`canvas-confetti` 依赖                           | 第 2 项纯删减；旧界面受影响测试通过                                                                      |
| Wave 1         | `F0R1c` | AGY2/1 Hydrogen `xhigh`               | `packages/shared/src/appearance/`、`index.css`、`fonts/`、字体脚本 | 主题扩展变量与中文字体切片；首屏只请求 Inter + 中文首片，移动端主题脚本不破                              |
| Wave 1（并行） | `F0R1d` | AGY2/1 Hydrogen `xhigh`               | `exodus/{shell,space,gallery}/`、新路由树                          | 第 4 项壳层、空间模型、注册表与五态画廊宿主；空间增删改切换、临时层返回、禁用零分片加载测试通过          |
| Wave 2         | `F0R1e` | **AGY1 Opus 5.5 `high`**（回退 Neon） | `components/ui/` 核心原语、`exodus/gallery/specimen/`              | 原语视觉翻新 + 视觉样板页；画廊中验证浅色（Grove/Ember/Ocean）+ 纯黑暗黑 × 宽/窄屏零硬编码颜色与视觉质感 |

## 关键事实与落点

- `THEME_COLOR_ROLES`、`GROVE_THEME` / `EMBER_THEME` / `OCEAN_THEME` 与纯黑 `T3_CODE_DARK_THEME_COLORS` 在 `packages/shared/src/appearance/themePalettes.ts`；移动端经 `apps/mobile/scripts/generate-uniwind-themes.mts` 消费。
- 桌面协议为 `exodus://`，CSP 已含 `font-src 'self' exodus:`；`vite.config.ts` 已开 `autoCodeSplitting`。
- 禁止自动编排 `cursor`；若 `F0R1e` 需极轻局部微调，可在合流前由用户手动复核。

## 验收

- **空间与零唤醒**：默认/自定义空间增删改复制切换与恢复默认可用；刷新恢复保存层；进出临时层布局复原；切换空间本地端点零命令、零模型请求。
- **注册与懒加载**：禁用某视图种类后，浏览器网络面板无对应分片请求、订阅计数为 0；无可用视图显示通用资源卡。
- **视觉与字体（看图评审必过）**：画廊中导出 **浅色（`Grove / Ember / Ocean`）+ 纯黑暗黑 × 1440px / 窄屏** 真实浏览器截图，经 `Neon high` 看图核对：顶部极致清空、无硬编码颜色、对比度达标、首屏仅加载 Inter + 中文首片；Windows Chrome/Electron 13–15px 混排实测记录，未测项标 `NOT_VERIFIED`。
- **跨端与门禁**：移动端主题生成脚本与桌面壳编译无回归；分层快门禁（`typecheck`、`lint`、`check:structure`、`knip:check:{files,exports}`、依赖变动加 `build` + 定向单测 + 隔离状态浏览器测试）。

## 完成记录

（待填写）

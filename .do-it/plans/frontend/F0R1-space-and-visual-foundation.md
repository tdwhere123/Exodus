# F0R1 — 空间骨架、依赖/素材/字体底座、五态画廊与包袱清理

| 状态 | 依赖              | 实现                                                                                          | 评审                                                         |
| ---- | ----------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| done | F0（定稿）、B13R2 | Sol（布局验证）+ AGY2/1 Hydrogen xhigh/high（依赖/字体/WebP、Space 骨架、画廊宿主、删纯包袱） | `Astra high` 单评审一轮（隔离边界、依赖/跨端兼容与旧页保活） |

**规范**：[DESIGN.md](../../ui-ux/DESIGN.md)（§1–§3、§6）、[space-architecture.md](../../ui-ux/space-architecture.md)（§1–§7、§10）、[ui-ux README §2–§4](../../ui-ux/README.md)、[product](../../specs/product.md) D29、D33。

## 目标

先用工程模型（零消耗 Opus 审美额度）搭出**干净、与旧 T3 外壳完全物理隔离的工程舞台**，并确保旧 T3 页面照常拉起不回归：

- 布局引擎完成真 DOM 选型；
- 安装 `motion` 与 `@phosphor-icons/react`，删掉 T3 纯包袱；
- 落盘 12 位暖水粉邻居去边透明 WebP（`< 500 KB`）与离线中文字体切片；
- 建好独立样式作用域 `apps/web/src/ui/tokens.css`（挂载 `[data-exodus-shell]`，不碰旧 90 KB `index.css` 与旧 `components/ui/`）；
- 建立 Space 壳层底座、视图注册表、懒加载、两层临时层布局与开发期五态画廊空舞台路由（`/_gallery`）。

## 范围内

1. **布局引擎技术验证（Wave 0 先行，约半天真 DOM）**：在 `.local/` 原型中对比 Dockview 与 `react-resizable-panels`。验证项：
   - 终端与 `@legendapp/list` 长时间线在切页签、跨容器移动、进出临时层时不重挂、滚动位置保留；
   - `DESIGN.md` Token 完全接管引擎样式，无默认主题残留；
   - 导航槽不可被拖走或关闭；切换空间时同一会话实例不重挂；右栏拉宽严格保底对话区 ≥`380–420px`；React Compiler 下无误编译。
     结论（选型与 `LayoutEngine` 适配层边界）回填本卡完成记录与 `space-architecture.md` §6；原型不合入。
2. **纯包袱删除（与 Wave 0 并行）**：
   - `GitHubStarPrompt` 与 `canvas-confetti`（含 `useComposerSend` 中的 `recordPromptSent`）；
   - `InstallT3Commands`（同步清理 `HostedEmptyState.tsx` 调用点）；
   - `components/mcp/` 的 MCP 应用目录与 `UseInAnotherAppDialog`，及其在 `__root.tsx`、`CommandPalette.tsx`、`AuthorizedClientsSettings.tsx` 中的入口（Pre-flight 核实 `mcpGate` 无其他用途后同删）；
   - T3 Chat 账户页 `T3ChatUserProfilePage`、`useT3ChatLink`（同步清理 `T3ConnectAccountPages.tsx`、`T3ConnectUserProfilePage.tsx` 调用点；`ClerkUserProfilePage` 仍被 Connect 使用，保留）；
   - `branding.ts` 与 `vite.config.ts` 中的 T3 名称与链接；空的设置别名路由 `beta`、`integrations`、`storage`；
   - 存续模块的 `t3code:` 持久键改为 `exodus:`，零迁移（随 `F1i` 删除的旧 store 不动）。
3. **前端依赖、离线字体切片、12 邻居去边 WebP 与独立 `ui/tokens.css` 底座**：
   - **提交到 `package.json` 的运行时/构建依赖**：在 `apps/web/package.json` 接入 `motion`、`@phosphor-icons/react`、Wave 0 选定的布局面板库与 `@fontsource-variable/jetbrains-mono`（若采用 npm 包）；
   - **一次性离线产制资产（直接提交静态产物至仓库，CI `pnpm build` 零 Python/`pyftsubset` 依赖）**：
     - **12 邻居双构图透明 WebP**：用仓库已有的 `sharp` 运行一次性本地生成脚本，从 `.do-it/tmp/asset-inbox/{artworks,avatars}/` 按「原始 384×512 PNG + 同坐标 SVG `silhouette` 轮廓内缩 `~2.4px` 去边遮罩 + 三步物化（`joinChannel → png → trim → resize → webp`）」编译全部 24 张透明 WebP 至 `apps/web/src/assets/avatars/`（总计 `< 500 KB`，纯黑零白边），生成 `avatarCatalog.ts`；
     - **离线中文字体切片**：本机离线用 `pyftsubset` / `cn-font-split`（或已切片本地静态包）将 `Noto Sans SC` 可变字体 8105 字子集（去拉丁）切为 ~70 KB WOFF2 频率片，连同懒加载 `LXGW WenKai Lite` 与 OFL 许可直接提交至 `apps/web/src/fonts/`（仅 preload Inter 与中文首片，`font-display: optional`）；若本机缺少字体切分器，可先提交校验过的离线子集并记录 `NOT_VERIFIED` 环境说明，绝不把 `pyftsubset` 挂进 CI `pnpm build`；
   - **独立样式作用域（含 `:root` 兼容兜底桥）**：创建 `apps/web/src/ui/tokens.css`：在 `[data-exodus-shell]` 下定义 `Ember` 默认 / `Grove` / `Ocean` / `Obsidian + Sage` 四套权威语义 Token、毛玻璃光学类（`ex-surface-glass` / `ex-dropdown-glass` / `ex-scroll-fade`）与三层动效变量，同时在 `:root` 提供映射到现有 T3 CSS 变量的轻量 `--ex-*` 兜底值（保证 `F0R2` 拆出的共享引擎在旧 `_chat*` 路由渲染不缺变量，`F1i` 切流后收口）；同步创建 `ui/icons.tsx`（`IconContext` 封装 `@phosphor-icons/react`）；**严禁修改旧 `index.css` 或旧 `components/ui/`，确保移动端 `apps/mobile/scripts/generate-uniwind-themes.mts` 与桌面 Electron 标题栏无回归**。
4. **壳层、空间骨架与开发期五态画廊宿主**（`apps/web/src/{shell,space,gallery}/`）：
   - 顶部极致清空壳层骨架（左上字标 + 紧凑空间下拉挂载位；右上待处理挂载位，无事隐身；导航槽底角收缩微图标与唯一设置挂载位）；命令面板宿主与设置覆盖层宿主；`<MotionConfig reducedMotion="user">` 根包裹；
   - Space 模型（默认空间创建/恢复、自定义空间增删改复制）、两层布局与临时层栈、本地 `exodus:` 持久化、`LayoutEngine` 适配器、容器宿主、视图注册表与懒加载、组件禁用标志、通用资源卡；
   - **开发期五态画廊路由**（仅 dev/test 挂载，独立前缀 `/_gallery`）：统一注册各能力域积木与视图的「正常 / 加载 / 空 / 错误 / 交互」五态，内置 **`Ember` 默认 / `Grove` / `Ocean` / 纯黑松绿 × 中 / 英 × 宽屏 1440 / 窄屏** 一键切换器；
   - 旧 ADE 路由保持默认入口且完全不受影响。

## 范围外

- 4 组好积木拆洗、交互目标权威与 AST 结构守卫（`F0R2`）。
- `ui/` 最终视觉皮肤精雕、四大招牌件与高保真北极星样板（`F0R3`，由 `Opus 5.5` 在干净积木箱上完成）。
- 业务能力视图（`F1a–F1h`）；旧 ADE 外壳、旧 `components/ui/` 与旧 `index.css` 删除（`F1i`）。

## 写入范围

- 新增：`apps/web/src/{shell,space,gallery}/`、`apps/web/src/ui/{tokens.css,icons.tsx}`、`apps/web/src/assets/avatars/`、`apps/web/src/fonts/` 与素材/字体构建脚本。
- 修改：`apps/web/src/routes/`（仅挂载新外壳与画廊独立前缀路由）、包袱文件及其调用点。
- 单写者：`apps/web/package.json`、`pnpm-lock.yaml`、`apps/web/vite.config.ts`。

## 分片与并行计划

| 波次           | 切片    | 模型                    | 独占写入范围                                                                                 | 内容与自绿检查                                                                                                                       |
| -------------- | ------- | ----------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Wave 0         | `F0R1a` | Sol `high`              | `.local/` 原型（不合入）                                                                     | 布局引擎真 DOM 验证，回填选型与适配器边界                                                                                            |
| Wave 0（并行） | `F0R1b` | AGY2/1 Hydrogen `high`  | 包袱文件与调用点、`canvas-confetti` 依赖                                                     | 第 2 项纯删减；旧界面照常拉起且受影响测试通过                                                                                        |
| Wave 1         | `F0R1c` | AGY2/1 Hydrogen `xhigh` | `ui/{tokens.css,icons.tsx}`、`assets/avatars/`、`fonts/`、构建脚本、`package.json`（单写者） | 依赖接入、12 邻居去边 WebP（`< 500 KB`）、中文字体切片与独立 `ui/tokens.css` 作用域；首屏只请求 Inter + 中文首片，移动端主题脚本不破 |
| Wave 1（并行） | `F0R1d` | AGY2/1 Hydrogen `xhigh` | `{shell,space,gallery}/`、新独立路由树                                                       | 第 4 项壳层、空间模型、注册表与五态画廊宿主；空间增删改切换、临时层返回、禁用零分片加载测试通过                                      |

## 关键事实与落点

- 桌面协议为 `exodus://`，CSP 已含 `font-src 'self' exodus:`；`vite.config.ts` 已开 `autoCodeSplitting`。
- 12 邻居 WebP 编译切勿把 `sharp` 的 `joinChannel` + `trim` + `resize` 串在单条流水线（实测在 `sharp@0.35` 会导致 headshot 缩放异常），必须分步物化 PNG 后再 `trim` 与 `resize`。
- 移动端经 `apps/mobile/scripts/generate-uniwind-themes.mts` 消费 `packages/shared/src/appearance/themePalettes.ts`，本卡不破坏该契约。

## 验收

- **旧页保活（硬条件）**：隔离状态拉起 Vite dev server，**原有 T3 Code 默认路由照常打开与交互、旧受影响单测与浏览器测试全绿**；同时 `/_gallery` 独立路由干净启动、零控制台报错。
- **空间与零唤醒**：默认/自定义空间增删改复制切换与恢复默认可用；刷新恢复保存层；进出临时层布局复原；切换空间本地端点零命令、零模型请求。
- **注册、素材与字体**：禁用某视图种类后无对应分片请求、订阅为 0；24 张透明 WebP 总计 `< 500 KB` 且纯黑底零白边；首屏仅加载 Inter + 中文首片；Windows 字体校准状态如实记录（未测标 `NOT_VERIFIED`）。
- **跨端与门禁**：移动端主题生成脚本与桌面壳编译无回归；分层快门禁（`typecheck`、`lint`、`check:structure`、`knip:check:{files,exports}`、依赖变动加 `build` + 定向单测 + 隔离状态浏览器测试）。

## 完成记录

- **Wave 0 — `F0R1a`（布局引擎真 DOM 验证，Sol `high`，2026-11-28）**：在 `.local/layout-spike`（不合入主树）以 Chromium 156 Playwright（11/11 通过）实测对比 `react-resizable-panels@4.24.3` 与 `dockview-react@8.10.0`。**定案选用 `react-resizable-panels@4.24.3`**（`48.65 kB` min / **`15.73 kB gzip`**，无供应商 CSS，通过 React 19 + React Compiler 校验；对比 `dockview-react@8.10.0` `537.61 kB` min / `103.68 kB gzip`）。通过项：千行滚动列表 + 类终端可编辑宿主在切页签/临时层/专注/折叠/切空间/Sheet 往返保持 DOM 身份、精确滚动偏移与输入值；4 套 `DESIGN.md` 配色 + 8px 凹弧页签 + `1px` 接缝 + `layoutId` 拖拽暂停与键盘缩放；54/228px 锁定导航槽 + `≥ 420px` 对话中栏硬底线；二期 `Workspace` 窗内分屏/浮动/恢复身份保持。`LayoutEngine` 契约与实现要点已回填 `space-architecture.md` §6。`NOT_VERIFIED`：生产 `ui/tokens.css`、真实 LegendList/终端、Electron/WebKit 与跨窗弹出（随 `F0R1d` / `F1` 阶段补验）。
- **Wave 0 — `F0R1b`（纯包袱与品牌/存储键清理，Hydrogen `high`，2026-11-28）**：合入 `1d160f29`（93 文件，+126/-2614 行），移除 `GitHubStarPrompt`、`canvas-confetti`、`InstallT3Commands`、`components/mcp/`、`T3ChatUserProfilePage`、`useT3ChatLink` 与空设置别名路由，存续键迁移为 `exodus:` / `Exodus`；同步清理 `.agents/skills/redesign-skill/SKILL.md` 违规卡片编号（`e527a365`），`pnpm check:structure` 通过（`errors=0 staleRatchets=0`）。
- **Wave 1 — `F0R1c`（依赖、12 邻居去边 WebP、离线中文字体切片与独立 `ui/tokens.css`，AGY1 Hydrogen `xhigh`，2026-11-28）**：合入 `778982b6`（按方案 A 彻底取消 `apps/web/src/exodus/` 外壳，`259c378c` 同步全仓规范）。接入 `react-resizable-panels@4.24.3`、`motion`、`@phosphor-icons/react`、`@fontsource-variable/jetbrains-mono`；生成 24 张透明 WebP（合计 `336.6 KB < 500 KB`）与 `avatarCatalog.ts`；落盘 57 片频率排序离线 `Noto Sans SC` + 独立懒加载 `LXGW WenKai Lite` + `OFL.txt`（零外链、排除 Basic Latin）；建立隔离 `apps/web/src/ui/{tokens.css,theme.ts,icons.tsx}`，零改动旧 `index.css`、`components/ui/` 与 `themePalettes.ts`。
- **Wave 1 — `F0R1d`（极简 Shell、Space 两层布局引擎适配器与开发期 `/_gallery` 五态画廊，AGY1 Hydrogen `xhigh`，2026-11-28）**：合入 `4c7da830`。落地 `apps/web/src/{space,shell,gallery}/`，复用 `@exodus/contracts/protocol/resource-ref` 与 `resourceRefIdentityKey` 作为资源身份唯一权威。
- **单轮独立评审与集中修复（`Astra high` 评审 → `Sol high` 修复，2026-11-28）**：`Astra high` 检出 2 P0 + 9 P1 + 3 P2；由 `Sol high` 一次性修复并补齐回归测试合入 `3a1a179a`：① `createViewRef`/布局严校验与损坏存储保护防覆盖；② 构建期 `EXODUS_ENABLE_GALLERY` 门禁将 `/_gallery` 从默认及 `--mode test` 双生产包与 `routeTree.gen.ts` 彻底剔除，精确路径匹配拒绝 `/_gallery-evil`；③ 修复 Sheet/Focus 复挂、切空间保留临时层 keep-alive 视图、关最后临时标签/退 Focus 原子还原、基于 revision 的单维度宽幅提交、注册表自强制禁用零监听/零加载、容器准入与可见位优先、5px 面板边缘拖拽动效抑制、画廊中英双语切换、Inter + Noto 第 0 片显式 preload 与冷启动单切片验证，并同步收口 3 项 P2（`seed-stale-thread-command.js` 库名、`TunnelUsage` 死链接、`ui/tokens.css` 精确字阶与 `140/200/220ms` 动效时长）。
- **验证证据**：`@exodus/web` / `@exodus/desktop` / `@exodus/client-runtime` `typecheck` 通过；`apps/mobile/scripts/generate-uniwind-themes.mts --check` 通过；`vp lint apps/web` 通过；`pnpm check:structure` 通过（`errors=0 staleRatchets=0`）；`knip:check:files` & `knip:check:exports` 通过；`@exodus/web build` 及 `--mode test` 双生产包零 `/_gallery` 泄漏；单元与 Chromium 浏览器测试 `42/42`（含冷启动仅加载同源 Inter Latin + Noto slice 0 + JetBrains Mono、5px 边缘拖拽与旧存储/连接测试）及隔离 `vp dev` 实机验证 `/` 与 `/_gallery` 零报错。`NOT_VERIFIED`：Windows 96–125% DPI 字体实机校准、Electron/WebKit 实机渲染、真实远端后端完整交互。

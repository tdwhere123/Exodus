# F0R — Space 基座、可复用内核抽取与集中减负

| 状态    | 依赖                 | 实现                                                                 | 评审                                  |
| ------- | -------------------- | -------------------------------------------------------------------- | ------------------------------------- |
| planned | F0（架构定稿）、B13 | Sol（布局验证、交互目标）+ AGY2/AGY1 Hydrogen（基座、内核）+ Grok（删减、守卫、门禁） | Astra 单评审一轮（状态权威与边界红线） |

**规范**：[space-architecture.md](../../ui-ux/space-architecture.md)（全文）、[ui-ux README §2、§4](../../ui-ux/README.md)、[product](../../specs/product.md) D29、D30、D33。

## 目标

应用内出现以 Space 为基础的新外壳：可创建、切换、恢复默认空间与自定义空间，视图注册表、懒加载、资源引用、交互目标与草稿权威、语义 Token 与中文字体管线就位；可复用内核脱离旧外壳成为能力域组件；纯包袱删除；结构守卫锁住新旧边界。旧 T3 界面在 `F1i` 切换前保持可用。

## 范围内

1. **布局引擎技术验证（先行，约半天真 DOM）**：在 `.local/` 原型中对比 Dockview 与 react-resizable-panels。验证项：
   - 终端与 `@legendapp/list` 长时间线在切页签、跨容器移动、进出临时层时不重挂，滚动位置保留；
   - 语义 Token 完全接管引擎样式，无默认主题残留；
   - 导航槽不可被拖走或关闭；
   - 切换空间时同一会话实例不重挂；
   - React Compiler 下无误编译。

   结论（选型与适配层边界）写入本卡完成记录与 `space-architecture.md` §6；原型不合入。
2. **壳层与空间骨架**（`exodus/shell/`、`exodus/space/`）：
   - 字标、空间切换下拉（默认空间 Home 标记）、待处理指示的挂载位（内容由 `F1f` 填充）、命令面板宿主、设置覆盖层宿主；
   - Space 模型：默认空间与自定义空间的创建、重命名、复制、删除、恢复默认；
   - 两层布局与临时层栈、本地持久化（`exodus:` 前缀）、`LayoutEngine` 适配器、容器宿主；
   - 视图注册表与懒加载、组件启用标志、通用资源卡。

   新外壳使用独立路由树（前缀在 Pre-flight 确定）；`F1i` 前旧 ADE 路由仍是默认入口。
3. **交互目标与草稿权威**（`exodus/interaction/`）：`InteractionTarget` 与按目标会话持久的本地草稿存储（未发送内容与附件引用）；同一目标多处呈现共享同一权威。模型、项目、队列等领域状态不进草稿，只读 `client-runtime`。本卡不迁移 `composerDraftStore` 的领域部分，旧 store 随 `F1i` 删除。
4. **语义 Token 与中文字体管线**：
   - Token：以 `packages/shared` 的 61 个颜色角色为底座，定义颜色、字阶、间距、圆角、阴影、动效时长与曲线、焦点环；新外壳只用 Token。数值先用候选（浅色亚麻油画绿、深色夜曲），终值由 `DESIGN.md` 定。
   - 字体：Noto Sans SC 可变字体 8105 字子集，经 `cn-font-split` 切片，本地打包，网页端与桌面端共用；加 JetBrains Mono；霞鹜文楷 Lite 懒加载。只预加载 Inter 与中文首片，`font-display: optional`，随包附许可文件。
   - 删除 `index.css` 中的 Clerk 层与 T3 stage-art 调色。旧变量继续服务旧界面，直到 `F1i`。
5. **可复用内核抽取**：迁入能力域，切断对 `ChatView`、`ChatComposer` props 与线程路由的依赖。旧调用方改为导入新位置，旧实现删除。
   - Markdown 渲染与流式分块 → `conversation/`
   - 时间线行渲染器、审批行、minimap 几何 → `conversation/`
   - Tiptap 编辑器内核 → `interaction/`，并新增 Bot 提及节点与中文输入法测试
   - Diff 渲染器（改为吃 props，删除 `useThreadRouteRef`）→ `git/`
   - 文件预览器 → `files/`
   - Ghostty 终端 → `environment/`
   - `html_render` 框 → `conversation/`
6. **包袱删除**：
   - `GitHubStarPrompt` 与 `canvas-confetti`（含 `useComposerSend` 中的 `recordPromptSent`）；
   - `InstallT3Commands`；
   - `components/mcp/` 的 MCP 应用目录与 `UseInAnotherAppDialog`，以及它在 `__root.tsx`、`CommandPalette.tsx`、`AuthorizedClientsSettings.tsx` 中的入口；
   - T3 Chat 账户页 `T3ChatUserProfilePage`、`useT3ChatLink`（`ClerkUserProfilePage` 仍被 Connect 使用，保留）；
   - `branding.ts` 与 `vite.config.ts` 中的 T3 名称与链接；
   - 空的设置别名路由 `beta`、`integrations`、`storage`；
   - 存续模块的 `t3code:` 持久键改为 `exodus:`，零迁移；随旧外壳删除的 store 不改。
7. **结构守卫**：按 `space-architecture.md` §11 写入 `repository-structure-policy.json`，并为旧目录建立只减不增的白名单。

## 范围外

- 关系、会话、Composer、Room、Fork、工作、工作台、设置等业务视图（`F1a–F1h`）。
- 旧 ADE 外壳与 D 桶组件删除（`F1i`）；`DESIGN.md` 视觉终值（`F0`）。
- 自由拖拽、浮动、多窗口；移动端字体与布局。
- OpenVSX 主题导入的去留由 `DESIGN.md` 决定，本卡不动。

## 写入范围

- 新增：`apps/web/src/exodus/{shell,space,interaction}/`；内核迁入的 `apps/web/src/exodus/{conversation,git,files,environment}/`；`apps/web/src/fonts/` 与字体构建脚本。
- 修改：`apps/web/src/routes/`（新外壳路由树）、`apps/web/src/index.css`、`packages/shared/src/appearance/`、内核旧调用点、包袱文件及其调用点。
- 单写者：`apps/web/package.json` 与 `pnpm-lock.yaml`、`scripts/ci/repository-structure-policy.json`、`apps/web/vite.config.ts`。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 0 | `F0Ra` | Sol | `.local/` 原型（不合入） | 布局引擎技术验证，输出选型与适配层边界 |
| Wave 0（并行） | `F0Rb` | Grok | 包袱文件与调用点、`canvas-confetti` 依赖 | 第 6 项删除；旧界面受影响测试通过 |
| Wave 1 | `F0Rc` | AGY2 Hydrogen | `exodus/{shell,space}/`、新路由树 | 第 2 项；空间增删改切换与恢复、临时层返回、通用资源卡的画廊五态与浏览器测试 |
| Wave 1（并行） | `F0Rd` | AGY2 Hydrogen | `packages/shared/src/appearance/`、`index.css`、`fonts/`、字体脚本 | 第 4 项；新外壳零硬编码颜色，首屏字体请求只含 Inter 与中文首片 |
| Wave 1（并行） | `F0Re` | Sol | `exodus/interaction/`（目标与草稿） | 第 3 项；卸载、切空间、刷新后草稿仍在，同目标多处共享 |
| Wave 2（并行） | `F0Rf1` | AGY2 Hydrogen | `exodus/conversation/`（Markdown、行渲染、审批行、minimap、`html_render` 框） | 第 5 项对应部分；旧时间线浏览器测试不回归 |
| Wave 2（并行） | `F0Rf2` | AGY1 Hydrogen | `exodus/interaction/editor/` | Tiptap 内核迁移、Bot 提及节点、中文输入法测试 |
| Wave 2（并行） | `F0Rf3` | AGY2 Hydrogen | `exodus/{git,files}/` | Diff 渲染器与文件预览器迁移，Diff 不再读路由 |
| Wave 2（并行） | `F0Rf4` | AGY1 Hydrogen | `exodus/environment/terminal/` | Ghostty 终端迁移，`keepAlive` 下移动不断连 |
| Wave 3 | `F0Rg` | Grok | `repository-structure-policy.json`、白名单 | 第 7 项与分层快门禁 |

## 关键事实与落点

- 盘点（`R5`）：
  - `ChatView.tsx` 是 4,133 行的单个函数（449–4124）；`ChatComposer.tsx` 的 props 约 80 个（305–513）。
  - `composerDraftStore` 有 92 个生产消费者，其中混有模型、worktree、PR 的 sticky 状态；`rightPanelStore` 有 64 个消费者、10 种 ADE surface。这两者都不在本卡迁移。
- 内核位置（`R5`）：
  - `ChatMarkdown.tsx` 几乎全部可复用（271–2101）；
  - `ComposerPromptEditorTiptap.tsx` 约 78 KB；
  - `MessagesTimeline.logic.ts` 中 82–502 为工具标签与 minimap，2684–2883 为流式稳定化；
  - `FilePreviewPanel.tsx` 中 188–1233 为各类预览器；
  - `DiffPanel.tsx` 经 `useThreadRouteRef()` 读 URL；
  - `HtmlRenderFrame.tsx`、`BrowserDocumentFrame.tsx`。
- 加载：`vite.config.ts` 已开 `autoCodeSplitting`；`__root.tsx` 静态导入 `Sidebar`、`CommandPalette`；`_chat.tsx` 静态拉取 `ThreadRouteView`。新外壳路由不得静态依赖旧外壳。
- 主题与字体：
  - `THEME_COLOR_ROLES` 在 `packages/shared/src/appearance/themePalettes.ts:30`；移动端经 `apps/mobile/scripts/generate-uniwind-themes.mts` 消费。
  - `index.css` 约 581 处变量定义；`--font-sans` 无中文族。
  - 桌面协议为 `exodus://`，CSP 已含 `font-src 'self' exodus:`。
- 编辑器：ProseMirror 中文输入法重复问题在 `prosemirror-view` 1.42.9 修复（第三方来源），锁定版本前需实测（`NOT_VERIFIED`）。
- `mcpGate` 是否另有非推广用途，在 Pre-flight 核实后再删。

## 验收

- **空间**：默认空间与自定义空间的创建、重命名、复制、删除、切换、恢复默认均可用；刷新后恢复保存层；进出临时层后布局复原。切换空间时，本地测试端点观测到零命令、零模型请求。
- **注册**：禁用某个视图种类后，其代码分片不加载、无订阅（浏览器网络与订阅计数证据）；无可用视图时显示通用资源卡。
- **交互目标**：同一目标两处呈现共享一份草稿；查看资源不改变目标。
- **内核**：抽取后旧 T3 界面受影响的浏览器测试全部通过；Diff 渲染器不读路由；编辑器中文输入法与 Bot 提及测试通过。
- **Token 与字体**：新外壳无硬编码颜色；首屏字体只加载 Inter 与中文首片。Windows Chrome、Electron 13–15px 混排截图对比如实记录，未测项标 `NOT_VERIFIED`。
- **守卫**：`pnpm check:structure` 能拦截 `exodus/` 导入旧外壳，以及旧目录新增文件。
- **分层快门禁**：`pnpm typecheck`、`pnpm lint`、`pnpm check:structure`、`pnpm run knip:check:files && pnpm run knip:check:exports`、改到依赖时加跑 `pnpm build`，加上定向 `vp test run`，以及按 `test-exodus-app` 技能在隔离状态下跑浏览器测试。

## 完成记录

（待填写）

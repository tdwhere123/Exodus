# F0R2 — 4 组好积木全面拆洗、交互目标权威与前端结构守卫

| 状态 | 依赖 | 实现                                                                                                         | 评审                                                        |
| ---- | ---- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| done | F0R1 | Sol（交互目标与草稿权威）+ AGY2/1 Hydrogen xhigh（4 组积木箱系统拆洗）+ AGY2/1 Hydrogen high（AST 结构守卫） | `Astra high` 单评审一轮（状态权威、新旧隔离边界与旧页保活） |

**规范**：[space-architecture.md](../../ui-ux/space-architecture.md)（§2–§3、§8、§11–§12）、[ui-ux README §2](../../ui-ux/README.md#2-前端工程准则强制基线)、[product](../../specs/product.md) D30。

## 目标

贯彻 **“拆积木复用 + 隔离烂巨石 + 保旧页可拉起”**：在不修改 6 大旧 T3 巨石业务的前提下，将 T3 Code 里所有写得扎实的通用 UI 积木与底层渲染引擎按 **4 组积木箱** 系统拆洗进 `apps/web/src/ui/` 与 `apps/web/src/domains/`（剪断对 `ChatView`、`ChatComposer`、`composerDraftStore`、`rightPanelStore` 与线程路由的依赖，转为纯 props + 纯回调，顺手去 T3 品牌命名），立住客户端 `InteractionTarget` 与草稿唯一权威，并在 `repository-structure-policy.json` 中用 AST 结构守卫永久锁死新旧边界与旧目录只减不增白名单。

完成后，`F0R3` 的审美主笔 `Opus 5.5` **一行旧巨石代码都不用读**，直接在干净的 `apps/web/src/{ui,shell,space,domains,gallery}/` 积木箱上统一定皮肤与做高保真北极星样板。

## 范围内

1. **交互目标与草稿权威**（`apps/web/src/domains/interaction/target/`）：
   - `InteractionTarget { conversationId }` 与按目标会话持久的本地草稿存储（`exodus:` 前缀，仅存未发送内容与附件引用）；同一目标多处呈现共享同一权威；
   - 模型、项目、队列等领域状态绝不进草稿，只读 `@exodus/client-runtime/*` 投影；
   - 不迁移旧 `composerDraftStore`（198 KB 巨石）的领域粘性部分，旧 store 留待 `F1i` 删除。
2. **积木箱 ① — 表面、浮层与 Base UI 基础原语**（`apps/web/src/ui/`，严格按 `siblingBudgets ≤ 12` 划分为 4 个子域，先于 Wave 2 合流）：
   - **`ui/primitives/`（≤12）**：从 `components/ui/` 精选拆洗 `button`、`input`、`textarea`、`select`、`switch`、`checkbox`、`radio-group`、`toggle`、`toggle-group`、`input-group`、`badge`、`kbd`；
   - **`ui/overlays/`（≤10）**：精选拆洗 `popover`、`menu`、`dialog`、`alert-dialog`、`tooltip`、`sheet`、`command`，加拆洗 `FloatingDetailsCard`（脱胎于 `ThreadDetailsCard` + `ThreadDetailsControl` + `threadDetailsCardLayout`，去掉 `rightPanelStore` 与 `threadRef`）与 `FindBar`（`::highlight()` 零 DOM 破坏页内搜索）；
   - **`ui/layout/`（≤12）**：精选拆洗 `scroll-area`（含 `scrollFade`）、`separator`、`collapsible`、`table`、`skeleton`、`spinner`、`empty`、`alert`、`toast`、`middle-truncate`、`standalone-page`，以及基于 `@base-ui/react/tabs` 新建干净 `tabs` 原语（原 `components/ui/` 无 `tabs.tsx`）；
   - **`ui/surfaces/`（≤6）**：拆洗 `ComposerSurface` + `ComposerBanner`（毛玻璃浮岛与顶沿附着抽屉）、`AnimatedHeight` / `AnimatedWidth`、`RefreshIcon`；
   - 同步将历史遗留的 `apps/web/src/exodus/debug/`（4 个文件）迁入 `apps/web/src/observability/debug/` 并切至 `ui/*`，顺手彻底删除 `apps/web/src/exodus/` 外壳目录，确保全仓零 `exodus/` 壳且新目录内零豁免；旧 `components/ui/` 原样保留保旧页（拒绝迁移 `sidebar.tsx`、`wizard.tsx` 等旧业务伪原语）。
3. **积木箱 ② — 对话与富内容积木**（`apps/web/src/domains/conversation/`；共享型引擎拆入后旧调用方改指新位置，旧实现删除）：
   - 全套 Markdown 引擎（`ChatMarkdown`、`MarkdownCodeBlock`、`MarkdownMermaidCodeBlock`、`MarkdownTable`、`MarkdownDetails`、`MarkdownFileLink`、`MarkdownExternalLink`、`ChatMarkdownMedia`、`markdownStreamBlocks`、`markdownImageGallery` 灯箱）→ `domains/conversation/markdown/`；
   - 时间线过程行、工作日志、审批与计划卡、流式稳定化（`TimelineWorkEntryRow`、`TimelineWorkGroupRows`、`WorkLog`、`ProposedPlanCard`、`LinkRequestCard`、`SecretRequestCard`）→ `domains/conversation/rows/`；
   - `html_render` 沙箱框（`HtmlRenderFrame`、`HtmlRenderDialog`、`BrowserDocumentFrame`）→ `domains/conversation/html-frame/`；
   - 智能轨道视口区间跟踪与滚轮透传几何（`timelineMinimapItems`、`timelineMinimapWheel`、`MessagesTimeline.logic` 相关几何纯函数，供 `F0R3`/`F1b` 与 `kokonut:ai-branches` 分支树结合）→ `domains/conversation/rail-core/`。
4. **积木箱 ③ — 输入与交互积木**（`apps/web/src/domains/interaction/`）：
   - Tiptap 编辑器内核（`ComposerPromptEditorTiptap` + `ComposerCodeBlockNodeView` / 语言选择 + `composerInlineChip` / 粘贴 / `folderDrop`）→ `domains/interaction/editor/`，新增结构化 **Bot 提及节点** 与 **中文输入法（IME）浏览器组合测试**（实测确认 `prosemirror-view` 中文重复上屏修复）；
   - 独立交互控件积木：`ComposerAttachmentStrip` + `FileTagChip`、`ComposerModelEffort` + `ProviderModelPicker` + `ModelListRow`、`VoiceInputPill` + `VoiceInputSetup`、`AssistantSelectionToolbar`（脱离 `composerDraftStore`，改为纯 props）。
5. **积木箱 ④ — 工作台与环境积木**（`apps/web/src/domains/{git,files,environment}/`）：
   - Diff 全套引擎（`DiffPanel` 纯 props 内核、`DiffWorkerPoolProvider`、`ChangedFilesTree`、`DiffStatLabel`、`DiffFilePathCopyButton`，彻底删除 `useThreadRouteRef`）与纯 Git 动作逻辑（`GitActionsControl.logic`、`BranchPicker`、`OpenInPicker`）→ `domains/git/core/`；
   - 多格式文件预览积木（`components/files/` 含代码、PDF、Office docx/pptx/xlsx、图片/HEIC + `HighlightedCodeLines` + `WorkspaceEntryIcon`）→ `domains/files/preview-core/`；
   - Ghostty 终端内核（`keepAlive` 下跨容器移动不断连）与 `preview/` / `device/` 视图适配接口 → `domains/environment/{terminal,preview,device}/`。
6. **前端 AST 结构守卫与棘轮白名单**：
   - 按 `space-architecture.md` §11 写入 `scripts/ci/repository-structure-policy.json` 与 `oxlint-plugin-exodus/src/rules/`：
     - `repository-structure-policy.json`：禁止 `apps/web/src/{ui,shell,space,domains,gallery}/**` 导入任何旧 ADE 外壳或旧样式/原语（`ChatView`、`Sidebar`、`ChatComposer`、`components/ui/`、`composerDraftStore`、`rightPanelStore`、`index.css` 等）；能力域之间只经公开清单/积木/类型协作，禁止循环依赖；为旧目录（`apps/web/src/components/` 根、`components/chat/`、`components/ui/`、`apps/web/src/` 根）建立只减不增的白名单，禁止新增文件；
     - `oxlint-plugin-exodus/src/rules/`：新增规则拦截 `apps/web/src/{ui,shell,space,domains,gallery}/**`（`ui/tokens.css` 语义定义处除外）硬编码原始颜色字面量（hex/rgb/hsl/oklch）。

## 范围外

- `ui/` 最终美学精雕、四大招牌件高定化与高保真视觉北极星样板（`F0R3`）。
- 业务视图拼装与真实投影接线（`F1a–F1h`）；6 大旧巨石与旧 `components/ui/` 删除（`F1i`）。

## 写入范围

- 新增：`apps/web/src/ui/{primitives,overlays,layout,surfaces}/ 与 apps/web/src/domains/{interaction,conversation,git,files,environment}/` 下的拆洗积木与目标权威模块；`oxlint-plugin-exodus/src/rules/` 硬编码色值 lint 规则与测试。
- 修改：`apps/web/src/exodus/debug/` → 迁入 `apps/web/src/observability/debug/` 并切至 `ui/`（删空 `apps/web/src/exodus/`）、旧调用方导入切换（对共享底层内核删除原实现文件；旧 `components/ui/` 原样保留至 `F1i`）；单写者：`scripts/ci/repository-structure-policy.json`。

## 分片与并行计划

| 波次                        | 切片    | 模型                    | 独占写入范围                                                                                | 内容与自绿检查                                                                                                              |
| --------------------------- | ------- | ----------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（先行并行）          | `F0R2a` | Sol `high`              | `domains/interaction/target/`                                                               | 第 1 项目标与草稿权威；卸载、切空间、刷新后草稿保留，同目标多处共享                                                         |
| Wave 1（先行并行）          | `F0R2b` | AGY2/1 Hydrogen `xhigh` | `ui/{primitives,overlays,layout,surfaces}/`、`exodus/debug/`                                | 积木箱 ① 按 ≤12 同级子域拆洗入仓（含新建 `tabs` 与 `exodus/debug/` 迁移），先合流供 Wave 2 消费；旧 `components/ui/` 零改动 |
| Wave 2（并行，依赖 Wave 1） | `F0R2c` | AGY2/1 Hydrogen `xhigh` | `domains/conversation/{markdown,rows,html-frame,rail-core}/` 及旧调用点                     | 积木箱 ② 改消费 `ui/` 拆洗迁入；旧时间线浏览器测试全绿（借 `:root` `--ex-*` 兜底）                                          |
| Wave 2（并行，依赖 Wave 1） | `F0R2d` | AGY2/1 Hydrogen `xhigh` | `domains/interaction/{editor,controls}/` 及旧调用点                                         | 积木箱 ③ Tiptap（含 Bot 提及 + 中文 IME 实测）与附件/模型/语音积木拆洗迁入                                                  |
| Wave 2（并行，依赖 Wave 1） | `F0R2e` | AGY2/1 Hydrogen `xhigh` | `domains/{git/core,files/preview-core,environment}/` 及旧调用点                             | 积木箱 ④ Diff/ChangedFilesTree/多格式文件预览/Ghostty 终端与预览/设备适配拆洗迁入                                           |
| Wave 3                      | `F0R2f` | AGY2/1 Hydrogen `high`  | `scripts/ci/repository-structure-policy.json`、`oxlint-plugin-exodus/src/rules/` 与反例单测 | 第 6 项结构守卫 + 硬编码色值 lint 规则落地 + 确认旧 T3 页面照常拉起 + 分层快门禁                                            |

## 关键事实与落点

- 6 大旧巨石（`ChatView.tsx` 179 KB、`ChatComposer.tsx` 169 KB、`composerDraftStore.ts` 198 KB、`Sidebar.tsx` 156 KB、`RightPanelTabs.tsx` 63 KB + `rightPanelStore.ts` 60 KB、`index.css` 90 KB）绝不在本卡重构业务逻辑，只改几行 import 指向拆洗后的共享引擎保持旧页可拉起，整块留待 `F1i` 删除。
- `prosemirror-view` 中文 IME 重复输入问题须在 `F0R2d` 浏览器测试中实测确认，未测不得宣称已修复。

## 验收

- **旧页保活（硬条件）**：隔离状态拉起应用，原有 T3 默认页面完整可用，旧时间线/Diff/编辑器相关浏览器测试全绿。
- **积木独立性**：4 组积木箱全部组件在 `/_gallery` 五态画廊中可不依赖路由/旧 store 独立挂载渲染；Diff 彻底脱离线程路由；中文 IME 与 Bot 提及测试通过。
- **结构守卫**：`pnpm check:structure` 附带反例单测证明能拦截 `apps/web/src/{ui,shell,space,domains,gallery}/` 导入旧壳或旧 `components/ui/`、拦截旧目录新增文件。
- **分层快门禁**：`pnpm typecheck`、`pnpm lint`、`pnpm check:structure`、`pnpm run knip:check:{files,exports}`、定向 `vp test run` 与隔离浏览器测试。

## 完成记录

- **Wave 1 — `F0R2a`（`InteractionTarget` 与按会话草稿权威，Sol `high`，2026-11-28）**：合入 `a97f4371`。在 `apps/web/src/domains/interaction/target/` 落地以 `ConversationId` 为唯一主键的交互目标权威（`setExplicitTarget`）与本地草稿存储（16/16 单元与 Chromium 测试通过）。
- **Wave 1 — `F0R2b`（积木箱 ① + `exodus/debug/` 迁移与 `apps/web/src/exodus/` 彻底删除，AGY1 Hydrogen `xhigh`，2026-11-28）**：合入 `393bccef`。38 个去 T3 化原语/浮层/布局/表面组件按 `≤12` 同级预算入仓 `apps/web/src/ui/{primitives,overlays,layout,surfaces}/`（含 `FloatingDetailsCard`、`FindBar`、`ComposerSurface`、`ComposerBanner` 与全新 Base UI `tabs`），同步把 `exodus/debug/` 迁入 `observability/debug/` 并彻底删除 `apps/web/src/exodus/` 外壳，接入 `/_gallery`（36/36 测试通过）。
- **Wave 2 — `F0R2d`（积木箱 ③ Tiptap + 结构化 `@bot` 提及 + 中文 IME 实测 + 10 交互控件，Sol `high`，2026-11-28）**：合入 `397cc43b`。Chromium 实测中文 IME 组合输入不重复写入且组合中 Enter 不误发（物理 OS 输入法标 `NOT_VERIFIED`）；582/582 域测试通过。
- **Wave 2 — `F0R2e`（积木箱 ④ Diff/Git、多格式文件预览、Ghostty keep-alive 终端与 Preview/Device 适配，Sol `high`，2026-11-28）**：合入 `d9064cc6`。彻底移除 `useThreadRouteRef`，123 处迁移重命名（单目录 ≤11 文件），Chromium 实测 Ghostty 停靠 ↔ Sheet 往返保留 canvas/会话/输出/输入；150/150 域测试 + 256/256 旧兼容测试通过。
- **Wave 2 — `F0R2c`（积木箱 ② Markdown、过程行/审批计划卡、`html_render` 沙箱与 `rail-core` 几何，AGY1 Hydrogen `xhigh`，2026-11-28）**：合入 `6c1d10f7`。Markdown 拆 `pipeline/` + `blocks/`（各 11 文件），过程行、沙箱框与轨道纯几何全量去旧壳耦合，1,002 项单元与浏览器测试通过。
- **Wave 3 — `F0R2f`（前端 AST 结构守卫、硬编码色值规则与 `/_gallery` 域积木展台，Sol `high`，2026-11-28）**：合入 `d4268868`。落地 `web-new-architecture-no-legacy`、`web-ui-pure-boundary`、封禁 `apps/web/src/exodus`、旧 4 目录只减不增冻结清单、`exodus/no-hardcoded-color-literals` 规则与 **Domain Crates / 域积木箱** 展台。
- **单轮独立评审与两段式修复（`Astra high` 评审 → `Sol high` Part 1 + Part 2 收口，2026-11-28）**：`Astra high` 检出 2 P0 + 8 P1，由 `Sol high` 全部根治：
  - **Part 1（`4736ef4c`）**：草稿改为按 `ConversationId` 独立分键持久（`exodus:interaction-draft:v1:<id>`）+ 单条损坏保留原值隔离 + `storage` 跨标签同步 + 发件回执复读持久修订防误删（P0-1/P0-2）；统一规范化 `composer-bot-mention` 端到端持久（P1-1）；`ProposedPlanCard` / `HtmlRenderFrame` 通知回调桥接旧路由 `toastManager`（P1-2）；`DiffPanel` 彻底脱离实时 Git 查询转为纯数据渲染内核（P1-3）；`AttachmentFilePreview` 切断 `useSettings → components/ui/toast → composerDraftStore` 传递链（P1-4）；Canvas 颜色全量归口 `ui/tokens.css` 运行时解析（P1-7 应用侧）；`/_gallery` 真实挂载 `DiffPanel`、`AttachmentFilePreview` 与 Ghostty `KeepAliveTerminalSurface` 并以真实组件驱动五态（P1-8）；186/186 域与画廊测试 + 24/24 旧兼容测试全绿。
  - **Part 2（`30425d0f`）**：结构图补齐 Vite `/src/...` 与 CSS `@import` 解析、为 5 大能力域声明精确公开模块入口并拦截非法内部导入（P1-5）；4 个冻结旧目录将直属测试与夹具纳入只减不增清单（P1-6）；新增样式表原始色值校验（含 `@import supports(...)`）并移除 TS 色值规则全部豁免（P1-7 守卫侧）。
- **最终验证证据**：`@exodus/web` & `@exodus/desktop` `typecheck` 通过；`vp lint --report-unused-disable-directives apps/web` 0 错误；`pnpm check:structure` 通过（`errors=0 staleRatchets=0`）；`knip:check:files` & `knip:check:exports` 通过；`@exodus/web build` 通过且生产包 0 处 `/_gallery` 泄漏；`scripts/ci/` + `oxlint-plugin-exodus/` + `apps/web/src/gallery/` 527/527 测试通过；冷启动 `/_gallery` 仅请求 Inter Latin + Noto 第 0 片 + JetBrains Mono；隔离 `vp dev` 实测 `/` 与 `/_gallery` 零报错。`NOT_VERIFIED`：物理 OS 中文输入法实机输入、全页旧 `ChatView` 端到端交互套件（既有基线超时）。

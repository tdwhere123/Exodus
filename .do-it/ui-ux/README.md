# Exodus 前端：架构准则与待设计事项

**状态：** [F0 前端设计](../plans/frontend/F0-frontend-design.md) 可与后端并行讨论，定稿后按“`F0R` 集中减负重整 → `F1` 组件化实现 → `F2` 精修与全局审计收口”拆出执行卡片，在 `B14`（后端验收 `B13` + Exodus 命名统一）完成后开工。页面布局、视觉细节与交互动效待 F0 确认。

旧 DSH 时代的 UI/UX 规范（`ux-ui-design.md`、`visual-spec.md`、`zones/01..06`）已从当前树删除，用户对其结果不满意；需要时可在 git tag `dsh-v1-final` 中查阅作为参考素材，不是现行依据。

## 1. 已确定的产品与语义约束

- 每个 Bot 的 Main 显示为一条连续时间线（D08），支持切项目与恢复最近一段（D09、D10）；无项目会话彻底摆脱 ADE 默认假设（D25）。
- T3 继承功能按资源/操作/展示解耦保留在次级入口（D24、D26），T3 Side Chat 在界面隐藏（D21）。
- Worker 视图只读，但允许回答真实审批与提问（D19）；普通浏览与切换零模型唤醒（D27）。
- 人格页只读，提供改动记录、回退、重置；“关于我”在设置中可编辑（D06、D07）。
- 状态不只靠颜色，必须配图标或文字；遵循 `prefers-reduced-motion`。

**行为合同**：会话、章节、轨道投影、Room、Worker、Fork 的行为见 [conversations.md](../specs/conversations.md)；富内容三层分工见 [rich-content.md](../specs/rich-content.md)。前端只呈现这些合同，不另立业务终态。

## 2. 前端架构与组件工程准则（强制基线）

为根治 T3 存量前端的单体膨胀与目录失控（基线实测：`composerDraftStore.ts` 198 KB、`ChatView.tsx` 185 KB、`ChatComposer.tsx` 169 KB、`Sidebar.tsx` 157 KB、`CommandPalette.tsx` 118 KB、`MessagesTimeline.logic.ts` 107 KB、`SettingsPanels.tsx` 101 KB；`components/chat/` 单目录扁平堆积 286 个文件、`components/settings/` 165 个、`components/` 根 128 个、`src/` 根 110 个），Exodus 前端开发强制执行以下八条准则：

1. **组件优先、页面组合**：每个新建组件具备独立、显式的输入与事件契约，不依赖具体路由或外层大页面即可直接挂载、预览、测试与组合；页面与路由只负责布局编排与数据源接线。
2. **职责与状态分离**：严格划清纯展示组件、局部交互逻辑、领域投影订阅（`packages/client-runtime` 为唯一客户端业务状态源，禁建第二套全局状态库）与宿主能力/RPC 命令（统一经 `createEnvironmentRpcCommand`，裸 RPC 限定在 `rpc/` 内）。同一业务状态全站唯一权威，不因挂载位置不同而复制两套状态机。
3. **容器与内容解耦**：中央对话时间线、右侧折叠面板（`RightPanel`）、弹窗与独立工作区路由只是**挂载容器与布局槽位（Slots）**，不是领域能力的实现边界。文件、Diff、预览、富内容卡片与连接器视图基于资源引用渲染，可跨容器一致承载。
4. **统一设计体系（`DESIGN.md` 单一权威）**：颜色、字阶、间距、圆角、图标、动效曲线与交互态由 F0 定稿的 `.do-it/ui-ux/DESIGN.md` 与语义化 CSS/Tailwind Token 统一治理，`apps/web/src/components/ui` 原语统一封装基础外观；禁止各页面自造局部视觉规则或用 `className` 覆写基础原语样式。
5. **替代式重构，拒绝盲目复用旧单体**：不盲目包装或迁就职责混杂的 T3 旧大组件。实现新功能触及混杂模块（如硬编码 `ThreadSidebar` 的 `AppSidebarLayout`、直接读 URL 线程的 `DiffPanel`、按底层线程键耦合的 `rightPanelStore`）时，主动拆解替换并同步删除被取代的旧逻辑、旧状态与废弃组件，绝不在旧单体上继续叠分支。
6. **局部可理解性**：杜绝巨型组件、巨型草稿/UI Store、多层自定义 Hook 嵌套金字塔、隐式 Context/URL 状态穿透、深层 prop drilling 与循环引用。每次拆分组件或提取 Hook 必须真实收敛耦合边界，严禁制造仅做参数转发的透传微文件（同样遵守 `<500 / 800` 行文件与 `10–12` 同级模块审查线）。
7. **面向扩展的轻量组合机制**：新增专项能力视图、文件预览器或富内容渲染器时，应只修改该能力自身模块与一处轻量声明式槽位/注册表入口，避免同时散弹式编辑 `ChatView`、`ChatComposer`、`Sidebar` 与 `RightPanel`；但坚持由真实消费者驱动，**不提前搭建无实际消费者的重型插件框架**。
8. **性能基线与五态独立验证**：完整保留并发挥 T3 在增量投影订阅、`@legendapp/list` 虚拟列表、长历史分页、React 19 + React Compiler 全覆盖（禁止手写 `useMemo`/`useCallback` 与无 hook 的 `use*` 函数；仅在虚拟列表/大子树边界按需使用显式稳定回调）及渲染性能检查上的优势。所有核心组件须可独立验证正常、加载、空态、错误与真实交互五种状态。

**选择性外部参考（Open Vetta 借鉴边界）**：

- **吸收其有效模式**：① 机器与 Agent 双可读的单一 `DESIGN.md` 视觉与 Token 契约；② 语义化主题 Token 体系（与 Mint Mist 色板及 `html_render` 宿主变量同源）；③ 对话消息流、工具执行轨迹与结构化产物卡片的分层组织；④ 轻量声明式 UI 槽位（侧栏、右栏、文件预览、富内容卡片贡献点）解除壳层硬编码。
- **明确不照搬**：不引入其 Bun 构建链、Module Federation 动态远程插件、Jotai 状态栈或重型 `docs/adr/` 流程；技术栈保持 Vite + React 19 Compiler + Tailwind v4 / Base UI + TanStack Router + `client-runtime` 投影，国际化策略（`gt-react` 源码键与默认语言）在 F0/F0R 明确。

## 3. 初步方向（F0 可推翻）

- 左栏以 Bot/Room 为主，主 Bot 固定在顶部，Fork、Worker 与内部执行段不进入主列表。Project 作为会话的工作上下文，项目管理放在次级入口。
- 右侧共用一个可折叠槽位面板，按资源类型承载文件、预览、Diff、终端与受管产物；查看旧文件或产物时保持 Composer 的真实执行目标不变。
- 无独立“个人中心”，用量与模型连接收敛至统一设置/用量次级视图。
- Mint Mist 色板作为默认浅色主题，注册到主题色板契约并同步作用于 `html_render`。
- 10 个避开品牌绿的 Bot 身份色，配轻量 CSS/SVG 光球。天象光球、打包中文字体与高阶动效见 [ui-craft 候选](../plans/backlog.md#4-ui-craft-候选f2与其他工程后置)。
- 长历史导航可评估虚拟列表友好的 `TimelineMinimap` 与章节路标分隔。

## 4. 待讨论的问题（F0）

1. 旧前端哪里不满意：风格、信息密度、交互逻辑、动效，还是“精致但不好用”；具体页面与场景。
2. 喜欢的参考：T3 Code、Open Vetta、Orca、Claude、ChatGPT 或其他应用中感觉对的部分。
3. 自动路标的视觉、长历史导航的呈现方式、搜索的范围与入口。若需要跨会话搜索，先补后端合同。
4. Worker 与 Fork 的打开方式：中央切换加“返回原对话”，还是右栏槽位并排。
5. Room 中多收件人状态、Coordinator 提示与成员管理的呈现。
6. 人格页、关于我、Bot 资料的入口与形态。
7. 首次启动与创建 Bot 的流程。
8. T3 继承功能在次级入口与声明式槽位中的组织方式。
9. 设计讨论方式：先出可交互 HTML 原型，或先从文字信息架构开始。

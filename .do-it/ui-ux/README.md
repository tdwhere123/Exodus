# Exodus 前端：待设计

**状态：** [F0 前端设计](../plans/frontend/F0-frontend-design.md) 可与后端并行讨论，定稿后拆出实现卡片，F1 在 B14（后端验收 B13 + Exodus 命名统一）完成后开工。页面布局、视觉细节与交互动效待 F0 确认。

旧 DSH 时代的 UI/UX 规范（`ux-ui-design.md`、`visual-spec.md`、`zones/01..06`）已从当前树删除，用户对其结果不满意；需要时可在 git tag `dsh-v1-final` 中查阅作为参考素材，不是现行依据。

## 1. 已确定的约束

- 每个 Bot 的 Main 显示为一条连续时间线（D08），支持切项目与恢复最近一段（D09、D10）。
- T3 继承功能保留在次级入口（D24），T3 Side Chat 在界面隐藏（D21）。
- Worker 视图只读，但允许回答真实审批与提问（D19）。
- 人格页只读，提供改动记录、回退、重置；“关于我”在设置中可编辑（D06、D07）。
- 状态不只靠颜色，必须配图标或文字；遵循 `prefers-reduced-motion`。

**行为合同**：会话、章节、轨道投影、Room、Worker、Fork 的行为见 [conversations.md](../specs/conversations.md)；富内容三层分工见 [rich-content.md](../specs/rich-content.md)。前端只能呈现这些合同，不能改变它们。

## 2. 初步方向（F0 可推翻）

- 左栏以 Bot/Room 为主，主 Bot 固定在顶部，Fork、Worker 与内部执行段不进入主列表。Project 作为会话的工作上下文，项目管理放在次级入口。
- 右侧共用一个可折叠面板，可复用 T3 `RightPanelTabs` 的文件、预览、Diff、终端页签。查看旧文件或产物时保留 Composer 的执行目标。
- 无独立“个人中心”，用量与模型连接复用 T3 `/usage` 与 `/settings`。
- Mint Mist 色板作为默认浅色主题，注册到 T3 `packages/shared/src/themePalettes.ts`，同时作用于 `html_render`。
- 10 个避开品牌绿的 Bot 身份色，配轻量 CSS/SVG 光球。天象光球、打包中文字体与高阶动效见 [ui-craft 候选](../plans/backlog.md#4-ui-craft-候选f2与其他工程后置)。
- 长历史导航可评估 T3 `TimelineMinimap`（兼容虚拟列表）与 `TimelineSystemDivider`。

## 3. T3 前端工程基线

工程约定见固定版 `docs/internals/web-ui.md`。

- React 19 + React Compiler 全量覆盖：禁止 `useMemo` / `useCallback` 与无 hook 的 `use*` 函数。
- Tailwind v4 + Base UI 原语；TanStack Router；`@effect/atom-react`；Tiptap v3 Composer；`@legendapp/list` 虚拟滚动。
- T3 使用 `gt-react`，lint 要求可见文案经过国际化。英文为源码键，`defaultLocale: "en"`，手工维护 `zh.json`（`apps/web/gt.config.json`、`docs/internals/i18n.md`）。Exodus 的源码键与默认显示语言由 F0/F1 确定。
- T3 只打包 `@fontsource-variable/inter`，等宽字体使用系统字体栈。
- 状态只读 client-runtime 投影，不另建全局状态库。
- 固定版 `AppSidebarLayout` 没有侧栏槽位，内部硬编码 `ThreadSidebar`（`apps/web/src/components/AppSidebarLayout.tsx:420`、`:497`）。接入 Exodus 左栏需要新增槽位，中央可按视图复用 `MessagesTimeline`、`ChatMarkdown` 等子组件。
- `DiffPanel.tsx` 直接从 URL 读取线程，需改为显式传入线程引用；`rightPanelStore` 按线程键存状态，需与逻辑会话/当前段映射。

## 4. 待讨论的问题（F0）

1. 旧前端哪里不满意：风格、信息密度、交互逻辑、动效，还是“精致但不好用”；具体页面与场景。
2. 喜欢的参考：T3 Code、Orca、Claude、ChatGPT 或其他应用中感觉对的部分。
3. 自动路标的视觉、长历史导航的呈现方式、搜索的范围与入口。若需要跨会话搜索，先补后端合同。
4. Worker 与 Fork 的打开方式：中央切换加“返回原对话”，还是右栏并排。
5. Room 中多收件人状态、Coordinator 提示与成员管理的呈现。
6. 人格页、关于我、Bot 资料的入口与形态。
7. 首次启动与创建 Bot 的流程。
8. T3 继承功能在次级入口中的组织方式。
9. 设计讨论方式：先出可交互 HTML 原型，或先从文字信息架构开始。

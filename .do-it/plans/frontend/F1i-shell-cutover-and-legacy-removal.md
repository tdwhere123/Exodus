# F1i — 默认外壳切换与旧 ADE 外壳及 `components/ui/` 整包删除

| 状态    | 依赖    | 实现                                                                    | 评审                    |
| ------- | ------- | ----------------------------------------------------------------------- | ----------------------- |
| planned | F1a–F1h | AGY2/1 Hydrogen xhigh（默认切换）+ AGY2/1 Hydrogen high（纯删除与门禁） | `Neon high`（删净核对） |

**规范**：[product](../../specs/product.md) D21、D24、D29；[space-architecture §11–§12](../../ui-ux/space-architecture.md#11-结构守卫)；[DESIGN.md §1](../../ui-ux/DESIGN.md)；[plans §4.3](../README.md#43-纪律) 零兼容纪律。

## 目标

新 Space 外壳成为唯一默认入口。彻底删除 6 大旧 T3 巨石、旧 `apps/web/src/components/ui/` 整包、旧 90 KB `index.css`、淘汰主题与 `F1a–F1h` 登记的全部替代件（组件、状态、样式、路由、OpenVSX 主题导入、冗余内置主题、无用 i18n 键、只剩旧壳消费的依赖如无残留消费的 `zustand` 与专属旧测试）。界面语言收缩为中文与英文；原生编程线程前端使用方彻底清零，为 `B17` 解锁；确保 Electron 桌面壳与移动端主题脚本无回归。

## 范围内

- **默认入口切换与存续宿主原语迁移（`F1i1`，先于删旧）**：根路由指向新 Space 外壳，删除旧 ADE 路由树（`_chat` 布局及线程/草稿/新线程、`projects.$projectKey`、`threads.$environmentId.$threadId`、各旧设置子路由），保留并接入新外壳的路由（`pair`、`connect`、`connect-agent`、`approve-agent`），同步将保留路由及 `__root.tsx` 存续宿主模块（`auth/`、`clerk/`、`cloud/`、`desktop/`）对 `~/components/ui/*` 的最后引用迁移至 `exodus/ui/*`，确认全仓存续代码对旧 `components/ui/` 引用归零。
- **删除旧外壳、6 大巨石、旧 `components/ui/` 与退役能力（`F1i2`，纯机械删除单独提交）**：
  - 6 大旧巨石与旧原语：`ChatView`（含 `.logic`）、`ChatComposer` 外壳、`composerDraftStore`、`rightPanelStore`、`RightPanelTabs`、`RightPanelSheet`、`Sidebar` 与 `components/sidebar/`、`AppSidebarLayout`、`ThreadRouteView`、旧 `MessagesTimeline` 编排、**整包旧 `apps/web/src/components/ui/`**（新壳与全部存续模块已切换至 `apps/web/src/exodus/ui/`）；
  - 旧工具条与侧聊：`BranchToolbar*`、`GitActionsControl` 默认外壳、Side Chat 与 `useSideChat`/`SideThreadPane`；
  - 其他旧件与淘汰 Web 主题接线：旧 `CommandPalette`、旧 `SettingsPanels` 外壳、`closedViewStore`、`reopenClosedView`、`uiStateStore`、`threadSelectionStore`、旧欢迎页与 `FirstRunGate`、OpenVSX / VS Code 主题导入（`vscodeThemeImport.ts`）与旧 Web 主题接线（`apps/web/src/themePalette.ts` 等；**保持 `packages/shared/src/appearance/themePalettes.ts` 完整不删，避免破坏 `apps/mobile/src/lib/mobileTheme.ts` 与 `generate-uniwind-themes.mts`，留待二期移动端重塑**）；
  - 原生编程线程前端使用方：`ScheduledTasksSettings` 线程选项、`ThreadPullRequestsPanel`。
- **样式、i18n 与依赖收口**：删除旧 90 KB `index.css` 历史样式（只留精简入口导入 `exodus/ui/exodus.css` 与 Tailwind 基线，并收口 `:root` 旧 T3 兜底映射）；`gt generate` 剪除死键，locale 只留 `zh` 与 `en`；删除仅剩旧壳使用的依赖（含核实无活消费者后评估清掉 `zustand`）；删除废弃旧测试、改写有效测试。

## 范围外

- D24 次级能力域代码（已由 `F1h` 视图化，保留）；后端原生线程退役（`B17`）；视觉终验精修（`F2`）。

## 写入范围

`apps/web/src/`（被删文件与引用点）、`apps/web/src/routes/`、`apps/web/src/i18n/`、`apps/web/gt.config.json`、`apps/web/src/index.css`、`apps/desktop/`（若入口路由引用需同步）；单写者：`apps/web/package.json`、`pnpm-lock.yaml`、`scripts/ci/repository-structure-policy.json`（旧目录白名单大幅收紧）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围                                              | 内容与自绿检查                                                  |
| -------------- | ------ | ----------------------- | --------------------------------------------------------- | --------------------------------------------------------------- |
| Wave 1         | `F1i1` | AGY2/1 Hydrogen `xhigh` | 根路由、`__root.tsx`、保留路由与桌面入口核对              | 默认入口切换；核心旅程浏览器测试通过                            |
| Wave 2         | `F1i2` | AGY2/1 Hydrogen `high`  | 旧外壳、D 桶与 `vscodeThemeImport`（纯删除提交）          | 删除并修引用；`typecheck` 全绿                                  |
| Wave 3（并行） | `F1i3` | AGY2/1 Hydrogen `high`  | `index.css`、i18n、`gt.config.json`、依赖声明、结构白名单 | 样式/语言收缩与白名单收紧                                       |
| Wave 3（并行） | `F1i4` | AGY2/1 Hydrogen `high`  | 测试目录与全量快门禁                                      | 删旧测试、保留有效测试，跑 `pnpm build` + 桌面/移动主题兼容核验 |

## 关键事实与落点

- 开工前逐项核对 `F0R1`、`F0R2` 与 `F1a–F1h` 登记的“退场至 `F1i`”清单，零漏删。
- 清理主题时严格核实 `apps/mobile/scripts/generate-uniwind-themes.mts` 与 `MOBILE_DEFAULT_THEME_ID` 契约，避免破坏移动端构建。

## 验收

- `pnpm run knip:check:files && pnpm run knip:check:exports` 零未使用；`pnpm check:structure` 旧目录白名单清零或仅剩已登记 D24 存续项；构建产物不含旧 ADE 外壳模块。
- 核心旅程隔离浏览器测试全过（首次启动、Main、Room、Fork、后台工作与待处理、专业工作台、设置、空间切换）；Electron 桌面与移动端主题生成无回归。
- 分层快门禁 + `pnpm build`。

## 完成记录

（待填写）

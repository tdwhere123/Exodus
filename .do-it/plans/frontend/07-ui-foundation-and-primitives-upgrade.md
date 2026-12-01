# FE-07 — ui/ 设计底座、光学 Token 与浮层原语按新北极星升级

| 阶段                           | 依赖                      | 单写者共享文件                                                                         |
| ------------------------------ | ------------------------- | -------------------------------------------------------------------------------------- |
| Stage 2 · 北极星与设计底座重塑 | `FE-02`、`FE-05`、`FE-06` | `apps/web/src/ui/tokens.css`、`apps/web/src/ui/crate.css`、`apps/web/src/ui/icons.tsx` |

**规范与依据**：经 `FE-06` 拍板更新后的 [DESIGN.md](../../ui-ux/DESIGN.md)、[web-ui.md](../../../docs/internals/web-ui.md)、`frontend-design` + `frontend-engineering` skill。

## 目标

将 `FE-06` 拍板确认的升级版北极星设计标准一次性沉入 `apps/web/src/ui/**` 基础原语与语义 Token 层，使全站按钮、输入、表单行、页签、毛玻璃浮层、反馈空态与微动效在底座层达到高精度桌面软件质感。

## 范围内

- **语义色彩、字阶与光学 Token 升级（`ui/tokens.css`、`ui/crate.css`、`ui/theme.ts`）**：
  - 按 `FE-06` 定标结果精调 `Ember`（暖纸默认）、`Grove`、`Ocean` 与纯黑暗黑松绿四套主题的表面阶梯、文字主次对比度、细线边框混合透明度、毛玻璃（`ex-dropdown-glass`）光学参数、阴影曲率与圆角阶梯；
  - 校准六档字阶在中英文混排与代码字体（`Inter Variable` + `Noto Sans SC` + `JetBrains Mono Variable` + `LXGW WenKai Lite`）下的行高与基线对齐。
- **基础控件与表单原语精雕（`ui/primitives/*`、`ui/form/*`、`ui/navigation/*`）**：
  - 升级 `Button`、`Input`、`Textarea`、`Select`、`Switch`、`Checkbox`、`RadioGroup`、`Badge`、`Kbd`、`SegmentedControl`、`TabStrip`、`DocumentBreadcrumb`、`FormRow`、`FormSection`、`InsetGroup`、`AutosaveStatus` 的尺寸比例、图标间距、悬停/按下微反馈、焦点环与禁用态；确保同行混排严丝合缝。
- **Base UI 浮层、表面与反馈组件升级（`ui/overlays/*`、`ui/surfaces/*`、`ui/layout/*`、`ui/motion/*`）**：
  - 统一 `dialog`、`alert-dialog`、`popover`、`menu`、`tooltip`、`command`、`sheet`、`FloatingDetailsCard`、`FindBar`、`ComposerSurface`、`ComposerBanner` 的材质、内边距与入退场动效；
  - 升级 `empty`、`alert`、`skeleton`、`spinner`、`toast` 反馈原语，为全站提供安静克制、可直接替代裸 `<p>` 文本的标准状态表达；确保全部动效支持随时打断/反向并严格遵守 `prefers-reduced-motion`。
- **原语画廊压力态完善（`gallery/{UiCrateExhibit,UiCrateSections,FoundationExhibits}.tsx`）**：
  - 在 `/_gallery` 原语展区完整覆盖四主题、三档字阶、宽窄容器、超长中英/路径文本、错误/禁用/加载及 `reducedMotion` 状态。

## 范围外

- 新增第三方组件库或恢复旧 `components/ui/`；业务域具体页面拼装升级在 `FE-08`–`FE-18` 推进。

## 写入范围

`apps/web/src/ui/**`、`apps/web/src/gallery/{UiCrateExhibit,UiCrateSections,FoundationExhibits}.tsx` 及 `apps/web/test/ui/`。

## 关键源码事实

- `ui/**` 受 `web-ui-pure-boundary` 与 `siblingBudgets ≤ 12` 及 `oxlint-plugin-exodus` 零硬编码色值守卫约束，任何扩展须保持纯原语边界。

## 验收门禁

- `/_gallery` 原语与基础展区在四套主题、宽窄视口及中英文下达到 `FE-06` 拍板质感。
- Base UI Portal 层级、嵌套浮层防裁剪、Tab 键盘序、焦点回收、`Escape` 关闭与 `prefers-reduced-motion` 浏览器实测全部通过；对照 `FE-05` 确认毛玻璃与动效无渲染性能退化。
- 通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

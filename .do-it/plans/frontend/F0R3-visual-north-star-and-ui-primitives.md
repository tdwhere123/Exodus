# F0R3 — `exodus/ui/` 皮肤定标、四大招牌件与高保真视觉北极星样板

| 状态    | 依赖 | 实现                                                                                           | 评审                                                                     |
| ------- | ---- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| planned | F0R2 | **AGY1 Opus 5.5 `high`**（零读旧 T3 巨石代码，纯聚焦审美与四大招牌件，额度紧回退 `Neon high`） | 交叉看图审美 `Neon high` + **用户全屏真机拍板（放开 `F1a–F1h` 硬闸门）** |

**规范**：[DESIGN.md](../../ui-ux/DESIGN.md)（全文）、[ui-ux README §3–§4](../../ui-ux/README.md)、[space-architecture.md](../../ui-ux/space-architecture.md)（§10）、[design-taste-frontend](../../../.agents/skills/design-taste-frontend/SKILL.md)、[redesign-skill](../../../.agents/skills/redesign-skill/SKILL.md)、[soft-skill](../../../.agents/skills/soft-skill/SKILL.md)。

## 目标

在 `F0R1` + `F0R2` 搭好的纯净隔离积木箱上（**全程不读一行旧 T3 巨石代码，100% 算力投入视觉与微交互工艺**），把 Exodus 的视觉质感打磨到产品级高保真并锁死为全站 Golden Reference：

- 统一 `apps/web/src/exodus/ui/` 全部基础原语与 `exodus.css` 语义皮肤（浅色默认 **`Ember` 暖纸书房** + `Grove` / `Ocean` + **纯黑暗黑松绿 Sage**、`@phosphor-icons/react` 统一字重、离线中文字体层级、清透毛玻璃光学与三层动效）；
- 精雕决定全站档次的 **四大招牌件**（液态毛玻璃 Composer、`kokonut:ai-branches` 进化版智能分支轨道、T3 风格悬浮毛玻璃伴侣小卡、Open Vetta 外展凹弧 SVG 连接右栏）；
- 在真实 Vite 开发路由 `/_exodus/gallery/specimen` 产出可交互高保真北极星样板，涵盖空态方案 C、日常书房对话、伴侣小卡、精密工作台（嵌真 `@pierre/diffs` + `ChangedFilesTree`）与 12 位邻居透明 WebP 校准台，**经用户全屏实机验收并拍板后，解锁 `F1a–F1h` 并行拼装**。

## 范围内

1. **`exodus/ui/` 原语美学定标与 `exodus.css` 终校**：
   - 按 `DESIGN.md §2–§3` 统一 `exodus/ui/` 全部拆洗原语（按钮、输入、弹出层、菜单、对话框、提示、标签、滚动渐隐、空态、骨架屏、Toast）的圆角阶梯、1px 细线、无重影、聚焦环与 `:active scale(0.97–0.98)` 触感；
   - 统一 `@phosphor-icons/react` 在 `exodus/ui/icons.tsx` 的字重规范（`regular` / `duotone` / `fill` / `light`），零 Emoji；
   - 在四套主题下实测并校准正文 ≥ `10:1`、辅助文 ≥ `4.5:1` 对比度，核对 `Ember` 暖纸与 12 位暖水粉邻居的色温和谐度、纯黑暗黑下松绿强调色（`#82ba9c`）与径向柔盘（`--ex-avatar-backdrop`）观感。
2. **四大招牌件高定组件落盘（可被 `F1` 直接复用，零废码）**：
   - **① 液态毛玻璃浮岛 Composer**（`exodus/ui/surfaces/composer-surface/`）：基于 `F0R2` 拆出的 `ComposerSurface` / `ComposerBanner`，精雕滚动消息滑过底部的毛玻璃光学（`ex-surface-glass` + 暗黑 `inset 0 1px` 顶缘柔高光 + `ex-scroll-fade`）与暂停队列弹簧抽屉；
   - **② 进化版智能分支轨道**（`exodus/conversation/branch-rail/`）：以 `kokonut:ai-branches` 地铁图式 SVG 三次贝塞尔曲线分支树（主路实线高亮、Fork 优雅分叉、空心用户点/实心回复点、零 Worker）为骨架，结合 `F0R2` 抽出的 `rail-core` 视口跟踪与滚轮透传，叠加**上下边缘柔和渐变淡隐**、**靠近指针磁吸鱼眼放大与亮度梯度**以及 **`ex-dropdown-glass` 毛玻璃双行预览浮卡**；
   - **③ 悬浮毛玻璃伴侣小卡**（`exodus/ui/overlays/floating-details-card/`）：基于 `F0R2` 拆出的 `FloatingDetailsCard`，精雕 `280px` 内容贴合高度（`height: auto`）、`ex-dropdown-glass rounded-2xl`、宽屏自动停靠右上留白 / 窄屏自动退化 Popover、以及静息无框 `32px` 微行触感；
   - **④ Open Vetta 外展凹弧连接右栏宿主**（`exodus/space/connected-panel/`）：实现精确几何 SVG 外展凹弧连接页签（顶角 `8px` 凸弧 + 底角向外 `8px` 凹连接弧、`1px` 无缝盖住下方 `rounded-tl-xl border-l border-t` 卡片顶边、左留 `20px` 避让圆角）+ `motion/react` `layoutId` 丝滑滑块（拖拽缩放期间暂停 layout 动画防抖动）+ 窄屏底部 Sheet。
3. **高保真视觉北极星样板页**（`apps/web/src/exodus/gallery/specimen/`）：
   - 仅用 `exodus/` 积木箱的真组件（含真 `@pierre/diffs`、真 `ChangedFilesTree`、真 12 邻居透明 WebP、真本地字体、真 `motion/react`）组装 5 个高保真可交互场景：
     - **日常书房对话**（顶部极致清空、窄/宽导航槽、进化版智能分支轨道、液态毛玻璃 Composer、底角微图标簇、设置覆盖层）；
     - **空态 / 初见（方案 C）**（精巧居中 `half-body` + 居中问候 + 底部毛玻璃 Composer，支持切换 12 位邻居）；
     - **悬浮毛玻璃伴侣小卡**（宽/窄屏停靠与 Popover 自动切换）；
     - **精密工作台**（Open Vetta 外展凹弧连接右栏 + 真 `@pierre/diffs` + 三段式 Git + 活跃写者只读与三选一冲突条 + 专注模式）；
     - **12 邻居双构图验收台**（4 主题 × 多尺度透明去边与纯黑柔盘复核）。

## 范围外

- 真实后端业务订阅与 RPC 接线（`F1a–F1h`）；修改旧 T3 路由与旧 `components/ui/`（严格禁止）。

## 写入范围

- `apps/web/src/exodus/ui/`、`apps/web/src/exodus/conversation/branch-rail/`、`apps/web/src/exodus/space/connected-panel/`、`apps/web/src/exodus/gallery/specimen/`。
- 严格禁碰：`apps/web/src/components/`、`apps/web/src/index.css`、`apps/web/src/routes/_chat*`。

## 分片与并行计划

| 波次   | 切片    | 模型                                  | 独占写入范围                                                                                    | 内容与自绿检查                                                    |
| ------ | ------- | ------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Wave 1 | `F0R3a` | **AGY1 Opus 5.5 `high`**（回退 Neon） | `exodus/ui/`（全套原语定标、`exodus.css`、毛玻璃 Composer 与悬浮伴侣小卡壳）                    | 4 主题对比度审计 + 五态画廊全部原语真图渲染通过                   |
| Wave 2 | `F0R3b` | **AGY1 Opus 5.5 `high`**（回退 Neon） | `exodus/conversation/branch-rail/`、`exodus/space/connected-panel/`、`exodus/gallery/specimen/` | 进化版分支轨道 + Open Vetta 凹弧连接右栏 + 5 场景高保真北极星样板 |

## 关键事实与落点

- 本卡派发 Brief 明确限定上下文在 `DESIGN.md` + 三份前端技能 + `apps/web/src/exodus/` 干净积木内，**严禁让审美主笔扫描旧 `components/` 巨石文件**。
- 禁止自动编排 `cursor`；合流前在真实隔离 Vite 预览页由用户全屏体验并按反馈现场微调至拍板。

## 验收

- **交叉看图审美评审（必过）**：在隔离浏览器中导出 **4 主题（`Ember` 默认 / `Grove` / `Ocean` / `纯黑松绿`）× 1440px 宽屏 / 窄屏 × 5 场景** 真实截图，经 `Neon high` 对照 `redesign-skill` 六点审计零 P0/P1。
- **用户全屏拍板（硬闸门）**：用户亲自在隔离 Vite 预览页验证书房 → 精密工具气质、毛玻璃 Composer、进化版分支轨道、悬浮伴侣小卡、Open Vetta 凹弧右栏与方案 C 空态立绘并确认锁定。
- **结构与门禁**：`pnpm check:structure` 零违规（`exodus/` 零旧壳导入、零硬编码色值）、`pnpm typecheck`、`pnpm lint`、定向浏览器测试与旧 T3 路由无回归。

## 完成记录

（待填写）

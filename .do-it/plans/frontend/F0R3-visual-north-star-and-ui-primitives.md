# F0R3 — `ui/` 皮肤定标、四大招牌件与高保真视觉北极星样板

| 状态        | 依赖 | 实现                                                                                           | 评审                                                                     |
| ----------- | ---- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| in_progress | F0R2 | **AGY1 Opus 5.5 `high`**（零读旧 T3 巨石代码，纯聚焦审美与四大招牌件，额度紧回退 `Neon high`） | 交叉看图审美 `Neon high` + **用户全屏真机拍板（放开 `F1a–F1h` 硬闸门）** |

**规范**：[DESIGN.md](../../ui-ux/DESIGN.md)（全文）、[ui-ux README §3–§4](../../ui-ux/README.md)、[space-architecture.md](../../ui-ux/space-architecture.md)（§10）、[design-taste-frontend](../../../.agents/skills/design-taste-frontend/SKILL.md)、[redesign-skill](../../../.agents/skills/redesign-skill/SKILL.md)、[soft-skill](../../../.agents/skills/soft-skill/SKILL.md)。

## 目标

在 `F0R1` + `F0R2` 搭好的纯净隔离积木箱上（**全程不读一行旧 T3 巨石代码，100% 算力投入视觉与微交互工艺**），把 Exodus 的视觉质感打磨到产品级高保真并锁死为全站 Golden Reference：

- 统一 `apps/web/src/ui/` 全部基础原语与 `ui/tokens.css` 语义皮肤（浅色默认 **`Ember` 暖纸书房** + `Grove` / `Ocean` + **纯黑暗黑松绿 Sage**、`@phosphor-icons/react` 统一字重、离线中文字体层级、清透毛玻璃光学与三层动效）；
- 精雕决定全站档次的 **四大招牌件**（液态毛玻璃 Composer、`kokonut:ai-branches` 进化版智能分支轨道、T3 风格悬浮毛玻璃伴侣小卡、Open Vetta 外展凹弧 SVG 连接右栏）；
- 在真实 Vite 开发路由 `/_gallery/specimen` 产出可交互高保真北极星样板，涵盖空态方案 C、日常书房对话、伴侣小卡、精密工作台（嵌真 `@pierre/diffs` + `ChangedFilesTree`）与 12 位邻居透明 WebP 校准台，**经用户全屏实机验收并拍板后，解锁 `F1a–F1h` 并行拼装**。

## 范围内

1. **Wave 1–2（已完成初版基座，提交 `a865ac03`）**：
   - `ui/` 原语皮肤与 `ui/tokens.css` 四套主题对比度校准（`Ember` 默认 / `Grove` / `Ocean` + 纯黑松绿）；
   - 四大招牌件初版（液态毛玻璃 `ComposerSurface`/`ComposerBanner`、`SmartBranchRail`、`FloatingDetailsCard`、`ConnectedRightPanel` 凹弧页签）与高保真样板初版（含 T3 节奏输入框、英文推理强度/圆点、Markdown 预览/源码与 Google Canvas 光影蒙层）。
2. **Wave 3（`F0R3c` — 组件下沉可复用 + 六大产品级工艺精修，已全部与用户拍板锁定）**：
   - **核心工程原则（消除 `F0R3 ↔ F1` 重复劳动并彻底瘦身 CSS）**：不再把精雕组件留在 `gallery/specimen/` 里写局部假实现；所有精修组件按纯 props + `gt-react` + 局部精简样式下沉至 `apps/web/src/{ui,shell,space,domains/*}/`，`F0R3d` 样板只挂载真实组件并喂 fixture（将 3,590 行 `specimen.css` 瘦身至 `<400` 行并删除样板覆盖 CSS），`F1a–F1h` 直接写 `use*ViewModel` 接 `client-runtime` 投影与命令。
   - **① 字体/图标光学终校、去 AI 味底座与钢笔连写字标**（`ui/{theme,brand,navigation,form}/`）：
     - 规整 `ui/` 根目录（将主题文件收进 `ui/theme/`，保持 `ui/` 根目录 ≤12 同级），补充 `--ex-diff-*` 与 `--ex-graph-1…6` 语义 token；
     - 全面校准中英混排字体层级（Inter Variable + Noto Sans SC + JetBrains Mono Variable + LXGW WenKai Lite 基线、行高、字重、`tabular-nums`）与 `@phosphor-icons/react` 全站统一 `regular` 光学尺寸与文字对齐；
     - 新增手写钢笔连写 SVG 品牌标识 `ui/brand/ExodusWordmark.tsx`（方向 A 钢笔连写，产出 **A1 / A2 / A3 三版精选候选** 供用户现场挑选；`fill="currentColor"`，区分顶栏 `compact` ≤18px 与启动/关于 `display` ≥28px，零字体依赖）；
     - 新增三层页签原语与 ≥T3 Code 基准再精炼的表单原语：`ui/navigation/{SegmentedControl,TabStrip,tabOverflow}`（L2 24px 嵌槽分段控件、L3 28px 扁平文件页签）与 `ui/form/{FormRow,FormSection,InsetGroup,AutosaveStatus}`（细线行替代卡片叠卡片、默认自动保存、零自证废话与人造预览框）。
   - **② 真实 Space 切换 + 液体吸附（Liquid-Snap）自由组合 + L1 页签升级**（`shell/`、`space/{dock,connected-panel}/`）：
     - **初始仅一个「默认空间」（不设预设模板）**：新建空间的价值来自用户自由拖拽排布并**直接持久保持用户拖拽完毕后的布局**（默认空间同样可调整并保留，不可删除，随时可「恢复系统默认」）；
     - `SpaceLayout` 升级为 v2：`activity: { anchor: "interaction-target", extras: ViewGroup }`（彻底遵守 D30，空间永不绑死交互目标/会话），`resources` 支持最多 2 栏拆分；
     - `ShellTopBar` 挂载 `ExodusWordmark`（支持 A1/A2/A3 切换挑选）+ 真实 `SpaceSwitcher`（对接 `SpaceStore`）+ 右上通用 `ShellTrailingSlot`；
     - `space/dock/` 实现一期液体吸附系统（纯函数 `dockZones.ts` / `dockCommands.ts` + `useDockDrag` + `DockGhost` + `DragChip`：页签重排、活动区↔资源区移动、资源区内最多拆 2 栏；4px 拖起、28px/44px 磁吸滞回防抖、强调色 8% 填充 + 1px 描边弹簧变形预览、落位 220ms `bounce: 0.12`、拖拽期冻结凹弧动画、完整键盘/右键替代菜单）；
     - `space/connected-panel/` 补齐 L1 凹弧页签横向滚动渐隐、`⌄` 溢出菜单、`+` 添加视图池、删除冗余竖分隔线、统一 `regular` 图标字重、支持中键关闭与按资源类型分组（如多文件折叠为单一「文件 · N」L1 页签内嵌 L3 `TabStrip`），并接入 `ViewManifest.widthHint` 自动拉宽/收窄。
   - **③ Open Vetta 模式 Git 工作台 + Cursor 极简 Diff**（`domains/git/{diff-surface,changes,graph,commit-detail,workbench}/`）：
     - **统一 `DiffSurface`**（Cursor 极简高效风格，彻底替换 T3 蓝红大点 `[data-change-icon]`、过浓 50%/70% 增删底色与臃肿顶部 `ChangedFilesCard`）：全量改用 `--ex-diff-*` token（约 9%/12% 柔底、行号栏不染色、左侧 2px 色条）、28px 极简文件头（仅 `+N -M` 与 `A/D/R` 灰字母，常见 `M` 不标）、`rail / headers / none` 三态导航、统一复用于工作区/回合 Diff、`Git Changes` 右栏与 `Git Graph` Commit 详情；
     - **Open Vetta 模式 `GitWorkbench`**（只借交互与结构，零源码复制）：顶栏单一 L2 分段 `更改 N | 图谱` + 刷新；`更改` 子视图采用 CSS 容器查询宽度门控（`≥560px` 左栏分支条/自动增高提交框/三段文件列表 + 右栏单文件 `DiffSurface`，`<560px` 单栏点击拉宽或下钻）；`图谱` 子视图采用 `≥460px` 主从双栏（左栏 `本地 | 远程` + `全部分支 ∨` + Zed 泳道复用算法 `computeCommitLanes` 按行切片虚拟化 6 色提交图与分支胶囊；右栏可关闭 `CommitDetailPane`：上半完整 Commit Message/Hash/作者/时间/`…` 操作，下半文件树/平铺切换 + 单文件 `DiffSurface`）。
   - **④ 共享右侧悬浮毛玻璃卡槽位：伴侣卡内嵌自动化（类 Grok Bot）↔ 右上收件匣无缝切换**（`domains/relations/companion/`、`domains/work/{automation,inbox}/` 纯展示层）：
     - 伴侣卡去仪表盘化按频次重排（头部 → 模型+行尾上下文微环 → 当前项目 → 进行中 Worker → **「自动化 · N」折叠分组** → Skills 折叠行 → 人格只读 → `…` 菜单；移除与分支轨道重复的分支列表）；
     - 伴侣卡「自动化」分组为同一 Automation 权威投影按 `responsibleBotId` 过滤的呈现（允许就地暂停/恢复开关、待批准跳转与 `+ 新建` / 仅写入草稿的「让 Bot 帮我设置」；编辑/删除仍进管理视图）；
     - 删除左栏底部违规的「动态」未读点与三行堆叠（导航槽底角仅留唯一「设置」）；右上角放置安静的**收件匣小图标**（有待处理时角上亮暖点、仅后台运行显微灰环、悬停微展开胶囊显简短文案，**点击后在活动区右侧同一悬浮毛玻璃卡槽位切换展示 `等你处理 N | 动态` 浮卡，无缝替换伴侣小卡内容绝不重叠**）。
   - **⑤ ≥T3 Code 基准再精炼的设置页 & 类 ChatGPT 个人中心**（`domains/settings/` 纯展示层）：
     - 设置信息排布与密度以 T3 Code 为最低基准再精炼：全面使用 `ui/form/` 紧凑细线行与轻内嵌组，删掉所有 AI 味卡片套娃、人造预览框（主题改 4 枚双色色片，真界面实时即预览）、否定式/规格自证文案与冗余保存按钮；
     - **个人中心（「关于我」）**参考 ChatGPT 个人档案美学重塑：顶部极简编辑与 Google 登录状态、居中圆形大头像（支持 Google 头像与上传）+ 称呼 + `@handle`/邮箱、单行轻横向数据条（加入日期/相伴天数/连续天数/协作与累计 Token，未知显 `—`）、居中内联可编辑「关于我」自我介绍与沟通偏好（D07）、底部主题色圆点活动热力图（每天/每周切换）；保留「自动化与订阅」全局入口。
3. **Wave 4（`F0R3d` — 样板瘦身接线与用户终验拍板）**：
   - `apps/web/src/gallery/specimen/` 瘦身为纯 fixture 壳（直接挂载全部 `F0R3c` 生产组件，删除样板内重复的假 `TopBar` / 假导航槽 / 假 Git 与 `composer.css`/`workbench.css`/`settings.css`，将 `specimen.css` 从 3,590 行压缩至 `<400` 行）；
   - 补齐实机截图矩阵（含：A1/A2/A3 钢笔字标对比、真实空间切换与液体吸附拖拽、Open Vetta Git 更改+图谱+详情、Cursor Diff、伴侣卡↔收件匣同槽切换、≥T3 基准设置页与 ChatGPT 风格个人中心），经独立看图 QA 与用户全屏实机拍板（顺便选定 A1/A2/A3 字标）后解锁 `F1a–F1h`。

## 范围外

- 真实后端业务订阅、WS/RPC 命令接线与 `client-runtime` 投影绑定（`F1a–F1h`）；修改旧 T3 路由与旧 `components/ui/`（严格禁止）。

## 写入范围

- `apps/web/src/ui/`、`apps/web/src/shell/`、`apps/web/src/space/`、`apps/web/src/domains/conversation/branch-rail/`、`apps/web/src/domains/git/{diff-surface,changes,graph,commit-detail,workbench}/`、`apps/web/src/domains/relations/companion/`、`apps/web/src/domains/work/{automation,inbox}/`、`apps/web/src/domains/settings/`（纯 props 展示层）、`apps/web/src/gallery/specimen/`、`scripts/ci/repository-structure-policy.json`（仅在需要登记跨子域公开入口如 `AutomationRow.tsx` 时按单写者更新）。
- 严格禁碰：`apps/web/src/components/`、`apps/web/src/index.css`、`apps/web/src/routes/_chat*`。

## 分片与并行计划

| 波次            | 切片     | 模型                                  | 独占写入范围                                                               | 内容与自绿检查                                                                    |
| --------------- | -------- | ------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Wave 1（完成）  | `F0R3a`  | AGY1 Opus 5.5 / Neon                  | `ui/` 初版原语、`tokens.css`、毛玻璃 Composer、伴侣小卡壳                  | 已合入 `a865ac03`                                                                 |
| Wave 2（完成）  | `F0R3b`  | AGY1 Opus 5.5 / Hydrogen / Sol / Neon | `branch-rail/`、`connected-panel/`、`gallery/specimen/` 初版               | 已合入 `a865ac03`                                                                 |
| Wave 3a（先行） | `F0R3c1` | **AGY1 Opus 5.5 `high`**              | `ui/{theme,brand,navigation,form}/`、`ui/tokens.css`、`ui/icons.tsx`       | 目录规整（≤12）、字体/图标终校、钢笔字标 A1/A2/A3、L2/L3 页签与表单原语           |
| Wave 3b（并行） | `F0R3c2` | **AGY1 Opus 5.5 `high`** + Sol `high` | `shell/`、`space/{dock,connected-panel}/`、`spaceLayout` v2 / `spaceStore` | 真实单默认空间、拖拽持久化液体吸附（b 范围）、L1 溢出与 `+` 池；v1→v2 测试        |
| Wave 3b（并行） | `F0R3c3` | **AGY1 Opus 5.5 `high`** + Hydrogen   | `domains/git/{diff-surface,changes,graph,commit-detail,workbench}/`        | Cursor 极简 `DiffSurface`、Open Vetta 模式 `Changes \| Graph`、`commitLanes` 单测 |
| Wave 3b（并行） | `F0R3c4` | **AGY1 Opus 5.5 `high`**              | `domains/relations/companion/`、`domains/work/{automation,inbox}/`（展示） | 伴侣卡自动化分组 + 右上悬停微展开收件匣（同槽无缝替换伴侣卡、动态零打点）         |
| Wave 3b（并行） | `F0R3c5` | **AGY1 Opus 5.5 `high`**              | `domains/settings/`（纯 props 展示层）                                     | ≥T3 Code 基准精炼设置 + ChatGPT 风格个人中心（含 Google 登录态与圆点热力图）      |
| Wave 4（闸门）  | `F0R3d`  | AGY1 Hydrogen `xhigh` → Neon QA       | `gallery/specimen/`（纯 fixture 接线与删旧）                               | `specimen.css < 400` 行、全场景真机截图矩阵、`Neon high` 审计 + 用户拍板          |

## 关键事实与落点

- 本卡派发 Brief 明确限定上下文在 `DESIGN.md` + 三份前端技能 + `apps/web/src/{ui,shell,space,domains,gallery}/` 干净积木内，**严禁让审美主笔扫描旧 `components/` 巨石文件**。
- 禁止自动编排 `cursor`；合流前在真实隔离 Vite 预览页由用户全屏体验并按反馈现场微调至拍板。

## 验收

- **交叉看图审美评审（必过）**：在隔离浏览器中导出 **4 主题（`Ember` 默认 / `Grove` / `Ocean` / `纯黑松绿`）× 1440px 宽屏 / 窄屏 × 5 场景** 真实截图，经 `Neon high` 对照 `redesign-skill` 六点审计零 P0/P1。
- **用户全屏拍板（硬闸门）**：用户亲自在隔离 Vite 预览页验证书房 → 精密工具气质、毛玻璃 Composer、进化版分支轨道、悬浮伴侣小卡、Open Vetta 凹弧右栏与方案 C 空态立绘并确认锁定。
- **结构与门禁**：`pnpm check:structure` 零违规（`apps/web/src/{ui,shell,space,domains,gallery}/` 零旧壳导入、零硬编码色值）、`pnpm typecheck`、`pnpm lint`、定向浏览器测试与旧 T3 路由无回归。

## 完成记录

（待填写）

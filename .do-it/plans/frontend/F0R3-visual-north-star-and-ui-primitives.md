# F0R3 — `ui/` 皮肤定标、四大招牌件与高保真视觉北极星样板

| 状态        | 依赖 | 实现                                                                                                                                                                                   | 评审                                                                                                                                 |
| ----------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| in_progress | F0R2 | 协调者编排多模型接力：**Opus 5.5**（已完成 `F0R3c1` 底座与字标）→ **Neon**（审美构建/参照解构）→ **GPT-6.2 Astra / Sol**（高保真像素还原与代码质量精修）→ **Hydrogen**（样板接线瘦身） | **多模型交叉闭环**：`Neon` 看图审美解构 + `GPT-6.2 Astra/Sol` 像素还原与代码红线审计 + **用户全屏真机拍板（放开 `F1a–F1h` 硬闸门）** |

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

4. **Wave 5（`F0R3e` — 产品闭环组件补全、拉丁小写字标、桌面顶栏与多 Bot/Room 分场景实机演示）**：
   - **拉丁体小写手写 `exodus` 字标 + 统一 Worker 徽标 + 桌面顶栏平衡**（`ui/brand/`、`shell/`、`space/`）：
     - 在用户偏好 `A2` 方向的基础上迭代 **拉丁文古典手写小写 `exodus`** 三版精选候选（`l1` 文艺复兴秘书体斜体 _Cancellaresca_、`l2` 流畅拉丁连笔 _Cursiva_ / 小写化 A2 进化版、`l3` 人文书手体 _Antiqua_，并保留 `a2` 作对照）；
     - 新增全站唯一视觉权威 `ui/brand/WorkerAvatar.tsx`（统一中性圆角微盘 + Phosphor Worker 徽标 + 可选 `12px` 派发/责任 Bot 角标）；
     - `ShellTopBar` 左上角接管 `SidebarSimple` 导航折叠按钮（移除左栏多余空顶行），整条顶栏具桌面拖拽语义（`-webkit-app-region: drag/no-drag`），右上角为未来桌面窗口最小化/最大化/关闭按钮预留独立槽位与 `DesktopWindowControls` 控件（与收件匣以细微 `1px` 分隔隔开、收件匣悬停向左展开互不碰撞）。
   - **分组通讯录 + 三层未读/待处理/运行中 + 伴侣卡显式开关 + `BotConfigModal` + 新建弹窗**（`domains/relations/{contacts,companion,bot-config}/`）：
     - 通讯录按「邻居（主 Bot 置顶）」与「聊天室」两类轻分组（含组尾 `+` 新建入口、窄轨横线分隔）与三层双编码提醒（暖点阻塞事由 / 中性未读计数+真实最新消息摘要 / 静默旋转微环零数字）；
     - 伴侣卡显式接入 `WorkerAvatar` 展示活跃 Worker 与顶部「配置」按钮，新增同构 `RoomCompanionCard`；新增专属居中毛玻璃配置浮窗 `BotConfigModal`（基础与模型、项目准入开关、Skills 开关、人格只读安全阀与版本回退/重置、自动化、危险区）及统一玻璃风 `CreateBotModal` / `CreateRoomModal`。
   - **工具折叠轨迹 + 模型/换段/压缩交接条 + Room 协作 + Fork + Worker 只读子视图**（`domains/conversation/{trace,handoff,room,fork}/`、`domains/work/worker/`）：
     - 时间线接入生产级折叠工具轨迹 `ConversationToolTrace`、统一交接细线 `TimelineHandoffDivider`（段内切模型、切项目/重新开始可展开“本次带入了什么”、Pi 压缩）与回合变更胶囊 `TurnChangeCapsule`；
     - 补齐 `RoomHeader`（含显式伴侣卡开关）、`RoomRecipientBar`、`RoomDeliveryStrip`（逐收件人状态 + 单成员停止）、`ForkHeaderBar`（独立模型 + 「带回结论」）与 `WorkerDelegationCard` / `WorkerReadOnlyView`（Bot 代答署名与用户覆盖 + 仅用户可批的权限审批）。
   - **Git「工作副本（主工作区 / 独立副本）」选择器 + 双向联动 + 写者冲突条**（`domains/git/`、`domains/files/writer-status/`）：
     - 将 `git worktree` 转为直白「工作副本」选择器（`主工作区` vs `独立副本 · Worker / 分支`，悬停注明 `Git worktree` 路径），选中独立副本显示来源 Worker 与合并/清理动作条；
     - Diff / Commit / 文档面板统一提供 **`带入当前对话`**（只写入当前活跃 Composer 草稿引用，严守 D30）；补齐 `FileWriterBanner`（活跃写者只读柔和提示+停止/强编、外部变更三选一冲突条）与 `CommitDetailPane` 语言区时间格式修复。
   - **多 Bot / Room 分场景真实演示 + 全量产品规范核对清单**：在 `/_gallery/specimen` 不同 Bot 与 Room 聊天记录中分别演示上述全部能力（严守 `specimen.css < 400` 行），经 `@2x` 多模型交叉看图验收 + 全量门禁 + 逐条回查全部产品文档确认零遗漏后交付用户终审拍板。

## 范围外

- 真实后端业务订阅、WS/RPC 命令接线与 `client-runtime` 投影绑定（`F1a–F1h`）；修改旧 T3 路由与旧 `components/ui/`（严格禁止）。

## 写入范围

- `apps/web/src/ui/`、`apps/web/src/shell/`、`apps/web/src/space/`、`apps/web/src/domains/conversation/{branch-rail,trace,handoff,room,fork}/`、`apps/web/src/domains/files/writer-status/`、`apps/web/src/domains/git/{diff-surface,changes,graph,commit-detail,workbench}/`、`apps/web/src/domains/relations/{contacts,companion,bot-config}/`、`apps/web/src/domains/work/{automation,inbox,worker}/`、`apps/web/src/domains/settings/`（纯 props 展示层）、`apps/web/src/gallery/specimen/`、`scripts/ci/repository-structure-policy.json`（登记公开子域入口）。
- 严格禁碰：`apps/web/src/components/`、`apps/web/src/index.css`、`apps/web/src/routes/_chat*`。

## 分片与并行计划

| 波次             | 切片       | 模型                                                        | 独占写入范围                                                               | 内容与自绿检查                                                                    |
| ---------------- | ---------- | ----------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Wave 1（完成）   | `F0R3a`    | AGY1 Opus 5.5 / Neon                                        | `ui/` 初版原语、`tokens.css`、毛玻璃 Composer、伴侣小卡壳                  | 已合入 `a865ac03`                                                                 |
| Wave 2（完成）   | `F0R3b`    | AGY1 Opus 5.5 / Hydrogen / Sol / Neon                       | `branch-rail/`、`connected-panel/`、`gallery/specimen/` 初版               | 已合入 `a865ac03`                                                                 |
| Wave 3a（完成）  | `F0R3c1`   | AGY1 Opus 5.5 `high`                                        | `ui/{brand,navigation,form}/`、`ui/tokens.css`、`ui/icons.tsx`             | 已合入 `0eaa1a9a`（光学 token、钢笔字标 A1/A2/A3、L2/L3 与表单原语）              |
| Wave 3b（并行）  | `F0R3c2`   | **Neon**（初建）→ **GPT-6.2 Astra / Sol**（精修与代码审计） | `shell/`、`space/{dock,connected-panel}/`、`spaceLayout` v2 / `spaceStore` | 真实单默认空间、拖拽持久化液体吸附（b 范围）、L1 溢出与 `+` 池；v1→v2 测试        |
| Wave 3b（并行）  | `F0R3c3`   | **Neon**（初建）→ **GPT-6.2 Astra / Sol**（像素还原精修）   | `domains/git/{diff-surface,changes,graph,commit-detail,workbench}/`        | Cursor 极简 `DiffSurface`、Open Vetta 模式 `Changes \| Graph`、`commitLanes` 单测 |
| Wave 3b（并行）  | `F0R3c4`   | **Neon**（初建）→ **GPT-6.2 Sol / Neon**（交互与视觉精修）  | `domains/relations/companion/`、`domains/work/{automation,inbox}/`（展示） | 伴侣卡自动化分组 + 右上悬停微展开收件匣（同槽无缝替换伴侣卡、动态零打点）         |
| Wave 3b（并行）  | `F0R3c5`   | **Neon**（初建）→ **GPT-6.2 Astra**（对照标尺像素还原）     | `domains/settings/`（纯 props 展示层）                                     | ≥T3 Code 基准精炼设置 + ChatGPT 风格个人中心（含 Google 登录态与圆点热力图）      |
| Wave 3.5（精修） | `F0R3-P1`  | **Neon**（标尺拆解）+ **GPT-6.2 Astra / Sol**（还原+代码）  | 各单组件独占写域（按拆解清单逐组件精修）                                   | **单组件对照参考模板精修 + 前端代码质量红线审计**（先立标尺，逐项消除差距）       |
| Wave 4（组装）   | `F0R3d`    | **AGY2/1 Hydrogen `xhigh`**                                 | `gallery/specimen/`（纯 fixture 接线与删旧）                               | 挂载全部生产组件，`specimen.css < 400` 行，删净样板覆盖 CSS 与假组件              |
| Wave 4.5（终磨） | `F0R3-P2+` | **Neon**（整页看图审美）↔ **GPT-6.2 Astra / Sol**（精修）   | 命中优化项对应组件域（可跑 2–3 轮交叉打磨直至零 P0/P1）                    | **整页组装多轮交叉精修**（4 主题 × 宽/窄屏 `@2x` 实图）+ 全量串行门禁 → 拍板      |

## 精修方法论与硬性验收标尺（参考解构 → 单组件精修 → 整页多轮打磨）

> **编排纪律**：协调者只做拆解、定标、派发、交叉验收与统一测试/门禁把关，不越界直接手改业务代码；精修绝不靠“凭感觉调一调”，必须先立可核验标尺，再多模型轮替打磨。

### 1. 四步闭环流程

1. **Step 0 — 参考模板标尺拆解（Reference Deconstruction）**：
   - 精修任一组件前，必须先指定明确参考目标（见下表），并**从 6 个维度总结参考模板“究竟好在哪里”**，沉淀为逐条可核对的清单，禁止笼统评价：
     - **① 信息层级与密度**：主次字号/字重/透明度梯度、每行承载几条信息、隐藏了哪些低频噪声（如常见 `M`、零冗余分支列表）；
     - **② 光学质感与色彩克制**：底色/表面/细线/毛玻璃层次、主强调色克制比例、无过浓底色块与霓虹告警；
     - **③ 排版与图标光学对齐**：中英混排基线与行高、`tabular-nums` 数值对齐、Phosphor 统一 `regular` 字重与图标-文字视觉居中；
     - **④ 边界、留白与呼吸感**：外边距/内边距/行高节奏、`1px` 细线取代卡片套卡片、截断方向（如路径头部截断保文件名）；
     - **⑤ 交互态与微动效**：hover/focus/active/disabled/empty/error 全态清晰、悬停显操作、过渡干净无抖动；
     - **⑥ 反 AI 味红线**：零假预览框、零否定式/规格自证废话、零 Emoji/光晕/装饰性循环动画。
2. **Step 1 — 单组件精修与代码质量双审（Per-Component Polish）**：
   - 将每个生产组件逐一对照 Step 0 标尺分析差距、列出编号优化项，派发不同模型交叉落实（**Neon** 负责审美诊断与调性把控；**GPT-6.2 Astra `high`** 负责对照参考模板与清单的高保真结构/布局/像素还原；**GPT-6.2 Sol `high`** 负责精细交互修补与前端代码质量深审）。
3. **Step 2 — 整页组装与跨组件协调评审（Integrated Assembly Review）**：
   - `F0R3d` 将全部精修后的生产组件组装进 `/_gallery/specimen`（`specimen.css < 400` 行），在隔离浏览器以原生 `--force-device-scale-factor=2` 导出 **4 主题 × 宽/窄屏 × 全部核心与交互态**真实截图。
   - 对“拼在一起后的整体气场与接缝”做整页分析（顶栏字标↔空间切换↔右上收件匣↔同槽悬浮伴侣卡↔毛玻璃 Composer↔分支轨道↔凹弧右栏↔Git/Diff↔设置与个人中心），输出新一轮具体优化项。
4. **Step 3 — 多轮交叉打磨收口（Multi-Pass Cross-Model Refinement）**：
   - 允许针对整页实图发现的问题再执行 **2–3 轮交叉精修**（不同模型轮换挑刺与还原），直至视觉零 P0/P1 且前端代码质量门禁 100% 通过后，再交付用户全屏真机拍板。

### 2. 各组件参考模板映射表

| 组件 / 表面                | 参考目标（只借设计语言、交互结构与工艺标尺，零源码复制）                       | 核心要还原的“好在哪里”                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| 悬浮毛玻璃 Composer & 下拉 | T3 Code 原版 Composer                                                          | 通透毛玻璃折射、紧凑底栏节奏、1rem 硬切接缝零双层模糊、克制英文推理强度与圆点                                                   |
| 顶栏字标 & 空间壳层        | 独立出版书房字标 + Open Vetta 顶栏                                             | 钢笔连写手写感在 17px 仍清晰克制、顶栏右侧极安静、左下仅留设置、液体吸附零粘腻                                                  |
| L1 凹弧右栏 + Git 工作台   | Open Vetta `ActivityPanel` & `GitPanel`（`Changes \| Graph` + `CommitDetail`） | 外展凹弧无缝融合、`+` 视图池、560/460px 容器查询分栏、Zed 泳道复用紧凑提交图、右侧干净 Commit 详情与内嵌单文件 Diff             |
| 统一代码差异 `DiffSurface` | Cursor Diff 视图                                                               | 极低饱和柔和底色（~9%/12%）、行号栏不染色、2px 细边条、28px 极简文件头（隐藏常见 `M`、零蓝红大点）                              |
| 伴侣卡 + 自动化 + 收件匣   | T3 悬浮小卡 + Grok Bot 自动化 + 极安静收件匣                                   | 高频优先排序、行尾微环、`自动化 · N` 就地开关、右上角悬停微展开胶囊、点击无缝替换伴侣卡同槽位绝不重叠、动态零打点               |
| 设置页 & 个人中心          | ≥T3 Code 设置页基准 + ChatGPT 个人档案（用户附图）                             | 细线分组零卡片套娃、4 枚双色色片实时真预览、即时自动保存、居中头像/单行横向统计条（未知显 `—`）/内联关于我/底部主题色圆点热力图 |

### 3. 前端代码质量硬指标（与后端完全同权，绝不松懈）

每次单组件精修与整页精修都必须与审美检查**同步过关**（由 `GPT-6.2 Sol / Astra` 代码审查 + 自动化门禁守住）：

- **单一权威与纯展示边界**：所有 `F0R3` 生产组件保持纯 props + 明确回调，零私建全局 store、零硬编码假业务状态写死在组件内部、零跨子域违规导入（`web-domains-no-cross-domain-imports`）；
- **文件与函数粒度**：源文件 `<500` 行（硬上限 `800`），函数目标 `<50` 行（超 `80` 评审拆分），同级目录 `≤10`（硬上限 `12`），`specimen.css < 400` 行；
- **零样式债与零魔法补丁**：严禁 `tokens.css` 之外出现任何硬编码色值，严禁用 `!important` 互相覆盖掩盖布局缺陷，严禁把重复样式堆进全局 CSS；
- **React 19 / Compiler & 无障碍纪律**：零 `useMemo` / `useCallback`、零无 Hook 的 `use*`、零原生 `title` 属性、全量 `gt-react` 文案、完整键盘导航与 `prefers-reduced-motion` 支持；
- **真实测试与零死代码**：纯算法/几何/状态机（`spaceLayout` v2、`dockZones`/`dockCommands`、`commitLanes`、`commitAction`、`tabOverflow`）全覆盖单测，关键组件配测试，`vp fmt` / `vp lint` / `check:structure` / `typecheck` / `knip:check` / `build` 零错误零泄露。

## 关键事实与落点

- 本卡派发 Brief 明确限定上下文在 `DESIGN.md` + 三份前端技能 + `apps/web/src/{ui,shell,space,domains,gallery}/` 干净积木内，**严禁让审美主笔扫描旧 `components/` 巨石文件**。
- 禁止自动编排 `cursor`；合流前在真实隔离 Vite 预览页由用户全屏体验并按反馈现场微调至拍板。

## 验收

- **交叉看图审美评审（必过）**：在隔离浏览器中导出 **4 主题（`Ember` 默认 / `Grove` / `Ocean` / `纯黑松绿`）× 1440px 宽屏 / 窄屏 × 5 场景** 真实截图，经 `Neon high` 对照 `redesign-skill` 六点审计零 P0/P1。
- **用户全屏拍板（硬闸门）**：用户亲自在隔离 Vite 预览页验证书房 → 精密工具气质、毛玻璃 Composer、进化版分支轨道、悬浮伴侣小卡、Open Vetta 凹弧右栏与方案 C 空态立绘并确认锁定。
- **结构与门禁**：`pnpm check:structure` 零违规（`apps/web/src/{ui,shell,space,domains,gallery}/` 零旧壳导入、零硬编码色值）、`pnpm typecheck`、`pnpm lint`、定向浏览器测试与旧 T3 路由无回归。

## 完成记录

- **Wave 1–2（`a865ac03`）**：完成 `ui/` 四主题初版皮肤与四大招牌件初版。
- **Wave 3a（`0eaa1a9a`，Opus 5.5 `high`）**：完成 `ui/tokens.css`（`--ex-diff-*`、`--ex-graph-1..6`）、111 项 Phosphor 图标、钢笔连写 `ExodusWordmark` A1/A2/A3 三版、`ui/navigation/{SegmentedControl,TabStrip,tabOverflow}`、`ui/form/{FormSection,InsetGroup,FormRow,AutosaveStatus}` 与 `FloatingDetailsCard` 同槽位 140ms 柔和切换。
- **Wave 3b + `F0R3-P1` 单组件对照标尺精修 + `F0R3d` 样板瘦身 + `F0R3-P2` 两轮整页 `@2x` 真图交叉精修（Neon ↔ GPT-6.2 Astra / Sol）**：
  - 生产组件全面下沉：`shell/`（38px 顶栏钢笔字标 + 真实 `SpaceSwitcher` + 右上通用槽 + 左下唯一设置）、`space/`（`SpaceLayout` v2、v1→v2 迁移、单默认空间直接拖拽持久化、`dock/` 液体吸附与双栏拆分、`connected-panel/` L1 凹弧溢出/`+` 视图池/`Files · N` 分组）、`domains/git/`（Cursor 极简 `DiffSurface` + Open Vetta 模式 `GitWorkbench` `Changes | Graph` + `CommitDetailPane` + `commitLanes`）、`domains/relations/companion/`（高频重排伴侣卡 + 行尾微环）、`domains/work/{automation,inbox}/`（Grok 模式伴侣卡内嵌自动化 + 全局自动化与订阅 + 右上悬停微展开收件匣同槽无缝替换伴侣卡且动态零打点）、`domains/settings/`（≥T3 Code 细线设置页 + ChatGPT 风格个人中心含 Google 登录态与 52 周主题色圆点热力图）。
  - 样板瘦身：`specimen.css` 从 **3,590 行 → 379 行**，`workbench.css` 从 **636 行 → 136 行**，`settingsData.ts` 从 **451 行 → 119 行**，删净 4 份重复假实现与覆盖 CSS。
  - **独立真图 QA 两轮闭环**：Pass 1（Neon，25 张原生 `@2x`）检出 1 P0 + 9 P1 + 7 P2；Round 2（Astra + Sol 四路并修）全部清零；Pass 2（Neon，27 张原生 `@2x`）给出 **`APPROVE`**（0 P0 / 0 P1 / 0 控制台报错 / 0 断图 / 0 溢出）。
  - **全量门禁**：`pnpm check:structure`（0 错误、0 过期棘轮）、`vp run --filter @exodus/web typecheck`（通过）、`vp run knip:check:files` & `knip:check:exports`（0 死文件、0 死导出）、18 份单测 **140/140** 通过、4 组真实 Chromium 浏览器测试 **29/29** 通过、`vp run --filter @exodus/web build`（35.20s，0 画廊泄露）。
- **Wave 5（`F0R3e` — 产品闭环组件补全、拉丁小写字标、桌面顶栏、多 Bot/Room 分场景实机演示与全量产品文档查漏）**：
  - **字标、Worker 身份与桌面顶栏（`F0R3e1`）**：新增拉丁古典手写小写 `exodus` 三版精选字标（`L1 · Cancellaresca` / `L2 · Cursiva` 默认 / `L3 · Antiqua`，保留 `A2` 大写对照）、全站唯一 `ui/brand/WorkerAvatar`（中性圆角微盘 + 责任 Bot 角标）、左栏折叠按钮上移至顶栏左上、顶栏桌面拖拽语义与右上 `DesktopWindowControls`（`— □ ×`）预留槽，生产 `ExodusShell` 设置覆盖层改为仅覆盖活动+资源区保持左栏可见。
  - **分组通讯录、伴侣/房间卡与独立配置浮窗（`F0R3e2`）**：生产 `ContactsRail`（邻居+聊天室轻分组、窄轨横线分隔、生命周期优先 + 三层双编码提醒、暖色 `--ex-warning` 跨主题一致、房间右键/伴侣入口）、升级 `CompanionCard`（显式配置按钮 + `WorkerAvatar` 活跃任务）与同构 `RoomCompanionCard`、居中毛玻璃 `BotConfigModal`（基础与模型、项目准入开关、Pi 全局/项目 Skills 开关、只读人格安全阀含 Phosphor 折叠版本历史与回退/重置、自动化、危险区）及 `CreateBotModal` / `CreateRoomModal`（全 Base UI 原语 + 48×48 方形头像框）。
  - **工具轨迹、交接条、Room、Fork 与 Worker 只读层（`F0R3e3`）**：`ConversationToolTrace`、`TimelineHandoffDivider`（段内切模型/换段可展开「本次带入了什么」/Pi 压缩/章节）、`TurnChangeCapsule`、`SmartBranchRail` 章节与段边界刻度、`RoomHeader`（单行含协调者与显式伴侣开关）/`RoomRecipientBar`/`RoomDeliveryStrip`、`ForkHeaderBar`（独立模型+带回结论）/`ForkAnchorCard`、`WorkerDelegationCard` & `WorkerReadOnlyView`（720px 居中列、Bot 代答署名与用户覆盖、仅用户可批权限审批、等待态停止与重试）、`InboxCard`（拒绝/动态缺口/查看全部）与 `AutomationRow`（吊销/未绑定/历史缺口）。
  - **Git 工作副本与写者冲突（`F0R3e4`）**：`WorkspaceCopySelector`（`主工作区` / `独立副本 · Worker`，悬停标 `Git worktree` 路径 + 查看来源/合并/清理操作条）、Diff/Commit/Markdown 全资源统一「带入当前对话」、`CommitDetailPane` 语言区时间戳本地化、L3 `TabStrip` 活跃写者头像与 `FileWriterBanner`（只读+停止/解锁、外部改动三选一冲突）。
  - **多 Bot / Room 分场景样板与双重终审（`F0R3e5` + 交叉精修 + 全量产品规范核查）**：`Mira`（编码委派/工具轨迹/交接/Worker/工作副本）、`Ren`（需准入暖标/压缩/Fork/停止队列暂停条）、`Xi`（未读实文预览/无项目纯净书房）、`Ellis`（静默运行微环）、`架构评审室`（多人协作/收件人条/逐人投递/房间伴侣卡）均已接入 `/_gallery/specimen`，`specimen.css` 降至 **289 行**，441 条文案零缺漏中文翻译；同步消除 `DESIGN.md` / `ui-ux/README.md` / `space-architecture.md` 与 `F1a/e/f/g/h` 文档漂移并补齐 3 处 F1 计划卡衔接点。
  - **独立真图 QA（Pass 3 35 张 + Pass 4 20 张 + Pass 5 4 张复核）**：检出的中文误译、Room 顶栏/收件人对齐、760px 锚点、Worker 宽度与等待态停止、外观主题色片级联等全部 P1 清零（0 P0 / 0 P1 / 0 控制台报错 / 0 断图 / 0 溢出）。
  - **全量串行门禁**：`pnpm check:structure`（0 错误、0 过期棘轮）、`@exodus/web typecheck`（通过）、`knip:check:{files,exports}`（0 死文件、0 死导出）、**48 组单测与真实 Chromium 浏览器测试 287/287 全部通过**（含 `SpecimenPage.browser.test.tsx` 19/19）、`@exodus/web build`（28.40s，0 画廊泄露）。
  - **Wave 6（`F0R3f` — 锁定 `L2` 字标、右上统一控制簇、T3 `WorkLog` / 叠合 Workers、毛玻璃新建自动化与 Google Canvas `ActiveWriterVeil` 精修 + 3 份项目技能沉淀）**：
    - 锁定 **`L2 · Cursiva`** 小写拉丁字标并裁除未用字标路径；顶栏右上角统一收束为 **`[收件匣][伴侣卡][工作台（有项目/资源时）] | [— □ ×]`**（收件匣左滑不推移邻钮，Main/Room 会话顶栏统一 44px 极简无多余图标）；
    - `ConversationToolTrace` 全面改建于已拆洗的 T3 `WorkLog` 无框文字流（零卡片套框、零步骤“已完成”徽章堆砌、展开左 `1px` gutter）；新增 T3 叠合逻辑 `WorkerDelegationStack`（24×24 等宽叠合 `WorkerAvatar`、仅顶层附责任 Bot 角标、点击展开平滑行）；
    - 新增居中毛玻璃 `AutomationEditorModal`（伴侣卡 `+ 新建` 就地弹出并预填负责 Bot，彻底淘汰原始裸输入框），并同步统一「添加项目」弹窗毛玻璃内边距；
    - 恢复并沉淀生产级 Google Canvas 光影薄雾 `ActiveWriterVeil`（顶透下溶云雾 + 轻写者胶囊，遵守 `prefers-reduced-motion`），Markdown 文件头接入 `SegmentedControl` 与行内「带入当前对话」，移除空横条与调试按钮；
    - 上述全部工艺准则已同步写入 `.agents/skills/{design-taste-frontend,redesign-skill,soft-skill}/SKILL.md` 及 `DESIGN.md` / `ui-ux/README.md`；经 39 张 `@2x` 深度逐界面复审 + 6 张终核图全量清零（0 P0 / 0 P1 / 0 报错 / 0 溢出）。
  - **Wave 7（`F0R3g` — 动效/深组件架构治理、全 Portal 零穿模、T3 主题编辑器改造与 1920/1440/760 三视口实测）**：
    - **地基清理与可复用层沉淀**：新增 `apps/web/src/ui/motion/`（`motionTokens`、`RevealDisclosure`、`ExpandableSearch`、`HoverScatterStack`、`PortraitStage` + 预加载与破图降级）、`apps/web/src/ui/color-picker/`（独立 HSV/HEX/RGB 取色器）与 `apps/web/src/ui/navigation/DocumentBreadcrumb`（根治 `docs > sync-notes.md` 巨型字号回归）；`ConnectedTabControls`（`+` 与溢出菜单）与 `SpaceSwitcher` 全量迁移至 Base UI Portal（彻底消灭穿模/裁切）；修复 `ConnectedTabBar` 聚焦框封死凹弧底边与浅色明度对比；升级 `ui/tokens.css` 桌面与 1600px+ 六档字阶并全量联动三档字号缩放；校准浅色 `ActiveWriterVeil` 暖纸光雾可见度；
    - **左栏与聊天室体验重塑**：彻底移除 `ContactsRail` 行尾多余 hover `contact-inspect` 按钮，顶部加入弹簧展开 `ExpandableSearch`，放大并光学居中 `38px` `PortraitStage` 完整头肩头像，左栏拓宽至 `248px`；`RoomHeader` 与 `RoomCompanionCard` 支持 `+ 添加成员` 与右键成员头像/行直接设为/取消协调者、打开 Bot 设置、移出聊天室；
    - **对话工作流去生硬**：`ConversationToolTrace` 升级呼吸感分层与 `RevealDisclosure` 平滑多级披露；`WorkerDelegationStack` 采用 `30px` 圆形 `WorkerAvatar` + `HoverScatterStack` 悬停微散 + 清晰主副标题与克制语义色（`--ex-info` / `--ex-warning-text` / `--ex-error`）+ 展开内联批准动作；`TurnChangeCapsule` 去油腻灰胶囊化并支持平滑展开文件增删热力条；
    - **设置页实质化**：**外观**接入改造自 T3 Code 的实时主题编辑器（`ThemeWireframeCard` + `ThemeEditorDrawer` + `exodusThemeEngine`，简明/高级实时推导 `--ex-*` 对比度保底）；**模型与 Pi 运行时**支持按 Provider 折叠展开逐模型显隐/收藏/设默认/新增自定义模型，并刷新为最新主流模型目录（`Claude Opus 5.5 / Sonnet 5.5 / Haiku 5.5`、`GPT-6.2 Astra / Sol`、`Gemini 4 Neon / Hydrogen / Carbon`、`Grok 4.6`、`DeepSeek V4.1 Flash`、本地 Ollama，运行时由 Pi 动态拉取）；**空间与视图**升级为应用商店式 6 卡视图插件目录；
    - **技能与路线沉淀**：将深组件自包含、动效解耦、全 Portal 浮层与 [UI-Vault](https://github.com/tdwhere123/UI-Vault) 对话流组件采用路线写入 `.agents/skills/{design-taste-frontend,soft-skill,redesign-skill}/SKILL.md` 及 `DESIGN.md` / `F1b/e/f/h`；全程由 `Gemini 4 Neon (high)` 编排实施，零消耗 Astra 额度；
    - **全量串行门禁与三视口真图核查**：`check-repository-structure`（0 错误）、`@exodus/web typecheck`（0 错误）、`vp lint`（535 文件 0 错）、`vp fmt --check`（580 文件通过）、新架构全套 136 测试文件 / 1,181 项单元与 Chromium 浏览器测试全绿、`@exodus/web build`（26.93s，0 画廊泄露）；完成 `1920×1080` / `1440×900` / `760×900` 实图巡检并修复模型「最新」译文与主题浮层对比度两项微瑕。
  - **Wave 8（`F0R3h` — 实机五项体验精修：回归 T3 无框单色 WorkLog、项目文件目录树、Fork 底部贴合浮栏、Room 投递头像聚合与临时 Worker 统一对话流）**：
    - **工具轨迹回归纯粹 T3 Code `WorkLog`（`ConversationToolTrace` + `WorkLog`）**：彻底移除展开步骤的米色边框卡片、左侧彩条与工具彩色图标，改回单色 `--ex-text-muted` 图标（`Eye` / `PencilSimple` / `TerminalWindow` / `Brain` / `MagnifyingGlass` / `Robot`，仅报错标 `--ex-error`）、T3 动词+目标简洁表述与画布直出 `ms-7` 无框等宽输出；并在 `WorkLogLine` 阻止鼠标左键点击触发 `<div role="button">` 的 Chromium `:focus-visible` 外框（保留键盘 Tab 焦点环）；
    - **文件视图根治空白并补齐项目文件夹树（`SpecimenFilesExplorer` + `projectFiles`）**：修复切换工作副本或打开无 patch 文件时显示空白 `<pre>` 的根因；在 `ConnectedRightPanel` 的 `文件` 视图中新增可折叠 `204px` 项目目录树（`docs/`、`src/contacts/`、`src/sync/`、`test/contacts/`、`package.json`）联动 `TabStrip` 与单一折叠按钮，Markdown（预览/源码 + `ActiveWriterVeil`）与带行号代码查看器均始终渲染完整内容；
    - **Fork 控件移至 Composer 贴合浮栏（`ForkHeaderBar` + `ForkComposerBanner`）**：顶部 `ForkHeaderBar` 瘦身为与普通会话一致的 `44px` 简洁栏（`Ren / ⑂ 分支名`，去除顶部冗余模型与按钮）；将「返回主线 / 带回结论」收进与暂停队列同套语法的 `ComposerBanner.Attachment` 毛玻璃贴合浮栏，紧贴 Composer 上缘；
    - **Room 多成员投递头像聚合展开（`RoomDeliveryStrip`）**：多人投递默认以 `HoverScatterStack` 叠合展示 Bot 头像与聚合状态摘要（`4 位成员 · 1 个进行中 · 1 个失败 · 1 个核对中`），点击通过 `RevealDisclosure` 平滑展开各成员状态及「停止 / 重试」操作；
    - **临时 Worker 全面统一为 Bot 对话流（`WorkerReadOnlyView` + `WorkerDetail`）**：彻底告别表单式只读页与未翻译英文，复用与 Bot 对话完全一致的 `44px` 顶栏、`740px` 居中时间线（委派气泡 + 同款 `ConversationToolTrace` + 对话式细节问答/细线权限审批卡 + `ChatMarkdown` 结论 + `TurnChangeCapsule`）以及与 Composer 同宽同材质的底部毛玻璃只读 Dock，并全量补齐 `specimen.zh.json` 精确 `gt-react` 哈希译文；同步将五项准则沉淀至 `.agents/skills/design-taste-frontend/SKILL.md`。
  - **待用户拍板**：保持 `in_progress`，预览服务 `http://localhost:4179/_gallery/specimen` 持续在线，待用户实机体验确认后正式置 `done` 并放开 `F1a–F1h`。

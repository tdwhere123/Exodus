# Zone 03｜右侧双面架构：零冗余伴侣信息卡 + 440px IDE 工作区面板

> **单区作战规范（自包含完整上下文）**：本文件自包含右侧 **V4 双面架构**——**面 A（浮于中央右上角、随内容贴合高度的 `272px` 零冗余伴侣信息卡：薄荷雾 chrome 底、居中磁吸头像舞台与悬停名称变 `记忆`、活跃优先左移 `连接器` 停靠栏、克制 `6px` 语义圆点 `工作与委派` 列表、紧凑底栏 `Skills` / Room 协调者与成员）** 与 **面 B（全高 `440px` 两行顶栏右侧 IDE 工作区面板：Lucide `14px` 图标+文字 `文件` / `预览` / `更改` 标签 + `32px` 统一上下文条 + 折叠 Diff / 筛选文件树 / 多文件只读预览 + 极简启动页 `打开面板`）** 的共生/互斥状态机、统一顶栏双开关、身份块迁移与诚实接线边界。
> **分支轻轨衔接**：原宽卡内嵌 SVG 拓扑图已移出面 A，瘦身后的隐藏式分支轻轨（`left-branch-rail`）迁至中央主区左侧边缘（由 Zone 02 / Task 2 负责）。
> **权威来源**：[ux-ui-design.md](../ux-ui-design.md) §9、§10、§11；[visual-spec.md](../visual-spec.md) §3.4、§5–§7（2026-11-20 V4 修订）；[ui-components-and-api-reference.md](../ui-components-and-api-reference.md)；状态与恢复合同见 [core-architecture.md](../../specs/core-architecture.md) §3.1、§7、§8。

---

## 1. 顶栏双开关、双面共生/互斥与身份块迁移

### 1.1 已确认产品决策 (Confirmed)

- **中央 `48px` 顶栏右上角双图标开关**（`gap: 4px`，`32×32` 点击热区，`28×28` `8px` 圆角 `--ex-selected` 激活胶囊，Lucide `16px` `strokeWidth={1.5}`）：
  1. **`UserRound`**（`[data-action="toggle-session-card"]`，`aria-pressed`）→ 开关 **面 A（伴侣信息卡）**（仅在 Bot/Room 对话路由显示）。
  2. **`PanelRight`**（`[data-action="open-right-panel"]`，`aria-pressed`）→ 开关 **面 B（右侧 IDE 工作区面板）**。
- **双面共生 vs 后开优先互斥（`useRightSurfaceLayout`）**：
  - 默认态：桌面宽屏（`≥1280px`）默认打开面 A（`sessionCardOpen: true`）、关闭面 B（`rightPanelOpen: false`）；`<1280px` 默认双关。
  - 计算 `mainW = viewportW - railW - (rightPanelOpen ? rightPanelWidth : 0)`：
    - **`mainW ≥ 1128px`**：面 A 与面 B 允许同时开启并存；
    - **`mainW < 1128px`**：**后开者胜**，另一面转入 `suspended` 暂隐态；关闭当前打开面时自动恢复被暂隐的另一面（如打开 IDE 面板时小卡自动暂隐，关闭 IDE 面板后小卡自动恢复）。
  - **宽屏让位与窄屏降级**：`≥1280px` 且面 A 打开时，中央阅读流、Composer 与分支提示条平滑让出右侧留白（`padding-right: 304px`），使 `272px` 小卡稳居开放留白中，绝不遮挡正文；`<1280px` 时面 A 降级为带 `--ex-shadow-overlay` 阴影的浮层（`[data-card-overlay="true"]`，支持 `Esc`、外部点击或选中委派项后收起）。
- **身份块迁移规则**：
  - **面 A 打开时**：中央顶栏去除重复头像（仅保留 `15px/600` 标题与轻量副标），由面 A 顶部居中舞台展示完整大尺寸磁吸头像。
  - **双关 或 仅面 B（IDE 面板）打开时**：中央顶栏平滑展示 `24px` Bot/Room 光球 + `15px/600` 名称（悬停/聚焦交叉淡换为 `记忆`）+ 轻副标（`主线对话` / `N 位成员`）+ 有 Worker 时的紧凑 `N Worker` 芯片（点击打开面 A），并保持右键菜单可用。

---

## 2. 面 A｜零冗余伴侣信息卡（`[data-session-card="true"]`）

### 2.1 容器几何与四段式结构

- **几何**：绝对定位于中央舞台右上角（`top: 8px; right: 16px`），**固定宽度 `272px`**，**高度随内容贴合（`height: auto`，`max-height: calc(100% - 24px)`）**——绝不拉满整屏留出空洞。
- **材质**：`--ex-surface-chrome` + `1px solid var(--ex-border)` + `14px` 圆角（`--ex-radius-card`）+ 极轻环境边影（`<1280px` 浮层态切 `--ex-shadow-overlay`）。各分区以通栏 `1px solid var(--ex-border)` 细线分隔，**严禁重复渲染 `记忆` 区块、`默认模型` 或重复 `工作区` 行**。

### 2.2 分区 ①：居中磁吸身份舞台（`identity-stage.tsx`）

| 场景 | 主位光球 | 磁吸吸附簇 | 名称、记忆与右键交互 |
| --- | --- | --- | --- |
| **1 对 1 Bot** | 居中 `52px` 哑光印象派油画 `BotOrb` | 右肩紧贴 `22px`（第二枚 `20px`）虚线 `WorkerOrb`，`2px` 切割环匹配 `--ex-surface-chrome`；`>2` 收拢为 `+N`；悬停/聚焦扇开并显示短名，点击直切中央 Worker 只读视图 | 球下 `7px` 居中 `13.5px/600` 名称，悬停/聚焦平滑交叉淡换为 `记忆` → 打开 `MemoryPopover`（不再设独立 `记忆` 行） |
| **Room 协作** | 居中行左侧 `46px` Coordinator / 聚焦 Bot 光球（附 `16px` 罗盘徽标）+ 右肩 `20px` 虚线 `WorkerOrb` | 间隔 `10px` 排列 `30px` 磁吸重叠成员簇（`margin-left: -8px`，悬停扇开） | 球下 `7px` 居中 `13.5px/600` Room 或聚焦 Bot 名称（悬停→`记忆`）；聚焦单成员时附轻量 `全部` 复位胶囊 |

- 任意 Bot 光球右键均打开 `BotContextMenu`，锚定于头像**右下方且绝不遮挡头像本体**，`Esc` 仅关菜单。

### 2.3 分区 ②：活跃优先左移连接器停靠栏（`connector-dock.tsx`）

- **标题行**：左 `连接器`（`11px` 次级弱化）+ 右 `配置 ›` 按钮（打开 Mint Mist 配置浮层，按 Bot/Room 独立开关已授权连接器）。
- **核心交互（`activeFirst` 活跃左移）**：
  - 已启用的连接器排成单行停靠栏（`Gmail` / `GitHub` / `Notion` / `Calendar` 纯几何内联 SVG 图标，零 Emoji、零外链、全 `--ex-*` 语义色），尾端附 `22×30px` 虚线 `+` 配置入口。
  - 当任一连接器处于 `status === 'active'`（如 `Gmail · 读取中`）时，**自动通过 FLIP 平滑滑移至最左侧 0 号槽位**，展开为 `--ex-surface-raised` 松绿描边胶囊（`[图标] Gmail · 读取中` + 轻呼吸 `--ex-accent` 圆点），其余连接器退居右侧 `30×30px` 静息图块；遵循 `prefers-reduced-motion: reduce`。
- **诚实来源边界**：`mock_unwired` 预览模式在配置浮层显式标注 `模拟预览 · 待接 DSH MCP` 并支持点击图块或开关验证活跃左移；`live` 模式诚实展示 `暂未接入 DSH 连接器`，绝不伪造活跃工具。

### 2.4 分区 ③：`工作与委派`（零橙色满底告警框）

- 由 `branch-view-models.ts` 驱动真实活跃/近期 `Worker` 与同身份 `Fork` 列表，每行 `30px` 高、透明底、图标引导、悬停铺 `--ex-selected`：
  - **运行中 Worker**：`CircleDashed`（`13.5px`，微旋，`--ex-accent`）+ 标题 + 右侧 `执行中`。
  - **等待确认 / 失败 / 核实中 Worker**：采用**完全相同的平静透明行**，仅在左侧图标位渲染 **`6px` 语义圆点**（`waiting_user` 柔和赭石 `--ex-status-waiting-icon` / `failed` 朱红 / `unknown` 中性灰）+ 清晰 `--ex-ink` 标题 + 右侧静默 `等待确认 ›` / `执行失败 ›` / `核实中 ›`——**严禁使用橙色或桃色满底告警盒**。
  - **Fork 分支**：`GitBranch`（`13.5px`）+ 分支标题 + 右侧 `Fork`。
- 点击任意 Worker 或 Fork 行立即调用 `onSelectBranchView`，驱动中央主区切入只读 Worker 执行视图或可续聊 Fork 视图；悬停 Worker 行与顶部磁吸 `WorkerOrb` 双向联动。

### 2.5 分区 ④：底部紧凑能力行

- **1 对 1 Bot**：仅保留单行 `[Sparkles] Skills` → 右侧 `3 项已启用 ›`（`mock_unwired` 点击展开标注 `模拟预览 · 待接 DSH Skills` 的轻量浮层；`live` 诚实展示 `暂未接入 ›`）。
- **Room 协作**：`[Compass] 协调者` → `<协调者名称>`（点击复位全员视图）+ `[Users] 成员` → `<N> 位 ›`（点击展开轻量成员切换浮层）。

---

## 3. 面 B｜440px 两行顶栏右侧 IDE 工作区面板（`[data-right-panel="true"]`）

### 3.1 尺寸、调宽与零冗余两行顶栏

- **尺寸与弹性调宽**：默认宽 **`440px`**（`--ex-right-panel-default: 440px`、`RIGHT_PANEL_DEFAULT = 440`），左侧 `1px` 弹性分隔线支持 `320px – 60vw` 拖拽与越界橡皮筋回弹，双击复位 `440px`；`<960px` 降级为固定覆盖抽屉 `[data-overlay="true"]`。
- **Row 1（`44px` 顶栏）**：
  - 左侧：T3 Code 风格 Lucide `14px`（`strokeWidth={1.5}`）**图标 + `12px` 文字标签**——`[Folder] 文件`、`[Eye] 预览`、`[GitCompare] 更改`（有变更时附等宽数字计数如 `3`；激活态铺 `--ex-selected` `7px` 圆角底与 `--ex-ink` 字重 `500`）。
  - 右侧：`RefreshCw`（激活视图时显示）、`Maximize2`/`Minimize2`（当前宽度与 `60vw` 切换）、`X`（`26×26` 紧凑按钮）。
- **Row 2（`32px` 统一上下文条，仅在激活具体 Tab 时显示，彻底杜绝四层叠头）**：
  - **`更改`**：左 `[FolderGit2] <Bot/Room> · <工作区>` + 等宽分支胶囊；右 `对比 origin/main` + 等宽 `+128 -46` + 全部展开/折叠切换按钮。
  - **`文件`**：左内联 `搜索文件...` 实时筛选输入框；右当前文件精简路径面包屑。
  - **`预览`**：多文件打开时展示可关闭的多文件标签带，单文件展示当前路径；右 `只读快照` 徽标。

### 3.2 交互主体视图与诚实接线合同

- **未选 Tab 启动页（`activeTab === null`）**：居中呈现极简 `打开面板` 列表（`文件 F` / `预览 V` / `更改 D`），支持快捷键与方向键直达。
- **`mock_unwired` 预览模式**：
  - **`更改`**：可折叠文件 Diff 手风琴卡片（点击文件头展开/收起、双列旧/新等宽行号槽、薄荷绿/淡玫瑰语义 token 差异底色、单文件 `打开预览` 跳转图标、底栏诚实标示 `模拟预览 · 只读 Diff · 无伪回滚`）。
  - **`文件`**：可筛选、可折叠工作区目录树（`M`/`A` 轻量标记与行数/体积信息，点击任意文件直开右侧 `预览` Tab，底栏标示 `只读工作区树 · 点击查看预览`）。
  - **`预览`**：多文件标签 + 清晰只读代码/Markdown 预览（零脚本执行、零外部网络请求）。
- **`live` 实时模式**：诚实展示 `当前未接入实时工作区文件/Diff 投影`，零虚构文件树、零假变更计数、零伪回滚按钮；背景事件绝不自动展开右栏或抢占当前 Tab。

---

## 4. 状态合同与核心代码地图

- **真实事实驱动**：节点与委派状态严格来自 Host `WorkItem`/`Attempt` 与 DSH 事件；Room 受限结果不经标题/摘要旁路泄密；`unknown_pending_reconcile` 先核实回执再重试；Composer Stop ≠ WorkItem 取消 ≠ 全局紧急停止。
- **核心代码地图（`packages/native-client/src/client/shell/`）**：
  - 双面布局与调宽：`right-surface-layout.ts`、`route-state.ts`、`panel-resize.ts`、`app-shell.tsx`、`center-topbar.tsx`
  - 面 A 伴侣信息卡：`session-branch-card.tsx` / `.css`、`identity-stage.tsx` / `.css`、`connector-dock.tsx` / `.css`、`branch-view-models.ts`、`bot-context-menu.tsx`、`memory-popover.tsx`
  - 面 B IDE 工作区面板：`right-panel.tsx` / `.css`、`ide-workbench-views.tsx`、`ide-workbench.css`、`ide-preview-fixtures.ts`
- **未接通边界 (`NOT_VERIFIED`)**：实时 DSH MCP 连接器状态/开关、实时 DSH Skills 发现列表、实时工作区文件树与 Git Diff 投影、以及实时 WorkItem 取消/迟到回执对账均待 Host/DSH 联调；`live` 模式绝不伪造演示数据。
- **跨区衔接**：[Zone 01](01-shell-and-left-rail.md) · [Zone 02](02-center-chat-and-identity.md) · [Zone 04](04-composer-and-queue.md) · [Zone 05](05-room-collaboration.md) · [Zone 06](06-profile-memory-and-settings.md)。

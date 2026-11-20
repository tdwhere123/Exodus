# Zone 02｜中央对话流、身份迁移与记忆浮层

> **单区作战规范**：本文件自包含中央视图（`Bot Main` / `Bot Fork` / `Worker` 只读）、与右栏分支图的双向联动、身份块迁移与 `记忆` 浮层、Turn 过程折叠、富表达与块级操作的全部契约。
> **权威来源**：[ux-ui-design.md](../ux-ui-design.md) §5、§6（记忆部分）、§8；[visual-spec.md](../visual-spec.md) §4、§6、§7.3；[ui-components-and-api-reference.md](../ui-components-and-api-reference.md)（中央视图章节）；对象与上下文合同见 [core-architecture.md](../../specs/core-architecture.md) §4、§6。

---

## 1. 中央三类视图与右栏同步规则

### 1.1 已确认产品决策 (Confirmed)

| 视图类型 | 中央显示内容 | 输入、控制与返回边界 |
| --- | --- | --- |
| **Bot Main** | 该 Bot 唯一连续私聊，以正式消息为主 | 正常聊天输入；后台独立 `Worker`/`Fork` 不占用 `Main` 输入 |
| **Bot Fork** | 同 `botId` 的独立执行会话、工具过程、分支对话与结果 | 可在分支内继续对话；顶部显示会话名 + `返回原对话`（回到原 Main 或 Room）；**不成为第二个持久 Bot** |
| **临时 Worker** | Task Brief、真实委派消息、完整工具/进度/回执与产出结果 | **严格只读，不设向 Worker 聊天的 Composer**；停止由 Host 工作控制承担；补充要求回原发起对话 |

- **中央 ↔ 右栏分支图唯一同步契约（CRITICAL）**：
  - 点击右栏「工作」Tab 毛玻璃纯图形分支拓扑图中的任意 `Main` / `Bot Fork` / 委派 `Worker` 节点时，**直接切换中央主区**进入对应的 `Main`、`Fork` 或只读 `Worker` 视图（详解见 [Zone 03](03-right-panel-and-work-tracks.md#3-下部区域纯图形多泳道拓扑图--非活跃分支毛玻璃变暗直显文字2026-11-20-确认定稿)）。
  - **右栏绝不复制第二个迷你聊天框**。右栏负责全局轨道、拓扑与节点定位，中央主区是对话与执行正文的唯一阅读与交互舞台。
  - 进入 `Bot Fork` 或只读 `Worker` 后，中央顶部显示**当前会话名称**与明确的 **`返回原对话`** 按钮（不把会话名称与 `WorkItem` 任务标题混为一字段）。点击 `返回原对话` **完整恢复原消息锚点、滚动位置、草稿与右栏状态**；原来源不可访问时提示真实原因并保留可用工作控制，不私自迁移受众。
- **零副作用浏览**：查看、切换视图、展开工具过程或滚动历史**绝不唤醒模型**；离开分支不停止运行中的工作；结果回收不合并两个可写 Session。
- **Worker 补充路由**：对只读 `Worker` 的补充或变更需求必须回到原发起 `Bot Main` 或 `Room`，携带原 `workItemId` 引用并明确处理 Bot——**不得一律跳转去 `Main`，也不因 Room 换了 `Coordinator` 而私自改派负责人**。

### 1.2 消息排版、左侧隐藏分支细轨、Turn 过程折叠与内联委派行

- **已确认消息外观（2026-11-20 精修定稿）**：
  - 中央阅读区底色采用纯白 `--ex-center-surface`（`#FFFFFF`；`--ex-canvas` `#FAFCFB` 保留给右栏与壳层），阅读列最大宽度 `640px` 居中（`--ex-lane-gutter` 宽屏 `48px`，`<720px` 收为 `20px`），轮次间距 `20px`，段落间距 `10px`，正文墨色 `--ex-ink-prose`（`#18211D`）。
  - **用户消息**：右对齐轻气泡 `bubble-user`（`#E2F0E7`），正文 `13.5px / 1.68`，内边距 `8px 13px`，圆角 `16px 16px 6px 16px`，最大宽度 `min(78%, 480px)`。
  - **Bot 消息**：左对齐、**无常规气泡**，正文 `13.5px / 1.68`。**Main 与 Fork 视图完全去掉头像与左侧头像留槽**，正文直接贴齐 `640px` 阅读列左沿；支持段落、标题、列表、文楷引用块（`LXGW WenKai`，可关）、表格、代码块（`surface-sunken`）、数学公式、图片与文件。
  - **Room 发言人头部**：仅在换人时渲染一行（`24px` 头像 + `12.5px / 500` `identity-ink` 姓名，间距 `6px`）；同发言人连续消息省略头部（间距 `8px`）；去掉正文可见 `seq N`，改挂 `data-seq` 属性与 `title` 提示。
  - **居中时间戳**：首条消息前以及相邻消息间隔 `≥10 分钟` 时显示居中时间戳（`11.5px`、`--ex-ink-tertiary`、`tabular-nums`、上下 `12px` 留白，如「今天 21:39」「11月18日 09:02」）。
  - **悬停操作行**：Bot 消息下方 `24px` 轻量操作行（默认 `opacity: 0`，hover 或 `focus-within` 140ms 显露）：复制（`14px`）与时间（`11.5px`）；分叉按钮**仅在 `forkSession` 处理器已接通时渲染**。
  - **批量创建结果卡（单层平铺）**：`1px` `--ex-border`、`12px` 圆角、`--ex-surface-raised` 无阴影；`40px` 头部行含重叠 `20px` 头像（`-6px`）与计数；`40px` 成员行含 `22px` 光球 + `13px / 500` 姓名 + Inter 可读模型名（不显示 mono 原始 slug），hover/`focus-within` 显露 `进入对话 ↗`；失败行（`AlertCircle 14` + 原因 + `重试失败项`）**始终可见**不随折叠隐藏。
- **统一的左侧隐藏分支细轨（`branch-spine-rail`，取代右侧 `scroll-index`）**：
  - 静止态贴左悬浮（`left: 16px; top: 72px; bottom: calc(var(--ex-composer-h) + 24px); width: 18px`），无背景：`1px` `--ex-spine-line` 竖轴 + 沿用比例算法的横刻度（`8×1.5px`，`minGap: 3px` 合并；视口内 `10px`，当前锚点 `12px`）；仅在 Fork 切出点刻度右侧显示 `2.5px` `--ex-fork-icon-ink` 微点；同级 Fork 默认隐藏，**轨道上彻底不出现 Worker**。
  - 悬停（`28px` 感应区）或键盘聚焦时平滑展开至 `232px`（`240ms`）：隐藏 Fork 从切点向右 `14px` 弧线折下（每条错开 `30ms`），呈现无框标题（`12px / 500`）+ 元信息（`11px` `N 轮 · HH:MM`），非悬停分支按 `--ex-spine-dim-opacity` 柔化变暗并轻度模糊，单独悬停恢复清晰；悬停刻度弹出单行截断预览。点击刻度四次缓动滚至对应回合，点击 Fork 经同一 `activeBranchView` 通道切换中央视图；Fork 视图顶部带原点钩形，展开显示压暗的 Main 同级项（点击返回原对话）；Room 视图仅保留刻度无分叉点；`<560px` 中栏容器宽度自动隐藏。
- **T3 风格 Turn 过程折叠与内联委派行（已确认）**：
  - 有实质内容的中间回复与最终回复保留原时间线位置，不得为折叠过程而合并或丢弃；**仅折叠真实 Tool Call、允许展示的运行进度与执行状态**，绝不暴露模型私有思维。
  - 过程行默认收为 `工作了 1 分 12 秒 ›`（`12.5px`、`--ex-process-ink`、`tabular-nums`，chevron 160ms 旋转 90°，下方 `1px` `--ex-hairline-soft` 发丝线）；展开原地呈现在 `10px` 圆角 `--ex-surface-sunken-subtle` 面板内（`overflow-anchor` 防跳动）。
  - **失败、等待审批、中断绝不因折叠而被隐藏**：摘要行追加 `· N 项待确认`（`--ex-status-waiting-text`）或 `· N 项失败`，且异常/待确认步骤在折叠区外始终单独显示一行。live 环境若 DSH 过程适配器未返回数据则整行不渲染。
  - **内联委派行**：按 `WorkItem.originMessageId` 且 `originBindingId === 当前 binding` 挂在对应轮次下方，高 `44px`、圆角 `10px`、顶部 `1px` 发丝线、静止透明 hover `--ex-delegation-hover`；左侧 `20px` `WorkerOrb`（虚线环）或跨 Bot 目标的 `22px` `BotOrb`，中间 `13px / 500` 单行截断标题 + `11.5px` 语义状态（`运行中` / `等待确认` / `已完成` / `失败`），右侧 `12px` 等宽耗时 + `ChevronRight 14`；点击 Worker 进入只读视图，点击跨 Bot 跳转目标 Bot。
- **工程默认**：优先复用 DSH Turn Process Folding、Work details、`tool.call.toolview` 与持久 Session，不另造执行事件模型。

---

## 2. 身份块迁移与 `记忆` 浮层

### 2.1 已确认产品决策 (Confirmed)

- **单一身份块空间迁移**：
  - **右栏关闭时**：当前 Bot 大头像（含名称与记忆入口）位于**中央聊天区顶部**（不仅限于空态），右栏仅在右上角留一枚面板开关图标。
  - **右栏展开时**：大头像、名称与记忆入口作为**同一个共享元素（shared element）**平滑迁移并缩放至右栏上部（`360–480ms` 轻弹簧，回弹 ≤4%），中央不再重复占据大头像空间。
  - 迁移**只改变布局**，不改变 `botId`、路由、阅读锚点、草稿或运行状态。左栏顶部固定的主 Bot 入口与之独立存在。`Room` 集合头像沿用同样迁移规则；非「工作」Tab 可压缩身份头，不得挤压正文。
- **名称变 `记忆` 交互**：
  - 大头像下方默认显示当前 Bot（或 Room）名称；鼠标 **hover** 或 **键盘 focus** 时，文字在**不改变占位宽高**的前提下平滑交叉淡换为 **`记忆`**，移开恢复名称；触控设备点击名称直接进入。
  - 不恢复聊天顶部独立记忆按钮，也不在双处复制第二个记忆入口。支持系统「减少动态效果」（退化为 `≤150ms` 透明度过渡）。
- **一级记忆浮层（`surface-raised`，默认宽 `360px`，圆角 `12px`）**：
  - 默认展示当前获授权范围内**最近形成或更新的 3–5 条真实 Alaya 记忆**（不足则按实际条数显示，空库显示「还没有记忆」，绝不编造演示数据）。排序时间来自 Alaya，缺少更新时间时标明可核查的替代口径。
  - 每条包含短原文或明确标注的摘要、必要状态、详情/来源入口。
  - **全范围搜索**：浮层内置搜索框，**按需查询该 Bot 获授权的全部 Alaya 记忆**（绝不仅筛选当前 3–5 条）；结果在同一浮层呈现，清空恢复最近列表，完整区分分页、加载中、无命中、Alaya 未连接与权限拒绝。
  - **跳转完整图谱**：底部提供 **`查看完整记忆网络`**，进入个人中心对应范围的 Graph Canvas（见 [Zone 06](06-profile-memory-and-settings.md#3-alaya-记忆网络与治理)），并**显式保留当前范围与目标节点**；返回时恢复原对话位置、草稿与工作面板。
  - 外部点击、Esc 或再次点击关闭浮层，焦点归还触发处。浏览与搜索不唤醒模型。

### 2.2 工程默认：记忆入口范围归属 (Engineering Default)

| 当前视图 | `记忆` 入口指向的范围 | 硬性约束 |
| --- | --- | --- |
| `Bot Main` / `Bot Fork` | 所属 `botId` 获授权记忆范围 | Fork 共享所属 Bot 身份；不独立建库 |
| `临时 Worker` | **无长期记忆入口** | 公共临时 Worker 默认不装载 Alaya |
| `Room` | **Room 共享记忆范围** | **绝不默认打开 Coordinator 私库**；右栏头像聚焦仅过滤工作轨道，不改变记忆权限；切看他 Bot 管理视角须在完整记忆页显式切换 |

> 注：Composer 底部 Context 用量环与请求已注入 Alaya 明细见 [Zone 04](04-composer-and-queue.md#1-context-用量环与真实快照明细)。

---

## 3. 富表达、受控 UI 工具与块级操作

### 3.1 已确认产品决策 (Confirmed)

- **按需富表达，不每轮堆卡**：Bot 按内容自然组合正文、图表、表格、来源、比较、选择、滑块与简单表单；普通 Markdown 足够时不用 UI Tool。轻量表格/小图/引用/公式/代码内联可交互；完整文档、大图、长 Diff、HTML 或多文件先给简洁预览卡（含名称、范围/状态与打开动作），**点击进入既有右栏对应 Tab**，再可放大，不造第四栏。
- **受控白名单 + 复用 DSH Runtime**：直接复用 DSH 工具注册、原生 Tool Result、Conversation Node/Slot 与 Renderer，仅由 Exodus 补供应商无关的受控组件白名单、数据绑定与动作路由，**不建设第二套 UI Tool Runtime**。Bot 传稳定组件类型、短参数与数据引用；严禁每轮生成任意 JSX/HTML/CSS 或递归嵌套树；一次调用允许多个平级组件，由 Exodus 按宽度自适应并排或独占行，不跨越正文间隔强凑网格。
- **加载与流式节奏**：
  - `tool-call-delta` / `PartialArguments` 处于 `Preparing` 状态，**绝不触发数据读取、组件执行或落盘**。
  - 完整 `tool/call` 抵达后经 DSH 输入校验 + Host 类型/数据引用/ACL/限额/稳定 ID 联合校验：整体非法则报错不画假卡；合法批次内单项失败可独立降级，其余项按 `items` 原顺序渐进加载，不乱序。
- **正文与组件交错**：通过受控 Renderer 解析完整合法锚点（参考 `{{ui:key}}`，作用域限于本消息/调用，重复报错不覆盖旧卡），**不把所有组件统一塞到 Turn-tail**；用户文本与代码围栏内的字面标记绝不解析为控制指令；未被正文引用的合法产物保留可发现的「其他结果」入口。
- **安全与权限边界**：Host 绑定真实 Bot/Session/Workspace/sourceVersion/ACL；前端不凭模型提供的绝对路径读本地文件；大数据在 Host 解析分页；**禁止在主应用权限环境执行模型生成的任意 HTML/JS**；阻塞式审批/提问复用 DSH，不用普通表单替代。

### 3.2 工程默认：交互分级、动作归属与块级操作 (Engineering Default)

- **本地视图 vs 业务提交**：排序、筛选、缩放、折叠、滑块、选项切换默认为**纯本地视图变化**，不唤醒模型、不写外部状态。仅在用户点击「让 Bot 根据当前结果继续」或提交表单时，携带稳定 `actionId`/`requestId`、`viewId`、`action`、精简 `stateDelta` 与 `sourceVersion` 提交 Host；表单本身不直接写文件/数据库，收到提交回执仅表示已接收，不表示已保存。
- **组件提交归属**：创建时绑定原作者 Bot、原发起对话、关联 `WorkItem`、有效处理主体与 `sourceVersion`。点击组件内提交默认路由给**原作者**并关联原任务锚点——**不受 Room 头像聚焦、后续 Coordinator 变更或当前阅读位置影响，也不自动扩大受众**（受限结果未经 Room 授权不追加至共享时间线；Worker 产物交回发起 Bot）。原目标归档或撤权时明示并让用户选择后续。
- **持久回放**：`itemId`/`viewId`、源版本、schema 版本与可重放参数落盘在可信 Session/Host 元数据中，刷新或重启恢复同一组件而非重跑工具；源失效或撤权时明确降级，不展示未授权旧缓存。
- **块级操作**：
  - 选中任意正文文字浮出轻量 **`复制／引用`** 工具条；图表/图片/表格在 hover 或键盘 focus 角落提供 **`放大／引用／更多`**（触控提供可发现入口），避免每段常驻按钮；整条消息底部保留常规复制等动作，通用「重新生成」后置（见 [Zone 06](06-profile-memory-and-settings.md#5-可靠状态恢复与后置-rewind)）。
  - **`引用继续提问`** 仅将 `messageId`/块标识或 `viewId+itemId+sourceVersion` 与选中片段写入 Composer 草稿（不发整 DOM/全表、不用 DOM 下标），用户发送后才调用模型，收件人由发送时决定并重核新受众 ACL，**不继承原组件的跨会话执行权**。

---

## 4. 视觉与参考组件映射 (Visual & MIT Reference Mapping)

| 参考组件 | 许可 | 映射职责 | 采用边界 |
| --- | --- | --- | --- |
| `kokonut:scroll-index`（算法参考） | MIT（已入 `NOTICE`） | 左侧隐藏分支细轨 `branch-spine-rail` 的比例刻度定位与四次缓动跳转算法 | 已取代旧右侧 `scroll-index.tsx`；统一为左侧 `18px -> 232px` 隐藏 Fork 展开细轨，不含 Worker |
| `smoothui:chat-template` | MIT（须入 `NOTICE`） | 清爽主对话基调、紧凑单行工具状态与展开层级 | 仅取布局与密度节奏；Room 身份与持久化按 Exodus 合同实现 |
| `looseleaf:chat-app` | MIT（须入 `NOTICE`） | 留白与亲和身份感参考 | **不引入纸纹、胶带与手写装饰**进高密度中文工作区 |
| `beautiful-ui:selection-actions` | MIT（须入 `NOTICE`） | 选中文字浮出 `复制／引用` 小工具条（淡入轻上移） | 焦点与跨块选择须兼容中文 IME 与键盘 |
| `motion-primitives:morphing-popover` | MIT（须入 `NOTICE`） | `记忆` 浮层从触发点形变展开、关闭回收焦点 | 重绘为 Mint Mist `surface-raised` 360px |
| `ai-elements:tool` / `inline-citation` / `sources` & `assistant-elements:tool-group` | MIT / Apache-2.0（须入 `NOTICE`） | 折叠工具过程、行内引用与来源列表外观 | 优先复用 DSH `ui-chat`/`ui-tool`/`ui-conversation`/`ui-primitives`；按采用版本核对许可 |
| **Leibox（Thinking Particles / AI Generating 等）** | **无开源授权**（[声明](https://leibox.pantoria.cn/copyright)） | 仅作过程节拍与占位思路观察 | **严禁复制任何代码、动效引擎或素材** |

---

## 5. 实现参考与代码上下文附录（供子代理一步到位阅读）

### 5.1 本地 MIT 参考源码与双向同步要点（主检出 `.do-it/tmp/ui-ref/`，已入 `NOTICE`）
- **左侧隐藏分支细轨（比例刻度算法源自 `kokonut:scroll-index`）**：`.do-it/tmp/ui-ref/scroll-index.tsx`（MIT, Copyright (c) 2025 kokonutUI）——真实滚动比例刻度定位、最小间距合并、四次缓动跳转与单 Tab 键位导航；已升级为 `shell/branch-spine-rail.tsx/.css` 并移除旧右侧 `scroll-index.tsx`。
- **记忆浮层（`morphing-popover`）**：`.do-it/tmp/ui-ref/morphing-popover.tsx`（MIT, Copyright (c) 2024 ibelick）——从大头像下方名称锚点展开 `360px` 浮层，外点/`Escape` 回收焦点。
- **折叠工具过程**：`.do-it/tmp/ui-ref/solidglass-workspace.tsx`（MIT, Copyright (c) 2026 DeepLethe，`StepGroup` 紧凑折叠步序）与 `.do-it/tmp/ui-ref/tool-group.html`（MIT）；已落地为 `shell/turn-process-row.tsx` 与 `shell/delegation-row.tsx`。
- **与 Zone 03 毛玻璃分支图驱动同步**：右栏 `work-track-graph.tsx` 与左侧 `branch-spine-rail.tsx` 共同通过 `app-shell.tsx` 的 `activeBranchView` 驱动 `center-workspace.tsx` / `center-branch-view.tsx` 切换中央主区，右栏绝不复制迷你聊天框，`← 返回原对话` 精确恢复原锚点与草稿。
- **Leibox 严格禁令**：无开源授权，严禁复制任何代码、动效引擎或素材。

### 5.2 当前仓库核心文件地图（`packages/native-client/src/client/`）
- **中央对话流与分支细轨**：`shell/center-workspace.tsx`、`shell/center-stream.tsx`、`shell/center-stream-model.ts`、`shell/center-stream.css`、`shell/turn-process-row.tsx`、`shell/delegation-row.tsx`、`shell/composer-run-strip.tsx`、`shell/branch-spine-rail.tsx`、`shell/branch-spine-rail.css`、`shell/center-branch-view.tsx`、`shell/center-branch.css`、`shell/branch-view-models.ts`、`shell/branch-preview-fixtures.ts`、`onboarding/creation-result-card.tsx`
- **身份迁移与记忆浮层**：`shell/app-shell.tsx`（`activeBranchView`/`memoryTarget`/`contextMenu` 中枢）、`shell/memory-popover.tsx`、`shell/bot-context-menu.tsx`、`shell/identity-overlays.css`、`shell/identity-stage.tsx`
- **数据端口与 RPC**：`data/surfaces.tsx`、`data/unwired-surfaces.ts`、`data/provenance-ribbon.tsx`、`preview/mock-memory-surface.ts`；`MemorySurfacePort`（`listRecent`、`search`、`getDetail`，`packages/protocol/src/memory-surface.ts`）；Host RPC `forkSession`、`dispatchWorker`、`getWorkItem`、`listAttempts`。
- **硬护栏与 Playwright（`packages/native-chain/tests/workspace-shell.spec.ts`）**：全量 `--ex-*` Mint Mist Token、零裸色值（`theme/tokens.css` 外）、单文件 `<500` 行、零卡片号与 `.do-it/` 路径、Lucide `strokeWidth={1.5}`、零 emoji；保 `[data-action="open-right-panel"]`、`[data-provenance="mock_unwired"]`、`BotOrb`（`.ex-orb__weather-canvas`、零 `.ex-orb__eye`）、`WorkerOrb`（`stroke-dasharray="2 2"`）、`prefers-reduced-motion` 静止降级、零横向溢出与零外部网络请求。

---

## 6. 未接通 / 待核边界 (Unwired / NOT_VERIFIED)

- **Native vs PTC 富组件回放 (`NOT_VERIFIED`)**：组件服务须独立于 Native/PTC 执行器以同一受控工具注册；旧 `tools: {mode:ptc}` 不可按现存假设，须在锁定 DSH 版本核验 `output.schema/render/presentationMeta` 与 Conversation Slot 覆盖点。
- **富组件正式 Schema (`NOT_VERIFIED`)**：`source` discriminated union、锚点语法（如 `{{ui:key}}`）、工具名、参数上限与局部更新事务尚未锁定；草案名不得写成已实现合同。
- **Alaya 记忆浮层实时检索 (`NOT_VERIFIED`)**：真实更新时间字段、分页、权限拒绝与来源跳转须通过 Host → Alaya 边界实测；体验版模拟适配器必须标注 `mock_unwired`。
- **跨区衔接**：左栏与光球规范见 [Zone 01](01-shell-and-left-rail.md)；右栏分支图与工作轨道见 [Zone 03](03-right-panel-and-work-tracks.md)；Composer 与 Context 环见 [Zone 04](04-composer-and-queue.md)；Room 时间线见 [Zone 05](05-room-collaboration.md)；完整记忆图谱见 [Zone 06](06-profile-memory-and-settings.md)。

# Zone 04｜Composer、Context 用量与队列控制

> **单区作战规范**：本文件自包含 Composer 视觉与交互主体、Model / Effort 配置与整 Turn 冻结、Context 用量环与真实快照明细、`@` 引用与临时附件、Workspace / `cwd` 归属、per-Session FIFO 队列 / Steer / Stop 契约及中文 IME 安全约束。
> **权威来源**：[ux-ui-design.md](../ux-ui-design.md) §6（Context 部分）、§7；[visual-spec.md](../visual-spec.md) §5–§7；[ui-components-and-api-reference.md](../ui-components-and-api-reference.md)（Context 与 Composer 章节）；整 Turn 配置合同见 [core-architecture.md](../../specs/core-architecture.md#33-整-turn-配置合同)。

---

## 1. Context 用量环与真实快照明细

### 1.1 已确认产品决策 (Confirmed)

- **轻量内嵌入口**：在 Composer 底部控制带、Model 与真实 Effort 控件旁放置小型 Context 用量环（参考尺寸 `14–18px` / `16px`），**不在每条回复旁添加常驻 Context 按钮**。
  - hover 提示「查看上下文用量」，键盘具备可访问名称，点击展开详情浮层；点击外部、Esc 或再次点击关闭并将焦点归还触发处。
  - **绝不编造 `0%`**：仅依据真实用量/容量与估算口径渲染；无依据或新目标尚无已提交请求时显示「暂无记录」或隐藏用量环。
- **两级真实详情（不重跑 Recall，不唤醒模型）**：
  - **一级详情**：呈现当前会话/预计下一请求的容量压力、使用量/容量、可核查的 `system / tools / messages` 分段及**启发式估算标识**（`projectedTokens` 不等于账单精确 Token）；Host 有记录时可展示 Skills、Room/WorkItem 等材料；无法分类部分标示 **`未分类/不可核实`**，严禁从总 Token 倒推猜测精确分摊。
  - **二级「Alaya 记忆」**：**仅展示最近一次实际提交请求确实注入的真实条目**、来源、所属 Bot/范围与引用，点击可进入记忆详情或完整记忆网络。
  - **时间与事实边界**：容量压力（可为下一请求估算）与注入清单（绑定具体 Bot / Session / Request 的真实 **Context Snapshot**）可能来自不同时刻——**严禁把最新记忆冒充历史回合已使用，把召回候选冒充已注入，或把已交付说成模型实际采用**。隐藏系统提示、凭据、无权来源及模型私有思维绝不得进入详情。

### 1.2 工程默认：Room 多收件人 Context 归属 (Engineering Default)

| 当前场景 | Context 用量环指向的 Session | 硬性规则 |
| --- | --- | --- |
| `Bot Main` / `Bot Fork` | 当前执行 Session | 仅读该 Session 真实估算与最近请求快照 |
| `Room`（无 `@`） | 当前 `Coordinator` 在该 Room 的 Session | **严禁用 Coordinator 私聊（Main）Session 用量冒充 Room 用量** |
| `Room`（单 `@Bot`） | 被指定 Bot 在该 Room 的 Session | 仅反映该目标 Room Session；无已提交请求时明确「尚无记录」 |
| `Room`（多 `@Bot`） | 展开各收件人 Bot 的独立用量与详情 | **严禁把多个 Bot 的用量相加成一个伪造的“Room 总上下文百分比”**；右栏头像聚焦不改变 Context 归属 |

---

## 2. Composer 主体、Model/Effort 与整 Turn 冻结

### 2.1 已确认产品决策 (Confirmed)

- **液态毛玻璃悬浮输入岛（2026-11-20 确认定稿）**：
  - `.ex-composer-wrap` 绝对定位于中央舞台底部（`bottom: 0; z-index: 3; padding: 0 var(--ex-lane-gutter) 10px`，伴侣卡停靠时保留 `padding-right: 304px`），与中央阅读流共享 `640px` 最大宽度列栅格。通过 `ResizeObserver` 实测外层高度写入 `--ex-composer-h`，驱动滚动区 `padding-bottom` 与 `scroll-padding-bottom`（`calc(var(--ex-composer-h, 120px) + 16px)`）。
  - 仅在底部 `40px`（`cwd` 行一带）以 `::after` 覆盖 `--ex-composer-fade` 柔淡遮罩，**让滚动后的正文消息从液态毛玻璃输入岛后方柔和折射滑过**。
  - 玻璃岛 `.ex-composer` 采用 `20px` 圆角、`12px 10px 6px 16px` 内边距、双层光泽叠加（`var(--ex-glass-sheen), var(--ex-glass-tint), var(--ex-glass-fill)`）、`backdrop-filter: var(--ex-glass-blur)`、`1px solid var(--ex-glass-border)` 与内高光扩散阴影 `var(--ex-glass-shadow)`；`focus-within` 180ms 切换 `--ex-glass-fill-focus` / `--ex-glass-border-focus` / `--ex-glass-shadow-focus`；拖入文件切换 `--ex-glass-drop-fill` 并显示「松开以添加附件」；`@supports not (backdrop-filter: blur(1px))` 与 `prefers-reduced-transparency: reduce` 自动降级为 `--ex-glass-fill-solid`。
  - 多行输入框正文 `13.5px / 1.6`（`--ex-ink-prose`），`min-height: 40px`、`max-height: 200px` 自动平滑增高（`120ms`）。
- **底部控制带（`34px` 高）、Model 与离散 Effort 控制**：
  - 左侧提供 `+`（添加引用/附件）与 `@`（快速引用 Bot/文件）两枚 `28px` 图标按钮（`17px` Lucide `1.5px` 细线）。
  - 右侧依次为 `16px` Context 用量环、可读模型名选择器（`12.5px / 500` Inter，经 `model-label.ts` 展示可读名而非原始 slug，高 `26px`、圆角 `8px`、向上弹出）、离散 Effort 选择器（如 `中 ∨`），以及 `30px` 圆形发送/停止按钮。
  - **完全基于 DSH 真实目录**：模型、Effort 档位与连接状态必须来自 DSH Provider/Model/Reasoning Catalog；**没有 Effort 元数据时不渲染假控件**，0/1/多档按真实能力适配。
  - 切换模型时若新模型不支持旧 Effort，自动采用目录有效默认并明确展示；默认值保存必须等待真实回执，失败保持原有效值。
- **按视图区分 Model / Effort 写入权限**：
  - **`Bot Main` Composer**：与 Bot 资料页修改**同一个 Bot 默认** Provider/Model/Effort，影响后续新接受的 Main 与 Room 请求。
  - **`Bot Fork` Composer**：**仅修改当前分支后续请求**，绝不反写 Bot 全局默认。
  - **`Worker`**：无 Composer（只读），使用真实创建配置。
  - **`Room` Composer**：**严格只读**，不设 Model Selector、Effort 控件或单次覆盖；仅展示实际接收 Bot 的默认配置（无 `@` 显示 `Coordinator · 当前默认模型`，单 `@` 显示该 Bot 默认，多 `@` 显示 `已选 N 个 Bot` 及可展开详情），点击仅查看或导航至 Bot 资料/私聊，不可在 Room 内偷改。
- **整 Turn 配置冻结合同（工程默认，见 [core-architecture.md §3.3](../../specs/core-architecture.md#33-整-turn-配置合同)）**：
  - Host 接受发送时**一次性冻结**该请求的 Bot/Session、收件人集合、`Coordinator` 及职责版本（适用时）、Provider/Model/Effort、Workspace/`cwd` 与必要来源版本。
  - 冻结覆盖**包含工具返回后的整个 Turn**（而非仅首个模型请求）；已接受的排队消息不因随后改模型、切目录或换 Coordinator 而被覆盖。
  - **冻结配置不冻结授权**：`claim` 执行前必须重核当前权限与目标有效性；目标已归档、撤权或配置不可调用时按真实结果报失败/待处理，**绝不暗换 Bot、模型或 Provider**。

### 2.2 `@` 类型化引用、本地临时附件与 Workspace 目录

- **`@` 引用与本地附件分离**：
  - **工作区文件**：通过类似 `@` 的补全插入草稿；在 Room 中候选列表明确区分 **`Bot`** 与 **`工作区文件`** 两类，生成带类型与稳定 ID 的结构化引用。**只有 `Bot` 类型引用改变收件人**；普通文本、文件名或引用块内的字面 `@` 绝不触发路由。
  - **本机临时附件**：通过拖入、文件选择或粘贴进入草稿。**不新增从右栏文件树拖到聊天框的功能**（沿用 DSH 文件树与预览）。
  - 文件引用保留 `(resourceId, workspace, executionTarget, version)`，**切目录后不自动解析为新目录同名文件**；提交前核查存在性、权限、类型/大小与可读版本，过期或授权失败明确报错，绝不无声丢弃后继续发送。临时附件上传/解析失败提供重试或移除，不伪装发送成功；移除草稿附件不等于撤回已发送附件。
- **Workspace / `cwd` 与分支轻量行（玻璃岛下方 `26px`）**：
  - 位于玻璃岛下方、左右内缩 `16px`、`11.5px` `--ex-ink-tertiary` 单行：左侧 `Folder 13` + 当前执行目录（无目录显示「未选择目录」）；右侧 `GitBranch 13` + 分支名（仅在有真实 git 来源或 mock 预览时显示；live 环境无 git 来源时不渲染）。
  - 选目录前核查真实访问授权（目录名不等于授权）；无目录时普通聊天照常进行，涉及文件/项目工具时提示选择。
  - 切换目录**仅影响之后新接受并新启动的工作**，不影响已接受请求或已运行分支；在右栏查看旧工作文件**绝不反向改变 Composer 未来 `cwd`**（见 [Zone 03](03-right-panel-and-work-tracks.md#12-工程默认资源来源隔离与多文件预览-engineering-default)）。
  - Local / 未来 SSH / WSL2 仅在 DSH 真实支持时可选；SSE 是事件传输而非执行环境。
- **岛内附件与 `@` 引用托盘（输入框上方）**：
  - `flex-wrap`（`6px` 间距，最多两行后横向滚动）：工作区文件药丸（高 `24px`、圆角 `8px`、`--ex-chip-bg`、`FileText 13` + mono 文件名 + 目录）、`@Bot` 药丸（`14px` 光球 + `identity-ink` / `identity-soft`）、以及 mock 预览专用 `44×44`（`10px` 圆角）图片缩略图（显式标注 `mock_unwired` 并在发送时拦截，因当前 `SendCommand` 仅含 `fileRefs` 无图片传输字段）；所有条目 hover/`focus-within` 呈现 `16px` `×` 移除按钮。

---

## 3. 运行中队列、等待条与 Stop 契约

### 3.1 工程默认：per-Session FIFO 队列与 Steer (Engineering Default)

- **队列严格属于目标 Session（无 Bot 全局锁）**：
  - 空闲时普通发送直接开始；同一 Session 有未结束 Turn（含流式输出、工具执行）时，主发送动作默认 **`加入队列`（next-turn）**，当前 Turn 结束后按 **FIFO** 顺序处理。
  - 同一 Bot 的其他 `Main`、`Room`、`Fork`、`Worker` 忙碌不阻塞当前 Session；输入框可继续输入不代表同一 Session 允许并发写入。
- **Composer 玻璃岛上方安静状态条（`composer-run-strip.tsx`，取代橙色横幅）**：
  - 位于 `.ex-composer-wrap` 内、玻璃岛正上方 `6px`、左右内缩 `8px`、高 `30px`、圆角 `10px`，采用 `--ex-glass-strip-fill` + `--ex-glass-blur-strip` + `1px` `--ex-glass-border`（禁止橙色底色横幅）。
  - 展示优先级：待确认 > 本 Session 正在运行的 Turn > 排队中 N 条 > 本会话关联运行中 Worker；左侧 `12px` 虚线旋转环（待确认态为 `6px` 柔赭色圆点）+ 单行截断状态文案，右侧等宽耗时 + `详情` + `停止`（**`停止` 仅在状态条代表本 Session 自身 Turn 时出现**，调 `stop` RPC 并保留 FIFO 队列；Worker 取消仍走右栏工作控制）。
  - **未 `claim` 纯文本编辑（仅限 `Main`/`Fork`）**：只有 Host 确认消息尚未 `claim` 时，才允许按乐观版本编辑纯文本，收到成功回执后正文刷新；竞态失败回读权威版本并提示已开始处理。涉及附件或来源范围变更作为新发送处理。`Room` 已提交消息不做原位编辑，一律采用追加更正（见 [Zone 05](05-room-collaboration.md#4-多收件人忙闲控制与自然更正)）。
- **二级入口 `补充指令`（Steer / next-step）**：
  - 仅在后续安全步骤调整方向，不保证立刻打断运行中的模型请求或工具调用。
  - **配置绑定**：新 Steer 使用目标活动 Turn 的**冻结执行配置**（而非 Composer 下一 Turn 默认）；若将排队项转为 Steer，执行配置与目标活动 Turn 不一致则**明确拒绝并保留原排队项**，一致时也须经真实 Host 回执防止 `next-turn` 与 `next-step` 重复消费。
  - 拖拽排序、优先级队列与跨 Bot 统一队列均不在首版范围内；原生能力未核实时不展示无效操作。

### 3.2 工程默认：Stop 语义、按钮形变与中文 IME 安全 (Engineering Default)

- **Stop 默认保留队列（`keepInbox: true`）**：
  - 停止仅中止当前 Session 的活动 Turn，**保留已接受的 FIFO 排队消息**；停止生效后原队列继续按序执行，并在输入框附近明示「已停止 · 保留 N 条待处理消息」。
  - 主动停止的 Turn **不自动重试**，已独立运行的 `Worker`/`Fork` 不因此取消。需要连队列一并取消时，由用户显式取消未处理项；需要取消整个 `WorkItem` 使用右栏工作控制（见 [Zone 03](03-right-panel-and-work-tracks.md#4-工作状态结果交付失败重试与三级取消边界)）。
  - 停止受理、停止中、已停止、停止失败分别呈现；受理取消请求不等于所有外部副作用已终止。
- **「停止当前回复，再处理新消息」**：按 Stop + 正常入队顺序执行（不插队、不建暂停 Inbox），前方有 N 条时明示；部分成功须分别报告各自回执，不得伪称原子成功；超时先查询同一 Request ID，不重复派发。
- **单一 32px 发送/停止按钮形变**：优先沿用 DSH 按钮语义——就绪态 `accent-strong` 实心圆 + 白箭头 ⇄ 空态静默图标 ⇄ 运行态圆角方块。运行中有草稿文字时主位可为 Send，但**必须保证停止入口始终可达**，不能因草稿非空而找不到 Stop。
- **中文 IME 与无障碍**：严格监听组合态（`isComposing` / `compositionstart` / `compositionend`），**Enter / 快捷键在中文候选词确认瞬间绝不误发**；键盘、触控与减少动效全链路可用。
- **并行与静默回投**：`Worker` 拿到 Host 接受/启动回执即可独立后台运行，但 `Main` 仅在自身 Turn 结束后才算空闲；UI-only 完成投递须由适配层可靠接收，不可假定 DSH 默认 Parent 回投天然静默。

---

## 4. 视觉与参考组件映射 (Visual & MIT Reference Mapping)

| 参考组件 | 许可 | 映射职责 | 采用边界 |
| --- | --- | --- | --- |
| T3 Code Composer / `solidglass:composer` | MIT（须入 `NOTICE`） | 底部控制带轻量向上选择器（Model/Effort 24px 高度）、上下文标签与整体比例 | 保持原始几何与留白节奏，映射到 Mint Mist Token |
| `solidglass:context-ring` / `ai-elements:context` / `bencho:context-meter` | MIT / Apache-2.0（须入 `NOTICE`） | 16px Context 用量环与分层详情卡 | 优先复用 DSH `ContextMeter`；Demo 固定 Token 与模拟 Compact 按钮不是真实能力 |
| `promptkit:composer` / `ai-elements:prompt-input` / `ai-elements:attachments` | MIT / Apache-2.0（须入 `NOTICE`） | 拖放附件输入区、发送态与附件列表移除 | 控件呈现不等于上传/解析/发送链路已通 |
| `kokonut:ai-message-queue` / `ai-elements:queue` | MIT / Apache-2.0（须入 `NOTICE`） | Composer 上沿折叠等待条、计数滚动与逐项操作 | `kokonut` 原例 Send now 停模拟执行≠DSH Steer；不采纳拖拽排序与 Clear 全清 |
| `astryx:ai-chat-landing` | MIT（须入 `NOTICE`） | `@` 候选浮层与选中后类型标签呈现 | 区分 `@Bot` 与 `@工作区文件` 两类稳定引用 |
| **Leibox（Deep Agent Composer / Galaxy Effort Slider）** | **无开源授权**（[声明](https://leibox.pantoria.cn/copyright)） | 仅作输入层级与分档反馈观察 | **严禁复制任何代码、TSX、GSAP/Base UI 依赖或素材**；且当前视觉已定稿为轻量向上选择器 |

---

## 5. 实现参考与代码上下文附录（供子代理一步到位阅读）

### 5.1 本地 MIT 参考源码与物理参数（主检出 `.do-it/tmp/ui-ref/`，已入 `NOTICE`）
- **主体与控制带（`solidglass:composer` / `workspace`）**：`.do-it/tmp/ui-ref/solidglass-composer.tsx` 与 `.do-it/tmp/ui-ref/solidglass-workspace.tsx`（MIT, Copyright (c) 2026 DeepLethe）——单面板前置附件按钮、类型化标签、底部 `24px` 轻量向上 `ComposerPick`（Model/Effort）、`16px` `ContextRing` 与 Send/Stop 原位图标形变（`ArrowUp` ⇄ `Square`）。
- **附件与 `@` 补全（`ai-elements:prompt-input`）**：`.do-it/tmp/ui-ref/prompt-input.tsx`（Apache-2.0, Vercel AI Elements，见 `LICENSES.md`）——拖放/粘贴/文件选择附件流与指令菜单交互语义（仅借鉴结构；若实质复制源码须先核入 `NOTICE`）。
- **离散档位参考（`kokonut:detent-dial`）**：`.do-it/tmp/ui-ref/detent-dial.tsx`（MIT, Copyright (c) 2025 kokonutUI）——离散阻尼步进参考（当前已定稿为统一轻量向上选择器；若未来回归分档控件，正式更新仍仅在有效档位确认时提交）。
- **Leibox 严格禁令**：无开源授权，严禁复制 Deep Agent Composer / Galaxy Effort Slider 代码、TSX 或 GSAP 依赖。

### 5.2 当前仓库核心文件地图（`packages/native-client/src/client/`）
- **Composer 与样式**：`shell/composer.tsx`、`shell/composer-controls.tsx`、`shell/composer-attachments.tsx`、`shell/composer-run-strip.tsx`、`shell/composer.css`、`shell/center-workspace.tsx`（区分 `Main`/`Fork` 可写、`Room` 只读展示、`Worker` 无 Composer）、`shell/model-label.ts`、`theme/controls.css`、`theme/tokens.css`
- **Host RPC 与端口**：`data/host-rpc.ts` → `catalog`、`updateDefaults`、`send`、`reconcile`、`queue`、`editQueued`、`removeQueued`、`stop`、`emergencyStop`、`roomContextUsage`（`packages/protocol/src/host-command.ts`）；Context 明细走 `MemorySurfacePort.getContextDelivery(view)`（`packages/protocol/src/memory-surface.ts`）。
- **硬护栏与 Playwright（`packages/native-chain/tests/workspace-shell.spec.ts`）**：全量 `--ex-*` Mint Mist Token、零裸色值（`theme/tokens.css` 外）、单文件 `<500` 行、零卡片号与 `.do-it/` 路径、Lucide `strokeWidth={1.5}`、零 emoji；严守中文 IME `isComposing`/`compositionstart`/`compositionend` 防误发、键盘与 `Escape` 焦点回收、`prefers-reduced-motion` 降级、零横向溢出（`1440×900`/`860×700`/`390×844`）与零外部网络请求。

---

## 6. 未接通 / 待核边界 (Unwired / NOT_VERIFIED)

- **DSH `ContextMeter` 覆盖点与按来源快照 (`NOT_VERIFIED`)**：仅显示环而不显数字、以及二级「Alaya 记忆」实际注入明细依赖锁定 DSH 版本 Slot 扩展点与 Host Context Snapshot 落盘接线。
- **队列竞态与 `keepInbox: true` (`NOT_VERIFIED`)**：历史读码（`fcc0ad462`）中的 `followup/next-turn`、`steer/next-step`、未 `claim` 文本编辑与 Stop `keepInbox: true` 须在锁定 DSH 版本逐项联调验证。
- **跨平台附件差异 (`NOT_VERIFIED`)**：历史读码（`e8f7b93`）显示 Desktop 与 Web 非图片拖入在路径引用 vs 上传行为上存在差异，须结合实际运行形态验收。
- **跨区衔接**：左栏与主 Bot 见 [Zone 01](01-shell-and-left-rail.md)；中央视图与块级引用见 [Zone 02](02-center-chat-and-identity.md)；右栏目录来源隔离见 [Zone 03](03-right-panel-and-work-tracks.md)；Room 多收件人状态见 [Zone 05](05-room-collaboration.md)；模型连接配置见 [Zone 06](06-profile-memory-and-settings.md)。

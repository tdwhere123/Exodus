# Exodus v1 启动与并行开发总计划

建立本地优先、简洁美观灵动的个人多 `Bot` 长期工作环境：基于 **DeepSeek Harness (`DSH`)** 原生 Client UI 与 Host/`Cordis` 插件改造，连接独立的 **Alaya** 长期记忆层，支持连续私聊（`Main`）、多人 `Room` 协作与后台工作（公共临时 `Worker` / 同身份 `Fork`）自然切换，不把普通交流强制变成编程式任务、计划或审查流程。

仓库级长期工程规范归 [`../../AGENTS.md`](../../AGENTS.md)；完整产品、架构、记忆与界面视觉原文已完整镜像至本地 [`../specs/`](../specs/README.md) 与 [`../ui-ux/`](../ui-ux/README.md)（不依赖在线读取 Notion）。**本 `README.md` 拥有项目启动期的硬约束、基线状态、模块唯一所有权、并行推进顺序、范围门禁、已定决策、防走偏禁令与验收协议**；各任务卡（`E00`–`E08`）拥有其独立边界内的目标产出、数据结构与状态机、上游待核接线点、分步可执行切片和完成判据；单行执行进展记入 [`../worklog/exodus-v1.md`](../worklog/exodus-v1.md)；已完成或关闭的卡片迁入 [`done/`](done/README.md)。本次整理仅建立本地规范与可执行计划，未编写业务代码、未触发外部模型调用。

首版尚未开始实现。

## 本地规范权威与冲突归口（2026-11-12 / 11-13 收敛版）

所有规范均已落盘本仓库 `.do-it/` 下，每条规则只在职责所属文档维护唯一权威定义；遇到表述差异时严格按下表职责归口裁决，**严禁实现者自行挑选“更好写”的版本**：

| 本地规范文件 | 唯一负责边界 | 状态与修改约束 |
| --- | --- | --- |
| [`../specs/overview.md`](../specs/overview.md)（总入口） | 做什么、三层底座关系、四条并行开发线、成本评估项与后置项 | 总纲导航，不维护第二份交互细节或旧任务矩阵 |
| [`../specs/core-architecture.md`](../specs/core-architecture.md)（核心架构） | 领域对象与事实权威、`SessionBinding`、发送/队列/并发合同、恢复、权限与生命周期 | **运行语义与跨模块约束的最高权威** |
| [`../specs/alaya-memory-and-source-contract.md`](../specs/alaya-memory-and-source-contract.md)（Alaya 记忆与来源合同） | 来源/共享记忆/私人认知归属、捕获幂等、主体与受众交集、委派、撤权、导入与治理 | **记忆、来源所有权与隐私访问边界的最高权威** |
| [`../ui-ux/ux-ui-design.md`](../ui-ux/ux-ui-design.md)（前端 UX/UI 设计） | 每个用户操作的对象、触发、生效时点、真实回执反馈、异常与返回路径 | **界面交互行为的最高权威**；视觉微调不得改变其路由与状态语义 |
| [`../ui-ux/visual-spec.md`](../ui-ux/visual-spec.md)（视觉规范） | 薄荷雾色板、身份光球、OFL 打包字体、尺寸圆角、Lucide 图标、分级动效与状态外观 | **视觉落地的最高权威**；不改变权限、执行顺序或成功判定 |
| [`../ui-ux/ui-components-and-api-reference.md`](../ui-ux/ui-components-and-api-reference.md)（UI 组件与接口参考） | `DSH` 历史源码线索、`UI-Vault` / `Leibox` 候选素材、许可证与采用边界 | **参考索引而非需求清单**；源码存在或 Demo 可跑不代表已接通或已获商用/分发授权 |

## 硬约束（启动阶段最高防走偏红线）

- **三层权威严格分离，绝不造第二套 Harness 或第二套记忆引擎：**
  1. `DSH` 拥有 Agent Loop、Provider/Model 目录与凭据、工具执行（`Native` / `PTC`）、`Main`/`Fork`/`Worker` 原生 `Session` 正文与执行事件、`Session Controller`/`Inbox` 队列（`followup` / `steer` / `keepInbox`）、原生权限沙箱（默认 `Workspace Write + ask`）、Skill 发现、Gateway/Remote 传输及基础 Client UI / Conversation / Slots。
  2. `Exodus`（前端改造 `DSH Client UI` + 后端 `DSH Host / Cordis` 插件 + 共享类型契约）**只补 `DSH` 原生不具备的跨会话多 `Bot` 业务语义**：稳定 `Bot` 身份与默认配置、`Room` 成员/`Coordinator`/共享正式消息流（`seq`）、跨 Session 的 `WorkItem` 与 `Attempt` 关联、`SessionBinding`、多收件或跨会话回交所需的最小可靠 `Outbox`/`Delivery` 回执、可信业务主体/受众鉴权与界面投影。**严禁**镜像全量私聊聊天库、重造执行队列/调度器、自建凭据仓或新增按 Bot 逐工具审批矩阵。
  3. `Alaya` 独立拥有长期来源、记忆对象、证据治理、语义索引、关系与召回；`Exodus` 只在 Host 侧完成可信身份/来源作者/受众权限映射与有界交付，**严禁**在 Exodus 内另写记忆筛选、去重合并或检索排序算法。
  4. **核心侵入熔断规则：** 开发中若发现某需求看似必须大面积修改 `DSH` 核心 Agent Loop 或 Session 引擎，**必须立即停下报告确切缺口与替代 Slot/插件方案**，严禁静默演变为重度分叉的私有 Harness。
- **前后端同契约直接并行，模拟适配器绝不冒充联调验收：**
  - 不把“先完成全量上游源码核查”当作编码前置门槛；前后端围绕 [`E00`](E00-baseline-and-shared-contracts.md) 定义的稳定业务类型、RPC 命令与事件游标直接并行推进、按功能逐条接线。
  - 前端开发允许通过**同一应用层端口的可替换模拟适配器（Mock Adapter）**先行跑通视图与交互，但必须显式标记模拟/未接线状态（`mock_unwired`）；**严禁**在 UI 组件内硬编码假业务状态，**严禁**把 Mock 跑通计为真实投递、恢复或权限验收通过；正式首版必须接通真实 `DSH` 与真实 `Alaya`。
- **身份独立与同 Session 单写并发铁律：**
  - `Bot`（`botId`）≠ 模型 ≠ `Session`（`sessionId`）≠ 进程 ≠ `Worker`。更换模型、工作目录、面板视图或创建同身份 `Fork`，均不改变 `botId` 与 Alaya 记忆主体。
  - 单个 `DSH Session` 同一时刻只允许一个有效 `Turn` 写入（流式是显示方式，不提供同 Session 并发写）。同 `Bot` 的 `Main`、各 `Room` 成员绑定（`roomId + botId`）、`Fork`、`Worker` 通过各自独立的 `SessionBinding` 并行，**严禁设立 `Bot` 全局忙碌锁**。`Main` 派发 `Worker`/`Fork` 拿到真实启动回执后后台即可独立运行，但 `Main` 自身只有当前 `Turn` 真正结束才算空闲。
- **公共临时 `Worker` 与同身份 `Fork` 严格区分：**
  - 独立可交办任务默认走公共临时 `Worker`：每次新建独立 `Session`，中央视图**纯只读**（无聊天 Composer，补充/修改要求必须回原发起 `Main` 或 `Room` 并携带 `WorkItem` 引用），**默认不挂载 Alaya 工具且无长期记忆**，背景仅由发起 `Bot` 在本任务授权范围内有界交付；使用全局 + 真实 `cwd` 项目级 Skills，不受发起 `Bot` 自身 Skill 筛选影响（Skill 可见不放大执行权限）。
  - 仅当用户明确要求“`Bot` 本人亲自执行”时使用同身份 `Fork`：保留 `botId`，从合法且已闭合的历史切点分叉并携带显式 `Task Brief`，不复制未完成 Tool/LLM 中间态，支持分支内继续对话并安全返回原会话锚点。
- **可信 Host 服务端强制鉴权、受众交集与撤权防重放：**
  - 调用主体（`botId` / 用户管理主体）、`Room` 成员资格、`WorkItem` 范围、工作区路径规范化与 Alaya 受众有效 `grants` 必须由可信 Host/服务端绑定并校验。`sessionId`、`author_ref`、Prompt 角色声明、`@` 文本、隐藏菜单或同伴转述“用户已批准”**一律不是访问凭证**。默认主 `Bot` 与 `Room Coordinator` 均**无**跨 Bot 私库读取特权。
  - `Room` 执行中的 Recall、展开与 Context 注入必须同时满足 **`(Bot 当前可读) ∩ (该 Room 当前可交付)`**。`A → B` 正常任务委派通过绑定 `WorkItem` 的受限通道与独立 `Session` 交付必要私人摘录，不授予 `A` 整库 Recall 权；受限输入派生的结果默认继承受众约束，未经目标 `Room` 交付授权核验前留在受限工作视图，绝不自动公示到 `Room` 或私自改投新私聊。
  - **撤权贯穿重放：** 成员移除、来源撤权、归档或删除后，未来 Recall、展开/续页、缓存读取、新 Context 装配以及**下一请求对旧 `Session` 历史/摘要的重放**均须重检当前有效授权；若底层 `Session` 无法可靠剔除受限历史，必须暂停旧续接、以新 `Session` + 最小合法背景恢复。此安全边界不可因治理 UI 分期而省略。
- **发送接受时冻结配置，执行与发表时重验权限：**
  - Host 接受发送时原子冻结：消息修订、`SessionBinding`/收件人集合、适用 `Coordinator` 及职责版本、`Provider/Model/Effort`、`Workspace/cwd` 及文件引用版本。后续修改默认模型、目录或更换 `Coordinator` **只影响新接受请求**，不改写已排队项，查看旧工作文件也绝不反向污染 Composer 的未来默认目录。
  - 冻结配置不冻结权限：实际 `claim` 执行、读取来源与向时间线发布结果前，必须再次核验当前有效权限与成员状态。
- **非任务化日常体验与真实成本呈现：**
  - 普通交流直接对话完成，不每句话建 `WorkItem`，不在 `Room` 全员跑相关性判断，不为打开进度/记忆面板唤醒模型，不让 `Coordinator` 自动复述其他成员已正式发表的回答。
  - 首版如实展示可追溯 Token/Usage 与“模型暂不可调用”原因（未知用量绝不伪造为 `0` 或免费）；**不做** Exodus 自有费用预算上限、达到阈值提醒/暂停、CPA 多账号调度台或跨 Provider 静默故障切换。

## 当前状态基线（2026-11-16）

项目处于清空旧实验后的干净启动态；所有功能均为待实现。

| 边界 | 当前已核实状态 | 仍缺失 / 待建立 |
| --- | --- | --- |
| 本仓库 Git 基线 | 本地 `main` 位于 `320b0f8`（`5c4fd02` 已清空旧 Pi/Electron 实现与 `EX-*` 证据目录），无业务源码；已建立 [`AGENTS.md`](../../AGENTS.md)、本地规范镜像 `.do-it/specs/` + `.do-it/ui-ux/` 及本计划树 | 工作区包结构、`.gitignore`、构建/测试脚手架、`docs/handbook/` 尚未建立（归 [`E00`](E00-baseline-and-shared-contracts.md)） |
| 产品与视觉规范 | 六篇收敛规范已完整落盘至 [`../specs/`](../specs/README.md) 与 [`../ui-ux/`](../ui-ux/README.md)：三层职责、对象语义、交互路径、Alaya 合同、薄荷雾 Token、光球头像与 OFL 字体清单已定稿 | 光球 20/28/40/64px 实机渲染微调、个别承载载体（创建弹窗/抽屉、右栏切换形态微调）随前端实现收口 |
| `DSH` 上游底座 | 本地规范中留有 `fcc0ad462`（2026-11-04/09）与 `e8f7b93`（Skills/Fork/文件交互）只读源码线索；本机 `/home/tdwhere/vibe` 下尚未检出 `deepseek-harness` 源码 | 选定并锁定单一可复现 `DSH` 版本/提交，建立本地开发引入方式并逐项实机核验接线点（当前全部 `NOT_VERIFIED`） |
| `Alaya` 长期记忆底座 | 本地同级仓库 `/home/tdwhere/vibe/Do-SOUL-Alaya` 位于 `469e1908d`；记忆合同基于 `6d148de` 做过只读核查（`HostOccurrence`、Recall、`signals`、`proposals` 已有基础） | 锁定 Exodus 接入的固定 Alaya 版本/协议边界，补齐可信多主体/Room 受众 ACL 与撤权适配（归 [`E00`](E00-baseline-and-shared-contracts.md)、[`E04`](E04-alaya-integration-acl-and-import-pipeline.md)） |
| 第三方素材与许可 | OFL 字体四件套与 Lucide 图标方向已确认；`UI-Vault` 与 `Leibox` 候选边界已记录于 [`../ui-ux/ui-components-and-api-reference.md`](../ui-ux/ui-components-and-api-reference.md)（`Leibox` 无代码/素材分发授权） | 实际采用的依赖许可逐包核验、`NOTICE` 文件与打包字体子集落盘（归 [`E00`](E00-baseline-and-shared-contracts.md)、[`E05`](E05-visual-tokens-shell-nav-and-onboarding.md)） |

## 单一架构链与九张卡片职责归属（One architecture, nine owners）

为防止并行开发时前后端各自发明状态字段、重复建表或跨层越权，每个领域职责固定唯一卡片 owner：

| 链路层级 | 负责卡片 | 唯一拥有的运行时 / 界面职责 | 严禁越界行为 |
| --- | --- | --- | --- |
| 0 底座锁定与共享契约 | [`E00`](E00-baseline-and-shared-contracts.md) | 锁定 `DSH` + `Alaya` 版本、仓库工作区与 `.gitignore`、`docs/handbook/`、前后端共享业务 ID/DTO/RPC/事件游标契约、Mock/Live 适配端口、Provider-free 测试守卫与许可证门禁 | 不提前塞入未定 UI 细节，不定义替代 `DSH` 原生事件的平行协议 |
| 1 Host 核心与私聊队列 | [`E01`](E01-host-bot-session-and-queue.md) | `Cordis` 插件骨架、`Bot` 注册与主 `Bot` 指针、`DirectTimeline`、四类 `SessionBinding`、发送快照冻结与 `claim` 重检、`DSH Session Controller` 队列/Steer/未 claim 编辑/`Stop (keepInbox)`/紧急停止、事件游标与快照续读 | 不镜像 `Main` 正文日志，不自建第二套队列或凭据库 |
| 2 后台工作、Worker/Fork 与恢复 | [`E02`](E02-background-work-worker-fork-and-recovery.md) | `WorkItem` 与 `Attempt` 状态机、唯一执行租约与重启对账（最多 3 次不叠乘重试、超时核查）、公共 `Worker` Preset（无 Alaya + `cwd` Skills）、同身份 `Fork` 闭合切点、UI-only 结果归并与全局/会话「待处理」投影、受控 `Routine/Subscription` 边界 | 不把每句聊天转成 `WorkItem`，不建有状态共享 `Worker` 池，不合并两个可写 `Session` |
| 3 Room 多人协作与跨成员同步 | [`E03`](E03-room-collaboration-and-context-sync.md) | `Room` 成员与 `Coordinator` 原子交接、无 `@` / 多 `@` 路由与逐收件人 `Delivery` 账本、正式消息流 `seq` 与流式原位持久化、下次受指派时的按需去重跨成员 Context 装配与有界临时摘要、按 `(messageId, version)` 已读状态与追加更正 | 不复制群聊到所有成员 `Session`，不全员跑相关性模型，不设 Room 全局队列或模型覆盖器 |
| 4 Alaya 可信接线与历史导入后端 | [`E04`](E04-alaya-integration-acl-and-import-pipeline.md) | 专用封装 Alaya 工具与 Host 适配（`HostOccurrence` 多作者/观察者、`sourceRef` 捕获幂等）、`(Bot 可读) ∩ (Room 可交付)` 服务端门禁、受限 `A→B` 委派与结果受众门禁、撤权防旧 `Session` 重放、`ContextSnapshot` 账本、`Codex`/`Claude Code` 只读增量扫描+本地脱敏+批次恢复（含合法 0 记忆）、记忆核对纠错及成本评估治理、归档/永久删除清理与墓碑 | 不在 Exodus 重写记忆选择或排序，不备份整份外部会话明文快照，不用 UI 隐藏代替撤权 |
| 5 视觉底座、壳层、导航与创建引导 | [`E05`](E05-visual-tokens-shell-nav-and-onboarding.md) | 基于 `DSH Client UI` 的薄荷雾语义 Token、OFL 打包字体、`Bot` 身份光球（尺寸分级/六态/Room 簇/`Worker` 虚线无眼球/减少动效）、无 Dashboard 三栏响应式壳层与路由恢复、左栏（置顶主 Bot、分区、三类独立徽标、悬停冻结 FLIP、搜索）、首次引导/主 Bot 批量创建结果卡与历史导入向导 UI | 不另起第二套前端框架，不画假就绪对话态，不让扫描选择草稿自动提交 Alaya |
| 6 中央会话、Composer、右栏与工作轨道 | [`E06`](E06-chat-composer-right-panel-and-work-lanes.md) | `Main`/`Fork`/只读 `Worker`/`Room` 中央视图与过程折叠、中央⇄右栏平滑迁移身份块（悬停切换「记忆」）、Composer（Model、磁吸 `Effort` 档位、区分 `@Bot` 与 `@文件`、`cwd` 条、Session 等待条、Send/Stop 形变与中文 IME 防误发）、右侧四纯图标面板（`工作/文件/预览/更改` 及多维资源去重标签）、工作轨道与待处理面板交互 | 不给只读 `Worker` 加聊天框，不因点看旧文件篡改未来 `cwd`，不做右侧文件树拖拽进聊天 |
| 7 受控富组件、记忆浮层与 Context 环 | [`E07`](E07-controlled-rich-ui-and-context-memory-surfaces.md) | 受控白名单 UI 组件渲染与 Host 路径/数据/限额校验、`Native`+`PTC` 完整调用门禁（`Preparing` 绝不提前执行）、正文 `{{ui:key}}` 交错锚点、本地视图状态 vs 绑定原作者的表单提交与受限通道保持、划词与块级「引用继续提问」、轻量记忆浮层（3–5 条最近+全库受权搜索）、Composer `Context` 用量环与真实 `ContextSnapshot` 二级 Alaya 明细 | 不执行模型任意 HTML/JS，不在每条消息旁堆常驻 Context 按钮，不从总 Token 反猜注入记忆 |
| 8 个人中心、记忆图谱、连接与收口验收 | [`E08`](E08-personal-center-memory-graph-and-lifecycle-closeout.md) | 个人中心四 Tab（`总览` 真实 Usage 与热力图、`用量分析` 多维归因、`记忆` 有界邻域 Graph Canvas + 列表回退 + 安全只读外部来源查看器 + 纠错与治理入口、`模型连接` Provider 优先目录与能力检测授权/高级 CPA）、全局设置与 `Bot` 独立 Skill 筛选、归档交接检查与永久删除闭环、全链路替真与首版总验收 | 不填演示假统计数字，不回传明文密钥，不展示未注册的网页登录，不遗留首版承诺路径上的 Mock 适配器 |

## 前后端并行推进与逐项接线顺序（Execution order）

严格遵循 [`../specs/overview.md`](../specs/overview.md) §4 的可持续集成路线——**契约先行、两端并行、逐条替真、随接随验**，不走“先写完所有后端再写前端”或“先做覆盖性全仓源码审计再写第一行代码”的串行老路：

1. **阶段 0：底座锁定与共享契约（[`E00`](E00-baseline-and-shared-contracts.md)，最先启动并快速收口）**
   锁定 `DSH` 与 `Alaya` 具体版本/提交，搭好工作区构建、`.gitignore`、Provider-free 测试守卫、`docs/handbook/` 骨架，落地前后端共用的领域 ID、命令/回执 DTO、事件订阅游标与可替换 `ExodusDataPort`（Live / Mock 双实现边界，Mock 强制带 `mock_unwired` 标记）。
2. **阶段 1：前后端双轨同时展开（`E00` 契约落盘后立即并行）**
   - **后端主线 A（[`E01`](E01-host-bot-session-and-queue.md)）：** 打通 `Cordis` 插件、`Bot` 持久身份、`DirectTimeline`、`SessionBinding`、发送配置快照冻结与 `DSH Session Controller` 原生收发/队列/`Stop (keepInbox)`/模型连接目录。
   - **前端主线 B（[`E05`](E05-visual-tokens-shell-nav-and-onboarding.md) → [`E06`](E06-chat-composer-right-panel-and-work-lanes.md)）：** 在 `DSH Client UI` 上直接落地薄荷雾 Token、打包字体、身份光球、三栏壳层、左栏导航、首次/批量创建、中央会话、Composer 与右侧四合一面板；未接通接口先走同契约 Mock Adapter 并明示未接线状态。
3. **阶段 2：逐功能替真与多会话/记忆并行扩展**
   - `E01` 就绪一项，`E05`/`E06` 即替换一项真实回执（Bot 创建 → 模型选择 → `Main` 收发流式 → 队列编辑与 `Stop` → 文件与预览），**每接通一项立即验证其页面刷新、断线续读与错误状态**。
   - 后端并行推进 **[`E02`](E02-background-work-worker-fork-and-recovery.md)（`WorkItem`/`Attempt`/公共 `Worker`/同身份 `Fork`/重启对账）** 与 **[`E03`](E03-room-collaboration-and-context-sync.md)（`Room` 路由/`seq` 正式流/按需跨成员 Context 装配）**；前端在 `E06` 工作轨道、待处理收件箱与 `Room` 视图逐条改接真实事件。
   - 记忆线独立推进 **[`E04`](E04-alaya-integration-acl-and-import-pipeline.md)（Alaya 封装工具、主体/受众交集 ACL、委派与撤权防重放、`ContextSnapshot`、外部历史扫描脱敏导入与记忆纠错）**，并与前端 [`E05`](E05-visual-tokens-shell-nav-and-onboarding.md)（导入向导）、[`E07`](E07-controlled-rich-ui-and-context-memory-surfaces.md)（记忆浮层与 Context 环）、[`E08`](E08-personal-center-memory-graph-and-lifecycle-closeout.md)（记忆网络图谱与来源查看器）合拢。
4. **阶段 3：受控富表达、个人中心与生命周期总收口（[`E07`](E07-controlled-rich-ui-and-context-memory-surfaces.md) + [`E08`](E08-personal-center-memory-graph-and-lifecycle-closeout.md)）**
   沿 `DSH` Tool / Conversation Slot 落地受控白名单富组件（覆盖 `Native` 与 `PTC` 回放）、个人中心四 Tab、成本评估后的治理动作、`Bot` 归档交接与永久删除（含共享消息墓碑与用户导入源保留），清零首版承诺路径上的全部 Mock 适配器，完成崩溃恢复、撤权拦截与断线重连闭环验收。

## 首版范围门禁：必交闭环、成本评估项与明确后置

| 类别 | 包含内容 | 执行规则 |
| --- | --- | --- |
| **首版必交闭环** | 持久 `Bot` 私聊（`Main`）、`Room` 协作与按需跨成员同步、公共临时 `Worker` 与同身份 `Fork`、真实过程折叠与工作轨道/`待处理`、Alaya 真实接入（捕获/Recall/受众交集/受限委派/撤权防重放/记忆核对与纠错）、`Codex CLI` & `Claude Code` 历史只读脱敏导入、受控交互富组件核心集（不必交齐候选全集）、个人中心四 Tab、恢复/停止/归档/永久删除 | 必须接通真实 `DSH` + `Host` + `Alaya` 路径并通过边界测试；不得以 Mock 交付充数 |
| **成本评估门禁项**（首版偏好，未预承诺全交） | 1. 手动记住（评估 Alaya `user_seed` 路径，明确 `emitted` ≠ 记忆已形成）<br>2. 移除记忆（评估 `retire` 软移除审核路径，`tombstoned` ≠ 删原来源）<br>3. 来源授权管理界面（修改未来主体/受众 `grants`，≠ `privacy_erase`） | 在 [`E04`](E04-alaya-integration-acl-and-import-pipeline.md) 对照锁定版 Alaya 接口先出简短成本与语义核查结论再决定首版 UI 切片；**未接通前不开放假按钮**；但**服务端私密隔离与成员移除/删除后的撤权属于系统不变量，绝不可后置** |
| **明确后置**（首版严禁提前开发或画假入口） | 完整 `Rewind`、同位置回复多版本（`1/n`）与上下文/文件回滚；Exodus 自有费用预算上限、阈值提醒/暂停、CPA 多账号路由台与跨 Provider 自动故障切换；右侧文件树拖拽进聊天；独立开机 Dashboard；第四常驻列；浏览器自动化；外部渠道接入；复杂定时编排；跨设备同步；插件市场；深色模式（首版仅浅色，保留语义 Token）；Windows/WSL 专项适配 | **零代码、零假按钮**（如「重新生成」「恢复文件到此节点」）。原生 Git/文件 Diff 仅作只读对比，绝不宣传为文件可回滚 |

## 执行授权与成本边界

- 本轮仅获授权建立 `AGENTS.md`、镜像本地规范及 `.do-it/plans/` 启动计划文件；后续进入具体卡片实现时，按用户明确指派或授权范围在本地推进。
- 本地所有自动化单测、契约测试与联调回归**默认必须 Provider-free 且 User-data-free**：严禁在测试中向外部商用模型发起真实计费请求，严禁扫描或读取开发者本机真实的 `~/.codex`、`~/.claude` 会话历史或真实 `.env` 凭据。
- 若需进行真实模型联调、第三方字体/组件构建产物引入或远端 `git push` / PR / Release，须遵守用户明确授权边界；绝不静默切换 Provider 或打印密钥。

## 已定决策、状态字典与防走偏禁令

### 1. 四类规范状态的区分规则

1. **已确认（Confirmed）：** 用户已拍板的产品决定，实现必须严格遵守，不得借“组件库原本长这样”或“上游默认行为如此”擅自更改。
2. **工程默认（Engineering Default）：** 规范为消除开发歧义补齐的目标合同。只有在锁定版 `DSH`/`Alaya` 真实接口证据证明需要调整时才可修改，且**必须同步更新维护文档并记录可观察行为差异**，严禁代码私自偏离。
3. **候选（Candidate）：** 视觉细部或 [`../ui-ux/ui-components-and-api-reference.md`](../ui-ux/ui-components-and-api-reference.md) 中的参考组件候选，服务于已定交互语义，绝不反向扩张产品功能。
4. **待核（`NOT_VERIFIED`）：** 历史源码读码线索（`DSH fcc0ad462` / `e8f7b93`、`Alaya 6d148de`）或尚未实机跑通的边界。源码里存在某个文件名或类型名（如 `rewind`、`delivery='caller'`）**不等于**当前锁定版本可安全调用。

### 2. 全局统一状态字典（禁止合并或只靠颜色表达）

品牌强调色本身为绿色（`accent #3E9469`），因此**任何状态都必须同时具备图标 + 文字说明**（详见 [`../ui-ux/visual-spec.md`](../ui-ux/visual-spec.md) §2.2、§8），且以下语义在类型系统与 UI 上严格区分：

| 状态标识 | 确切成立条件 | 严禁混同或伪造 |
| --- | --- | --- |
| `sending`（发送中） | 客户端已发出，尚未拿到 `DSH` / `Host` 持久接收回执 | 不得提前画成已进队列或已发表 |
| `queued`（排队中 · 前面 N 条） | 目标 `Session` 有未结束 `Turn`，已获原生 `Inbox` 排队回执 | 不得与 `sending` 或跨 `Bot` 状态混淆 |
| `running`（回复中 / 工作中） | 目标 `Turn` 或 `Attempt` 已实际 `claim` 开始运行 | 目录/历史加载不得冒充模型思考中；无客观分母绝不显示进度百分比 |
| `waiting_user`（等待你处理） | 存在未决审批、阻塞式提问或需人工裁决的异常 | 看过消息、切走页面或关掉浮层**不等于**已处理；须真实回执才移出 |
| `stopped`（已停止 · 保留 N 条待处理） | 当前 `Turn` 已被用户停止，同 `Session` 既有队列按 FIFO 保留 | 不自动重试被停 `Turn`，不连带杀死已独立运行的 `Worker`/`Fork`，不宣称外部副作用已回滚 |
| `completed`（已完成 · 勾号弱化） | 满足完成条件且持久提交确认（存储失败/磁盘满绝不报完成） | 单次模型流结束、工具返回或 UI 无新 token 不自动等于 `WorkItem` 完成 |
| `zero_memory_formed`（处理完成 · 新增记忆 0 条） | `Alaya` 已完成消费但判断无需沉淀新记忆对象 | 属于**合法完成态**，严禁永久挂在“等待记忆形成”加载态；若 API 无终态则如实显示“已提交／处理状态暂不可得” |
| `failed`（执行失败 + 可展开原因） | 收到明确拒绝、校验错误或重试耗尽后的失败回执 | 不自动静默升级权限或暗换其他 `Bot` / `Provider` |
| `unknown_pending_reconcile`（结果未知，正在核实） | 提交/外部写超时或重启后失联，尚未完成回执/副作用对账 | **超时绝不等于未执行**；对账前严禁盲目重发导致重复创建或重复外部写 |
| `model_unavailable`（模型暂不可调用） | 无可用连接、凭据失效或目标模型不可达 | 允许保存未就绪 `Bot` 草稿，严禁显示可聊天态或伪造回答 |
| `mock_unwired`（模拟数据 · 尚未接通真实后端） | 开发期使用同契约 Mock 适配器驱动的视图 | 必须显式可见，收口验收前在首版承诺路径上必须清零 |

### 3. 防走偏禁令与已淘汰方案（严禁复活、重做或暗度陈仓）

以下内容在历史讨论或 `5c4fd02` 之前的旧仓库中出现过，现已**明确废止或禁止**，任何任务卡与子智能体不得重新引入：

- **禁止恢复旧底座与旧流程：** 旧 `Pi-only` 运行时（`apps/runtime/src/pi`）、旧自建 Electron 桌面桥（`apps/desktop`）、旧 `MemoryBridge` 默认禁用方案、旧 `EX-011/014/048/053` 阶段门槛与 `evidence/g1` 校验矩阵、旧「纸与光」视觉稿均已作废。
- **禁止把 `Room` 做成 `DSH agent-team` 或单 Lead 会话：** `Room` 是多个独立持久 `Bot` 的共享正式时间线，不是单个 root `Session` 下的子智能体树，也不设 `Room` 全局排队锁、统一 Model/Effort 选择器或自动选举 `Coordinator`。
- **禁止用最大 `readSeq` 判定 `Room` 已读：** 多 `Bot` 并行流式回复时，后序号消息可能先答完、前序号消息仍在补充；已读必须按 `(messageId, 已读内容/终态版本)` 记录，`seq` 只管正式排序。
- **禁止在 `Room` 原位编辑已提交用户消息：** `Main`/`Fork` 仅限 Host 确认**未 `claim`** 的纯文本排队项可按版本编辑；`Room` 已提交消息一律采用**追加新消息自然更正**，不撤回其他 `Bot` 已消费上下文，不重写历史回答。
- **禁止给公共 `Worker` 开聊天窗或挂 Alaya：** `Worker` 永远是每次新建、中央只读、默认无 Alaya 的临时执行者；不建按 `Bot` 专属的常驻有状态 `Worker` 池，也不用不支持独立 Preset 且不继承临时可写目录规则的 `subagent_fork` 直接冒充公共 `Worker` 创建路线。
- **禁止前端越权读盘或模型任意渲染代码：** 前端绝不凭模型输出的绝对路径直接读取宿主机文件；富组件 `bind` 绝不接受可执行表达式；不在主应用权限环境运行模型生成的任意 HTML/JS；`Preparing` 流式半截工具参数绝不触发数据读取、建卡或落盘。
- **禁止因界面分期或图省事绕过服务端撤权与所有权规则：** 删除 `Bot` 绝不连带删除用户拥有的外部导入来源或 `~/.codex` / `~/.claude` 原文件；已发布的 `Room` 共享消息保留并标作者「已删除」墓碑，绝不改归他人或静默抹除时间线。
- **禁止未经授权拷入受限第三方代码或字体：** `Leibox` 仅供阅读交互逻辑与动效节奏，**无权复制分发其代码、设计、Logo 或内置商业受限依赖（如非开源许可场景下的 `GSAP`）**；所有外观一律按 [`../ui-ux/visual-spec.md`](../ui-ux/visual-spec.md) 在 `DSH Client UI` 上重绘，采用的开源包与 OFL 字体必须逐项核实许可证并写入 `NOTICE`。

## 联调、测试与验证协议

- **版本先锁定再宣称兼容：** 在 [`E00`](E00-baseline-and-shared-contracts.md) 中固定所采用的 `DSH` 提交/包版本与 `Alaya` 提交/协议版本，记录在仓库配置与 `docs/handbook/` 中；上游升级必须在隔离 Profile/数据副本上先跑通历史读取、取消、恢复与 UI Slot 检查。
- **代码完成门禁：** 任何代码切片完成前必须通过 `git diff --check`、构建（`build`）、全量类型检查（`typecheck`）、结构/代码卫生检查与受影响范围的定向测试；纯文档修改须核查 `git diff` 与全部相对链接有效性。
- **真实边界必测（拒绝纯 Mock 自嗨）：** 涉及 SQLite 业务库短事务、崩溃/重启执行权接管、`Cordis` 插件生命周期、`DSH Session Controller` 队列/Steer/Stop、`Alaya` 主体与受众交集/撤权重放拦截、外部 JSONL 增量导入与敏感信息遮盖、受控富组件路径校验与回放的改动，**必须至少包含一条穿过真实边界（真实本地 SQLite、真实插件宿主/Loopback 传输、真实临时文件目录夹具）的自动化验证**，同时覆盖成功路径与拒绝/撤权/中断恢复路径。
- **UI 与交互必验维度：** 覆盖空态、骨架加载、模型未就绪/不可调用、权限拒绝、部分成功、主动停止（保留队列）、结果未知待核实、合法 0 记忆；同时检查窄窗覆盖面板、全键盘焦点环与 Esc 焦点回收、触控热区（`≥44×44`）、中文输入法（IME `compositionstart`/`compositionend` 候选词回车不误发）以及 `prefers-reduced-motion` 降级表现。
- **诚实报告证据缺口：** 汇报时列出实际执行的命令、输入范围与观察结果；尚未接通真实 `DSH` 或 `Alaya` 守护进程的部分明确标注 `NOT_VERIFIED` 与剩余接线项。

## 活动任务卡（Active cards）

| 卡片 | 归属轨道 | 负责的核心产出 | 前置依赖 | 下一步动作 |
| --- | --- | --- | --- | --- |
| [`E00`](E00-baseline-and-shared-contracts.md) | 共同基础 | 锁定 `DSH`+`Alaya` 版本、工作区工程脚手架、`.gitignore`、`docs/handbook/`、共享业务类型/RPC/事件契约、`ExodusDataPort`（Mock/Live 边界）、测试隔离守卫与 `NOTICE` 门禁 | 无（首张启动卡） | 核定本地/上游 `DSH` 与 `Alaya` 引入方式，初始化 monorepo 与共享 `protocol/contracts` 包 |
| [`E01`](E01-host-bot-session-and-queue.md) | 后端 Host | `Cordis` 插件、`Bot` 身份与默认配置、`DirectTimeline`、`SessionBinding`、发送快照冻结 vs `claim` 鉴权、`DSH` 队列/Steer/未 claim 编辑/`Stop` 接线、事件游标流 | `E00` | 建立最小 SQLite 业务存储与 `Bot` + `Main SessionBinding` 原生收发闭环 |
| [`E02`](E02-background-work-worker-fork-and-recovery.md) | 后端 Host | `WorkItem` & `Attempt` 状态机、唯一执行租约与重启/超时对账、公共无 Alaya `Worker` Preset（`cwd` Skills）、同身份 `Fork`、UI-only 结果回收与「待处理」投影 | `E00`, `E01` | 核实锁定版 `DSH` 的 `Worker Preset` 隔离与 `Session Fork` / `delivery` 回交接口并落盘状态机 |
| [`E03`](E03-room-collaboration-and-context-sync.md) | 后端 Host | `Room` 成员与 `Coordinator` 原子交接、`@` 路由与多收件 `Delivery` 账本、正式流 `seq` 原位流式更新、按需去重跨成员 Context 装配、按消息版本已读与追加更正 | `E00`, `E01` | 实现 `Room` 正式时间线短事务与多收件独立 `SessionBinding` 投递/取消竞态控制 |
| [`E04`](E04-alaya-integration-acl-and-import-pipeline.md) | 记忆与导入 | 专用 Alaya 封装工具与 `HostOccurrence` 映射、`(Bot 可读) ∩ (Room 可交付)` 与受限委派/撤权防重放、`ContextSnapshot`、`Codex`/`Claude Code` 只读脱敏增量导入、纠错与治理成本评估、归档/永久删除数据清理 | `E00`（与 `E01`–`E03` 并行合拢） | 对照固定版 `Alaya` 建立可信主体/受众适配端口与本地 JSONL 敏感检测增量导入管线 |
| [`E05`](E05-visual-tokens-shell-nav-and-onboarding.md) | 前端 UI | `DSH Client UI` 薄荷雾 Token、OFL 打包字体、`Bot` 光球组件、三栏壳层与路由保存、左栏分区/三徽标/FLIP/搜索、首次创建引导/主 Bot 批量创建卡与历史导入向导 UI | `E00`（与 `E01` 直接并行） | 落地语义 CSS Token、字体与光球基础组件，跑通三栏骨架与首次/日常创建流（先接同契约 Mock，随 `E01`/`E04` 替真） |
| [`E06`](E06-chat-composer-right-panel-and-work-lanes.md) | 前端 UI | 中央 `Main`/`Fork`/只读 `Worker`/`Room` 视图与过程折叠、迁移身份块、Composer（磁吸 `Effort`、`@Bot`/`@文件`、`cwd` 条、等待条、Stop/IME）、右侧四纯图标面板与资源去重、工作轨道与待处理 UI | `E00`, `E05`（联调接 `E01`–`E03`） | 改造 `DSH` 会话主区、Composer 控制带与右栏四视图切换，逐条接入 `E01`–`E03` 真实回执 |
| [`E07`](E07-controlled-rich-ui-and-context-memory-surfaces.md) | 前端 + Host 协同 | 受控白名单富组件（`Native`+`PTC` 完整调用校验、`{{ui:key}}` 交错锚点、本地交互 vs 绑定原作者提交、块级引用提问）、轻量记忆浮层、Composer `Context` 用量环与 `ContextSnapshot` 二级 Alaya 明细 | `E00`, `E05`, `E06`（联调接 `E01`, `E04`） | 定义受控组件 schema/source 白名单校验器，接入 `DSH` Conversation/Tool Slot 与 `ContextMeter` 扩展 |
| [`E08`](E08-personal-center-memory-graph-and-lifecycle-closeout.md) | 前端 + 全栈收口 | 个人中心四 Tab（`总览`、`用量分析`、`记忆` 有界图谱+列表+安全外部源查看器+纠错/治理、`模型连接` Provider 目录与高级 CPA）、全局设置与 `Bot` Skill 筛选、归档交接与永久删除墓碑闭环、全仓去 Mock 总验收 | `E01`–`E07` | 完成个人中心与记忆图谱接线，清零首版路径 Mock 适配器并跑通重启恢复、撤权与永久删除端到端验收 |

## 协作与工作区规则（Working rules）

- 根目录检出（`/home/tdwhere/vibe/Exodus`）作为主协调与集成检出；`.do-it/` 保持本地维护（在 `E00` 加入 `.gitignore`）。
- 独立并行的写代码任务使用 `.worktrees/<task-name>` 独立分支隔离开发（新 worktree 内先执行 `codegraph init -i`，绝不跨树借用 `.codegraph/`），各自跑通构建、类型与定向边界测试后交由主协调者核验合并，不在 `main` 上多人直接混写未闭合半成品。
- 模块、文件、类型、函数与测试一律按**领域职责**命名（如 `session-binding.ts`、`room-context-assembler.ts`），**严禁**把 `E00`–`E08` 卡片编号写进源码符号或文件名。
- 就地更新本 `README.md` 与对应任务卡状态，删除过时假设；关键单行结论同步追加至 [`../worklog/exodus-v1.md`](../worklog/exodus-v1.md)；完成验收的卡片移入 [`done/`](done/README.md)。

## 首版完成判据（Done means）

1. **核心闭环真实跑通：** 至少两个独立持久 `Bot`（各自 `Main` 连续私聊）、至少一个多人 `Room`（无 `@` 协调与多 `@` 并行投递、按需跨成员去重同步）、公共临时 `Worker`（只读、默认无 Alaya、`cwd` 项目 Skills）与同身份 `Fork`、受控富组件核心集、个人中心四 Tab 及 `Codex`/`Claude Code` 历史脱敏导入在单一集成版本上全部走真实 `DSH` + `Host` + `Alaya` 路径跑通，首版承诺范围内**零残留 Mock 适配器**。
2. **权限、隐私与撤权不变量成立：** 服务端强制校验 `(Bot 可读) ∩ (Room 可交付)`、受限 `A→B` 委派与结果发布门禁、外部导入冻结目标 `botId`；成员移除/撤权/归档/永久删除能真实阻断后续 Recall、展开、缓存及下一请求对旧 `Session` 的历史重放；永久删除保留用户导入源与共享消息「已删除」墓碑且不误伤其他 `Bot` 认知。
3. **并发、停止与崩溃恢复诚实可靠：** 同 `Session` 单 `Turn` 写入、跨绑定无全局锁、发送配置冻结、`Stop` 保留队列、超时/重启执行租约对账与最多 3 次不叠乘重试全部通过真实边界回归验证，无虚假乐观成功态或已淘汰的假 Rewind/文件回滚按钮。
4. **视觉、无障碍与资产许可达标：** 薄荷雾语义 Token、光球状态、OFL 打包字体（含 `tabular-nums`）、三类独立提醒徽标、中文 IME 防误发、全键盘焦点与 `prefers-reduced-motion` 均符合 [`../ui-ux/visual-spec.md`](../ui-ux/visual-spec.md)，且全部第三方代码/字体许可证已核清并登记于 `NOTICE`。
5. **成本评估项有明确着落：** 手动记住、移除记忆、来源授权管理界面已基于锁定版 `Alaya` 完成书面评估并按结论交付真实可用切片或诚实关闭未开放入口。
6. **工程门禁全绿：** 在干净集成检出上，`build`、`typecheck`、代码结构/卫生检查与全部 Provider-free 单元及真实边界集成测试全部通过，卡片状态与 `docs/handbook/` 一致。

以上条件当前均未满足。

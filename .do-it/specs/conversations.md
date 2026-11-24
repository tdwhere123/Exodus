# Exodus 会话、人格、Room、Worker 与 Fork 行为合同

本文件回答“每种对话怎么运作”。产品决定编号 `Dxx` 见 [product.md](product.md)；对象、事务、权限与恢复见 [architecture.md](architecture.md)。界面呈现在 F0 设计后写入 [ui-ux](../ui-ux/README.md)，本文件只定义行为与后端合同。

## 1. Bot 与创建

- 两个创建入口共用一个服务端命令（D01）：用户在界面直接创建；主 Bot 在用户明确要求时通过受限工具代建。发起者从真实 binding 解析，提示词自称“我是主 Bot”不是凭据。
- 创建只需名称、头像/身份色、可用模型；不要求人格模板或长提示词。无可用模型时允许保存“未就绪”身份并提示下一步，不伪造可聊状态。
- 批量创建：一条结果消息，逐项返回真实成功/失败回执；“只重试失败项”不复制已成功的 Bot。缺必要信息时追问；闲聊中提到“想做个助手”不触发创建。
- 用户口头描述的定位可作为新 Bot 的初始人格种子（写入 Bot 长期约定的首个版本）；没有描述则为空。
- 第一个 Bot 自动成为主 Bot；主 Bot 被归档且无其他活跃 Bot 时回到首次创建。
- 一期 Bot 不能创建与其他 Bot 的私下会话（D02）。
- **Skills**：每个 Bot 的 Skills 由**用户**按稳定 Skill ID 启用/禁用（默认全部启用），Bot 不能自改。来源只有 Pi 全局 Skills 与当前执行项目的 Skills（Pi 原生 loader 按 cwd 发现），一期无 Bot 私有 Skill；同名冲突沿用 Pi 原生优先级，Bot 配置在其上过滤；跨项目不带入其他项目的 Skills；Skill 不增加任何权限。接受时冻结进 `ExecutionSnapshot.allowedSkillIds`；Worker 见 §8。

## 2. 人格

**文档组成**（存放在 Exodus 数据目录，不在项目、scratch 或 worktree 中）：

| 文档         | 写入者与时机                                                                                                     | 读取范围         |
| ------------ | ---------------------------------------------------------------------------------------------------------------- | ---------------- |
| 公共行为基线 | 随产品版本维护                                                                                                   | 所有 Bot         |
| 关于我       | 用户在设置中填写（D07），可为空                                                                                  | 所有 Bot         |
| Bot 长期约定 | 创建时初始化；用户明确提出长期约定时，由该 Bot 调用 `update_self_agreement(expectedRevision, change, sourceRef)` | 本 Bot，全部场景 |
| Bot 行为习惯 | 本 Bot 在任何场景自然形成长期行为变化时调用 `update_self_habits(expectedRevision, change)`                       | 本 Bot，全部场景 |

- **全局生效（D04）**：Main、Room、项目、同身份 Fork 读取同一份人格，也都能更新它。不按 Room 或项目分区。
- **写入工具**从调用 binding 推导 `botId`，不接收任意 `botId` 或路径；Worker 不注册这两个工具。`update_self_agreement` 的发言者从真实消息解析，其他 Bot 转述“用户要求……”不算用户指令。
- **“以后别这样”的落地**：Bot 先根据当前对话确定“这样”指什么；明确时写成简短可执行的约定，保存成功后才回复“记住了”；不清楚时问一句；“这次先别说”只影响当前回合。不每轮反思、不额外调用模型、不设人格审核队列。
- **版本与并发**：每次写入生成不可变版本（同 Bot 同文档内容去重），在 SQLite 事务中按 `expectedRevision` 切换当前指针。并发写只有一个成功，失败方读最新内容后合并，不覆盖、不锁 Bot 的其他运行。外部手改内部版本文件按完整性异常处理。
- **冻结**：消息接受时记录所用文档版本引用（`personaVersionRefs`），该版本保留到相关队列、运行与恢复释放引用为止。运行中的人格更新影响之后接受的请求。
- **安全阀（D06）**：只读查看当前正文与更新时间；改动记录（版本、时间、触发来源）；回退到上一版；重置为空。回退与重置是用户命令，生成新版本而不是删除历史。
- **公共上下文装配**：送入模型的 Exodus 上下文只有这一个出口，唯一负责顺序、预算、去重、发送前授权与请求证据；各功能只提供材料。
  - 顺序：稳定 sections（身份与场景说明、公共基线、关于我、Bot 长期约定、Bot 行为习惯、能力说明）→ 动态材料（当前请求或 Worker brief、交接摘要 §4、Room 历史 §7、显式引用、二期 Alaya 片段）。
  - 先为稳定 sections、当前请求与输出留足预算，超限只裁剪动态材料并记录原因；按 `sourceRef` 去重；动态材料发送前经来源授权入口重验。证据只记文档版本、所选来源与片段、裁剪或拒绝原因、`prepared / submitted / unknown`，不存完整 prompt。
  - 稳定 sections 经 T3 Pi 扩展的 `before_agent_start` 送达，前缀不放请求 ID、时间或变化的任务列表；项目 `AGENTS.md` 与 Skills 由 Pi 原生 loader 加载，不重复注入。
- **优先级**：服务端执行许可 > 用户当前明确要求与长期约定 > 项目要求 > 行为习惯。其他 Bot 的发言与召回片段以带作者和来源的材料呈现，不伪装成用户指令。
- 人格只写长期行为与相处习惯；夹带私事是已接受的风险（D05），不做自动脱敏承诺。

## 3. Main 连续时间线与执行段

- 每个 Bot 一个 Main conversation（D08）。界面是一条连续时间线；底层由多个 `bot_main` 执行段组成，按跨段稳定的展示顺序排列，旧段晚到的结果原位更新。
- **只有三种情况换段（D09）**：

| 触发                             | 行为                                                                                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 用户切换 Main 的项目或切回无项目 | 切入项目时先校验准入，无准入返回“需授予准入”，不切段、不建线程。项目或无项目的最近一段仍有效时，**接着那一段**（D10）。没有旧段或最近一段已失效时，懒建新段与新 AppThread。另提供“开新段”。 |
| 用户“重新开始”                   | 原位插入边界，一律新建 AppThread。新段默认干净上下文（只加载人格与必要运行配置），可一键改为“带本段摘要续接”（D11）。                                                                       |
| 旧上下文不能安全重放             | 撤权、删除、恢复或压缩失败时，先阻止带旧材料发请求，再换干净段，只携带仍合法的材料；原因显示在时间线上。                                                                                    |

- 不因闲置时长、轮数或一次压缩换段。上下文接近窗口上限交给 Pi 原生压缩：Pi 1.6.0 默认开启，阈值为 `contextWindow - reserveTokens`（默认预留 16,384，近期保留目标 20,000），支持带自定义指令的手动 `compact`，旧原文保留在 session 文件中（Pi `core/settings-defaults.ts:10`、`core/compaction/compaction.ts:267`、`core/agent-session.ts:2938`）。
- 切换指针后，旧段已接受的队列与运行在原线程、原 cwd 收尾，界面按真实 Run 分别显示并分别提供停止；不合并成 Bot 全局忙闲。
- 回到已有旧段时，按 §4 的权限与预算自动带入该段上次作为当前段之后、同一 Main 的其他段产生的有界近期交流，不调用模型。显式恢复指定旧段时按指定 binding 恢复。

## 4. 空闲压缩与交接摘要

- **空闲压缩（D13）**：扩展 T3 现有空闲压缩到 Pi driver。上游现状：`apps/server/src/orchestration-v2/IdleCompaction.ts` 在 prompt cache 过期前约 2 分钟发起压缩，调度入口 `IdleCompactionService.ts:40` 只处理 Claude 实例，最小上下文阈值为 200,000 token（`packages/shared/src/claudeCompaction.ts:46`）。Exodus 的阈值按 Pi 模型的上下文窗口设定并记录理由。缓存有效期取 Pi 的 `getPromptCacheTtlMs`（`packages/ai/src/cache-warming.ts:55`），返回 `undefined`（缓存关闭或模型无 TTL）时跳过；与 Pi 缓存保温（默认 `idle` 模式，空闲最多 30 分钟）协调，不重复压缩。
- 压缩结果是 Pi session 中的摘要条目，旧原文保留。Exodus 记录该摘要的定位、覆盖范围与来源，时间线上显示一条轻提示，可展开查看。
- **交接**：切项目、“带本段摘要续接”、Fork 失败后的“带摘要续接”都向公共装配（§2）提供交接材料：最近一份来源均可披露的压缩摘要 + 有界近期交流 + 用户明确引用的原文。切换时不额外调用模型。预算、去重与授权检查由公共装配负责；选材复用 T3 `ContextHandoffService`（`apps/server/src/orchestration-v2/ContextHandoffService.ts:531`，`packages/provider-core/src/server/handoffBudget.ts:105`）。
- 交接材料作为切换或恢复后目标段首个 Run 的 handoff 保存，关联 `sourceRef + revision`、省略范围与交付状态；段边界可展开“本次带入了什么”并回跳原文。恢复时重验来源权限，无法拆分的混合摘要整体舍弃。

## 5. 章节与轨道投影

- **章节（D11、D12）**：用户可在任意消息处“标记章节”并命名，立即可回看，不改变模型上下文。自动路标只打在项目切换点与跨天日期分隔；标题用日期加首句截断，可改名，不调用模型。Pi 压缩不作为章节。
- **轨道投影合同**（前端呈现由 F0 设计）：

| 投影         | 最少返回                                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 全线概览     | `conversationId`、快照版本、可见轮次总数、按屏幕分辨率聚合的刻度桶（起止位置、代表锚点、数量）。比例按整条历史计算，不随已加载页数伸缩。 |
| 章节与段标记 | 稳定 `anchorId`、顺序、时间、标题或项目、来源、预览；段标记可展开交接内容。                                                              |
| 定位窗口     | `windowAround(anchorId)` 返回锚点附近一页及前后游标；每行带原 `bindingId/threadId/runId/messageId`。                                     |
| 分叉与派发点 | Fork 切点（子 conversation 与原切点引用）、Worker 派发点（WorkItem 引用）。                                                              |

- 段内历史复用 T3 分页（`apps/server/src/orchestration-v2/threadHistoryPaging.ts:16`、`:137`）；跨段概览、章节定位与锚点跳读由 Exodus 投影提供。验收场景：只加载了最近十轮，仍能直接定位到半年前的某一轮；看完回来，新消息仍发往当前段。
- 会话内搜索：已加载部分在前端搜索，更早历史由后端检索后返回锚点。

## 6. 发送、队列、插话与停止

- 发送：服务端解析目标 Bot 与当前段，检查生命周期与模型就绪，冻结 `ExecutionSnapshot`，用稳定 `requestId` 提交 T3 命令。界面可先显示“发送中”，只有原生回执后才显示排队或运行。
- Main 中修改模型/Effort 更新 Bot 默认配置，影响之后接受的 Main 与 Room 请求；Fork 中修改只影响该 Fork。查看旧文件、切右栏、点头像不改执行配置。
- 队列按执行线程 FIFO，无 Bot 全局锁。未开始的纯文本队列项可编辑或取消，与开始执行的竞态以 Host 回执为准。
- 插话绑定当前活动 Run，沿用其冻结配置；只有能可靠移除原项时才允许把队列项改为插话，否则作为新的补充指令。
- 停止（D22）：只停指定 `runId`，对应线程的队列进入暂停。Pi 通过 `clear_queue` 清掉的未消费插话退回暂停队列，作为普通排队项保留。只有用户明确“继续”或“清空”才改变旧排队项。暂停期间的新发送必须携带用户对旧队列的选择（继续后再发 / 清空后发送），不默认释放；重连不改变暂停状态。主动停止的 Turn 不自动重试。

## 7. Room

- **路由（D15）**：Room 必须有 Coordinator。无 `@` 只投 Coordinator；`@A @B` 只投 A、B，不额外唤醒 Coordinator 或其他成员。Bot 提及与文件提及是不同的结构化类型，不按显示名字猜收件人。没有有效 Coordinator 时，无 `@` 发送给出可处理的错误，点名有效成员照常。
- **接受**：一个事务内提交用户消息、冻结的收件集合、每人一个 `RecipientDelivery`、稳定 `commandId` 与派发 effect。冻结消息版本、成员与 Coordinator 版本、每人的模型与 binding。之后换 Coordinator 或改模型不重路由已接受项。
- **执行**：每个成员在自己的 `(roomId, botId, scopeProjectId)` binding 中原生排队，一人忙不锁整个 Room。停止某成员只作用于其当前 Run，该成员对应的队列同样暂停；取消某个未开始的 Delivery 不影响他人。
- **时间线**：Bot 回复开始发表时分配 `seq`，流式原位更新；先开始后完成的不因完成时间重排。流式 delta 只用于界面，不作为其他成员的正式上下文；完整发表或明确保留为“已中断”的正文才是正式来源。回复已分配 `seq`、尚未完成时作者被移出 Room：该消息保留 `seq` 位置，标为“已中断”并显示已产生的正文，但不作为之后其他成员的上下文来源。已读状态不按最大 `seq` 推断。
- **历史材料**：成员实际收到下一次请求时，Room 向公共装配（§2）提供已正式提交、当前可见的 Room 消息中的明确引用、必要回复链与近期片段，带作者与引用；预算、去重、授权与交付记录由公共装配负责。打开 Room、翻页、加入成员、Worker 完成都不唤醒任何 Bot。
- **成员**：新成员默认可读入群前的正式消息（D17）；展开历史附件另验当前权限。移除成员后停止其活跃运行，阻止下一次读取、发送与发表。若其 session 含不能安全重放的材料，在以后重新获得权限并需要执行时重建 binding，只携带合法材料。
- **挂载项目（D16）**：Room 可挂一个当前讨论项目，表示允许把该项目工作结果贴进本 Room；成员执行项目工作仍需各自准入。已接受工作的执行项目与回交锚点在接受时固定；结果贴进 Room 前按**当前**挂载重验，挂载已变更时结果留在受限工作视图（见 [architecture §10](architecture.md#10-项目准入与来源授权)）。
- **Room 中发起 Worker**：入口与执行同 §8；结果回到 Room 时按上一条重验披露权限。
- **更正与重试**：已提交的用户消息不原位修改，用追加更正。部分失败只重试确定未成功且仍有权限的收件人；`unknown` 先对账。
- 移除或归档 Coordinator 的命令必须同时指定继任者，否则被拒绝。

## 8. Worker

- **统一入口 `work.startWorker`**（D18），两种发起方式共用一个服务端接纳器：用户在界面明确交办（可从空闲 Main 发起，零父 Run）；对话中由 Bot 调用受限 MCP 工具。Exodus binding 下的裸 `delegate_task`（入口 `apps/server/src/mcp/OrchestratorMcpService.ts:2855`）必须路由到这个接纳器，不留绕过 WorkItem 的派发路径。
- **接纳**：同一事务写 WorkItem、Attempt、冻结参数、命令回执与派发 effect。确定发起主体、原消息/对话锚点、目标 Project、任务 brief、可带来源、工具上限、模型实例、结果受众与完成策略 `never`。相同命令键同载荷返回原工作，异载荷拒绝。派发与恢复都重验准入。跨项目时 cwd 从目标 Project 解析，origin 只决定结果回到哪里；Bot 无目标项目准入时，一步确认即授予准入（D14）。
- **两条执行路径**：
  - 存在真实父 Run：复用 T3 durable delegation 的子线程、运行、终态与清理。需放开本地同项目限制（`apps/server/src/mcp/OrchestratorMcpService.ts:2874`），并修正子线程构造器展开父 thread 后误带父项目/目录的问题（`packages/provider-core/src/server/subagentProjection.ts:53`）。
  - 空闲 Main、无父 Run：用 `ThreadLaunchService` 在目标项目创建独立工作线程（`apps/server/src/orchestration-v2/ThreadLaunchService.ts:1338`），Attempt 保存子线程 ID 并订阅原生终态，不伪造父回合。
- **完成不唤醒（`completionWake: never`）**：T3 现有策略只有 `always / settled_only`（`packages/contracts/src/orchestrationV2.ts:3775`）。`never` 只用于 Exodus Worker，必须覆盖：完成规划把父投递收为 `disposed` 但保留子结果与原生收尾；cohort 纳入、队列领取、follow-up 强制 `always`、政策修改、siblings 再排队；MCP wait 超时/中断升级为 `always`；`DelegatedTaskQuestionReactor` 直接向父线程派发消息（`apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.ts:46`）；远程委派首次派发按 wait/async 选择 `settled_only/always`、follow-up 写死 `always`（`apps/server/src/peer/RemoteDelegation.ts:394`、`:488`）；重启恢复与后台提示。完整文件清单见卡片 B8。不得用 `acknowledge({observedByRunId: null})` 表示界面已读。
- **执行内容**：Worker 不加载 Bot 人格，不继承完整父历史，不注册人格写入工具；只接收 brief、授权来源与适用的项目说明。Worker 的 Skills 默认为发起 Bot 的启用集合与目标项目可用 Skills 的交集，可由 WorkItem 显式收窄；Skill 可见性不增加工具、项目或来源权限。
- **提问与审批（D19）**：保持为子线程的真实 runtime request，投影到原任务锚点与全局待处理，由用户回答特定 `childThreadId + requestId`；Worker 查看页只读，但允许回答这些请求。**只有用户主体能回答**：父 Bot 或其他 Bot 经 T3 的 `t3_pending_request`、线程工具回答入口（`apps/server/src/mcp/toolkits/thread/handlers.ts:265`）提交的答案被拒；同步等待（`OrchestratorMcpService.ts:2018`）只向父 Bot 返回状态，不返回可代答的问题内容。重复回答不重复提交。重启后已失效的审批如实显示。
- **结果**：发布时校验原 Attempt、取消状态、来源与目标当前可见性；超时未知先对账。“界面已送达 / 用户已查看”单独记录，不冒充模型已读。后续用户主动询问或要求整合，按正常对话路径处理。

## 9. Fork

- 一期只从 Main 或 Fork 发起 Fork。用户要求“让它本人去做”或从历史消息分叉时，使用 T3 原生 fork，保持 `botId`，新建 `bot_fork` binding 与 conversation，记录来源 thread、切点、目标与原受众。
- **只从可证明的已关闭切点分叉**：Pi 内部 API 支持在 entry 的 `before` 或 `at` 分叉，但固定版 RPC 的 `fork` 只传 `entryId`、采用默认 `before`（Pi `modes/rpc/rpc-mode.ts:626`），不能把 `at` 当现成能力。T3 适配器从原 provider turn、session 文件与后续 entry 推导边界（`packages/provider-pi/src/server/adapter.ts:4024`、`:4235`）；不把任意气泡或跨段聚合时间线当成一个原生 session。父线程未执行的队列不随 Fork 复制。
- **严格模式（D20）**：`thread.fork` 回执只代表目标线程已创建，真正的原生分叉在子线程首次运行时执行（`apps/server/src/orchestration-v2/ThreadForkService.ts:152`、`ProviderTurnStartService.ts:1421`）。T3 有两处会自动改用 portable history：调用原生 fork **之前**，因实例不同、原生来源不足等条件直接选择 `portable_context`（`apps/server/src/orchestration-v2/CommandPolicy.ts:438`、`Orchestrator.ts:8971`）；原生调用失败或重试耗尽**之后**降级（`ProviderTurnStartService.ts:1435`）。Exodus 严格 Fork 在这两处都返回失败，等待 `native_fork` 结果后才算成功；T3 Side Chat 保持原行为。
- **带摘要续接**：失败后由用户另选，是独立命令；新建明确标为“续接”的会话，交接材料按 §4 组装并重验来源。跨项目分叉不尝试原生 Fork，直接引导此路径。
- Fork 可独立修改本分支的模型/Effort，不回写 Bot 默认。Fork 与 Main 各自可继续聊天，不合并两个可写 session。
- **结果（D21）**：留在 Fork 中，原对话显示锚点。用户可显式“带回结论”，只在原对话生成一条引用 Fork 来源的消息，不派发给模型。

## 10. WorkItem 与结果归属

- 普通闲聊与纯环境观察均不建 WorkItem、不开 Worker、不调用 Alaya 占位功能；只有用户在界面明确交办、对话中 Bot 受控发起，或环境执行规则显式配置转为后台工作时才经接纳器创建 WorkItem（后者记录真实环境事件 `SourceRef`、规则 ID、责任 `botId` 与预选合法回交目标，绝不为无会话事件伪造用户消息或父 Run）。
- `origin` 在创建时固定：conversation、message、binding、发起 Bot/用户、发布受众。切页面、换主 Bot、换 Coordinator 都不改变回交目标。
- 成果包含真实文件/产物引用、版本或摘要、执行者、完成条件与未完成部分；不能只凭模型说“完成了”就忽略失败命令或缺失文件。
- 子任务完成不自动完成父 WorkItem；只有需要独立完成条件的子目标才建子 WorkItem。
- 原发起会话已归档或来源不可用时，保留 Worker 只读查看与取消控制并说明原因，不私自改投主 Bot。

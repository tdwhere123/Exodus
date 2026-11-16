# Exodus｜核心架构

> 本地规范镜像（源自 Notion，最后编辑时间：2026-11-13T10:14:40.869Z）。本文件为仓库内完整原文权威副本。

整理于 2026-11-12，实施边界调整于 2026-11-13。本页定义产品范围、业务对象、执行与恢复合同。默认前后端分离、并行开发、复用 DSH 的原生执行与 Client UI；界面入口与操作反馈以 [Exodus｜前端 UX/UI 设计](../ui-ux/ux-ui-design.md) 为准；来源、召回与治理以 [Exodus｜Alaya 记忆与来源合同](alaya-memory-and-source-contract.md) 为准。

**状态约定：**“已确认”指既有产品决定；“本次工程默认/目标语义”是本轮为消除开发歧义补齐的最小合同，原生接线待核；“待核”不等于能力缺失或已经接通。下列字段表达业务含义，最终名称按实际适配确定，不宣称是 DSH 或 Alaya 已有 API。本轮未重验原有固定提交证据，也未进行运行联调。

## 1. 产品定位与范围

Exodus 是本地优先的个人多 Bot 工作环境。用户与少量独立、持久的 Bot 保持长期关系，在连续私聊、Room 协作和实际工作之间自然切换。研究、写作、生活与编程都适用，不把每句话变成任务，不强制所有场景采用编程式计划、审查和复盘。

**当前基线已确认：**前端直接在 DeepSeek Harness（DSH）现有 Client UI 上改造，后端通过 DSH Host/Cordis 插件新增少量产品业务能力，前后端以现有 Gateway/Remote 与类型化事件连接、允许并行开发。DSH 的 Agent Loop、模型、工具、Session、私聊执行事件、权限与凭据均继续复用；Alaya 独立负责长期记忆。Pi、Antigravity 是独立对照，旧 Exodus 仅作可选参考，均不约束当前实现。旧 Pi-only、Alaya 默认禁用与全量阶段交付要求已失效，不承诺跨底座迁移运行中的 Session 或工具副作用。

**首版闭环：**持久 Bot 私聊、Room、临时 Worker／同身份 Fork、真实工作过程与结果、Alaya 真实接入、恢复、权限与生命周期，以及受控交互富组件。功能可按依赖切片实现，候选组件全集不成为交付清单。浏览器自动化、外部渠道、复杂定时编排、跨设备同步、插件市场与 Windows/WSL 后置。

体验开发可模拟 Alaya，但录入、读取和更新仍经统一接口与可替换数据适配器，不在组件中硬编码业务状态。模拟不代表权限、联通或恢复通过；正式首版仍须接入真实 Alaya。框架、数据库和部署组合以实际接线选择，不继承旧 Pi/Electron 布局。

## 2. 三层职责与适配边界

| 层 | 事实或能力的权威 | 边界 |
| --- | --- | --- |
| Exodus 产品与业务扩展 | Bot 身份/配置映射、Room 成员/职责与共享正式消息、WorkItem/Attempt 关联、跨 Session 业务授权与必要投递回执 | 不复制 Main/Fork/Worker 原生会话日志，不实现第二套 Agent Loop、队列、凭据仓、权限引擎或记忆算法 |
| DSH 原生执行与 Client UI | 模型/工具调用、Main/Fork/Worker 的 Session 正文与执行事件、Inbox/Turn、原生权限及 Subagent、Fork、Skill、插件、Gateway、UI 会话视图 | 单个 root Session 不充当永久 Bot 或多人 Room；原生执行终态不自行判定跨 Session 业务 WorkItem |
| Alaya 记忆层 | 长期来源、观察/解释、经验、关系、语义索引、召回与治理 | 不替代实时成员/工作状态、操作授权或执行回执 |

**实施边界（前后端分离并行）：**前端在 DSH Client UI 的 Conversation/Views/Slots 与既有组件基础上改版式、路由和投影；后端以 DSH Host 的 Cordis 插件实现 DSH 原生能力之外的 Bot/Room/工作关系与 Alaya 可信映射。双方通过 DSH 现有 API Gateway／Remote namespaces／事件订阅及必要的新增业务接口交换稳定类型，不另设计一套跨端执行协议。前端可先使用一致合同的模拟适配器，后端直接接原生服务，边开发边替换模拟。代码边界独立，不要求额外微服务或第二个 Host，部署可沿用 DSH Web/Desktop 组合。只有确实缺失的跨 Session 业务事实才落 Exodus 数据库；本地短事务和必要的可靠投递记录按实际缺口建立，不为了形式完整重造队列或调度器。Alaya 保持宿主中立与独立版本。

前端消费业务对象与视图，由适配层映射原生 Session、事件、模型能力和工具。DSH Team 的单 root 子智能体所有权不等于多个持久 Bot 的 Room 关系。一个事实只有一个权威；投影、副本和缓存保留来源关联，不各自决定业务终态。

## 3. 对象、身份与数据一致性

| 对象 | 职责 | 不能混同 |
| --- | --- | --- |
| Bot | 稳定 botId、配置版本、明确约定与 Alaya 调用主体 | 模型、Session、进程或 Worker |
| DirectTimeline | 用户与该 Bot 的唯一连续私聊历史 | 无界 Prompt 或多个默认私聊 Session |
| Room | 共享正式时间线、成员、Coordinator 与工作引用 | 单一 Lead Session 或私聊合集 |
| WorkItem | 持续目标、完成条件、责任人、状态、产物与授权范围 | 每句聊天或每次模型请求 |
| Attempt | 一次执行的绑定、配置、实际 Usage、回执、结果及恢复事实 | 长期目标；重试不覆盖前一次尝试 |
| SessionBinding | 业务用途与实际 DSH Session 的对应关系 | Bot 身份或新的运行时 |
| Fork／Worker | 同身份独立分支／受限临时执行者 | 新的长期 Bot 类型 |

换模型、目录或视图不改变 botId 和记忆身份。经历可形成风格与习惯，但记忆不自动改写高优先级约定或扩大权限；当前明确要求优先于不适用的旧偏好。

**执行绑定（本次工程默认/目标语义，原生接线待核）：**

| 用途 | 独立绑定粒度 | 身份与回交 |
| --- | --- | --- |
| Bot Main | 每个 Bot 的主聊天绑定 | botId + DirectTimeline；保留连续历史 |
| Room 成员 | 每个 roomId + botId | 独立于该 Bot 私聊及其他 Room |
| Bot Fork | 每个分支独立绑定 | 同 botId；记录来源会话、切点与工作 |
| Worker | 每次临时执行独立绑定 | 临时执行身份 + callerBotId；无独立长期记忆身份 |

绑定记录用途、真实 sessionId、配置版本、工作目录与关联 Attempt。长期时间线不由 sessionId 充当；必要的底层 Session 更换须保留续接关系，不复制成另一个 Bot。每个 Session 只允许一个有效 Turn 写入；同 Bot 的不同绑定可以分别运行。

WorkItem 的责任人、实际执行者和结果发表位置分开。并行辅助执行保留真实派发关系，只有当前有效负责人/主尝试可决定整项工作的最终状态；独立子目标才需要子 WorkItem。结果绑定发起时间线、原请求消息、来源与受众，导航、头像聚焦或改主 Bot 不改变回交位置。子工作完成不自动完成父工作，旧尝试迟到结果保留但不得覆盖新终态。

**最小记录合同（本次工程默认/目标语义）：**

| 记录 | 必须保留的语义 |
| --- | --- |
| 正式消息与源引用 | Room 共享消息保存 messageId、roomId、seq、原作者、正文/修订、回复锚点与 DSH 来源；Main/Fork/Worker 正文和过程以 DSH Session 原生日志为准，Exodus 仅存稳定引用与必要业务附加字段 |
| 每位收件人的 Delivery | deliveryId、messageId/修订、接收者、目标绑定、路由/配置快照、原生队列/Turn 关联及回执 |
| Attempt | attemptId、workItemId、实际绑定/执行者、派发关系、配置快照、状态、Usage、结果/错误 |
| 状态命令 | requestId、明确目标、适用实体版本；服务端绑定真实调用主体 |
| 事件 | eventId、对象及版本、来源执行、可续读游标；Room 正式顺序使用提交 seq |

普通聊天无须 WorkItem；独立长期工作或外部效果需要稳定工作归属。Activation、Context Plan/View 是处理阶段或记录，不默认各建服务。采用本地业务库、短事务与受信写入入口，外部执行通过必要的 Outbox/回执续接。

**接受发送的边界：**Room 多收件由 Host 原子保存一条共享用户消息及各收件 Delivery；Main/Fork 普通发送优先直接复用 DSH 原生请求接受、requestId 去重及会话记录，只补所需业务绑定，不再镜像一份完整私聊正文。两条路径接受时均固定消息版本、目标 Bot/绑定、适用 Coordinator/路由版本、Model/Effort 与资源/目录选择。后来修改默认配置不改投已接受消息。claim、读取来源和发表前仍检查当前授权，旧快照不豁免撤权。凭据仅保留安全引用，不复制密钥。

Main Composer 的模型/Effort 修改更新该 Bot 的默认配置，供之后新接受的请求使用；Fork 的临时修改仅影响本分支之后新接受的请求，不回写 Bot 默认；Room 只读各目标 Bot 配置，不提供统一覆盖。目录选择是新工作的默认，已绑定分支保持原 cwd；引用文件不等于改目录。已有 Delivery、请求与 Attempt 均保留实际选择。

**真实绑定前提：**上述快照必须落实到整个已接受 Turn 的实际执行，包括工具返回后的后续 Step、Steer 续步和允许的请求重试；只在 claim 或首个请求前写一次 Session 配置不构成证明。实现与验收见本节「整 Turn 配置合同」。不另造可并发写同一 Session 的队列。

DSH Session Controller/Inbox 是实际请求接纳与执行队列的权威。Exodus 不重建执行队列；仅在 Room 多收件、跨 Session 回交或原生回执不足以可靠恢复时保留最小 Host Outbox/Delivery 账本。业务接受、原生排队、claim/执行、消息发表、Attempt 结束和 WorkItem 完成仍按真实事实区分，不把一个原生回执扩大解释为业务完成。未取得原生接收回执显示“发送中”；有队列回执才显示“已排队”；实际开始后才显示“处理中”。单个模型结束、工具返回或 UI 无新 token 不直接证明工作完成。

同一去重范围内，同 requestId 同内容返回既有结果，异内容报告冲突。超时先查询既有投递；若采用的原生路径无法去重或核对接收事实，进入“待核实”，不能盲目重发。投递幂等不等于外部副作用恰好一次。实体修改、接管和终态提交校验版本/当前有效 Attempt；旧执行结果不能复活已取消工作。

### 3.1 分域状态合同

以下是类型边界，不是一套全局状态枚举或任意字段笛卡尔积；各 owner 按真实回执定义自己的判别联合及合法转换，原生状态优先直接映射。

| 维度 / 类型目标 | 语义与 owner |
| --- | --- |
| `SendState` / `TurnState` | E01：客户端 `sending`、原生 `queued` 与实际 `running` / `waiting_user` / `stopped` / `completed` / `failed` 分阶段投影；`sending` 不是持久 Turn 终态 |
| `DeliveryState` / `ReconciliationState` | E01 提供跨存储交付协议，E03 拥有 Room 每收件人记录：业务持久化、待派发、原生已接纳、拒绝/取消与 `unknown_pending_reconcile` 分开；未知是证据不足，不证明执行失败或未执行 |
| `WorkItemState` / `AttemptState` | E02：工作目标与一次执行分开，Turn 完成不得自动推导 WorkItem 完成 |
| `ModelReadiness` | E01：`ready` / `model_unavailable` 等模型就绪事实；凭据连接状态另取 DSH 原生投影，不作为运行终态 |
| `MemoryProcessing` / `MemoryFormationResult` | E04：提交/接收/处理状态与形成结果分开；仅真实处理 `completed` 时可携带 `formed` 或 `zero_memory_formed`；未获终态为 `unknown`，不是零条 |
| `DataSource` | E00：`live` / `mock_unwired` 是端口数据出处，不参与执行转换；模拟结果永远不是真实联调证据 |
| `BotLifecycle` / `CleanupProgress` | E01 拥有归档/恢复/删除协调，E04 拥有 grants 与 Alaya 清理；不可逆删除意图、项级清理结果和可恢复归档分开 |

组合约束：模型不可用可与已完成历史并存，但不能接纳需要该模型的新执行；合法零记忆不等于 Turn 或工作失败；Mock 也可模拟 running，但必须携带出处且不能晋升为 live 回执。运行时 Schema 与类型测试拒绝 `TurnState = model_unavailable / zero_memory_formed / mock_unwired`、未完成记忆处理却宣称零结果，以及没有原生接纳回执的 `queued`。`null` 表示合同允许的明确无值，`undefined` 表示未提供/未查询，`[]` 表示已知空集合；Usage 未知用带原因的 `unknown` 判别分支，禁止补零。

### 3.2 跨存储投递合同

**事务边界：**Exodus SQLite 与 DSH 原生 Session 日志不是同一原子事务。E01 拥有原生投递适配、恢复与对账；E03 在一个 SQLite 短事务内提交 Room 消息、各收件人的 Delivery 与持久 Outbox 意图，事务提交只证明业务接纳，不证明 DSH 排队。Outbox 是可靠交付账本，不是第二个执行队列。

- 每个收件人有稳定 `deliveryId`、`bindingId`、固定目标 `dshSessionId`、独立 `nativeRequestId`、冻结载荷/版本及 `payloadDigest`；父用户 `requestId` 不能直接充当所有收件人的原生键。键映射先持久化，重试不可换键或静默换 Session（去重作用域可能仅限 Session）。明确目标会话切换必须先核实旧投递并建立新的续接关系。
- 提交后由持有有效派发租约/版本的 Host 在事务外调用原生接口；优先复用 DSH 按 requestId 去重的接纳基础，不重写原生 Inbox。持久化真实原生回执与队列/Turn/事件引用后才能投影 `queued` / `running`；不得从 Delivery 行存在推导原生成功。
- 崩溃恢复先接管并核实旧派发者，再以原目标 Session + nativeRequestId 对账。覆盖「提交前崩溃」「提交后未派发」「DSH 已接纳但回执丢失」「收到回执但未回写 SQLite」。已接纳则补录原回执，不再创建新 Turn；确定未接纳才沿同键派发。
- 若原生只能用同键重提取回既有回执，须先验证固定版的去重持久性、作用域、保留期和同键异载荷冲突；只有仍在可证明的去重保障内才允许这种对账。查不到记录不自动等于未执行；无法证明时保留 `unknown_pending_reconcile` 并阻止盲重发。
- 每次派发/claim/发布重验当前权限、取消与生命周期版本；撤权后仍可查询旧回执，但不能借重提做出新效果。取消与原生 claim 竞态以原生事实收敛，不能仅改 SQLite 就宣称已停止。重试持久计数/退避沿 §8，不与 SDK 重试叠乘。
- Main/Fork 普通发送优先使用原生持久接纳与去重，只存业务绑定/冻结元数据；仅在存在尚未跨过原生接纳边界的必要业务意图时使用同一 Outbox 协议，不复制完整私聊日志。

**实现接口目标（非上游现成 API）：**`NativeDeliveryPort.submit/reconcile` 接收上述稳定身份与冻结载荷，返回 `accepted`（真实 receiptRef）、`not_accepted`（可验证依据）、`rejected` 或 `unknown`；Room 与跨 Session 回交共用此协议。固定 DSH 版本的具体方法、持久去重/查询能力及重启证据仍为 `NOT_VERIFIED`，由 E01 核实，E03/E02 消费结果。

### 3.3 整 Turn 配置合同

E01 拥有 `FrozenSendSnapshot` → 原生 Turn 配置绑定。接受时冻结 Provider/Model/Effort、适用 cwd/文件版本及配置引用，绑定 requestId/Turn；之后修改 Bot 默认值或原生 Session 的可变配置只影响以后接受的请求，不改变当前 Turn 或已入队请求。凭据仍由 DSH 管理，当前安全限制与撤权优先，不保证旧凭据永远可用。

**Steer 配置归属：**显式新 Steer 绑定目标活动 Turn 的冻结执行配置，不独立选择下一 Turn 的模型；界面须区分此动作与普通发送。既有排队项转 Steer 时，先比较 Provider/Model/Effort、cwd 等执行配置是否与目标 Turn 一致：不一致则拒绝转换、保留原排队项及快照，提示继续排队或另发明确补充，绝不暗改任何一方配置。一致时仍须满足 §8 原项移除/Steer 接纳的恢复合同并重验资源权限。

用户反馈的接线风险是 DSH Agent Loop 在每个 Step 前读取模型配置；固定版行为尚待实测。优先使用原生不可变逐 Turn 配置或插件支持的请求级配置解析，覆盖所有 Step 与所有配置写入口；只在 claim 时覆盖一次全局 Session 配置不足够。不能靠 Bot 全局锁、暗换 Provider 或复制 Agent Loop 达成。

验收必须在真实 Loop + 本地假 Provider 下捕获至少两次实际请求：首 Step 工具调用暂停期间改变 Bot 默认及受支持的 Session 配置入口，工具返回后继续、Steer 与允许的重试仍使用原冻结配置；之后新接受的 Turn 使用新默认，之前已入队的仍用旧快照。目标不可用/权限撤回时明确拒绝或停止，不静默切换。另测活动 Turn 使用 X、后接受排队项使用 Y 时转 Steer 被拒绝且队列不变；配置相同的转换至多消费一次。若固定版本无安全扩展点，报告具体读取/写入路径、替代扩展方案与阻塞项，不宣称首请求通过就是整 Turn 通过，也不擅改核心循环。

## 4. 连续私聊、后台工作与执行并发

Main 保留用户与 Bot 的正式交流，包括有内容的中间回复与最终回复；工具、执行状态可折叠，Worker 内部日志不灌入主线。已有工作引用可把补充投给对应执行者，不夺走私聊入口。

| 模式 | 使用条件 | 执行与交互 |
| --- | --- | --- |
| Bot 直接执行 | 当前回答或轻量操作 | 原 Turn 完成，不为简单请求另建分支 |
| 临时 Worker | 独立、可交办的后台工作 | 独立 Session；只读查看，调整要求经发起 Bot；结果交回发起方 |
| 同 Bot Fork | 用户明确要求该 Bot 亲自执行 | 同 botId、独立 Session/Attempt；可继续对话并返回来源会话 |

由原有模型回合决定直接处理、委派或 Fork，不增加专门路由模型。明确的执行主体要求优先。Task Brief 记录目标、必要来源、完成条件与资源范围；执行优先复用原生 Preset/Skill，不建立大量强制角色模板。

**Main 真正空闲的条件：**Worker/Fork 获得真实接受回执后即可在独立 Session 推进，无须等待父 Turn 结束；Main 只有完成交接并结束自己的 Turn 后才视为空闲。Main 自己仍在生成或运行工具时，仍按同 Session Queue/Steer 处理，不能靠输入框或动画宣称已空闲。

流式是显示方式，不等于并行。一个 Session 不并发写第二个 Turn；原有读码依据中 followup 对应 next-turn，steer 对应 next-step，具体适配见 §8。同 Bot 的 Main、Room、Fork、Worker 可分别运行，受 Provider 配额、执行资源和授权约束，不建立 Bot 身份全局锁。

Fork 取合法且已闭合的历史切点，显式携带当前 Task Brief，记录源 Session、切点与配置；不复制未完成 Tool/LLM 中间态。完整 Fork 成本随父 Context 增长，独立任务优先 spawn。分支不自动实时同步主线新消息；跨分支读取限于获授权快照、已发布结果或 Alaya 来源。

Session 分叉不隔离文件、浏览器或外部资源。并行写同仓库优先独立 worktree/目录或实际资源锁，不锁住 Bot 的全部聊天。执行上下文、配置与资源是否继承，以实际创建路径核对。

**结果归并：**UI 的“Merge/回收”只把成果、来源、必要摘要与状态关联到原任务锚点，不合并两个可写 Session，不回灌全部日志，也不强制再调用模型总结。仅 UI 完成投递与模型整合是两条不同路径。

原有 DSH 读码显示 Subagent 的 delivery='parent' 可通知父 Agent 并触发后续 Turn；Host 使用 delivery='caller' 承接 UI-only 结果仍是待核选项。实际接线必须覆盖退出/恢复、权限和幂等回执，不能以进程内 Promise 代替可靠结果投递。

## 5. Room 协作、消息与协调职责

Room 独立于 Coordinator Session。创建时必须有 Coordinator，默认主 Bot，且 Coordinator 必须属于当前成员；默认选中协调者时同时满足成员约束。该角色可更换，不是新 Agent 类型，也不天然具有成员管理、授权或私人读库权。

无 @ 的开放请求在 Host 接受时交给当前 Coordinator；明确 @ 一个或多个 Bot 则只生成目标投递，不额外唤醒 Coordinator 或全员判断相关性。明确负责人和工作订阅可按实际授权直达。用户消息只出现一次，各 Bot 在自己的 Room 绑定执行；忙闲分开反馈，不设置 Room 全局等待队列。Coordinator 不自动重复转述其他 Bot 已正式发表的结果。

**正式流与顺序（本次工程默认/目标语义）：**首次展示一条 Bot 发言前，先持久化稳定 messageId、作者、来源执行与 Room seq；正文、token 和组件持续更新同一消息。其他发言按正式提交顺序追加，不等前一 Bot 完成，不按完成时间重排。原生持久消息/Attempt 与业务发表回执核对终态；重连不重复分配消息位置。暂态 token 帧可以合并，但已提交消息身份、终态和产物必须可恢复；无法还原的部分答复显示中断。

Room Message 与各成员实际消费记录是不同事实。保存、用户浏览、注入上下文和模型唤醒分开；不得把“已进 Room 时间线”显示成“所有 Bot 已读”。流式排序使用业务 seq，DSH 自己的 Session 事件顺序保持原义。

**跨成员上下文同步（本次工程默认）：**不复制 Room 全部消息到每个成员的 DSH Session，更不在后台自动唤醒成员。某 Bot 的 Room Session 下一次真正接到请求时，Host 读取该 Room 迄今已稳定提交且对“该 Bot + 本次 Room 受众”合法可见的必要共享消息；与该 Session 原生日志中已消费的内容按稳定 roomMessageId/sourceRef、修订及覆盖 seq 去重，作为标明原作者和时间顺序的受限 Context 片段装配。其他 Bot 的话不是新的用户命令；未稳定的流式 delta 不冒充已发表结论。记录本次实际装配的来源/版本/顺序与请求绑定，不能仅凭最高 seq、用户打开页面或 UI 已读标记声称 Bot 已消费。房间变长时按需提供可追溯的有界摘要和 Alaya Recall，而非反复注入全部历史。撤权或成员移除后新请求重新过滤，旧 Session 中已不可合法重放的内容必须剔除，必要时使用新的 Session 续接。具体分工固定为 E03 产出候选及消费投影、E04 做可信授权与交付证据、DSH 做最终模型请求装配，接口见 §6.1；E03 不直接写 Provider 输入。

**Coordinator 交接：**原子更新职责与版本，不重建 Room、不重跑工作、不改投已接受 Delivery。旧协调者可继续仍获授权的既有责任，但不能凭旧角色版本新增代表全 Room 的分派；明确移交 WorkItem 时更新负责人/有效尝试，继任者据此续接。迟到结果保留而不覆盖新状态。无继任者时保留 Room 和工作，暂停新的模糊协调并提示指定；明确收件投递及仍获授权的既有工作继续，不建设自动选举。

成员移除/归档先处理职责、待投递和未完工作；执行与发表均重新核对当前成员/来源权限。失权后拒绝新的来源读取和 Room 发布，已开始的执行按真实能力停止或进入待处理，不声称撤销已发生的副作用。恢复成员/Bot 不自动恢复旧角色、旧授权或被取消队列。

**背景资料与结果受众：**Room 中发布或供 Room 成员消费的材料必须符合实际目标受众的来源授权。A 向 B 传递必要私人摘录走受限委派通道，不因此成为 Room 公开消息；结果默认继承本次交付受众，不自动公示。需要向 Room 分享时另行选择可共享内容并核对目标受众/来源授权，不能把私人记忆改成无来源的公共结论。切换 UI 不改变此范围。

新成员可按当前权限浏览加入前完整共享历史，入群本身不运行模型、不生成摘要、不把全部历史注入 Prompt。成员、职责与未完工作来自业务库；具体请求读取必要近期原文并按需 Recall。长讨论确需摘要时才生成有界临时视图，保留 Room、覆盖 seq、原来源、授权/版本和生成合同；DSH 单 Session Compaction 不成为多人 Room 的权威摘要。

## 6. 上下文、记忆与 Token 成本

共用基础 [`AGENTS.md`](../../AGENTS.md) 与 Bot 明确约定归 Exodus；经历、事实、关联与情境唤起归 Alaya；任务方法归 Skills。宿主落实执行配置与授权，不能依赖 Prompt 自律提供隔离。

**Skills、工具与临时 Worker（已确认）：**Bot 保有自己的记忆与 Skill 设置；任意 Bot 均可临时创建公共 Worker，每次都是独立工作会话，不维护各 Bot 专属的 Worker 池或共享有状态 Worker Session。

- 沿用 DSH 全局/用户级、项目级 Skill 发现、来源和同名处理规则，先发现目录、按需加载正文，不把全部 Skills 注入 Prompt。
- Worker 默认不接 Alaya，也没有长期记忆；必要背景由发起 Bot 按任务授权交付。Worker 使用全局与当前项目 Skills，不受 Bot 自己的 Skill 筛选影响。Skill 可见不代表文件、工具或账号权限放开。
- 普通工具、MCP、连接与执行权限沿用 DSH 原生机制，不因 Bot 身份新增逐工具审批矩阵。Bot Fork 与公共 Worker 保持产品身份差异。
- Alaya 面向产品/模型使用专用封装工具，不作为所有执行者自动继承的普通全局 MCP 工具；封装底下可用 MCP 或既有接口。可信 Bot/Room 主体、来源权限、撤权和 Worker 默认不装载 Alaya 都须真实接线，工具名与菜单隐藏不能证明隔离。

**公共 Worker 实现建议，尚未联调：**优先显式挂载通用 Worker Preset，以真实 cwd 发现项目 Skills，并确保该配置不自动装载 Alaya 工具。Preset 接口存在不代表 Bot Skill 筛选独立、授权、结果回交已经成立，不另建 Worker Runtime。

**两类 Fork 不混同：**原有 e8f7b93 读码中，subagent_fork 使用最后完成 Turn 的历史，当前路径不支持独立 Preset；普通 Session Fork 按来源 Preset ID 的当前定义创建。不能假定动态 guard 或临时权限全部原样继承；已记录的例子是 sandbox 临时 session writable directories 不继承。这不等于“任何临时限制均不继承”，也不能把 subagent_fork 直接当成符合公共 Worker 默认无 Alaya 的创建路线。

**原有固定证据，非本轮重验或运行验收：**以下为 DSH e8f7b93a344964de3dca1ace9e72b6e4d6de87cb 的源码/文档参照，实际采用版本与联调待核。

- [父组合与显式 Preset](https://github.com/deepseek-ai/deepseek-harness/blob/e8f7b93a344964de3dca1ace9e72b6e4d6de87cb/packages/subagent/subagent/src/child-agent.ts#L177-L218)；[Skill 来源](https://github.com/deepseek-ai/deepseek-harness/blob/e8f7b93a344964de3dca1ace9e72b6e4d6de87cb/packages/skill/skill-filesystem/src/index.ts#L251-L270)。
- [Subagent Fork](https://github.com/deepseek-ai/deepseek-harness/blob/e8f7b93a344964de3dca1ace9e72b6e4d6de87cb/packages/subagent/subagent-fork-in-process/src/index.ts#L38-L77)；[普通 Session Fork](https://github.com/deepseek-ai/deepseek-harness/blob/e8f7b93a344964de3dca1ace9e72b6e4d6de87cb/packages/api/session-controller/src/commands.ts#L224-L291)；[Session writable directories](https://github.com/deepseek-ai/deepseek-harness/blob/e8f7b93a344964de3dca1ace9e72b6e4d6de87cb/packages/sandbox/sandbox-policy/README.md#session-writable-directories)。

**一个最终上下文装配位置：**DSH 在原生 Provider 请求边界最终装配共用约定、Bot 约定、当前请求、必要近期原文、实时状态、Alaya 交付与按需 Skill/工具信息，统一处理容量预算；Exodus 通过原生扩展点提交经可信授权的输入，不另建 Prompt Builder。顺序与缓存按实际能力调整，不让多个插件各自压缩同一历史。稳定前缀不混入请求 UUID、实时时钟和不断变化的工作列表；工具 Schema 稳定序列化。

Skill/Preset/工具合同及配置版本关联真实请求/Attempt，生成中不静默热改。当前撤权与必要安全更新优先于旧快照；资源缺失、版本或工具不兼容明确报错。日期仅作检索锚点，不按午夜强制压缩。Context Snapshot 记录实际提交内容与来源，不能从 Token 总数反推记忆注入，也不能把召回候选冒充模型已使用。

**来源捕获（本次工程默认/目标语义，Alaya 接线待核）：**以正文已稳定提交、可恢复的正式消息/产物版本为 capture 输入，使用稳定 sourceRef 与版本去重。仅分配消息壳或仍在 streaming 时不抓取；有实质内容的中间回复若已单独完成发布，可作为独立正式来源，不必等整个 Turn 结束。同一 Room 消息捕获一次，各 Bot 的消费/观察与独立认知关联该来源，不能复制成多份独立证据。中断正文只有在正式保留并标明中断状态时才作为该来源版本交付；不逐 token 建源，反复投递、转述或摘要不冒充新增原始事实。原作者、发送者、观察者与形成解释的 Bot 分开。成功提交来源与真实形成记忆分别按 Alaya 回执显示。

各 Bot 私聊/私人认知默认独立；主 Bot 与 Coordinator 无天然整库访问权。Room 共享记忆由 Alaya 判断值得沉淀的共同决定与背景，不逐句全存。当前仍获授权的 Bot 可在私聊相关召回 Room 来源，带到另一 Room 则重新核对受众。正常 A→B 委派可自动交付本 WorkItem 必要的私人摘录，不逐项请示，但不授予 A 的整库 Recall 或无限展开权；同伴声称“用户批准”不是授权凭证。

可信主体、多人来源映射、有限交付、撤权、缓存、治理与真实接口均归 [Exodus｜Alaya 记忆与来源合同](alaya-memory-and-source-contract.md)，Exodus 不重做记忆选择或排序。

**Token 与费用范围：**先消除无必要模型执行：不开全群相关性判断，不强制每轮计划/审查，不为打开进度面板调用模型，不让 Lead 改写已有正式结果。Main、Fork、Worker、重试与后台整理按真实请求归集 Usage，避免遗漏和重复。上下文估算不等于账单。

用户已确认首版不做 Exodus 自有费用预算、阈值提醒/自动暂停或额外费用机制。模型不可调用时如实提示；DSH/Provider 原有上下文、并发与执行限制保留。真实用量展示不取消，未知用量不显示为零或免费。

### 6.1 请求上下文接口与证据

这是 E03/E04 并行开发前须固定的共享接口目标，不是新服务或上游同名 API。E00 只建立端口基础；E03/E04 在首个消费者实现前共同定版此接口，代码落共享契约包，原生映射仍待锁定版核实。

| 责任与接口目标 | 输入 → 输出 / 必留字段 |
| --- | --- |
| E03 `RoomContextCandidatePort.list` | `roomId + botId + bindingId + requestId`、有界读取范围 → 已稳定提交的候选列表；含 `roomMessageId/sourceRef`、`contentVersion`、`seq`、原作者、文本/摘要引用及覆盖来源；有界片段带稳定 `fragmentRef` 与版本内明确单位/起止的 `sourceRange`。按实际片段覆盖证据去重，不出具最终授权或交付成功 |
| E04 `ContextAuthorizationPort.authorize` | Host 绑定的主体/受众、候选、来源版本与旧历史来源依赖 → 允许的有序片段及授权依据/版本，或 `denied` / `requires_clean_session`；每次 Provider 请求（含工具后续 Step）重验，不仅首次 claim |
| DSH 原生请求装配扩展点 | 接收已授权片段，结合原生历史/Skills/工具、预算与裁剪后组装最终请求；必须保证旧历史/摘要也经过撤权守卫。缺少可靠过滤时 E04 阻止续接，E01 负责干净 Session 绑定续接 |
| E04 `ContextDeliveryEvidence` | 从实际提交边界取得 `contextSnapshotId`、原生 request/Turn/Step 引用、真正发送的有界文本（或可还原持久引用）、顺序/来源版本/授权依据、实际 `fragmentRef/sourceRange` 覆盖及 DSH 裁剪结果与实际 Alaya deliveryRef（若有）；准备候选不构成交付证明 |
| E03 `RoomConsumptionProjection.apply` | 仅消费上述实际交付证据，以 `contextSnapshotId + request/Step + sourceRef + version + fragmentRef/sourceRange` 幂等登记实际交付覆盖；未发出/被拒绝/完全裁掉的片段不登记，部分裁剪只登记发送部分，不能标整条消息已消费；证据丢失则待核实而非推进已消费游标 |

所有接口绑定 Host 可信身份，调用方传 botId/sessionId 不等于授权。候选阶段只读取当时获准数据，最终授权再处理竞态；快照与消费记录是证据/投影，不取得授权权威。Provider 发送超时须区分「本地已提交输入」与「远端接收未知」，不得声称模型已采用。E04 不复制 DSH 最终装配逻辑，E03 不另设鉴权器；Alaya delivery 不由 Host 自造。记忆证据细节归 [Alaya 合同 §3](alaya-memory-and-source-contract.md#3-实时状态按需摘要与请求上下文)。

片段覆盖属于指定 sourceRef/version，范围单位与边界须在共享 Schema 固定；下一请求只排除有证据覆盖的部分，未发送余段仍可作为候选。摘要按自身版本/片段登记交付，覆盖原文只是来源关系，不冒称逐字消费了全部原文。若 DSH 裁剪/改写后无法可靠映射范围，标该部分消费不可核实，不提升为整消息已消费。

验收覆盖候选 A/B 中 B 在发送前撤权、预算仅选 A 的子集、首 Step 后撤权阻止旧历史重放、证据落盘中断及重复回放：实际 Provider 输入、Snapshot 与 Room 消费投影一致，拒绝/未发送内容零消费；A 仅交付前半后再次请求，已交付片段不重复选入，未发送后半仍可交付，整条 A 不提前标完。

## 7. 事件、提醒与工作可观察性

| 事件 | 首版行为 |
| --- | --- |
| 正式消息出现 | 更新对应 Bot/Room 时间线与左栏消息提醒；不重复调用模型生成摘要 |
| 普通后台进度 | 更新真实工作轨道/Activity，不抢焦点、不强制发正式 Bot 消息 |
| 工作完成 | 在业务提交后更新原任务锚点与成果；模型整合按真实需要另行触发 |
| 审批、问题或无法继续的故障 | 进入对应会话与全局待处理视图；成功以原生/Host 回执为准 |

待处理列表只是已有请求的投影，不是第二套审批队列。轨道支持展开、分页、过滤与断线续读，关闭面板不停止后台。模型中、工具中、待批准、恢复、失败与完成均有真实事件依据；无客观分母不显示百分比。秘密、无权来源和未发布内部推理不进入展示。

事件用稳定标识去重，订阅保留游标；客户端遇到缺口、服务实例变化或重连时回读权威快照，不用到达时间猜业务顺序。正式消息、终态和产物可恢复，后台推进不依赖 UI 在线。离开页面或关闭窗口不等于取消；Host 真正停止期间不承诺仍在执行，重开后按恢复合同核实。Room 并行回复不能仅用最大已读 seq 标记所有较早消息已读：按消息及可见内容/终态版本记录阅读状态，seq 仅负责正式排序，具体反馈见 UX §4。

当前必需路径是工作事件、待处理与消息提醒。用户明确请求时间/条件关注、已授权事件源触发提醒的方向保留：只有已实际接通的事件与显式授权可启用，由 Routine/Subscription 与 Source 保存条件、范围、去重和投递事实；Source → Trigger → Policy/Gate 后才判断是否告知，无新事件不运行模型。不因此新增复杂定时或通用监控系统，也不把所有简单提醒一概后置。自然聊天的兴趣/计划只按 Alaya 正常机制记忆，不自动计时、监听或扩大通知授权。额外系统通知、免打扰与完全退出后的通知行为仍未确认，不据此增加承诺。

## 8. 恢复、停止与业务完成

异常重启后恢复可安全继续的工作，不仅回读聊天。Host 先取得唯一有效执行权并核实旧执行/回执，再区分原状态继续、新 Attempt、结果未知待核实；Session 历史存在不代表外部进程已经复活。

**唯一执行权（本次工程默认/目标语义）：**执行绑定记录当前运行者/版本，接管、调度与终态写回核对当前权属和有效 Attempt。旧运行者失效后不能继续被当成当前执行或覆盖新结果。实际停止能力、原生执行权与外部副作用边界须联调；仅业务库抢锁不证明失联进程已停止，必要时保留“待核实”并阻止重复执行。

暂态失败有界重试，沿用原工程默认初次之外最多 3 次、退避和持久计数，累计真实 Usage；SDK、工具、工作层重试不可相乘。用户停止、权限拒绝与确定配置错误不自动重启。只读步骤可按政策重试；幂等外部提交复用操作 ID；外部写结果不明先查文件、Git、远端或回执，无法核实进入待处理，不能把超时等同未执行。

**队列与控制（本次工程默认/目标语义，原生接线待核）：**

| 控制 | 确切范围与后续 |
| --- | --- |
| 普通发送 | 目标 Session 空闲则处理；有未完成 Turn 则进入 next-turn，按已接纳顺序处理 |
| 补充指令/Steer | 目标执行的 next-step；不保证立即终止已发模型请求或工具 |
| 编辑/移除待处理项 | 仅未 claim 的指定项；竞态失败显示“已开始处理”，不伪报成功 |
| 停止当前回复 | 指定 Session/Turn；已停止 Turn 不自动重试，独立后台工作不因此取消 |
| 停止后发送新消息 | 请求停止当前 Turn，新消息排在既有已接纳项之后；明确显示前面 N 条，不暗造插队 |
| 取消 WorkItem | 持久化该工作取消意图，停止其有效执行/所属 Worker，禁止继续派发；不误杀无关工作 |
| 全局紧急停止 | 阻止新工作并停止可控执行；保留记录，不声称撤销已发生外部动作 |

Stop 保留既有 Inbox，剩余待处理消息可按 FIFO 继续；这不等于恢复刚停止的 Turn，也不承诺额外“暂停整个 Session 队列”能力。用户可另行移除尚未处理项。停止命令绑定发出时的 Turn/Attempt 与版本，不能误停随后开始的下一轮；“请求已接受”“执行已停”“副作用已撤销”是不同事实，通常只前两项可由真实回执证明。

Steer 不能让同一内容同时留在 next-turn 再执行一遍。把既有排队项转为补充，仅在适配可可靠地移除原项并接纳新目标、处理失败恢复时提供；否则使用明确的新补充发送。Room 多收件取消只作用所选消息尚未 claim 的 Delivery，不撤回其他 Bot 已消费内容，也不清整个 Room。

队列编辑、取消与 claim 校验版本；异步请求未核实前不做乐观终态。原有固定版本资料中 followup、steer、Inbox 编辑与 keepInbox 的描述仅是接线依据，本轮未重验。不得凭单 Session API 存在就宣布 Room 多收件合同已满足。

工作完成依据完成条件与真实结果/产物。未验证、失败、无法判定和用户明确接受分别记录；取消先于恢复调度，迟到结果可保留但不得把工作重新置为运行或完成。重试创建新 Attempt，原失败、产物与用量保留。

## 9. 权限、归档与数据安全

**已确认：**DSH 原生权限、沙箱与审批为执行权威，默认 Workspace Write + ask，可选 Read Only/Full access，不默认全部 Full access。Auto Review 是单独加载的实验性 Session 模式，可能额外调用模型、误判或继续请求用户确认，不作为默认；具体限制按采用版本核实。

运行模式不等于跨 Bot/Alaya 权限。Workspace Write 主要约束文件副作用，网络、进程和插件能力分别核实。Host 维护真实身份、成员、任务/资源范围、取消与插件治理，不另设逐工具审批引擎。cwd、Prompt、Skill、记忆、Coordinator 转述和隐藏菜单都不能提权；拒绝/失败不自动升级权限或切换路径绕过。

默认“删除 Bot”为可恢复归档，保留私人聊天与记忆。主 Bot、Coordinator 或有运行工作的 Bot 归档前，明确处理默认入口、职责、待投递和工作；由用户决定交接/取消，不能静默丢失。归档后不再接受新任务，恢复不自动夺回旧职责或复活被取消执行。

永久删除是独立命名并明确确认的操作，清除 Bot 独有私人数据。已正式发布的 Room/Workspace 共享消息、产物与必要来源关系保留，作者显示“已删除”，不再展示原名称、头像或私人资料，不把发言改归他人；仅保留不可反向解析的最小作者墓碑。共享内容自身的撤回是另一操作。

删除范围按来源所有权和实际引用确定，不能把“仅该 Bot 获授权”当成 Bot 独有数据；归用户管理的外部导入来源不会随 Bot 删除，原工具文件也不受影响。具体清理与授权语义以 Alaya 合同为准。

生命周期从核心模型建立时实现，不等管理 UI 收口。E01 拥有持久归档/删除意图、派发/claim 屏障与清理协调，以及 DSH 私有 Session/附件清理；E02 处理工作责任和有效执行，E03 处理成员/Coordinator/待投递与共享墓碑，E04 处理 grants/来源所有权与 Alaya 清理，E08 仅消费管理接口与组合验收。跨层不是原子事务：以稳定操作身份保存分项进度，重启先恢复撤权/删除屏障，再核实未知回执并继续未完成项；不可逆删除不能退回可恢复归档。

实际清理涉及 DSH 私有 Session、Alaya 私有来源/派生内容、附件和备份，按真实能力逐项记录结果，失败不报全部成功。已合法交付模型或下载的历史副本不能倒流撤销；未来 Recall、展开、缓存和新 Context 仍须检查当前授权。

存储失败、磁盘满或提交未确认时不显示已保存/已完成。产物指向真实、可读且授权有效的内容；预览不执行不可信脚本。凭据不进入模型上下文、普通日志、产物预览或诊断。本地优先不代表绝不出网，远程模型和连接器的数据发送须按实际路径说明。

备份/恢复保持业务、执行、配置与产物关系一致，记录版本并校验，不以半包覆盖可用数据；恢复旧备份不得重新开放已撤回/删除来源。权限与删除状态不能被旧业务快照倒退。

## 10. 插件、版本与仍需核实的边界

DSH 版本、Exodus 官方插件、依赖闭包、Bundle/patch 顺序与配置组成可复现发行组合。使用原生 Plugin Manager/Loader；Exodus 管允许组合、权限、升级时机与回退，不再造包管理器。活跃工作中不默认热升级核心插件，第三方代码/安装脚本按真实许可执行；Host 进程内插件不是安全沙箱。

升级在隔离 Profile/数据副本确认兼容、历史读取、取消、卸载、恢复和 UI Slot，数据迁移后不盲目降级。实际 API、模型能力和限制以锁定版本为准；源代码存在、Demo 可见、目标合同和实际接通是不同状态。

开发中随功能逐项核实：SessionBinding 与逐投递配置生效；Room 消息/多收件、跨成员 Context 与流回放；后台派发、UI-only 回交、恢复/停止；公共 Worker Preset、Skill 范围与默认无 Alaya；Alaya 主体、多人来源、受众/撤权和治理；Context 投影、UI Slot、富组件持久回放；版本/迁移兼容。它们是实施和联调中的真实边界，**不是先验完成才能开始前后端开发的门槛**。原生已有能力优先直接用，实际缺口才增加最小扩展；不恢复旧阶段门槛、任务卡、验证矩阵或发布完成率。

参考仅用于局部机制：Super-agent 的控制/执行分离和 Outbox、Cordis 的作用域/生命周期、Varin/DS Bot 的局部体验、Magic Context 的请求前投影。社区 Team/Room 可研究成员账本，不引入其自有记忆或宽权限默认。上游合并不作为关键路径；若需大量修改 DSH 核心，先说明成本与替代方案，不默默变成大 Fork。

### 接口证据

原文既有 DSH 基线为 fcc0ad462，§6 的 Skills/Worker 补充使用 e8f7b93；Alaya 原有核对基线与日期见记忆合同。本次保留这些历史固定提交证据，未重新浏览验证或运行联调，不能合并称为一套已通过的部署版本。开发时固定一个可复现的实际发行组合并随功能接线核对；动态 main 资料仅作参考，版本核验不阻断界面与后端并行开发。

- [DSH 架构](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/architecture.md)
- [Session Controller](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/api/session-controller/README.md) · [Agent Team](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/team/agent-team/README.md)
- [Subagent](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/subagent/subagent/README.md) · [Session Fork](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/subsystems/session.md) · [Assistant Stream](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/api/session-controller/src/history/assistant-stream.ts)
- [Super-agent 领域模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/001-domain.md) · [执行与恢复](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/003-execution.md)

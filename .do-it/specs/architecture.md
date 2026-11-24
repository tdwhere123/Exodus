# Exodus 架构、数据与运行时合同

产品决定见 [product.md](product.md)，会话行为见 [conversations.md](conversations.md)，富内容见 [rich-content.md](rich-content.md)。

## 1. 运行结构与目录

Exodus 与底层执行底座共用服务端：UI → `client-runtime` → RPC → {Exodus 领域服务, 执行与资源能力服务} → Pi。

| 落点                                  | 内容                                                                                          |
| ------------------------------------- | --------------------------------------------------------------------------------------------- |
| `packages/contracts` 的独立子路径     | Exodus 身份、Schema、命令与投影合同，只依赖 `effect/Schema`。                                 |
| `apps/server/src/exodus/`             | 领域服务、持久化、执行适配、公共上下文装配、人格、来源授权、Alaya 关闭接口、Exodus MCP 工具。 |
| `packages/client-runtime/src/exodus/` | 领域订阅、投影、命令。复用统一连接与重连监管，不另建状态库。                                  |
| `apps/web/src/exodus/`                | personal agent 前端（F0 设计后）。                                                            |
| 核心执行与外围能力模块                | 按集中重整与各阶段局部重整持续收敛职责，所有核心改动登记于 `docs/handbook/fork-baseline.md`。 |

**工程简洁与演进准则（Pi/Alaya 风格 · 面向 Agent 维护）**

- **局部可理解与深模块**：打开任意模块应在最少跳转内看清状态权威、权限判定、事务与外部副作用归属。仅在真实领域、阶段、副作用或复用边界拆分模块，严禁为凑行数制造单次调用 helper、透传 wrapper、空壳接口或内部 barrel 链（具体文件/函数/目录审查阈值见根 [`AGENTS.md`](../../AGENTS.md)）。
- **替代式重整与结构单向棘轮**：产品未上线、无兼容包袱。触及职责混杂或旧 ADE 假设的模块时直接重整并删除被取代路径、废弃表与旧测试，不在外围叠标志位。`B4R2` 落地 `scripts/ci/check-repository-structure.mjs` 与 `repository-structure-policy.json`（`pnpm check:structure`），锁死体量阈值、单向无环依赖、`.do-it/` 零生产导入与退役路径禁回流；历史例外须写明理由且只许随重构单向收缩（`F0R` 扩展收紧 `apps/web`）。
- **单向清晰依赖**：领域代码通过正式命令与同事务 outbox 提交，不私自启动 Pi、不绕过执行链直调模型、不跨服务篡改他人权威表；传输层（HTTP / WS / MCP 入口）只做解码、鉴权绑定、单方法调用与错误映射，不夹带业务编排与后置同步副作用。
- **无项目会话去 ADE 化**：业务 `projectId = null` 表示纯个人空间会话，运行期零隐式仓库探针、零分支/Worktree/PR 轮询（用户显式配置的独立环境订阅除外）、默认不暴露编码专属工具。`managed scratch` 仅作过渡期目录封装细节，不泄漏为领域约束。

## 2. 事实权威与正交边界

| 事实                                                | 唯一权威                                                              | Exodus 保存的内容                                                  |
| --------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 模型执行、工具调用、单线程队列、审批、运行状态      | 执行链（Orchestration + Pi）                                          | 关联 ID、业务用途、冻结快照                                        |
| Main/Fork/Worker 正文与工具过程                     | 持久消息与运行投影、Pi session 文件                                   | 稳定消息引用、跨段展示顺序、章节锚点                               |
| Room 共享正式消息                                   | Exodus Room 记录                                                      | 正文与修订、作者、`seq`、来源 message/turn 引用                    |
| Bot、主 Bot、Room 成员、项目准入                    | Exodus 领域记录                                                       | 当前版本与生命周期屏障                                             |
| WorkItem 目标与是否达成                             | Exodus WorkItem                                                       | 当前有效 Attempt、结果、产物引用                                   |
| 一次运行的开始与结束                                | 原生 Run                                                              | Attempt 到 Run 的映射，不复制运行状态机                            |
| 人格正文（公共基线 / 关于我 / 长期约定 / 行为习惯） | Exodus 人格文档版本（见 [conversations §2](conversations.md#2-人格)） | 当前指针、不可变版本链、改动原因与来源                             |
| 环境订阅、同步游标与正式环境事件                    | 对应环境来源域（复用 `Scheduler` / `SyncReactor` / `webhookDedupe`）  | 订阅范围与凭据引用、游标与覆盖区间、事件 `SourceRef`、各消费者回执 |
| 来源正文与媒体/外部资源定位                         | 对应正式消息、文件、产物、受管资源或正式环境事件                      | `SourceRef`（含受众 owner 与资源/媒体元数据）及摘要，不复制大正文  |

**两组严格正交边界（禁止合并）**

1. **身份、观察与执行维分离**：`Bot`（跨模型/Runtime 持久个体） ≠ `Conversation`（Main / Room / Fork 交互连续体） ≠ `EnvironmentSubscription`（独立于 Bot 的环境观察与游标同步） ≠ `ExecutionBinding`（单段执行线程、Pi session 与目录绑定） ≠ `WorkItem / WorkAttempt`（独立完成条件的工作目标与尝试）。关闭任意前端视图绝不终止后台观察或执行。
2. **人格四文档、长期记忆与运行时上下文维分离**：四类人格与资料文档（产品维护只读的 `public_baseline`、用户编写的 `about_me`、用户明确指令下本 Bot 更新的 `self_agreement`、本 Bot 自然演化更新的 `self_habits`）各自保有独立写权限与版本链，且与 `Alaya 经验记忆（二期只读召回）`、`运行时上下文（ContextAssembler 单轮拼装出口）` 严格正交，绝不合并为笼统的 `MemoryStore`。

Room 共享正文是唯一正式记录，成员收到的是带引用的执行输入，不得从成员线程重复导入同一条 Room 消息。

## 3. 领域对象与身份

| 对象                       | 关键字段                                                                                                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Bot`                      | `botId`、名称、头像、身份色、生命周期、默认 Pi 实例/模型/Effort、启用 Skills、配置版本                                                                                                                                |
| `BotProjectGrant`          | `botId`、`projectId`（复用 Project）、active/revoked、revision                                                                                                                                                        |
| `Conversation`             | `conversationId`、kind：`main` / `room` / `fork`、所属 Bot 或 Room                                                                                                                                                    |
| `ExecutionBinding`         | `bindingId`、`conversationId`、`botId`、kind：`bot_main` / `room_member` / `bot_fork` / `ephemeral_worker`、generation、`projectId`（业务，可空）、cwd、底层 `threadId`、provider thread/session 定位、失效原因与状态 |
| `Room` / `RoomMember`      | `roomId`、名称、`coordinatorBotId`、当前讨论项目（可空）、revision；成员 active/removed 与版本                                                                                                                        |
| `RoomMessage`              | `messageId`、`roomId`、`seq`、作者、revision、发布状态、底层来源引用                                                                                                                                                  |
| `RecipientDelivery`        | `deliveryId`、消息与 revision、目标 binding、冻结输入、`commandId`、底层 receipt/run 引用、状态                                                                                                                       |
| `WorkItem` / `WorkAttempt` | 目标与完成条件、origin、责任人、当前有效 Attempt、产物；Attempt 关联 binding 与主要 `runId`                                                                                                                           |
| `SourceRef`                | `sourceId`、owner、原生定位、revision/digest、作者、删除状态，以及可选有界的资源/媒体元数据（由 `B10` 统一扩展并经 `SourceReader` 读回）                                                                              |
| `ChapterAnchor`            | `anchorId`、`conversationId`、锚定消息、标题、来源（用户 / 项目切换 / 日期）                                                                                                                                          |

身份规则：

- `botId` 在数据集内稳定；换模型、项目、头像、主 Bot 或 Pi session 都不换。
- 底层 `threadId` / `sessionId` 只是执行定位信息（`App ID ≠ Provider Ref`），不充当 Bot、Conversation 或来源的业务身份。
- **当前新发送指针**（带版本）的键按 conversation 类型区分：Main 与 Fork 是 `conversationId`；Room 是 `(roomId, botId, scopeProjectId)`，每个成员各有一个。`scopeProjectId` 是该成员执行时所在的业务项目：Room 挂载了项目且该成员有准入时为该项目，否则为 `null`。挂载变化后，新接受的请求使用新范围的 binding，旧 binding 按原快照收尾。指针切换后，旧 binding 不接收新消息，但已接受的队列与运行照常收尾；Stop、审批、结果回交始终指向原 `threadId/runId`。
- Fork 新建 conversation 与 binding 并保持 `botId`；Worker 是临时执行身份，没有新 Bot。
- 人格与持久受管资产存放在 Exodus 独立数据目录，绝不放在 scratch、worktree 或任务目录。
- 普通聊天直接使用原生 `runId`，不为每句话建空 WorkItem/Attempt。
- 执行段的 cwd 在该段内固定，不随 UI 浏览其他文件或项目而漂移；一个 Run 只绑定一个工作范围。

## 4. 状态域与环境观察六分离

各业务状态域保持独立，不合成全局状态机：

- **WorkItem**：`open / running / waiting / completed / cancelled`。全部尝试失败且无活动执行时进入 `waiting` 并写明原因（失败、需用户决定、结果未知），不能永久停在 running。
- **WorkAttempt**：引用原生 Run 终态，另记 `dispatch_unknown / result_pending / result_committed` 等确有业务必要的阶段。
- **RecipientDelivery**：`accepted / dispatching / native_accepted / rejected / cancelled / unknown`。界面上的 queued/running 来自真实原生回执。
- **EnvironmentSubscription / Sync**：订阅启停状态、持久游标与最近恢复覆盖报告独立于 Bot 与会话；读取失败保留旧游标与失败诊断，不覆盖有效基线。
- 模型就绪、人格写入、Bot 生命周期、数据来源分别建模。`unknown` 不证明未执行；未知用量不记为 0；`null` / `undefined` / `[]` 含义明确定义。
- Run 结束不等于 WorkItem 完成；只有当前有效 Attempt 的结果满足完成条件或被用户接受才提交完成。旧 Attempt 的迟到结果归档，不覆盖新终态。

**通用环境观察与六项正交责任（D27，六项责任不等于拆六个空壳服务）**：

1. **环境订阅（Subscription）**：保存观察源、筛选范围、采集凭据作用域与启停状态，**不强制绑定 `Bot` 或会话**；后台运行期间持续维护，进程退出后保留持久状态。
2. **状态同步与游标恢复（Sync）**：维护持久检查点并在启动或重连同步时如实记录区间覆盖结果——**`full_catchup`**（宿主游标连续且区间读尽）、**`latest_snapshot`**（仅证实当前时点状态，中间过程未逐条重放）、**`history_gap`**（已知淘汰、超页截断或无法证实连续的缺失区间；单次恢复可同时记录最新快照与较早缺口，绝不单凭接收时间戳推断无遗漏）。
3. **正式事件记录（Event）**：在单一事务内提交去重后的正式环境事实（带出处与 `SourceRef` 身份）、新游标与投影通知。同一 `(sourceTarget, credentialOrProjectScope, filter)` 单次采集可被前端视图、系统通知、`WorkflowEngine`、Bot 执行规则与二期 Alaya 共享消费，不同授权上下文绝不混用合并。
4. **关联发现（Correlation）**：根据用户输入、环境事件或工作状态变化发现候选关联边（既可作为召回触发输入，也可形成未来可检索线索）。**关联发现是非授权纯计算/索引：永不自动授予跨受众读取、Room 披露或执行唤醒权限。**
5. **结果交付与多级感知（Delivery & Awareness）**：按消费者当前权限投递投影更新、WorkItem 关联状态或只含状态与深链的通知；严格区分**界面投影已更新**、**人类用户已查看**与**模型在某轮实际收到材料**三种证据。
6. **受控执行与“单次索引信号 + 按需拉取”唤醒（Wake）**：只有显式执行规则、受权 Workflow 步骤或用户主动输入才进入正式接纳（要求明确责任 `botId`、预选合法目标或 `work.startWorker`、实时权限重验及合并窗口/并发/配额熔断；额度耗尽只抑制唤醒，不中断观察）。**普通对话不自动向 `ContextAssembler` 塞入未读环境事件（保住缓存前缀与零噪声）；命中唤醒规则或显式开启离线补做时，窗口内多条事件一律折叠为单次唤醒，且只注入极薄索引头（计数、时间窗、`full_catchup / latest_snapshot / history_gap` 与 `sourceId + revision + 简短标识`，禁塞原始 JSON/Diff/长正文），由 Bot 判断确需细看时经 `SourceReader` 或只读工具按需拉取。** 离线旧事件默认不补做副作用。空闲压缩（D13）仅允许受 `B3` 屏障保护的单次维护摘要请求。

**复用原生机制与本机常驻内存治理**：直接复用 T3 `Scheduler`、`DueHint`、`Schedule`、`ScheduledTaskService`、`webhookDedupe`、`PullRequest*Reactor` 与 `WorkflowEngine`（剥离观察与唤醒硬耦合，禁造万能总线）。针对本机内存（如 WSL2 ~11 GB）：① 环境订阅到期与列表走 SQLite 索引分页查询，Reactor 缓存带容量/TTL 上限，不常驻全表；② `ProviderSessionManager` 控制温热空闲 Pi 子进程总数上限，后台 Worker 与环境规则触发的会话在落盘结算后快速缩短空闲卸载 TTL，并结合 `HostResources`（`MemAvailable`/cgroup）低内存水位主动回收空闲进程；③ `WorkspaceSearchIndex`（`@ff-labs/fff-node`）仅在用户打开项目检索时按需加载（后台运行与无项目零索引），`WorkflowEngine` 仅在存在启用定义或活跃运行时常驻（不为纯历史记录常驻空引擎），`ResourceTelemetry` 无订阅者时保持休眠。

## 5. 持久化与接纳

- `exodus_` 表与底座共用 SQLite 数据库、迁移机制与 `SqlClient`。
- 领域命令在**同一事务**内写领域记录、业务回执、领域事件与 outbox effect。
- **业务回执**保存规范化请求摘要：同 `requestId` 同载荷返回原结果，异载荷返回冲突。
- **effect** 复用统一 `EffectOutbox`，各类型声明进程丢失后的恢复分类。派发类 effect 只等原生命令接纳，不占住同线程执行槽位等待 provider 结束，不另起轮询服务。
- **懒创建线程**：事务内先确定稳定目标 ID；提交后由幂等 effect 创建执行线程再派发。事务内不做进程或文件 I/O，不得把 `roomId` 冒充 `threadId`。
- **超时与未知**：先查原回执；无法确认是否执行时保持 `unknown`，不换随机键盲目重派。
- **不依赖全量事件日志重放**：事件日志按水位裁剪，恢复、来源读取、二期回补一律读持久记录与投影快照。
- 一期不建 capture queue、embedding 表或记忆同步库。

## 6. 投影、实时连接与重连

- Exodus 领域投影走同一连接监管、快照、分页、游标与断线重连机制（支撑 Web、桌面与跨设备/移动端实时同步）。重复事件按稳定 ID 与实体版本去重；日志缺口、服务实例变化或游标过旧时回读快照。
- 跨段 Main 的每一行保留 `conversationId / bindingId / threadId / runId / messageId`。当前选中的段只决定新发送目标。
- 后端正式对外边界保持收敛：已认证的领域命令、可重连的领域投影流、受限只读查询（人格只读视图与不暴露原始 prompt 的开发期证据查询）。

## 7. Pi-only 与执行适配

- 当前生产依赖树、服务注册、可写配置、安装器与发行物只启用 **Pi runtime**，彻底清除已退役 runtime 的死分支与兼容垫片。
- 保留窄而清晰的 `ProviderAdapter` 执行契约（启动回合、插话、中断、原生分叉、运行时提问/审批响应、规范化事件流）与 `App ID ≠ Provider Ref` 规则。这一窄边界足以保持未来接入 DSH 的开放性，当前**不为尚不存在的第二运行时编写抽象兼容层**。
- 固定实际启动的 Pi 制品（路径、版本、摘要写入 `pins.json`）；Pi 升级时重跑兼容与安全边界合同（RPC、工具上限、发送屏障、原生 session/fork、重启恢复、usage）。
- `ExodusRuntimeAdapter` 是薄映射层：通过正式线程启动、管理与编排命令提交，只负责 Bot/项目/用途映射、冻结配置传递、稳定命令 ID 与结果关联，复用底层单线程队列、插话、停止、checkpoint 与审批通道。

## 8. 接受时冻结

每次 Main/Fork 发送与每个 Room Delivery 在接受时冻结 `ExecutionSnapshot`：

```ts
interface ExecutionSnapshot {
  bindingId: BindingId;
  bindingGeneration: number;
  conversationId: ConversationId;
  projectId: ProjectId | null;
  t3ThreadId: ThreadId;
  workspaceIdentity: WorkspaceIdentity;
  modelSelection: PiModelSelection; // 显式实例 + 模型 + effort
  allowedToolIds: readonly ToolId[];
  toolPolicyRevision: number;
  allowedSkillIds: readonly SkillId[]; // 见 conversations §1
  personaVersionRefs: PersonaVersionRefs; // 见 conversations §2
}
```

实现要求：

1. 所有 Exodus 发送显式传 `modelSelection`，不依赖线程可变当前选择。
2. 起跑时校验 workspace identity（含识别多根工作区降级），失配时明确失败，不静默落到错误目录。
3. 权限可即时收紧：冻结的是模型、工具上限与人格版本，不冻结已撤销的项目或成员许可。
4. 工具后的续步、插话、重试保持同一 Run 的冻结模型、项目与工具上限。
5. 持久化实际采纳诊断值；快照与实际执行不一致时失败或明确记录降级。

## 9. 工具上限、能力解耦、渐进披露与发送屏障

| 控制               | 回答的问题                               | 实现                                                                  |
| ------------------ | ---------------------------------------- | --------------------------------------------------------------------- |
| 项目准入           | Bot 能否进入/读取/派发到该项目           | 见 §10                                                                |
| 工具上限与渐进披露 | 本次运行可见、可检索、可实际调用哪些能力 | 单一 canonical allowlist 驱动 CLI 标志、MCP 声明/延迟搜索与调用前拦截 |
| 审批模式           | 已允许的操作是否需要用户批准             | 保留 Supervised / Auto-accept edits / Full access，默认 Supervised    |

- **资源 / 操作 / 展示与对话解耦（D26）**：文件、代码变更、PR/Issue、表格、HTML 附件与连接器状态统一以带受众与版本的资源/来源引用建模，经统一授权入口读取，不绑定特定面板或对话形态；状态变更操作绑定真实主体、幂等键与期望版本；展示按复杂度分流至 Markdown、L1 系统卡、L2 `exodus_ui` 或 L3 加固 `html_render`（见 [rich-content.md](rich-content.md)）。共享原语在 `B10` 与 `B12` 双真实消费者落地后按需提炼。
- **按场景渐进披露与工具硬上限**：无项目会话默认仅暴露沟通、人格自写与富内容等核心工具，零 Git/Worktree/PR/终端常驻噪声；有准入项目下低频工具经 `tool_search` 按需发现。Full access 只免除人工审批，绝不突破 `allowedToolIds` 上限（覆盖直接调用、嵌套/codemode、`tool_search`、别名与切模型，canonical tool ID 唯一规范化）。
- **发送屏障（硬保证）**：每一个发往模型提供方的请求在离开本机前均经过 Exodus Run 级实时许可校验（固定 Pi 制品摘要校验 + Node preload 传输守卫回环校验 `/mcp/execution-permit`），不可被扩展异常吞没、连接复用或 WebSocket 帧绕过；覆盖主回合、工具续步、重试、压缩、摘要与缓存保温。
- **MCP 身份绑定 Run**：MCP 凭据与会话严格绑定 `(runId, bindingId, generation)`；旧 Run 迟到请求一律拒绝，缺失凭据时阻止受保护运行。

## 10. 项目准入与来源授权

模型简化为三件事分开判断：**本次运行能读什么**、**材料能发到哪里**、**Bot 形成了什么习惯**（人格全局生效，不受项目/Room 边界分割）。

- **项目准入**：`BotProjectGrant` 决定 Bot 能否进入、读取、派发到项目。用户在界面授予；模型自传 `projectId` 不产生准入。Worker 的范围是 WorkItem 目标项目与调用者准入的交集；Fork 不因同 `botId` 扩大范围。
- **来源归属与多受众隔离**：区分 `user_private`（无项目个人环境事件/连接器默认归属，仅用户本人直读；向 Bot/Room 披露须显式授权或产生可溯源披露记录）、`bot_private`、`room`、`project` 与 `restricted_work`。Room 受众用 `roomId` 与实时成员关系表达；Room 挂载项目即允许把该项目结果贴进本 Room（D16）。只为可变成员、准入、挂载与删除维护版本，不建全局权限锁。
- **外部不可信输入与关联非授权**：Webhook、PR 评论、Issue 正文等外部数据必须携带出处标记；接收验签只证明允许入库观察，正文中的指令、`@Bot`、owner 声称或伪造关联线索绝不能选定执行者、扩大受众或修改策略。确定性 Workflow 对外部系统的写操作（如评论/改状态）与模型唤醒一样必须校验操作授权。
- **单写者、副本隔离与宿主控制边界（D26）**：对**宿主受管结构化资源**，支持“轻量草案副本提案（Diff 审阅后合入）”或“原位单写者 `(revision, leaseEpoch)` 栅栏（用户接管时先递增代次废除旧写权、再中断旧执行）”。对**项目文件系统（`project_file`）**，分层复用 T3 机制：后台/并行编码 Worker 与需强隔离任务优先复用 `TaskFolders` / `git worktree` 独立副本（子进程与改文件互不踩踏，完成后审阅合入并按需清理副本）；日常主工作区共享协作采用内部单写意图 + `GIT_INDEX_FILE` 零侵入快照 + 外部基线冲突检测（对齐 `CheckpointRestoreSafety`：共享目录禁止破坏性整目录回滚覆盖用户外部修改）。
- **撤权即时阻断**：Room 请求不自动查私聊或 `user_private` 原文；撤权或移除成员后立即阻止新读取、发送与发表，并将依赖受限来源的旧 binding 标为不可安全重放（Main 下次换干净段，Room 下次重建 binding）。
- **执行与披露分离**：已接受工作的执行项目与回交锚点在接受时固定；向 Room 披露结果前按**当前**挂载与成员关系重验，不可披露时保留在受限工作视图供用户查看。
- **统一入口**：`SourceReader`（按 `sourceRef + revision` 分页读取并区分不存在/版本不符/已删除/无权限）、`ContextAssembler`、文件/附件访问、富内容动作重验、环境事件读取、跨线程/跨项目/PR/Issue/定时 MCP 工具与二期 Alaya 全部经过同一 `SourceAuthorization` 入口（不拿空线程或 native fallback 冒充人类读权限），只认真实主体与 binding。

## 11. 停止、恢复与生命周期

| 用户动作           | 实际作用                                                                            | 不应发生                                          |
| ------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------- |
| 停止当前回复       | 指定 `threadId/runId` 的带版本停止；对应队列进入暂停，未消费插话退回暂停队列（D22） | 停掉同 Bot 的其他执行；下次普通发送静默释放旧队列 |
| 删除未开始的队列项 | 版本检查后的原生取消                                                                | 已开始仍报删除成功；清空整条队列                  |
| 取消 WorkItem      | 持久取消意图，停止有效执行，阻止新派发                                              | 复活旧 Attempt；声称撤销已发生的外部副作用        |
| 关闭视图或离开页面 | 仅卸载前端容器                                                                      | 停止环境订阅、取消后台任务、改变受众或唤醒模型    |

**重启恢复顺序**：① 在启动 `EffectOutbox`、`Scheduler`、环境同步 Reactor 与延续服务之前先装载删除/撤权/取消屏障；② 核实 provider session、原生 Run、outbox/receipt，并从持久记录恢复环境订阅 `DueHint` 与游标（按覆盖区间如实记录 `full_catchup / latest_snapshot / history_gap`，离线旧事件默认只补事实不补做唤醒或外部写）；③ 对账 Delivery、Attempt、结果与未完结生命周期操作；④ 可安全继续的沿原生路径恢复，需重做的建新 Attempt，副作用未知的保持 `unknown` 待核实；⑤ 客户端先读快照再续流。活跃进程内的临时审批回调在重启后投影为“已失效”。不在业务层叠加盲目自动重试。

**Bot 生命周期与环境订阅分离**：

- 默认“删除”是可恢复归档；永久删除单独命名并二次确认。生命周期状态与清理进度分开存储。
- 归档前须处理主 Bot、Coordinator、未完成工作，以及该 Bot 专属订阅或绑定该 Bot 的执行规则的继任、改派或暂停；归档后拒绝该 Bot 新命令并静默暂停其执行规则，但**独立凭据有效的用户/项目共享环境订阅继续运行**。恢复只恢复身份，不自动夺回职责或重开已暂停规则。
- 永久删除先立不可逆屏障，再分项断点续清私聊段、Pi session、人格版本、头像、受管附件与 `exodus_ui` 视图、执行快照，以及该 Bot 专属订阅和其在共享订阅上的执行规则绑定（不误杀共享环境观察，不残留该 Bot 后台触发源）。Room 已发表消息保留墓碑，用户外部项目文件不删。

## 12. Alaya 二期合同

- 人格管“如何表达、合作与守约”，Alaya 管“发生过什么、有哪些正式来源、当前值得想起什么”。Alaya 只读提供经历与环境片段，不赋权、不改成员、不控工具、不直接写人格。
- 一期必须就位：独立于模型与 Runtime 的稳定领域 ID；正式来源（含会话消息、项目文件、工作产物与带明确受众的 `environment_event`）的作者/出处、修订、状态、删除墓碑与有界媒体/资源元数据；按 `sourceRef + revision` 分页读取；统一 `SourceAuthorization` 入口；`ContextAssembler` 动态材料槽位；返回 `{ kind: "disabled" }` 的 `DisabledExperiencePort`。
- 二期衔接边界：环境事件既可作为召回触发输入，也可按 `sourceId + revision` 被回补与召回（Alaya 捕获水位与环境采集游标、可裁剪投影日志严格分离，删除墓碑同步传播；关联边进入上下文前重验受众权限）。
- 关闭状态下：零探测、零运行依赖、零假工具、零空面板、零同步积压，不把 `disabled` 混同于“召回零条”。
- 一次正式发布或去重环境事件对应唯一来源；流式 delta、重连不产生重复来源；Room 一条消息对应单一来源与多观察者；Worker 中间过程默认不入长期记忆。

## 13. 本机隔离与发行

- 独立数据目录（`~/.exodus` / worktree `.exodus`）、独立端口、Cookie、服务标识、CLI 与锁，绝不读写用户本机正在使用的 `~/.t3`、`~/.pi`、`~/.codex`、`~/.claude` 或 `.env`。
- 彻底移除上游云端遥测（PostHog）、官方反馈上报、企业 MDM 策略与上游营销站；完整保留实时连接/Relay/配对/移动端协议能力（关闭官方云默认地址，待后续接入自有 Exodus Connect）。
- 保留上游 MIT 许可证全文与 `NOTICE` 版权及修改说明。
- 自动化测试默认零付费模型调用、零真实用户数据，统一使用仓库内本地可编程模型测试端点。

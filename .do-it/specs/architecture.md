# Exodus 架构、数据与运行时合同

产品决定见 [product.md](product.md)，会话行为见 [conversations.md](conversations.md)。T3 路径指固定版 `b9c3109` 导入后的仓库相对路径。

## 1. 运行结构与目录

Exodus 与 T3 共用服务端：UI → T3 client-runtime → T3 RPC → {Exodus 领域服务, T3 执行与项目服务} → Pi。沿用现有 Gateway 与 Agent Host。

| 落点 | 内容 |
| --- | --- |
| `packages/contracts` 的独立子路径 | Exodus 身份、Schema、命令与投影合同，只依赖 `effect/Schema`。 |
| `apps/server/src/exodus/` | 领域服务、持久化、T3 适配、上下文装配、人格、Alaya 关闭接口、Exodus MCP 工具。 |
| `packages/client-runtime/src/exodus/` | 领域订阅、投影、命令。复用 T3 连接与重连，不另建状态库。 |
| `apps/web/src/exodus/` | personal agent 前端（F0 设计后）。 |
| T3 核心文件 | 按卡片修改，由协调者登记到 `docs/handbook/fork-baseline.md`。 |

**依赖规则**

- 领域代码通过 T3 正式命令与 effect 链提交，不启动 Pi、不绕过 T3 调用 provider、不直接改 T3 Run/消息表。
- Pi 扩展经受信 session/MCP scope 取得运行上下文，不读 Exodus 数据库。
- UI 只读已同步投影，通过命令修改状态。
- 沿用 T3 的 Effect、服务生命周期、取消与错误处理模式。

## 2. 事实权威

| 事实 | 唯一权威 | Exodus 保存的内容 |
| --- | --- | --- |
| 模型执行、工具、队列、审批、运行状态 | T3/Pi 执行链 | 关联 ID、业务用途、冻结配置 |
| Main/Fork/Worker 正文与工具过程 | T3 持久消息与运行投影、Pi session 文件 | 稳定消息引用、跨段展示顺序、章节锚点 |
| Room 共享正式消息 | Exodus Room 记录 | 正文与修订、作者、`seq`、来源 T3 message/turn 引用 |
| Bot、主 Bot、Room 成员、项目准入 | Exodus 领域记录 | 当前版本与生命周期 |
| WorkItem 目标与是否达成 | Exodus WorkItem | 当前有效 Attempt、结果、产物引用 |
| 一次运行的开始与结束 | T3 Run | Attempt 到 Run 的映射，不复制运行状态机 |
| 人格正文 | Exodus 人格文档版本（见 [conversations §2](conversations.md#2-人格)） | 当前指针、版本链、改动原因 |
| 来源正文 | 对应正式消息、文件或产物 | `SourceRef` 与定位信息，不复制正文 |

Room 共享正文是正式记录，成员收到的是带引用的执行输入。不得从成员线程重复导入同一条 Room 消息。

## 3. 领域对象与身份

| 对象 | 关键字段 |
| --- | --- |
| `Bot` | `botId`、名称、头像、身份色、生命周期、默认 Pi 实例/模型/Effort、配置版本 |
| `BotProjectGrant` | `botId`、`projectId`（复用 T3 Project）、active/revoked、revision |
| `Conversation` | `conversationId`、kind：`main` / `room` / `fork`、所属 Bot 或 Room |
| `ExecutionBinding` | `bindingId`、`conversationId`、`botId`、kind：`bot_main` / `room_member` / `bot_fork` / `ephemeral_worker`、generation、`projectId`（业务，可空）、cwd、T3 `threadId`、provider thread/session 定位、状态 |
| `Room` / `RoomMember` | `roomId`、名称、`coordinatorBotId`、当前讨论项目（可空）、revision；成员 active/removed 与版本 |
| `RoomMessage` | `messageId`、`roomId`、`seq`、作者、revision、发布状态、T3 来源引用 |
| `RecipientDelivery` | `deliveryId`、消息与 revision、目标 binding、冻结输入、`commandId`、T3 receipt/run 引用、状态 |
| `WorkItem` / `WorkAttempt` | 目标与完成条件、origin、责任人、当前有效 Attempt、产物；Attempt 关联 binding 与主要 `runId` |
| `SourceRef` | `sourceId`、owner、原生定位、revision/digest、作者、删除状态 |
| `ChapterAnchor` | `anchorId`、`conversationId`、锚定消息、标题、来源（用户 / 项目切换 / 日期） |

身份规则：

- `botId` 在数据集内稳定；换模型、项目、头像、主 Bot 或 Pi session 都不换。
- T3 thread/session ID 只是定位信息，不充当 Bot、Conversation 或来源的业务身份。
- **当前新发送指针**（带版本）的键按 conversation 类型区分：Main 与 Fork 是 `conversationId`；Room 是 `(roomId, botId, scopeProjectId)`，每个成员各有一个。`scopeProjectId` 是该成员执行时所在的业务项目：Room 挂载了项目且该成员有准入时为该项目，否则为 `null`（scratch）。挂载变化后，新接受的请求使用新范围的 binding，旧 binding 按原快照收尾。指针切换后，旧 binding 不接收新消息，但已接受的队列与运行照常收尾；Stop、审批、结果回交始终指向原 `threadId/runId`。
- Fork 新建 conversation 与 binding 并保持 `botId`；Worker 是临时执行身份，没有新 Bot。
- 业务 `projectId = null` 时映射到 T3 managed scratch project；人格与持久附件不放在 scratch、worktree 或任务目录。
- 普通聊天使用 T3 `runId`，不为每句话建空 WorkItem/Attempt。
- Main 执行段的 cwd 不随 UI 切换改变，一个 Run 只绑定一个 Project。

## 4. 状态域

各自独立，不合成一个全局状态机：

- **WorkItem**：`open / running / waiting / completed / cancelled`。全部尝试失败且无活动执行时进入 `waiting` 并写明原因（失败、需用户决定、结果未知），不能永久停在 running。
- **WorkAttempt**：引用原生 Run 终态，另记 `dispatch_unknown / result_pending / result_committed` 等确有业务必要的阶段。
- **RecipientDelivery**：`accepted / dispatching / native_accepted / rejected / cancelled / unknown`。界面上的 queued/running 来自真实 T3 回执。
- 模型就绪、人格写入、Bot 生命周期、数据来源分别建模。`unknown` 不证明未执行；未知用量不记为 0；`null` / `undefined` / `[]` 含义明确定义。
- Run 结束不等于 WorkItem 完成；只有当前有效 Attempt 的结果满足完成条件或被用户接受才提交完成。旧 Attempt 的迟到结果归档，不覆盖新终态。

## 5. 持久化与接纳

- `exodus_` 表与 T3 共用数据库、迁移和 `SqlClient`。
- 领域命令在**同一事务**内写领域记录、业务回执与 outbox effect。
- **业务回执**保存规范化请求摘要：同 `requestId` 同载荷返回原结果，异载荷返回冲突。T3 原生回执与落点见 B2。
- **effect** 复用 T3 `EffectOutbox`，各类型声明进程丢失后的恢复分类。派发只等原生命令接纳，不占执行位置等待 provider 结束，不另起轮询服务。
- **懒创建线程**：事务内先确定稳定目标 ID；提交后由幂等 effect 创建 T3 thread 再派发。事务内不调用 ThreadLaunch、不做文件或进程 I/O。不得把 `roomId` 冒充 `threadId`。
- **超时与未知**：先查原回执；无法确认是否执行时保持 `unknown`，不换随机键重派。命令去重不代表外部副作用恰好一次。
- **T3 事件日志会被裁剪**（`apps/server/src/orchestration-v2/ProjectionMaintenance.ts:255`）：恢复、来源读取、二期回补都读持久记录与投影，不依赖全量事件重放。
- 一期不建 capture queue、embedding 表或记忆同步库。

## 6. 投影与重连

- Exodus 领域投影走 T3 同一连接、快照、分页、游标与重连机制。重复事件按稳定 ID 与实体版本去重；日志缺口、服务实例变化或游标过旧时回读快照。
- 跨段 Main 的每一行保留 `conversationId / bindingId / threadId / runId / messageId`。当前选中的段只决定新发送目标。
- 后端阶段的三个入口即正式前端接口：已认证的领域命令、可重连的领域投影、开发期按 request/receipt/attempt 查询的受限证据。不提供直接改库、伪造主体或任意读取 prompt 的调试接口。

## 7. Pi-only 与执行适配

- B1 后，依赖树、服务注册、可写配置、UI、安装器与发行物都只能启用 Pi runtime。
- 保留 Pi 依赖的 `provider-core` 与跨实例续接的 `ProviderSwitchService`，保留 Pi 模型供应商、source-control 和 secret provider。清理落点见 B1。
- 固定实际启动的 Pi 制品（路径、版本、摘要）记入版本清单；Pi 可独立升级，每次重跑兼容合同：RPC、工具、发送屏障、原生 session/fork、重启、usage。
- `ExodusRuntimeAdapter` 是薄映射层：通过 T3 ThreadManagement、ThreadLaunch 与 Orchestrator 命令提交，只负责 Bot/项目/用途、确定配置、稳定命令 ID 与结果关联。保留原生队列、插话、停止、重连、Run 收尾、checkpoint、fork/resume、子线程、审批与工具结果渲染。不把 Pi 单个 `agent_end` 当成 WorkItem 完成。

## 8. 接受时冻结

每次 Main/Fork 发送与每个 Room Delivery 在接受时冻结 `ExecutionSnapshot`：

```ts
interface ExecutionSnapshot {
  bindingId: BindingId; bindingGeneration: number;
  conversationId: ConversationId; projectId: ProjectId | null;
  t3ThreadId: ThreadId; workspaceIdentity: WorkspaceIdentity;
  modelSelection: PiModelSelection;       // 显式实例 + 模型 + effort
  allowedToolIds: readonly ToolId[]; toolPolicyRevision: number;
  allowedSkillIds: readonly SkillId[];    // 见 conversations §1
  personaVersionRefs: PersonaVersionRefs; // 见 conversations §2
}
```

字段是语义草案，实际类型复用 T3。实现要求：

1. 所有 Exodus 发送显式传 `modelSelection`。T3 对省略模型的排队消息会在出队时跟随线程当前选择（`apps/server/src/orchestration-v2/Orchestrator.ts:1069`），不能依赖它。
2. 起跑时比较 workspace identity。`RuntimePolicy` 优先 `worktreePath`，否则用 Project 根，多根查询失败会降为单目录（`apps/server/src/orchestration-v2/RuntimePolicy.ts:165`），依赖特定根的任务必须识别这种降级。失配时明确失败，不悄悄执行到别处。
3. 权限可即时收紧：冻结的是配置与人格版本，不冻结已撤销的许可。
4. 工具后的续步、插话、重试保持同一 Run 的模型、项目与工具上限。
5. 保存实际采用值供诊断；快照与实际执行不一致时失败或标明降级。

## 9. 工具上限、审批与发送屏障

| 控制 | 回答的问题 | 实现 |
| --- | --- | --- |
| 项目准入 | Bot 能否通过应用进入/读取/派发到该项目 | 见 §10 |
| 工具上限 | 本次运行实际能调用哪些工具 | 同一份策略驱动 Pi `--tools`、声明过滤与调用检查 |
| 审批模式 | 已允许的操作是否需要用户批准 | 保留 T3/Pi 的 Supervised / Auto-accept edits / Full access，默认 Supervised |

- **工具上限检查必须在审批判断之前**。Full access 在审批入口早退（`packages/provider-pi/src/server/mcpExtensionSource.ts:365`），只改变审批行为，不取消工具上限。
- Pi 的 `setActiveTools()` 只控制声明给模型的集合；codemode/deferred 工具可被嵌套调用，`tool_search` 能重新激活工具（Pi `core/agent-session.ts:1652`、`:813`，激活在 `extensions/tool-search/tool.ts:309`）。嵌套调用经过带 `parentToolCallId` 的 `beforeToolCall`，在这里统一检查。别名在 `mcpExtensionSource.ts:504` 重算，canonical ID 规范化只在一处完成。
- **发送屏障（保证）**：每一个发往模型提供方的请求，在离开本机之前都经过 Exodus 的实时许可校验，且不能被 Pi 扩展绕开；覆盖主回合、工具续步、重试、压缩、摘要与缓存保温（Pi `core/cache-warmer.ts:261`）。Pi 的 `context`、`before_provider_request`、`before_agent_start` hook 抛错只记日志并继续发送（Pi `core/extensions/runner.ts:1334`、`:1394`、`:1474`），不能用来实现这一保证。实现方式（固定 Pi 制品的 provider 调用路径补丁，Pi `core/model-runtime.ts:744`；或经 Exodus 本地回环代理）由 B3 选定唯一方案并写明适用的连接类型，用本地测试端点收到的 payload 验收。第一次发送已发生后再撤权，只能阻止后续请求与发表。
- **MCP 身份绑定 Run**：MCP scope 目前只带 `threadId/providerSessionId`（`packages/provider-core/src/server/mcpSession.ts:10`），且 T3 对同一线程与实例复用 MCP 凭据、签发记录不含 `runId`（`apps/server/src/orchestration-v2/ProviderSessionManager.ts:654`、`apps/server/src/mcp/McpSessionRegistry.ts:128`）。受信执行链必须在签发或调用时绑定模型无法指定的 `runId` 与 binding generation；上一轮的迟到请求被拒，不能归到同一线程的新 Run。缺少 MCP endpoint/token 时扩展会提前返回（`packages/provider-pi/src/server/mcpExtensionSource.ts:386`），需要授权上下文的 Exodus 运行必须识别并阻止。
- 本期不宣称 OS 级文件隔离；受信扩展与已允许的 shell 保持 T3/Pi 原有信任边界，界面如实显示实际能力。
- 无项目会话的默认工具集合由 B3 定义。

## 10. 项目准入与来源授权

Bot 是个体（D04），因此模型简化为三件事分开判断：**本次运行能读什么**、**材料能发到哪里**、**Bot 形成了什么习惯**（人格，全局生效，不受本节约束）。

- **项目准入**：`BotProjectGrant` 决定 Bot 能否进入、读取、派发到项目。用户在界面授予；模型自传 `projectId` 不产生准入。有准入就不再申请（D14）。Worker 的范围是 WorkItem 目标项目与调用者准入的交集；Fork 不因同 `botId` 扩大范围。
- **来源归属只有几类**：Bot 私聊、Room、Project、受限工作。Room 受众直接用 `roomId` 与实时成员关系表达；Room 挂载的当前项目表示允许把该项目的工作结果贴进本 Room（D16）。只为会变化的成员、准入、挂载与删除状态维护版本，不逐请求复制成员 ACL，不建全局权限版本。
- **硬约束**：Room 请求不自动查询私聊原文；私人文件工具不暴露给其他 Bot；撤权或移除成员后阻止新的读取、发送、发表，且依赖受限来源的旧 Pi session 不再重放。Main 换干净段，Room 成员重建 binding，只携带仍合法的材料。
- **执行与披露分开判断**：已接受工作的执行项目与回交锚点在接受时固定；向 Room 披露结果的权限在**发表时**按当前挂载与成员关系重验。例如项目 A 的工作入队后 Room 改挂项目 B，A 的结果不贴进 Room，保留在受限工作视图中供用户查看。
- **来源读取**：`SourceReader` 按 `sourceRef + revision` 分页打开正式正文，区分“不存在 / 版本不符 / 已删除 / 无权限”；同一条 Room 消息投递给多个成员仍对应同一来源。
- **统一入口**：公共上下文装配（[conversations §2](conversations.md#2-人格)）、文件/产物引用、Room 历史、富内容动作、未来 Alaya 都经过同一个来源授权入口，判定输入来自真实 binding，不接受模型自称的主体。T3 原有可跨线程/跨项目读写的 MCP 工具（`apps/server/src/mcp/OrchestratorMcpService.ts:1479`）同样接入，不只保护新增的 `exodus_*` 工具。
- 冻结来源版本不冻结已撤销的许可；`sessionId`、提示词里的角色文字、`@` 标签、同伴声称“用户批准了”都不是凭据。

## 11. 停止、恢复与生命周期

| 用户动作 | 实际作用 | 不应发生 |
| --- | --- | --- |
| 停止当前回复 | 指定 `threadId/runId` 的原生停止，带版本防误停下一轮；对应队列暂停（D22） | 停掉同 Bot 的其他执行 |
| 删除未开始的队列项 | 版本检查后的原生命令 | 已开始仍报删除成功；清空整条队列 |
| 取消 WorkItem | 持久取消意图，停止有效执行，阻止新派发 | 复活旧 Attempt；声称撤销已发生的外部操作 |
| 离开页面 | 仅导航 | 取消后台任务、改变结果受众 |

T3 在 Pi 侧停止时会 `clear_queue` 清掉 Pi 内部未读插话（`packages/provider-pi/src/server/adapter.ts:1774`）；Orchestrator 的停止会暂停队列（`apps/server/src/orchestration-v2/Orchestrator.ts:13461`），但用户下一次普通发送会自动解除暂停（`:7965`）。D22 要求：队列暂停期间，旧排队项只在用户明确“继续”或“清空”后改变状态；暂停期间的新发送必须携带用户对旧队列的选择（继续后再发 / 清空后发送），不得默认释放。重连不改变暂停状态。

**重启恢复顺序**：① 恢复删除/撤权/取消屏障；② 由 T3 核实 provider session、原生 Run 与 effect/receipt；③ 对账 Delivery、Attempt、结果与未完成的生命周期操作；④ 可安全继续的沿原生路径恢复，需要重做的建新 Attempt，副作用未知的保持待核实；⑤ 客户端先读快照再续流。Pi 的审批回调只存在于活跃进程，重启后显示“已失效”，不伪造可批准的旧按钮。不在业务层叠加通用自动重试。

**Bot 生命周期**：

- 默认“删除”是可恢复的归档；永久删除单独命名并二次确认。生命周期状态与清理进度分开存储。
- 归档前必须处理主 Bot、Coordinator 与未完成工作的继任或取消。恢复只恢复身份，不自动夺回主 Bot/Coordinator，不复活已取消的投递。
- 永久删除先建立不可逆屏障，再分项清理私聊段、Pi session 文件、人格版本、头像、附件（含 `html_render` 附件）与快照，失败可断点续清，不假报全部成功。
- Room 已发表的消息保留，作者显示“已删除”墓碑，不改归其他 Bot。用户的外部项目与文件不随 Bot 删除。
## 12. Alaya 二期合同

- 人格回答“这个 Bot 如何表达、合作、使用工具”；Alaya 回答“发生过什么、有哪些来源、当前值得想起什么”。二者不合并成泛化 `MemoryStore`。Alaya 不创建权限、不决定成员、不控制工具、不直接写人格。
- 一期必须真实存在：稳定的 Bot/conversation/message/project/work ID；正式来源的作者、修订、提交/中断状态与删除状态；可按 `sourceRef + revision` 分页打开正文；统一来源授权入口；公共上下文装配能把零个或多个经历片段作为一种动态材料接入；`ExperiencePort` 一期只定义上下文装配消费的只读检索方法，`DisabledExperiencePort` 返回明确的 `disabled` 判别值（不是 `[]`），不预建捕获、同步或治理方法。
- 关闭状态下：不启动或探测 Alaya、不导入运行依赖、不注册假工具、不生成空记忆面板、不堆积待同步任务、不把“关闭”当成“召回零条”。
- 一次正式发布对应一个来源；流式 delta、重连、重复捕获不产生新证据；Room 同一条消息对一个来源、多个观察者；Worker 中间过程默认不进长期记忆。同步水位不能用 Room 最大 `seq` 或墙上时间。
- 接入时重新锁定实测版本（当前 Alaya protocol 为 `45.0.0`，旧 bridge 校验 `44.0.0`）。`host-session-v1` 便捷入口会把作者字段置空，二期须选用支持多作者归因的入口或补小接口。

## 13. 本机隔离与发行

用户本机正在使用 T3 Code。以下隔离随 B0 导入提交生效，先于第一次 `dev`：

- 使用独立数据目录与生产/开发端口、Cookie 名、服务标识、CLI 名、socket 和锁。启动时不从 T3 数据目录复制数据。固定版落点见 B0。
- Pi 的 agent/session 目录独立，usage reader 不得回落到 `~/.pi/agent/sessions`。
- 关闭遥测、T3 官方更新源、托管连接默认值与上游 CI 自动部署。T3 Connect 的客户端协议、Relay 合同、设备配对及相关实现保留，只关闭官方云默认连接与部署工作流，不删除模块。
- 保留 T3 MIT 全文与版权声明；`NOTICE` 写明来源、固定版本与 Exodus 修改。
- 测试默认零付费模型调用、零真实用户数据：Pi 连接本地可编程测试端点，不读 `~/.t3`、`~/.pi`、`~/.codex`、`~/.claude`、`.env`。

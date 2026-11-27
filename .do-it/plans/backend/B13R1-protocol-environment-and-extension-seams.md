# B13R1 — 规范协议重整、环境感知吸收与可扩展接缝

| 状态        | 依赖 | 实现                                                       | 评审                                           |
| ----------- | ---- | ---------------------------------------------------------- | ---------------------------------------------- |
| done        | B13  | AGY2 Hydrogen（优先）+ Sol（按波次顺序推进、先语义后搬迁） | Astra 单评审一轮（协议、事务、权限与恢复红线） |

**规范**：[product](../../specs/product.md) §1–§2、§6、D22、D24–D28、D31；[architecture](../../specs/architecture.md) §1–§12（含七项正交原则、正式事实与执行见证、Alaya 二期合同）；[conversations](../../specs/conversations.md) §2–§10；[rich-content](../../specs/rich-content.md)；[space-architecture](../../ui-ux/space-architecture.md) §5（18 种 `ResourceRef`）。

> 架构会商定稿：`B13R1` 专注**协议契约、环境吸收、事务边界与扩展接缝**，保持现有物理目录基本不变以降低语义评审噪声；物理跨层目录统一、核心大文件拆解、113 文件 `client-runtime/src/state/` 迁移与全仓结构守卫升级在后续 [`B13R2`](B13R2-domain-topology-decomposition-and-structure-lock.md) 中集中落地。

## 目标

在不引入临时双轨兼容包袱的前提下，把 `packages/contracts`、`apps/server` 与 `packages/client-runtime` 的线协议、环境感知/自动化吸收、事务参与边界及未来核心包/外部连接器扩展接缝一次性改干净：

- 全量命令写入口类型化并收口为单一可信分发边界，清除 WS 层内联 SQL 与版本冲突缺陷；
- 环境感知（定时、Webhook、PR、Workflow 与未来外部连接器）彻底吸收进统一观测事实层，与主动操作（Workspace）和受控反应（Automation）清晰解耦；
- 为二期 Alaya、新环境连接器、新工具与新集成驱动建立极简、无过度设计的稳定接缝，并确保 `B15`、`B16`、`B13R2` 可零返工顺畅接入。

## 范围内（协议定稿、环境吸收、边界切断与零兼容替换）

### 1. 统一类型化命令协议与薄 WS 传输层（W1）

- **类型化命令目录与回执**：各领域声明 `tag → { input, result, businessError, precondition }`，派生判别联合 `CommandEnvelope`（`{ requestId, command: K, payload: Input[K] }`）与类型化 `CommandOutcome`（`Success<Result[K]> | Rejected<Error[K]>`），彻底替换 `command: string / payload: Schema.Json / value: Schema.Json`。创建、实体 CAS、暂停版本、Run attempt 各自使用精确前置条件类型；移除泛化可空 `expectedVersion` 与重复字段，保留 `unknown_outcome(requestId)` 与既有 receipt/reservation/outbox 事务一致性。
- **收口六条独立人类写 RPC**：将 `exodus.automation.{putGrant,revokeGrant,confirmProposal,rejectProposal}` 与 `exodus.disclosure.{grant,revoke}` 收进单一人类写入口 `exodus.command.dispatch`，移除 WS 层手工拼装信封。严格保持 verified-human 主体校验、细粒度 scope 与事务内 grant revision / proposal digest / 披露受众重验；彻底移除客户端可填写的 `actor`、`caller` 线协议字段（保留服务端持久化归因）。
- **清除 WS 层内联 SQL 并修复已知缺陷**：
  - 将 `apps/server/src/ws/handlers/exodusQueryHandlers.ts` 中约 245 行物理资源投影内联 SQL 下沉到宿主资源只读投影服务；
  - 将约 150 行规则/提案变更内联 SQL 下沉到 Automation 领域服务；
  - 修复 `exodusQueryHandlers.ts:629-636` 中 `version_conflict` 把 `expectedVersion` 与 `actualVersion` 写反的缺陷，并明确区分「版本冲突」与「提案绑定版本已失效（stale proposal）」。

### 2. 领域 RPC 分组、规范呈现引用与客户端绑定补齐（W2）

- **拆解 249-RPC 单体 `WsRpcGroup`**：按领域导出独立 `RpcGroup` 及完整类型 handlers（`CommandRpc` 独立成组），逐组应用认证、scope 与埋点，只在 WS 运行时装配一次方法分发表（启动时拒绝重名与未绑定方法），保持单 socket、单 session 与流取消语义，**彻底删除 `CoreWsRpcGroup.of({...})` 总合并与 `rpcSessionSetup.ts` 字符串前缀切割垫片**。
- **§5 `ResourceRef` 替换旧 `DeepLinkTarget`**：采用 [space-architecture.md §5](../../ui-ux/space-architecture.md) 18 种规范 `ResourceRef` 作为唯一布局与深链引用，移除对外暴露的 `{ kind: "thread", threadId }`（`threadId` 仅作底层引擎映射），服务端授权解析 Room / WorkItem / source 通知并明确返回拒绝原因。
- **队列/停止对称与投影完备**：
  - 补齐 `fork.{stopRun,resumeQueue,clearQueue}`、`room.{resumeMemberQueue,clearMemberQueue}` 及 `main.{resumeQueue,clearQueue}`、`bot.project.*` 在 `client-runtime` 的完整命令绑定（服务端解析唯一 binding，Stop 带 run/attempt 条件，resume/clear 带暂停版本，沿用 D22 原生预约恢复链）；
  - 为 `botReadiness` 增加带 key/version 的 `upsert`/`remove` delta 生产与客户端 reducer；
  - 修复 `ObservationProjectionSnapshot` 全字段可选与双 stream union 重复问题：完整快照要求显式 cursor 与非可选集合，分页帧使用独立 `snapshotPage`（同 cursor 末页提交完整视图），统一 stream item 类型并保留 gap/resync；
  - 建立「方法 → client-runtime 绑定或明确 server-only」清单，补齐当前缺失的 Exodus RPC 绑定与 Presence/Attention 选择器（未读维度预留扩展位给 `B16`，**绝不以假 `0` 填充未知值**）。

### 3. 三段式环境真相架构与一等订阅/自动化协议（W3）

- **细腰端口包 `@exodus/observation-core`（新增，零 `apps/server` 依赖）**：
  - 定义 `EnvironmentSourceDefinition`（带命名空间的开放品牌 `ObservationSourceKind`、配置版本/schema、目标与筛选规范化、支持的覆盖模式）、`ObservationCollectorDriver.collect(scopedSubscription, cursor, budget)`、`ObservationFactSink.commit(batch, expectedCursorVersion)`、`ObservationTruthQuery` 与 `ObservationChangeFeed`（独立持久游标订阅口）；
  - 确立三段正交链路：**外部连接器（`packages/connectors/*`） + 内部/本机传感（`host/perception/`）** →（仅通过 `ObservationFactSink` 单向写入，连接器零 SQL 访问权限）→ **纯净环境事实层 `observation/`**（状态快照/基线 + 不可变正式事件 + 游标 CAS/覆盖/缺口/关联 + `Awareness` 收件箱投影，零连接器/Automation/Bot/Conversation 依赖，不观察内部对话）→ **独立下游消费者**（`automation/`、`workflow/`、`bot/` 按权主动查询、`awareness` 投影、二期 `@exodus/alaya`）；
  - 未知 `kind` 允许只读查看历史事实，执行时显式返回 `unsupported`；
  - SQLite DDL（单写者）移除 `source_kind` 封闭枚举 `CHECK` 约束，保留外键、唯一性、版本与作用域约束，并验证现有库/新库一致性。
- **一等 CRUD 协议**：
  - 新增 `observation.subscription.{create,update,pause,resume,delete}` 与 `get`/`list` 查询；
  - 新增 `automation.rule.{create,update,pause,resume,revoke}` 与 `get`/`list` 查询（`revoke` 为终态）；
  - 严格区分持久采集订阅（`observation.subscription.*`）与 RPC 视图流订阅（`projection.subscribe`）；更换采集身份或凭据作用域强制建新基线并显式标注覆盖边界；删订阅停止采集并使依附规则失效但保留历史事实与墓碑；删规则不删订阅；扩大动作或受众强制走提案与披露流程。
- **外部连接器 vs 内部/本机传感按维护逻辑彻底分离**：
  - **外部连接器（准备迁入 `packages/connectors/*`，不可信外部载荷/验签/限流/远端游标）**：
    - **Webhook**：抽出纯验签/过滤/模板脱敏/去重与入站采集器，推入 `ObservationFactSink`，切断对 `ScheduledTaskService` 与 native 线程表的依赖；
    - **PR / Issue**：保留共享只读读取、短期缓存与可丢失唤醒提示，正式事实与基线同事务经窄参与口写入，切断 `Orchestrator.ts` 对 `pullRequestWatchDelivery.ts` 的直接导入；只读采集接口绝不隐含 PR 合并或写文件权限；
  - **内部/本机传感（归 `host/perception/`，受信任本机源/紧耦合 OS 与单调时钟）**：
    - **Schedule（本地时钟）**：抽出纯时间计算与到期判定原语，经 `ObservationFactSink` 写入定时到期事实，独立于 `ScheduledTaskService`（B17 临时 native 适配器仅调用纯原语）；
    - **Host Perception（本机物理状态）**：高频 OS/cgroup 采样与原子资源准入留在内存快车道（不灌 SQLite），仅压力阈值/OOM 确认/长时间等待等关键跃迁经同一 `ObservationFactSink` 写入有界运维事实；
  - **Workflow 交互**：Automation 在接纳事务内生成带稳定 ID 的受控效果，Workflow 幂等接纳并自主恢复；等待步骤消费带游标的 `ObservationChangeFeed`，Workflow 显式发布的外部可订阅里程碑经提交参与口或同事务 outbox 写入，彻底切断 `observationExecution.ts ↔ WorkflowEngine.ts` 双向依赖。

### 4. 核心依赖反置切断、扩展接缝与隔离脚本修复（W4）

- **切断 3 条 `orchestration-v2 → mcp` 遗留例外**：在执行消费侧定义窄接口 `ProviderMcpCredentialPort`（issue、绑定/完成 execution context、撤销与不确定状态对账），MCP transport 独占 token 解析，装配根用 `McpSessionRegistry` 实现双视角，将 3 条跨层例外清零。
- **剥离具体驱动泄漏**：将通用精确 tool ID 规范化、集合上限与相交判定从 `@exodus/provider-pi/server/execution/toolCeiling` 迁入 `@exodus/provider-core`（Pi CLI selector 与 `--exclude-tools` 留给 Pi driver）；为每个 MCP toolkit 工具增加必填 `ExodusToolCategory` 声明，自动派生工具目录与曝光策略（调用时再次鉴权），取代 `toolExposurePolicy.ts` 硬编码 `TOOL_GROUPS` 字符串表。
- **二期 Alaya 干净接缝（一期保持关闭态）**：
  - 复用 `ExperiencePort.retrieve`，完善由宿主绑定 `botId`、受众/会话范围、查询与预算的 `ExperienceQuery`，返回显式区分 `disabled` / 合法空集 / 带来源修订候选 / 故障；
  - 在 `ContextAssembler` 受支持 Bot 动态槽位接入（按当前受众逐条重验并计入预算；临时 Worker 永不继承 Bot 经验；一期装配 `disabled` 实现，零探测、零队列、零后台同步）；
  - 定义与服务端解耦的窄只读 `FormalSourceCatalogPort.page(scope, after, limit)`（返回正式来源修订、删除墓碑与独立捕获游标，正文仍经 `SourceReader` 授权读取）。
- **隔离验收脚本修复**：修复 `scripts/exodus/verify-isolated-coexistence.ts:393` 在 Node 24 原生 ESM 下 `NodeProcess.on` 为 `undefined` 的信号注册问题（改为默认 `process` 导出或等效标准注册），保留完整隔离验收场景。

## 范围外（明确留给后续卡）

- 物理跨层目录大搬迁（撤掉 `exodus/` 壳并统一 12+2 领域路径）、`packages/contracts` / `packages/client-runtime` 顶层导出切换与大文件拆解 → 归 [`B13R2`](B13R2-domain-topology-decomposition-and-structure-lock.md)。
- `B15`（删除用户直接派工、Bot 完成回报、提问路由、阻塞式项目审批、Automation 署名报告送达）与 `B16`（会话阅读游标与未读计算）的业务语义、Schema 与验收 → 保留在 [`B15`](B15-worker-dispatch-semantics.md)、[`B16`](B16-conversation-read-cursor.md)，本卡仅保证命令目录与投影机制可零返工扩展，**绝不提前发布返回假成功或假 `0` 未读的占位 API**。
- `B17` 原生编程线程旧路径彻底删除（需等 `F1i` 移除最后前端调用方）与 Web 视觉交互打磨（`F0R–F2`）。

## 写入范围

- 契约与细腰端口：`packages/contracts/src/exodus/`、`packages/contracts/src/transport/`、`packages/contracts/src/orchestration/`、新增 `packages/observation-core/`（及 `pnpm-workspace.yaml` 纳管 `packages/connectors/*`）。
- 驱动与扩展内核：`packages/provider-core/src/`、`packages/provider-pi/src/server/execution/`。
- 服务端：`apps/server/src/exodus/`、`apps/server/src/ws/`、`apps/server/src/mcp/`、`apps/server/src/orchestration-v2/{commands,execution,sessions,reactions}/`、`apps/server/src/scheduledTasks/`、`apps/server/src/scheduling/`、`apps/server/src/pullRequest/observation/`、`apps/server/src/workflows/`、`apps/server/src/host/{process,composition}/`、`apps/server/src/resourceTelemetry/`。
- 客户端运行时：`packages/client-runtime/src/exodus/`、`packages/client-runtime/src/rpc/` 及受协议类型变更影响的活调用方最小同步（`apps/web`、`apps/mobile`、`apps/desktop` 仅做编译与协议适配，不做视觉重设计）。
- 脚本：`scripts/exodus/verify-isolated-coexistence.ts`。
- **单写者共享文件**：`apps/server/src/persistence/Migrations/exodus/observation.ts`、`apps/server/src/host/composition/runtimeLayer.ts`、`apps/server/src/server.ts`、`apps/server/src/ws/ws.ts`、`packages/contracts/src/transport/rpc.ts`、`packages/contracts/src/exodus/rpc.ts`、`scripts/ci/repository-structure-policy.json`。

## 分片与执行计划（顺序波次为主，每波可独立自绿）

| 波次   | 目标与交付                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 建议模型                                                                                                   | 独占写域 / 单写者注意                                                                   | 自绿与验收焦点                                                                                                                         |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **W1** | W1a：下沉 `exodusQueryHandlers` 内联 SQL、修复 L629-636 版本冲突/提案失效缺陷、收口六条人类写 RPC 至 `exodus.command.dispatch` 并清理函数命名；W1b：按领域引入类型化 `Command`/`Result`/`Precondition` 判别联合并同片迁真实调用方、彻底移除客户端 `actor`/`caller`                                                                                                                                                                                                                                   | AGY2 Hydrogen（优先）+ Sol（复杂事务/接纳护航）                                                            | 单写者：命令根联合体、`exodusQueryHandlers.ts`                                          | 真实 WS → SQLite 覆盖版本冲突、提案失效（规则不变）、越权拒绝、重放幂等与 `unknown_outcome`                                            |
| **W2** | 领域 `RpcGroup` 分组与授权装配（删除 `CoreWsRpcGroup.of` 与 `rpcSessionSetup.ts` 前缀切割）；§5 `ResourceRef` 替换 `DeepLinkTarget`；`botReadiness` delta、Observation `snapshotPage`/统一流；补齐 Main/Room/Fork 队列/停止控制与 client-runtime 绑定矩阵                                                                                                                                                                                                                                            | AGY2 Hydrogen（Contracts + Client-Runtime）+ Sol（WS 分组装配/流取消）                                     | 单写者：`contracts/transport/rpc.ts`、`ws.ts`、`client-runtime/exodus/subscriptions.ts` | 实际序列化边界测试、重名/未绑定启动拒载、单 socket 取消语义、D22 Fork/Room/Main 停止/恢复/清空真实边界                                 |
| **W3** | 新建细腰端口包 `packages/observation-core`（`EnvironmentSourceDefinition` / `ObservationCollectorDriver` / `ObservationFactSink` / `ObservationTruthQuery` / `ObservationChangeFeed`）；SQLite DDL 移除源种类 `CHECK`；一等 `observation.subscription.*` 与 `automation.rule.*` CRUD；分离外部连接器（webhook/PR/Issue → `packages/connectors/*` 方向）与内部本机传感（schedule/host perception → `host/perception/`），切断 `Orchestrator` / `ScheduledTaskService` / `WorkflowEngine` 三条反向依赖 | Sol（DDL/FactSink/CAS/PR & Workflow 事务参与）+ AGY2 Hydrogen（`observation-core`、CRUD 与连接器原语抽离） | 单写者：`Migrations/exodus/observation.ts`、`pnpm-workspace.yaml`、观察存储             | 五类现有源 + 未知源只读/`unsupported`、重复投递、并发 CAS、撤权、基线提交前后崩溃恢复、本机高频快车道不灌 SQLite、后台事件零 Main 启动 |
| **W4** | `ProviderMcpCredentialPort` 清零 3 条 `orchestration-v2 → mcp` 例外；`toolCeiling` 下沉 `provider-core`；MCP 工具必填 `ExodusToolCategory` 声明；`ContextAssembler` 接入 disabled `ExperiencePort` + `FormalSourceCatalogPort`；修复 `verify-isolated-coexistence.ts:393`；跨层纵向验证                                                                                                                                                                                                              | Sol（MCP 凭据口/toolCeiling/Alaya 接缝）+ AGY1 Hydrogen（MCP toolkit 分类标注与隔离脚本修复）              | 单写者：`runtimeLayer.ts`、`repository-structure-policy.json`                           | 缺分类/重复 ID 拒载、会话替换与凭据撤销、Worker 零经验继承、可重启/可拒绝/可重放纵向用例 + 隔离脚本复核                                |

## 关键事实与落点

- 命令信封与六条独立 RPC：`packages/contracts/src/exodus/command.ts:15`、`packages/contracts/src/exodus/rpc.ts:390`、`packages/contracts/src/transport/clientRpcPermissions.ts:35`。
- WS 内联 SQL 与版本冲突缺陷：`apps/server/src/ws/handlers/exodusQueryHandlers.ts:310`（物理资源 SQL）、`:629-636`（`expectedVersion` / `actualVersion` 写反且未区分提案失效）。
- 249-RPC 合并与前缀切割：`packages/contracts/src/transport/rpc.ts:25`、`apps/server/src/ws/rpcSessionSetup.ts:19`、`apps/server/src/ws/ws.ts:103`。
- 三处环境反向依赖：`apps/server/src/orchestration-v2/commands/Orchestrator.ts:216` ↔ `pullRequest/observation/pullRequestWatchDelivery.ts:188`；`exodus/observation/scheduledObservation.ts:8` ↔ `scheduledTasks/ScheduledTaskService.ts:54`；`exodus/observation/observationExecution.ts:31` ↔ `workflows/WorkflowEngine.ts:30`。
- 扩展接缝落点：`packages/contracts/src/exodus/observation/grants.ts:34`（封闭 `ObservationSourceKind`）、`apps/server/src/persistence/Migrations/exodus/observation.ts:10`（`CHECK` 约束）、`packages/provider-pi/src/server/execution/toolCeiling.ts:15`、`apps/server/src/exodus/tool-policy/toolExposurePolicy.ts:53`、`packages/contracts/src/exodus/experience.ts:7`。
- 隔离脚本 Node 24 缺陷：`scripts/exodus/verify-isolated-coexistence.ts:393`（`NodeProcess.on` 为 `undefined`，改用默认 `process` 导入）。

## 验收

- **真实边界实测（固定 Pi 1.6.0 + 本地可编程模型端点，零真实用户目录触碰）**：
  - 协议与安全：类型化命令解码/重放/拒绝、六条人类操作受 verified-human + scope + 事务校验保护、越权与版本冲突/提案失效均不改变落库状态；
  - 环境感知吸收：一等订阅/规则 CRUD、开放来源与未知 `kind` 语义、重复输入/CAS 冲突/撤权/崩溃恢复、定时/Webhook/PR/Workflow 后台触发零 Main 回合；
  - 队列与呈现：Main/Room/Fork binding 级停止/恢复/清空、§5 `ResourceRef` 授权解析、`botReadiness` delta 与 Observation `snapshotPage` 完整快照一致；
  - 扩展与隔离：3 条 `orchestration-v2 → mcp` 例外归零、`toolCeiling` 脱离 Pi 依赖、MCP 缺分类拒载、Alaya disabled 零探测零队列、`verify-isolated-coexistence.ts` 实测通过（并如实报告结果与未测平台）。
- **分层快门禁**（串行执行）：`pnpm typecheck`、`pnpm lint`、`pnpm check:structure`、`pnpm run knip:check:files && pnpm run knip:check:exports`、`pnpm build`（因改契约与包入口）、受影响包定向测试 + Exodus/Pi 核心红线烟测 + `pnpm run test:resource-monitor`。
- **评审**：Astra 单评审一轮聚焦协议类型安全、事务原子性、环境采集/执行三权分立与零遗留双轨。

## 完成记录

- **最终代码提交**：`22460ddb07fab8d573e11e014af5e1ec7ef33477`（`22460ddb`，本地 `main`，未推送；构建于 `1451d79e` 至 `83a2ab36`–`22460ddb` 之上）。
- **核心交付**：
  - **类型化命令目录与单入口人类写边界**：按领域落地判别式 `CommandEnvelope` / `CommandReceipt` 目录与分命令回执/业务错误编解码器（`apps/server/src/exodus/persistence/CommandReceipts.ts`、`apps/server/src/exodus/admission/requestReservation.ts`）；在路由/重放前强制校验 `requiresHumanPrincipal`（verified-human 主体）；落地具体披露修订版本检查与事务内规则激活/扩权/CAS（`apps/server/src/exodus/observation/crud/automationRuleActivation.ts`）。
  - **领域 WS RPC 分组、`ResourceRef` 与客户端绑定**：拆分为 7 个按领域划分的 WS `RpcGroup` 并做严格启动装配；以规范 18 种 `ResourceRef` 取代旧 `DeepLinkTarget`；实现单调 `BotReadiness` 断线重连对账与 Observation `snapshotPage` 分页快照；补齐 Fork / Room / Main 队列与停止控制对称及 `client-runtime` 完整绑定矩阵。
  - **三段式环境真相架构（Environment Truth）**：新增纯细腰端口包 `packages/observation-core`、外部只读连接器 `@exodus/connector-{webhook,pull-request,issue}`、本机传感 `apps/server/src/host/perception/` 与纯 SQLite `apps/server/src/exodus/observation/core/` 事实账本 + 持久游标 `automationFeedConsumer.ts` + `apps/server/src/workflows/observation/observationFeedWait.ts` + `WorkflowMilestoneFactParticipant`（`workflowAdmissionPort.ts`）；开放 `ObservationSourceKind` 并提供一等 `observation.subscription.*` / `automation.rule.*` CRUD 与查询；完成 Forge 凭据作用域核验与固定、无宿主单 Issue 查询、PR 等待缺口保留、保留宿主订阅命名空间、仅覆盖率写入（coverage-only sink writes）、单 hook 限流准入与非活跃触发/等待守卫；落地 SQLite 观察迁移 `015`–`017`（`015_ObservationTruthLedger.ts`、`016_ObservationLedgerHardening.ts`、`017_ObservationLedgerGenerationRepair.ts`，预发布阶段，将在正式上线前并入基线压平）。
  - **反向依赖切断、扩展接缝与脚本修复**：清零全部 3 条 `orchestration-v2 → mcp` 反向依赖（剩余 `0` 条）；将通用 `toolCeiling` 从 `provider-pi` 迁入 `packages/provider-core/src/server/sessions/toolCeiling.ts`；落地基于必填 `ExodusToolCategory` 的声明式 MCP 工具目录与曝光策略；在 `ContextAssembler` 接入一期关闭态二期 Alaya `ExperiencePort` 与 `FormalSourceCatalogPort` 接缝；抽出浏览器安全 Secret/Issue 定义注册表（`packages/secret-provider-core/src/shared/definition.ts`、`packages/source-control-definitions/src/issueTrackers.ts`）；修复 `scripts/exodus/verify-isolated-coexistence.ts` 在 Node 24 下的信号绑定并将 `packages/connectors/*/package.json` 纳入 `scripts/lib/third-party-licenses/first-party-package-roots.ts`。
- **已验证门禁**：
  - 在 `22460ddb` 上：`vp lint`（触及文件 0 error）、`node scripts/ci/check-repository-structure.mjs --no-check-merge-base`（PASS：7,217 文件 / 32 工作区，`errors=0`、`staleRatchets=0`）、`vp run --filter @exodus/server typecheck`（exit 0）、`Migrations.test.ts`（25/25 PASS）、`vp run --filter @exodus/server build`（2/2 PASS）、`node scripts/exodus/verify-isolated-coexistence.ts`（PASS，0 诱饵/哨兵违规）。
  - 在 `926c2e9c` / `8bedc3dd`（运行时与非迁移代码与 `22460ddb` 一致）上：`vp run -r --cache --concurrency-limit 2 typecheck`（32/32 工作区 PASS）、`vp lint --report-unused-disable-directives`（7,214 文件，0 error，14 条既有 warning）、`knip --include files,dependencies --no-config-hints`（0 issue）、`cargo test --locked --manifest-path native/resource-monitor/Cargo.toml`（20/20 PASS）、`observationEndToEnd.integration.test.ts`（8/8 真实 Pi 1.6.0 PASS）、`Workflows.test.ts` + `observationCrud.test.ts` + `observation.test.ts` + `workflowWaitCollector.test.ts`（71/71 PASS），以及覆盖 `contracts`、`client-runtime`、`connectors` 与 `server` 的 Fix-A/B/C/D/E/F1/F2 定向测试集。
- **评审记录**：Astra 红线评审已覆盖全部协议、授权、观察、连接器、Workflow 与 SQL 对账修复（所有功能红线及 Migration 17 SQL 均已验证；最终 `CHANGES_REQUESTED` 仅针对未推送本地提交 `8bedc3dd` 要求补写 Migration 18，已由用户依据预发布零历史兼容及上线前 SQLite 基线压平政策明确豁免）。
- **`NOT_VERIFIED` 与已知限制**：`knip:check:exports` 当前在 `packages/client-runtime/src/exodus/` 报告 99 项 `F1` 前置公开导出（其余所有工作区 0 issue，已纳入 [`B13R2`](B13R2-domain-topology-decomposition-and-structure-lock.md) 子路径导出清理）；原生 iOS/Android 运行时、桌面端 Electron/SEA 打包、Windows/macOS 宿主以及真实第三方 Forge OAuth 端点为 `NOT_VERIFIED`。

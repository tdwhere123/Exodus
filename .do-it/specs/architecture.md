# Exodus 架构、数据与运行时合同

产品决定见 [product.md](product.md)，会话行为见 [conversations.md](conversations.md)，富内容见 [rich-content.md](rich-content.md)。现行不变量以本文件为准。

## 1. 运行结构、目标 Agent OS 分层与目录

Exodus 的目标是具有最小自主内核、统一宿主治理、内置应用和可安装扩展的单用户个人 Agent OS。

### 1.1 目标七层单向依赖 DAG（严禁反向依赖）

```text
Layer 6 · 展示与薄传输入口（Presentation & Thin Transports）
  ├── Web / Desktop 前端 5 层：Shell → Space → Container → View → Component（只读 client-runtime）
  └── 服务端薄入口：WS（effect/rpc）· HTTP（effect/http-api）· MCP（零补丁 effect/ai）· CLI
        │  仅做解码、绑定鉴权、单方法调用与错误映射
        v
Layer 5 · 内置应用与扩展（按需激活 · 空闲回收）
  ├── 研发类：Git / Multi-Forge PR / Issue · Terminal · Browser Preview · Device（Local / SSH）
  ├── 知识与媒体类：Files / Editor / 预览 · 按需格式转换 · Voice（STT / TTS）· Desktop SnapShot
  ├── 感知与流程类：外部观察连接器（Files / News / Calendar / Mail / PR / Issue / Webhook）· Workflows
  └── 跨主机与运维类：SSH / Peer 远端执行 · 一致性备份恢复 · RelayTransportPort（预留 Connect+Mobile 细腰）
        │  静态内置应用由 Effect 按需激活，扩展实例由 Cordis 管理，宿主保留资源与授权
        v
Layer 4 · Exodus 最小自主内核（Agent Core · 唯一业务权威）
  ├── 身份与人格：Bot · Persona（4 不可变版本文档）· Skills · 生命周期
  ├── 对话与协作：Main（段/章节/交接）· Room（seq/逐人交付）· Fork（严格切点）
  ├── 工作与自治：WorkItem / WorkAttempt（本机与跨机）· Observation 共享事实层 · Automation（五维授权）
  ├── 生成式 UI 与来源：Generative UI Runtime（L1/L2/L3）· FormalSourceCatalog（O(1) change_seq）· UnifiedSourceReader · DisabledExperiencePort（Alaya 细腰）
  └── 统一执行接纳与单一投影：单一命令回执（exodus_command_receipts）· 单一领域投影流（消除双引擎/双投影）
        │  仅依赖极窄自研 AgentRuntimeProtocol，零底层 Runtime 私有类型泄漏
        v
Layer 3 · 自研 Agent Runtime Protocol（极窄运行时协议层，目标 ~350–450 行）
  ├── 会话与执行原语：AgentRuntimeSession（~10 方法：open/turn/steer/abort/interact/compact/fork/readTranscript/setModel/catalog）
  ├── 标准归一化事件：AgentRuntimeEvent（~9 种事件，零旧编排 V2 概念）
  └── 宿主反腐口：RuntimeHostPorts（ExecutionPermitPort · ResourceTrackerPort · ModelAuthPort · McpEndpointPort）
        ▲  实现（隔离进程 + OS/ESM 安全护栏）
Layer 2 · Runtime Drivers（当前唯一启用 Pi 1.12.0 Driver；未来 DSH / 其他 Runtime 仅实现此层）
  └── PiDriver：薄 RPC 会话 + 复用 Pi 原生 JSONL 树/压缩/工具循环/多模型目录/认证 + 子进程安全/MCP 预加载扩展
        │
        v
Layer 1 · 宿主运行时与安全底座（Host Runtime & Access Authority）
  ├── 访问与安全：Session Auth · BotProjectGrant / BotHostGrant · SourceAuthorization（三权分立）· ExecutionPermit 发送屏障 · SecretStore · OutboundUrlGuard（SSRF）
  └── 宿主物理域：HostResources（按需采样）· HostResourceAdmission（原子槽位/cgroup）· WorkspaceFileSystem（CAS + ResourceWriterLease）
        │
        v
Layer 0 · Effect 4.1.5 原生底座 + 最小平台适配层
  ├── 直接复用 Effect 4.1.5 原生原语：Context/Layer/LayerMap · Scope · FiberMap/FiberSet · RcMap · Cache/Pool · Schedule · Semaphore · Queue/PubSub/Stream · TxRef/TxQueue · SqlClient/Migrator · Rpc · HttpApi · 原生 Ai/McpServer · Schema
  └── 仅在 Effect 缺失处保留极薄适配：单写者/低空闲内存 NodeSqliteClient（node:sqlite）· 作用域可唤醒 Scheduler · 事务 EffectOutbox · OS SpawnWorker · 0.1.0 库格式守卫（EX02）
```

### 1.2 内置应用与可安装扩展

- **随主机交付。** 静态 `BuiltInAppDescriptor` 保留按需激活、Effect 作用域与空闲 TTL。未使用的能力不打开原生句柄。外部 MCP 沿用连接、凭据与工具准入，托管 Skill 沿用内容安装与授权。两者都不注册为同一能力的第二个插件实例。
  - 设置页从当前主机回读内置目录、主机版本与各项能力声明的访问范围。目录只说明随主机交付的内容，不代表已激活或已授权。内置能力随主机升级，不支持单独装卸；空间增减视图只改变布局。[托管技能](conversations.md) 的安装与授权不改变内置应用注册表。
- **扩展边界。** Effect 作用域拥有 Cordis 根、资源准入、事务和调度。Cordis 只拥有插件实例、服务依赖、配置更新和释放。当前可信进程内来源由 `makeSourceExtensions` 接入。SDK v1 区分插件 ID、安装版本、实例、提供的服务名及协议主版本。按显式提供者绑定解析同主版本服务，缺失或不兼容即不可用。调用只传获准材料，宿主保留原调用者和资源，每跳与交付前复核。插件声明、安装、配置、逐 Bot 授权与场景启用分别判断。
- **编辑器到 Pi。** 编辑器持有当前目标、选区与未保存草稿。用户打开文件详情时只查元数据。按次提问绑定 Bot、消息、授权版本和已保存文件版本。执行许可在组装和提交前经 `SourceAuthorization` 复核，`CurrentFileSource` 按选择读取文件名、选区或 JSON 语法诊断。Pi 只向本次请求的临时上下文副本附加材料，禁止无材料重试。公开回答仍属于会话历史。当前状态不产生监听历史。
- **订阅到报告。** 订阅及版本归 SQLite，Effect 采集器按版本启动、停止并排空句柄，挂载回执只由实际实例提供。事实、游标、覆盖缺口经 `ObservationFactSink` 同事务提交，经 `ObservationChangeFeed` 驱动 Automation。显式暂停仅重建基线，离线差异带离线标识。领取时复核规则、授权及版本，Worker 报告按已批准目标投递。浏览、采集、披露和执行各自准入。
- **迁移与删减。** 文件订阅缺少历史提供者标识，固定由同一观察实例启动、停止并回报挂载状态。测试与基准复用实例工厂，移除独立全局监听状态。新闻保留抓取策略，日历和邮件保留账号授权、增量游标及恢复逻辑。共享选择器拒绝歧义，不再按注册顺序覆盖。后续换源须验证逐账号授权和游标连续性，无法连续时保留历史并标记缺口。
- **安装与恢复。** [声明式服务 SDK v1](../../docs/document-extensions.md) 只解释有界声明式程序，随附、第三方与本地创作共用固定工作线程入口，不开放原生代码加载。独立作者通过回环发布源发布，宿主只从已配置端口发现和复核版本。发行方自述不代表身份认证。SQLite 保留来源、版本字节、摘要、安装状态及逐 Bot 授权生效版本。更换版本清权并停用。预览和选区支持一个显式选择的上游，分别固定双方的包 ID、摘要和修订。手动预览由用户逐次输入，选区由原 Bot 授权，调用结束释放临时绑定。监听标题另需限定订阅、规则、Bot 和版本的持续授权，领取时重新检查，不授予文件正文或额外模型工具。
- **不在 Effect 上再造通用框架**：生命周期、结构化并发、依赖装配、引用计数资源池、缓存、退避调度与事务队列直接使用 Effect 4.1.5 原生模块；彻底清退模块级可变全局锁/调度器、手写 JS 信号量与冗余多层封装。
- **现有物理目录落点**（向目标七层逐步收敛，受 `pnpm check:structure` 无环 DAG 与棘轮守卫）：

| 落点                                                    | 内容                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/`                               | 按统一领域子路径显式导出 wire schema 与命令/投影合同（零根总桶、零超大纯转导出 barrel），仅依赖 `effect/Schema`。随着 `execution/engine` 与 `legacy-ade` 拆除，退役全部旧编排 V2 线协议与 `scheduled_tasks` 契约。                                                                                                           |
| `packages/observation-core/` 与 `packages/connectors/*` | 前者为纯观察端口细腰包（`EnvironmentSourceDefinition`、`ObservationCollectorDriver`、`ObservationFactSink`、`ObservationTruthQuery`、`ObservationChangeFeed`），零服务端依赖；后者收拢外部不可信连接器（`webhook`、`pull-request`、`issue`、`news`、`calendar`、`mail`），经 `ObservationFactSink` 单向写入 `observation/`。 |
| `apps/server/src/`                                      | 按核心领域与静态内置应用分域，辅以 `platform/`、`transport/{ws,http,mcp,cli}` 与 `composition/{runtime,startup,drivers,connectors}`；`legacy-ade/` 与旧 T3 `execution/engine/` 随本轮重构彻底退役。                                                                                                                          |
| `packages/client-runtime/src/`                          | 同构领域投影、查询、follower 与 `transport/rpc`，是前端唯一业务状态权威；随着重构彻底删除 `client-runtime/execution/engine/` 双轨投影与 `client-runtime/legacy-ade/`。                                                                                                                                                       |
| `apps/web/src/{ui,shell,space,gallery,domains}/`        | 严格遵守 5 层单向架构（`Shell → Space → Container → View → Component`）；清退 `apps/web/src/state/` 平行包装层与 `cloud/`/`routes/-connect/` 死栈。                                                                                                                                                                          |
| `test/<domain>/<subdomain>/`                            | 与 `src/` 按统一领域镜像分离（跨域旅程归 `test/integration/`，共享夹具归 `test/testkit/`）。                                                                                                                                                                                                                                 |

**工程简洁与演进准则（Pi/Alaya 风格 · 面向 Agent 维护）**

- **局部可理解与深模块**：打开任意模块应在最少跳转内看清状态权威、权限判定、事务与外部副作用归属。仅在真实领域、阶段、副作用或复用边界拆分模块，严禁为凑行数制造单次调用 helper、透传 wrapper、空壳接口或内部 barrel 链（职责与结构约束见根 [`AGENTS.md`](../../AGENTS.md)）。
- **替代式重整与结构单向棘轮**：产品未上线、无兼容包袱。触及职责混杂或旧 ADE 假设的模块时直接重整并删除被取代路径、废弃表与旧测试。`pnpm check:structure` 锁死体量阈值、单向无环依赖、`.do-it/` 零生产导入与退役路径禁回流；历史例外只许单向收缩。
- **单向清晰依赖与事务参与**：领域代码通过正式命令与同事务 outbox 提交，不私自启动 Pi、不绕过执行链直调模型、不跨服务篡改他人权威表；原生 `EventSink` 的快照关联、Main 正式来源同步与 scratch 失效经宿主装配注入的**窄类型同事务参与回调**保持原子性，不改为提交后异步监听。传输层（HTTP / WS / MCP）只做解码、鉴权绑定、单方法调用与错误映射。
- **无项目去 ADE 化**：`projectId = null` 表示纯个人空间会话或个人 Automation，运行期零隐式仓库探针、零 Git/Worktree/PR 轮询（用户显式配置的独立环境订阅除外）、默认不暴露编码专属工具。`managed scratch` 仅作过渡期内部目录封装，绝不泄漏为领域权限或项目准入。

## 2. 权威拓扑与正交边界

**七项原则目标依赖图**（箭头表示调用或证据流，投影箭头永不赋予执行或披露权限）：

```text
人类宿主会话 ── 可信命令 ──> 项目准入 / 来源披露 / 持续执行授权
    │
    └── 显式对话命令 ──> Main / Room / Fork 独立 binding ─────────────────┐
                                                                           │
定时 / Webhook / PR / Issue / Workflow 触发源                              │
    └── 受作用域约束采集器 ──> 正式事实 + SourceRef + 游标 + 覆盖区间      │
                                ├── 受权静默投影 → client-runtime          │
                                ├── SourceAuthorization → SourceReader     │
                                └── Automation 策略 + 封口触发             │
                                     ├── 模型类 → WorkItem / WorkAttempt   │
                                     │          → 快照 + 独立 Worker ──────┤
                                     └── 确定性类 → 受控效果 / WorkflowRun │
                                                  └── 模型步骤 → Worker ───┤
                                                                           v
OS / cgroup / 进程遥测 / 工作区守卫                        原生 binding FIFO → Pi
    └── 宿主环境感知 → 共享快照 + 有界内存历史                             │
                │         └── 受权只读投影                                 │
                v                                                          v
        物理资源准入 <────────────────────────── 受管重型启动请求 ─────────┘
                ├── 原子预约 → 受护启动器 → 工作负载 scope → 实证排空释放
                └── 有意义跃迁（压力/OOM/资源等待/冲突）→ 有界运维日志

Worker 结果 → 受限结果 + 受权静默目标；Bot 派发的回报派发 Bot，Automation 派发的零唤醒（明确要求告知时仅送达报告）
二期 Alaya  ← 正式来源、修订与删除墓碑（按 Bot 独立召回）
```

| 权威域                   | 唯一拥有的事实与终态                                                                                       | 不可越界约束                                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Bot / Main / Room / Fork | Bot 身份/人格/生命周期；Main 当前段指针；Room 提交 `seq` 与逐人交付；Fork 身份与严格切点                   | 无 Bot 全局执行锁；Stop 仅作用于指定 Run 与 binding                       |
| 宿主环境感知             | 共享宿主机实时快照、新鲜度、测量域、能力降级与有界内存历史；工作区冲突归属工作区守卫                       | 空载停止高频轮询；绝不写正式观察事件库或 Alaya；OOM 归因须有正向证据      |
| 物理资源准入             | 单物理域原子检查与预约、等待原因、受护启动、子进程/scope 寿命、释放与重启对账                              | 不暂停整个 Bot、不改暂停版本、不阻塞无关轻量工作                          |
| Observation（事实层）    | 采集订阅、游标 CAS、不可变去重事实与 `SourceRef` 修订、覆盖区间、非授权关联候选                            | 独立于视图/Main/Automation 配额；阅读、忽略或执行永不消费事实             |
| 来源授权与读取           | 宿主可信主体、受众、成员关系、实时授权与披露、修订与删除墓碑                                               | 关联边与外部文本永不赋权；`UnifiedSourceReader` 按页重验                  |
| Automation               | 持久策略、创建者、责任主体、版本、请求动作、激活/暂停/取消、单次触发处置与预算                             | 唯一持续自动工作入口；跨界增权须经宿主可信审批；后台事件不启动 Main 回合  |
| Work 与 Workflow         | Work 拥有目标、Attempt、冻结快照、受限结果与未知对账；Workflow 拥有持久步骤、等待、信号、审批              | 背景模型步骤一律过 Work 接纳，无虚构父 Run 或伪造用户消息                 |
| Exodus 执行核与协议层    | 执行核拥有唯一 binding FIFO、D22、Run 顺序、唯一命令回执、Outbox 与单一投影流；Pi 拥有会话树/工具循环/压缩 | 消除 T3 `execution/engine` 双引擎/双投影；Runtime Protocol 严禁回流编排   |
| 内置应用与可安装扩展     | 内置应用的按需激活与空闲回收，扩展实例的装载与释放按 §1.2 分工                                             | 通过薄 ACL 隔离第三方依赖，关闭或空闲自动回收内存与句柄                   |
| Client-runtime 与记忆    | 每环境/作用域共享唯一 follower、单一版本化投影与命令；一期保留关闭态 `DisabledExperiencePort`              | 客户端不建竞争业务状态机或 `web/src/state` 平行壳；视图受有界生命周期管控 |

**七条基本架构边界与两条设计原则（严禁跨越或合并）**：

1. **`Bot ≠ Runtime`**：Bot 身份、人格与模型就绪独立于底层执行引擎与 Pi session 生命周期（`bot/` vs `execution/`）。
2. **`Bot ≠ Conversation`**：Bot 不拥有或锁死对话，同一 Bot 可跨越 `Main`、多个 `Room` 与同身份 `Fork`（`bot/` vs `conversation/`）。
3. **`Observation ≠ Automation`**：环境采集、游标覆盖与去重事实层（`observation/`，零连接器依赖、不观察内部对话）严格独立于自动策略、提案、授权与触发执行（`automation/`）。
4. **`Persona ≠ Alaya`**：人格四文档（`bot/persona/`：极简产品底线 `public_baseline`、用户资料 `about_me`、用户明确长期约定 `self_agreement`、Bot 自主维护的自我认同与习惯 `self_habits`，各自保有独立写权限与版本链）与二期只读 `Alaya` 经验记忆（`source/experience/`）及单轮 `ContextAssembler`（`execution/context/`）严格分离。新 Bot 的约定与自我认知初始为空。版本链用于内部执行与恢复，界面按 D06 区分用户约定与内部认知。
5. **`Work ≠ Orchestration`**：单次工作目标、Attempt 与受限结果（`work/`：`WorkItem` / `WorkAttempt`）独立于底层排队、binding FIFO 与原生执行编排（`execution/engine/`）。
6. **`Orchestration ≠ Host`**：编排与会话执行不拥有宿主机进程、连接配对、本机传感、物理资源准入协调与远端执行节点拓扑（`execution/` vs `host/`：`HostResourceAdmission`、`PeerLinks`、`ExecutionHostRegistry`）。
7. **`Resource ≠ Presentation`**：代码、PR、Issue、文件、终端与环境等真实资源及操作权威独立于前端 Space/容器/视图呈现（`workspace/`、`content/`、`source/` vs `protocol/resource-ref` 与 `apps/web/src/{ui,shell,space,gallery,domains}/`）。
8. **`Bot Identity ≠ Execution Location`（D34）**：Bot 身份、人格、主时间线、Fork 本体与正式来源归属主控宿主；本机与已授权远端电脑（SSH 自动引导或直连 Peer）作为统一 `ExecutionTarget` 提供算力与远程工作区（Main/Room/Fork 统一通过跨主机 Worker 调度远端执行，Fork 可显式绑定默认远端工作焦点），绝不因远端执行分裂 Bot 身份、复制人格或隐式外推本地项目权限。

- **「环境统一、经验独立」**：外部不可信连接器（`packages/connectors/*`）与宿主机本机高频传感/关键跃迁（`apps/server/src/host/perception/`）均实现 `@exodus/observation-core` 细腰端口，经 `ObservationFactSink` 单向写入统一事实层 `observation/`，再由 `observation/feed/` 与 `automation/` 按独立游标消费；二期 Alaya 经验记忆（`source/experience/`，一期仅保留关闭态 `DisabledExperiencePort`）作为独立只读消费侧按 `sourceId + revision` 与受众重验接入，绝不把环境采集与经验召回混为一谈。
- **「统一执行原语而非双引擎状态机」**：底层单一 Exodus 执行内核提供唯一的 binding FIFO、Run 顺序、自包含命令回执与 `EffectOutbox` 原子原语，经极窄 `AgentRuntimeProtocol` 对接 Pi；`conversation/`、`work/`、`automation/` 与 `workflow/` 只组合这些原语，彻底清退旧 T3 `execution/engine/` 双引擎与双投影，不在外围或 `client-runtime` 重造第二套队列、锁或全局业务状态机。

Room 共享正文是唯一正式记录，成员收到的是带引用的执行输入，不得从成员线程重复导入同一条 Room 消息。

### Main 上下文的职责边界

- **查阅。** 将历史搜索、原文与相邻消息的工具定义、处理和注册按用途放在一起。工具入口只解析和转交，`conversation/history` 决定查阅范围，来源、事项与工作结果由原领域重验。浏览或取材不改当前段。
- **接续。** 显式切段、带目标发送与后续 Bot 接续共用 Main 的目标定位逻辑。只由宿主解析同一 Main、事项与真实位置，复用现有段存储和位置策略。准备阶段不移动指针，接纳事务重验。普通追问直接沿用当前段。
- **执行。** 交接材料只负责来源与归属。消息接纳、唯一答复和恢复对账由执行链负责。Bot 可以选择工作重心，不能签发权限、认定自身已停或把旧动作带入新段。沿用现有准入、回执和 outbox，禁止另建路由模型、授权开关或队列。

以上是[会话目标](conversations.md#3-main-连续时间线与执行段)。实际开放范围以[分批验证](../plans/matter-continuity.md#自主上下文管理与工作连续性)为准。

## 3. 领域对象与身份

| 对象                               | 关键字段                                                                                                                                                                                                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Bot`                              | `botId`、名称、头像、身份色、生命周期、默认 Pi 实例/模型/Effort、启用 Skills、配置版本                                                                                                                                                                               |
| `BotProjectGrant` / `BotHostGrant` | 作用域统一为 `(botId, environmentId = "local" \| EnvironmentId, projectId?)`、能力天花板、active/revoked、revision；本地准入绝不隐式外推至远端主机                                                                                                                   |
| `ExecutionTarget` / 节点画像       | `environmentId`（`"local"` 或已连 Peer ID）、接入方式（`local` / `ssh_managed` / `peer_direct`）、OS/Arch、在线态、低频/按需 `HostResources` 摘要、远端项目清单与 Pi 就绪度                                                                                          |
| `ExternalAccountConnection`        | `accountId`、连接器类型（Google/CalDAV/IMAP 等）、主体标识、已授 Scope、`ServerSecretStore` / `SettingsSecretValue` 凭据引用与指纹（精确绑定 `credentialScopeKey`，与本地 Google Profile 隔离）                                                                      |
| `ResourceWriterLease` / 草案提案   | 精确到单文件/受管资源或单控制者会话（Preview/Device）的活跃写者身份、`leaseEpoch`、`baseRevision`、状态与人类抢占接管信号；文件写入经服务端 `expectedDigest`/`expectedMtimeNs` 原子 CAS 保护                                                                         |
| `AutomationGrant`                  | `grantId`、`botId`、`projectId`（可空表示个人范围）、五维天花板（来源/触发/动作与工具/运行模式/受众/频率与可强制预算天花板）、revision、revokedAt、可信命令回执引用                                                                                                  |
| `SourceDisclosureGrant`            | `disclosureId`、`targetBotId`、可选 `ruleId`、单选精确 `(sourceId, sourceRevision)` 或不可变 `subscriptionId`、可选 `expiresAt`、`revokedAt`、revision、可信命令回执引用                                                                                             |
| `Conversation`                     | `conversationId`、kind：`main` / `room` / `fork`、所属 Bot 或 Room                                                                                                                                                                                                   |
| `ExecutionBinding`                 | `bindingId`、`conversationId`（**仅 `ephemeral_worker` 允许为 `null`**）、`botId`、kind：`bot_main` / `room_member` / `bot_fork` / `ephemeral_worker`、generation、`environmentId`（默认 `"local"`）、`projectId`（可空）、cwd、底层 `threadId`、provider 定位与状态 |
| `Room` / `RoomMember`              | `roomId`、名称、`coordinatorBotId`、当前讨论项目（可空）、revision；成员 active/removed 与版本                                                                                                                                                                       |
| `RoomMessage` / `Delivery`         | `messageId`、`roomId`、`seq`、作者、revision、发布状态；`RecipientDelivery` 记目标 binding、冻结输入、`commandId`、回执/Run 引用与状态                                                                                                                               |
| `Automation`（规则与触发）         | 持久策略（绑定订阅、责任主体、`executorKind ∈ {bot_worker, deterministic_workflow}`、动作与目标受众、授权引用、待批提案、状态 `active/paused/awaiting_approval/revoked/unbound`）与封口触发交付（`notification_view / worker_execution / deterministic_execution`）  |
| `WorkItem` / `WorkAttempt`         | 目标、完成条件、受检联合 `origin`（`bot` / `automation` / `workflow_step`）、不可变 `targetEnvironmentId`（默认 `"local"`）与结果受众、当前 Attempt；Attempt 关联独立本地/远端 binding、主 `runId` 与跨机对账回执                                                    |
| `SourceRef` / `Chapter`            | `sourceId`、owner 受众、原生定位、revision/digest、单调 `change_seq` 与 `updated_at`、作者、删除墓碑与有界资源/多模态元数据；`ChapterAnchor` 锚定对话定位                                                                                                            |

身份规则：`botId` 跨模型、项目、头像、主 Bot 与 Pi session 稳定；`App ID ≠ Provider Ref`；当前新发送指针仅服务 `main`/`fork`/`room`（`ephemeral_worker` 无会话指针）；人格与持久受管资产存放在 Exodus 独立数据目录；普通聊天直用原生 `runId`；执行段 `cwd` 段内固定。

## 4. 状态域、环境观察与宿主物理资源准入

Pi 持有 read、write、edit、ls、find、grep、bash、powershell 的原生工具实现。Exodus 在现有工具注册、授权和宿主启动入口接入项目与身份、执行位置、风险提醒、资源预约、取消与回执。使用宿主原生路径与 Git，Windows 调用 PowerShell，macOS 和 Linux 调用 Bash。执行器按当前系统账户运行，项目授权限制结构化入口的目标，不提供操作系统文件隔离。原生执行先预约再复核目录，取消交回实际执行器。不得将释放预约解释为已证明全部后代退出。

各状态域独立演进，不合成全局状态机：

- **WorkItem**：`open / running / waiting / completed / cancelled`；**WorkAttempt**：引用原生 Run 终态并补充 `dispatch_unknown / result_pending / result_committed`；**RecipientDelivery**：`accepted / dispatching / native_accepted / rejected / cancelled / unknown`（原生接纳与后续 Run 失败分轴保留证据）。
- **六类独立感知与执行见证（严禁互冒）**：① **`fact_recorded`**（去重事实 + `SourceRef`/修订/受众 + 游标/覆盖同事务落库）；② **`view_updated`**（受权投影包含该修订，Workflow/Automation 事实默认静默入 `notification_view`）；③ **`user_viewed`**（人类 UI 显式确认某项/修订）；④ **`bot_recalled_or_read`**（具体 Bot/Run 实际拉取或上下文装配了该修订）；⑤ **`execution_admitted`**（持久成功回执将封口触发关联到 `WorkAttempt` / `WorkflowRun` / 确定性 effect）；⑥ **`work_completed`**（执行所有者落库终态结果与产物证明）。

**独立环境观察与受控 Automation（D27）**：

1. **采集、注册表驱动与游标覆盖**：订阅独立于 Bot 与会话；`observationCollectors`、`observationLedgerCodec.sourceTrustTier` 与 `observationRecovery` 统一从 `EnvironmentSourceRegistry` 读取信任级别（`host_local` / `external_untrusted`）与覆盖模式（`full_catchup` / `latest_snapshot` / `push_stream`），零硬编码源种类清单。游标 CAS 更新与覆盖区间记录同事务落库（后续 `latest_snapshot` 永不抹掉已证实的 `history_gap`）。文件变化连接器（`builtin.workspace-files`）复用仓库自带 `@ff-labs/fff-node` + `IgnorePatterns`，仅按活跃订阅挂载并带去抖合桶、自写归因与重启基线对账；外部情报源（`packages/connectors/{news,calendar,mail}`）统一复用共享 SSRF/私网拦截、多账号 OAuth2 Token Manager（与本地 Google Profile 隔离）与 `ExternalAccountConnection`（复用 `ServerSecretStore` / `SettingsSecretValue`），默认归属 `user_private` 且零常驻空闲连接。
2. **正式事实与非授权关联**：单一事务提交去重事实、`SourceRef`、`exodus_observation_correlations`（强制 `authorizing: false`）与投影通知；同一授权作用域内共享消费。Correlation 为纯计算候选，永不赋权。
3. **受控 Automation 执行与可强制预算（后台事件不启动 Main 回合）**：
   - 模型类触发封口合桶后，携带极薄有界索引头（计数、时间窗、三态覆盖与有限 `sourceId + revision`，完整成员分页留存于持久关系中），经单一线性化业务接纳事务重验策略版本、授权（按 canonical `sourceKind` 比对）、披露、频率与可强制成本/Token 预算（`maxCostUnitsPerWindow` 由真实归因统计强制校验）及因果谱系，创建独立无会话 `WorkItem/WorkAttempt` 与临时 Worker（`parentRunId = null`、`completionWake = "never"`）。
   - 用户明确要求被告知的 Automation 在策略中记录送达目标会话；结果发表时额外送达一条署名为该 Automation 的报告（只送达、不启动回合、不唤醒任何 Bot），送达前按目标会话受众重验披露，不可披露时只留在受限工作视图。
   - 确定性触发由单一明确归口启动受控宿主操作或 `WorkflowEngine` 持久步骤（绝不包成 Agent Worker，绝不双启动）。
   - **Workflow 代码加载与能力授权分离**：Workflow TypeScript 模块在服务进程中求值，属于宿主信任代码，不在普通模型工具上限内。Bot/Automation grant 只授权已注册、绑定具体版本且实际执行上限受控的 capability；它不授权任意 Workflow 源码写入、导入或 module evaluation。不得把模型输出、远端正文或一个 Bot 的 grant 当成加载任意代码的凭据。
   - **递归与反馈回路守卫**：沿既有 `deliveryId/requestId/attemptId/workflowRunId/step` 继承服务端派生因果根与直接父操作（不采信外部正文声称），默认阻断已知因果祖先内同一 Automation/action 自动回入，对跨规则链与 Workflow 子 Run/广播施加继承深度、fan-out、并发与时间窗配额限制；新版本或 Bot 调 `run now` 不重置因果根与配额；静默结果无隐式触发边。

**宿主环境感知与物理资源准入（WSL2 ~11 GB 一期基线）**：

- **感知与准入分离**：扩展 `HostResources` 为服务端共享轻量采样权威（发布 epoch、revision、采样时间、新鲜度与测量出处；Linux 下同时观测 guest `MemAvailable` 与目标 cgroup 及其祖先上限，不可读项显式标 `unknown`；空闲 5s / 重型活跃或等待期最高 1s，关闭诊断 UI 释放详细 `ResourceTelemetry` 需求但不停止准入）。详细进程树历史保留在现有 `ResourceTelemetry` 内存环形缓冲。
- **原子准入与生命周期租约**：单物理域唯一准入所有者；先鉴权后分类，明确有界的轻量操作直通；构建/测试/类型检查/重型脚本、按需格式转换与不透明 shell 走重型许可（默认保守 1 槽位，支持安全有界的用户配置水位与并发上限，同时按平台如实采集磁盘可用空间与可选 GPU 显存，无权或无硬件时仍显式标 `unknown`）。采样在临界区外完成，临界区内原子校验新鲜度、受护能力、空闲槽位及各内存域 `headroom − safetyWatermark − outstandingReservations >= requestedBytes`，预约早于唤醒。生命周期为 `waiting → reserved → launching → running → draining → terminal`（无法证实子进程排空时进入 `cleanup_unknown` 并保守保留占用）。重启时先隔离旧所有者 epoch、对账存活 scope、隔离不确定容量再放行等待队列；绝不因连接中断盲目重放不确定 shell。`finish`/`cancel` 立即 `updateWaiters`；每秒刷新环只服务样本/压力恢复，不是排队提升路径。
- **真实控制边界分级（如实标注，绝不宣称监听即防 OOM）**：
  - **硬强制（Hard Enforced）**：仅限已验证进入有效 Linux cgroup 的工作负载。具备委派控制器和既有启动器的 Linux 环境保留强制内存限额与进程组对账。没有这些能力的普通本机执行采用协作调度，不宣称硬限额。选定执行路径后，锁竞争、撤权或启动失败均不得换路径重试。
  - **宿主协作受管（Host-Managed Cooperative）**：受管 Pi `bash` 和 `powershell` 执行器（授权后预约，不依赖可能中途被拦的早置 hook；封锁或改道受保护运行下的裸 RPC `user_bash`）、结构化 Git/worktree/setup/settle 脚本与本地受管服务，统一在各自真实启动器处纳管。
  - **仅可观测（Observable Only）**：交互终端 PTY 内人工键入的原始命令字节流、工作区外部文件改动。
  - **外部不可控（Uncontrolled External）**：宿主机上独立运行的外部 Agent/IDE/终端与远端设备任务；其内存消耗纳入宿主压力采样，绝不在投影中伪装成已被 Exodus 调度或取消。
- **有界运维日志与内存协同**：仅将有意义的压力跃迁、已证实 cgroup OOM、进入/退出资源等待与真实工作区冲突写入既有正式日志中的有界运维流（如 48h / 256 条上限），零 1Hz 遥测入 SQLite 或 Alaya。继续保留 `ProviderSessionManager` 空闲 Pi 进程低水位淘汰（跳过活跃 Run 与进行中压缩）、`WorkflowEngine` 空载休眠与 `WorkspaceSearchIndex` 按需加载。

## 5. 持久化、0.1.0 压平基线与接纳

- **0.1.0 单基线压平与零旧库兼容包袱**：产品尚未正式发版，版本统一为 `0.1.0`。K0 把原先 EX01（`0x45583031`）上的 27 条迁移清单折入单一基线 `1_ExodusV010EventProgress`（`apps/server/src/composition/startup/migrations/ExodusV010.ts`），并更换 `PRAGMA application_id = 0x45583032`（EX02）。`inspectDatabaseFormat` 只认 EX02；EX01 库、未知账本与旧备份一律拒绝，绝不静默改写或破坏用户外部项目文件、凭据文件及 `EXB1` 加密备份。不为旧测试库、旧内部协议或待重写的旧 Mobile 保留长期兼容表：
  - 彻底删除已退役的 5 张 `scheduled_tasks` / `scheduled_task_webhook_*` 表及其残留清理分支；
  - 随 `execution/engine` 拆除，彻底删除 22 张 T3 `orchestration_v2_projection_*` 影子和 FTS 表与 11 个引擎触发器（实查 62 张 `exodus_*` 表对 `orchestration_v2_*` **零 SQLite 外键依赖**）；
  - 将共享底层原语收敛为单一表：`exodus_domain_events`（取代 `orchestration_events`）、`exodus_effect_outbox`（取代 `orchestration_v2_effect_outbox`）、`exodus_projects`（取代 `projection_projects`）、单一 `exodus_command_receipts`（合并重复的 `orchestration_command_receipts`）、单一 `exodus_handoff_evidence`（淘汰重复的 `context_handoffs`/`context_transfers`），辅以极简 `exodus_runs` / `exodus_runtime_interactions` / `exodus_messages`（含 FTS5 历史检索）。
- **低空闲内存 SQLite 拓扑**：单用户本地优先桌面端不维持 6 个常驻 SQLite V8 Worker 隔离体（现状 1 writer + 1 checkpoint + 最高 4 个永不回收的 reader 占 80–160 MB 空闲 RSS）；改为单一写者线程（配合 `wal_autocheckpoint` 取代独立 checkpoint 隔离体）+ 按需/空闲可回收读路径。
- 领域命令在单事务内写领域记录、唯一自包含业务回执（规范化摘要幂等：同键同载荷回原结果，异载荷报冲突；24h 事件日志裁剪后仍可幂等恢复）、领域事件与 `exodus_effect_outbox`（以机器可读 `outcome_code` 驱动恢复、指标与 GC，`last_error` 仅作诊断文本）。Main 控制类命令（Stop / 队列变更 / 审批确认）统一先通过短事务占住请求指纹与冻结目标，再执行底层动作。
- 派发类 effect 声明穷尽恢复分类，只等接纳即释放槽位；超时或缺失回执保持 `unknown` 原位对账，严禁换新键盲重派。时间语义严格分离：外部时间/日历计划/外部过期用民用 UTC；进程内延迟与配额窗用成对 `(generation, mono_ms)` 单调计时且跨重启保守重建；顺序与代次用单调序列/版本。

## 6. 投影、实时连接与重连

- 领域投影、Observation 投影与宿主物理资源等待/运维投影均复用统一连接监管、快照、游标、增量移除（含作用域退出与撤权）与重快照协议（基于 `exodus_domain_events` 各自独立 stream/cursor，彻底淘汰 250ms 全表轮询与无分页快照）；`client-runtime` 按环境/作用域共享唯一 follower 与命令组合，最后一个读者卸载时释放订阅而不影响服务端采集。
- 客户端 reducer 负责 schema、不可变 ID、单调版本、墓碑与游标校验，**不运行与服务端竞争的独立业务状态机**（如 Room `native_accepted` 后 Run 失败须与服务端及完整快照保持一致）；遇不可变冲突或协议异常触发 resync，绝不静默丢弃实体同时推进游标。
- 物理资源投影暴露 `operationId`、阶段、等待原因、请求/可用/已预约字节、队列位置、epoch/revision、实证控制级别与受权执行引用。跨段 Main 每行保留 `conversationId / bindingId / threadId / runId / messageId`。
- `EventSink` 共享扇出保持 `PubSub.unbounded`，`publishAll` 与 SQLite 提交路径不得因慢消费者阻塞，也不得把事务内原子写入拆成提交后异步监听。每条订阅的 live 尾有界（`LIVE_STREAM_MAX_ITEMS` / 序列化字节上限）。RPC `stream({ bounded: true })`（`streamStoredEventsFrom` 默认，含 WS `threadStreams`）溢出时失败，由客户端按最后序号重连；内部 `stream` / `streamDomainEvents` / reactions 与 `ProviderContinuationService` 的 `run.updated` 监视（`bounded: false`）溢出后按已投递持久序号分页追平并无缝接上 live 尾，禁止静默丢事件、乱序或对已投递序号重复投递。退订必须释放该订阅的 PubSub 与 buffer。

## 7. 自研 Agent Runtime Protocol 与 Pi 1.12.0 Driver

- **职责清晰切分（不重复造 Pi，也不保留 T3 编排双轨）**：
  - **由 Pi 1.12.0（`@earendil-works/pi-coding-agent`）原生承担**：JSONL 会话树与分支/分叉/回溯（`SessionManager`）、自动与手动压缩（`AgentSession.compact`）、内置编码工具循环与 `tool_call`/`tool_result` 钩子、原生 MCP 客户端（`registerMcpServer`）、`prompt`/`steer`/`followUp`/`abort`/`autoRetry`、多 LLM 供应商模型目录与认证（`ModelRuntime`/`ModelRegistry`/`AuthStorage`）、Agent Skills 加载与原始用量统计（合成报错/中止零填充由 Exodus 强制映射为 `unknown`）。
  - **由 Exodus 核心牢牢拥有**：Bot 身份与人格、Main/Room/Fork/Worker 领域真相、SQLite + `EffectOutbox` 事务回执与恢复、项目/主机/来源三权分立授权、冻结工具上限、发送屏障与执行许可、受管子进程资源归属、审批/提问屏障、真实成本归因与 Alaya `SourceRef`。
  - **由自研极窄 `AgentRuntimeProtocol`（~350–450 行）承接**：替代紧耦合 `OrchestrationV2*` 的 853 行 `ProviderAdapterV2`、8.1k `providers/core` 与 5.5k `execution/provider`：
    - **10 项会话/执行原语**：`openSession`、`startTurn`、`steer`、`abort`、`respondToInteraction`、`compact`、`forkSession`、`readTranscript`、`setModel`/`observeAdoption`、`listCatalog`/`auth`/`completeText`；
    - **9 种归一化事件**：`turn.started`、`content.delta`、`content.completed`、`tool.{started,delta,completed}`、`interaction.{requested,resolved}`、`compaction.{started,completed}`、`retry.updated`、`steer.updated`、`turn.settled`；
    - **4 个宿主反腐端口**：`ExecutionPermitPort`、`ResourceTrackerPort`、`ModelAuthPort`、`McpEndpointPort`。
- **隔离进程安全边界不可降级**：Pi 继续以固定制品（`pins.json`）在隔离 `--mode rpc` 子进程运行，完整保留 OS 进程隔离与 Node ESM 预加载安全护栏（`transportGuard`、`managedBash`、`managedFilesystem`、`protectedHome`、`mcpExtension`、`systemPrompt`），不得为了省去 RPC 帧代码而把不可信工具回收入主进程破坏安全隔离。未来接入 DSH 或其他 Runtime 时，只需实现同一套窄协议与独立安全护栏。
- **零补丁原生 MCP 边界**：服务端对 Pi 暴露的 MCP 工具直用未打补丁的 Effect 4.1.5 `effect/ai`（`McpServer`/`Tool`/`Toolkit`）；彻底移除仅供外部客户端 SEP-3415 webhook 的 4,086 行 `patches/effect@4.1.5.patch`（外部里程碑改为标准 HTTP SSE / WS 端点）。

## 8. 接受时冻结与采纳证据

每次 Main/Fork 发送、Room Delivery 与独立 Worker 接纳时冻结 `ExecutionSnapshot`（包含 `bindingId`、`bindingGeneration`、可空 `conversationId`、可空 `projectId`、`t3ThreadId`、`workspaceIdentity`、经单一纯解析器产出的规范有效 `modelSelection`、`allowedToolIds`、`toolPolicyRevision`、`allowedSkillIds`、`personaVersionRefs`，以及 Worker 所需的受信任 `origin`、披露引用版本、授权天花板与不可变结果受众）。

实现要求：

1. 就绪检查与四类接纳共用唯一纯模型/Effort 解析器，直接产出可冻结的规范 `provider/id` 与有效 Effort，严格区分“已知不支持推理”与“元数据不可用”；Skills 目录按选中实例 + `cwd` + 新鲜度解析，缺失时不把别处项目技能误标给当前项目。
2. 起跑时校验 workspace identity（含不可读 Pi session 头显式报未知/失败，不误判 cwd 匹配），失配明确失败。
3. 权限可即时收紧；续步、插话与重试沿用原 Run 冻结配置。
4. 实际采纳记录（`ExecutionAdoption`）逐字段标明证据来源（`requested` / `resolved` / `host_enforced` / `provider_observed` / `unknown`），严禁将不可解响应压成空技能 `[]` 或把未观测平铺为已证实。

## 9. 工具上限、能力解耦、渐进披露与发送屏障

- **工具上限与渐进披露**：单一 canonical allowlist 驱动 CLI 标志、MCP 声明/`tool_search` 与调用前拦截；Full access 仅免人工审批，绝不突破 `allowedToolIds`。能力发现仅缓存已证实的存在或缺失，查询故障保持可见且副作用 fail-closed。
- **资源 / 操作 / 展示与对话解耦（D26）**：见 [rich-content.md](rich-content.md)。
- **发送屏障（硬保证）**：所有发往模型提供方的请求均经 Run 级实时许可校验（固定 Pi 制品摘要校验 + Node preload 回环 `/mcp/execution-permit`），覆盖主回合、工具续步、重试、压缩、摘要与缓存保温；真实拒绝（`403`）与授权存储/事务内部故障（`5xx`）均阻断发送且明确区分，绝不把内部错伪装成权限拒绝。
- **MCP 身份绑定 Run**：凭据与会话绑定 `(runId, bindingId, generation)`，迟到旧 Run 请求一律拒绝；`ephemeral_worker` 默认不暴露也不允许调用持久 Automation 管理工具及历史查阅工具（`conversation_history`）。
- **Bot 主动历史查阅与旧接口收敛**：Bot 历史查阅使用独立类别 `conversation_history`（`exodus_history_search`、`exodus_history_read`、`exodus_history_context`），对有人格 Bot（`bot_main`、`room_member`、`bot_fork`）在无项目与项目会话下均默认直出，对 `ephemeral_worker` 与外部客户端严格禁止。服务端 `BotHistoryService` 全程走 `NodeSqliteClient.readOnly`，经 `SourceAuthorization` 与 `SourceReader` 强验活体身份、跨 Bot 隔离与 `room_member` 不读 `bot_private` 隐私边界，绝不复用带 `threadId` 主语义及委派交付写副作用的旧 `exodus_thread_list` / `exodus_thread_read` / `exodus_thread_search`（旧接口继续收口于 `project_orchestration`）。

## 10. 持续执行授权、项目准入与 `user_private` 三权分立

- **五维持续执行授权（Automation）**：创建、编辑、`run-now` 与实际认领时，统一取 **实时来源读权 ∩ 项目准入（适用时） ∩ 角色/工具上限 ∩ 持续执行权 ∩ 频率/预算天花板** 交集。交集内 Bot 可直接生效；跨任一维度生成待批提案，须经宿主可信确认（绑定提案摘要、期望规则与授权版本及请求键，过时原子拒绝），绝不以自然语言或模型断言自证授权；新提案未批前原批准配置不变，已暂停规则经编辑或审批后仍保持暂停，跨规则/修订聚合预算归于稳定 `grantId`，并防克隆绕过暂停。
- **三权分立与最小 `user_private` 披露闭环**（**采集权 ≠ 读取/披露权 ≠ 执行权**，三者不可互推）：
  1. **采集**：宿主采集受权个人事实并归属 `user_private`，对任何 Bot 赋予零读权与零执行权。
  2. **人类直读**：从已验证宿主会话与读作用域构造真实人类主体（拒收请求自传调用者标签）；列表/订阅/深链/重放均按受众过滤，正文经 `SourceReader` 分页读取。
  3. **Bot/Worker 三点重验**：① 接纳与按页读取时匹配精确 `(sourceId, sourceRevision)` 或不可变订阅的未撤未过期披露记录；② 上下文装配、交接与发送前重验依赖，`projectId = null` 严守无项目工具上限且零用户仓库/Git/项目技能/文件系统探针；③ 结果发表、富内容与重读时锚定来源依赖并重验，`restricted_work` 严禁将私有输入洗白进 Room/其他 Bot/通用通知/宽受众 Workflow 日志；撤权后保留受限存证并仅暴露脱敏状态（已发往外部提供方的数据不可追回）。
- **项目准入、跨主机授权与外部不可信输入（D34）**：`BotProjectGrant` 与 `BotHostGrant` 统一按 `(botId, environmentId = "local" | EnvironmentId, projectId?)` 管理进/读/派权，本地项目准入绝不隐式外推至远端主机；服务端直接复用 `@exodus/ssh` 引导远端 `exodus` 实例并纳管为统一 `PeerLinks` 节点，远端工作区/Worker 派发复用 `PeerMcpClient` 与 `PeerThreadRelay` 断线幂等对账（支持 `worktree` 与 `completionWake: "never"`，取代旧 `RemoteDelegation` 冗余路径），撤权时立即终止该 Bot 在对应远端节点上的活跃运行并阻断复用；Room 挂载项目允许将该项目结果贴进本 Room（D16），发表前按当前挂载与成员重验；撤权或移成员后立即阻断并标记旧 binding 不可安全重放；外部载荷与关联边永不赋权。
- **单写者、服务端文件 CAS、接管租约与副本隔离（D26、D35）**：`WorkspaceFileSystem.writeFile` 强制支持服务端原子条件写（`expectedDigest`/`expectedMtimeNs` CAS），替代存在竞态的客户端 preflight 读取；受管文件与文档维护每资源 `ResourceWriterLease`（精确到单文件/单资源，而非项目级猜测）与轻量 `baseRevision` 草案提案，支持用户一键「打断并接管」（先停指定 Run 并冻结该 binding 队列 D22，再切可写）；Browser Preview 与 Device 统一单控制者/多观察者与人类抢占契约；Terminal 诚实保持可观测与一键中断；并行编码 Worker 复用 `TaskFolders`/`git worktree` 副本隔离，共享工作区严禁破坏性整目录覆盖用户修改。
- **Persona 事务收窄**：保持不可变内容、摘要校验、指针 CAS 与发布/GC 互斥（短事务认领/发布 + 事务外文件 I/O + 孤儿文件可恢复重扫），历史读取改为分页元数据 + 按版本取正文。

## 11. 停止、资源等待、恢复与生命周期

| 状态/动作                       | 实际作用域与语义                                                                      | 绝不应发生                                              |
| ------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 停止当前回复（D22）             | 仅停指定 `runId` 并暂停**该单个 binding** 队列，未消费插话退回暂停队列                | 停同 Bot 其他 binding、停观察、停 Automation 或静默放行 |
| 删除未开始队列项                | 版本检查后的原生取消                                                                  | 已开始仍报成功或清空整条队列                            |
| 物理资源等待                    | 仅阻塞当前受管重型操作启动，记录原因与排队位，条件恢复自动放行；不在锁/事务内注册等待 | 暂停整个 Bot、改写 `queuePause.version` 或阻塞轻量工作  |
| 取消 WorkItem / 暂停 Automation | 暂停阻断后续新接纳，取消独立作用于已入队/运行中的 WorkItem；恢复默认不自动补跑旧事件  | 复活旧 Attempt、声称撤销外部副作用或删改环境事实        |
| 关闭视图或离开页面              | 仅释放前端订阅与视图容器                                                              | 停止环境采集、关闭物理资源准入或唤醒模型                |

**宿主 Relay 退出**：`ManagedEndpointRuntime` 用 `prependListener` 接收 `SIGINT`/`SIGTERM`，在同进程组 connector 退出之前钉住 `shutdownSignalReceived`；Scope finalizer 在 `applyConfig(null)` 前同样置位，覆盖 Windows IPC `stop` → `Effect.interrupt` 无信号的路径。监督器不得在关停后再次 spawn。

**重启恢复顺序**：① 启动 `EffectOutbox`、`Scheduler`、观察同步与延续服务前先装载删除/撤权/取消屏障，并在物理资源域隔离旧所有者 epoch、对账存活 scope 与不确定容量；② 捕获启动前存量观察/Automation 代次，核实 provider session、原生 Run、自包含回执与 outbox `outcome_code`，恢复游标与覆盖区间（离线旧事件默认只补事实不补副作用）；③ 对账 Delivery、WorkAttempt、结果与未完结生命周期操作（不跳过缺回执 `unknown`，不因重启清零配额）；④ 客户端先读快照再续流。空闲压缩的进程内单调等待不跨重启恢复（新进程按持久 `promptCacheExpiresAt` 对账墙钟）。`IdleCompactionSession.compact` 使用 service 传入的进程内 `nowMs`，不在 compact 时再读墙钟。

**常驻服务收敛与运行内存纪律（空闲内存 -50% 硬架构目标）**：

- **内置应用按需激活与空闲回收**：所有非核心内置应用经静态 `BuiltInAppDescriptor` + `LayerMap`/`RcMap` 按需加载（禁止启动时全量初始化 5 家 Forge、DeviceHost、Speech 目录、`fff-node` 原生索引或 Electron 侧 `@clerk/electron` / `PreviewPasskeys` / `SnapShot` 辅助进程），空闲超时自动卸载释放内存与句柄。
- **消除空载轮询与冗余隔离体**：SQLite 从 6 个常驻 V8 Worker 隔离体收敛至单写者 + 可回收读路径；事件驱动取代 `workReconciler` 1s 轮询、PR/Thread 1m 轮询与空载 4.8s `HostResources` 轮询；分散周期清理合并为单一作用域 `MaintenanceScheduler`（清除 `DueHint` 模块级可变全局）；生产默认关闭 `HeapAttribution`；未配置云中继时零启动中继/Clerk 栈；为 `TerminalHistory`、Web `KeepAliveViewHost` 与 `DiffWorkerPool` 施加严格容量上限与 LRU 淘汰。

**Bot 生命周期与共享采集分离**：默认归档、永久删除单独确认；归档立屏障并暂停该 Bot 名下 Automation（恢复不自动重开），**共享环境采集与对其他受权消费者可见的事实继续存续**；永久删除断点续清私聊段、Pi session、人格版本、受管资产、执行快照与该 Bot 归属策略/专属凭证，保留 Room 墓碑与必要审计存证，不删用户外部项目文件。

## 12. Alaya 二期合同（本轮后端收口锁死前置底座）

- 人格（Persona）管“当下的自我认同、自主形成的习惯与用户长期约定”（且允许随交互自由演化而不强求性格一致），运行时上下文（Context）管“当前回合执行所需材料”，历史（History）管“已经发生、可验证的原始历史事实（纯只读检索/翻页/展开与 `SourceRef` 跳转，接入 Alaya 后永久保留、不被替代）”，Alaya 管“经验关联、记忆形成与当前情境下值得想起什么”；四层通过稳定的 `botId` 与连续经历自然衔接。Alaya 只读提供经历与环境片段，不赋权、不改成员、不控工具、不直接写人格，也不通过强制反思循环或人格评分驱动人格改写；一期历史查阅直接复用既有 SQLite 投影、`TimelineQuery`、`SourceReader` 与 `SourceAuthorization`，严禁预建向量索引、自动摘要或后台召回唤醒。
- **本轮后端收口锁死的前置合同（避免接入 Alaya 时大改核心表/协议）**：
  1. **O(1) 增量捕获目录**：`exodus_source_refs` 具备单调 `change_seq` 与 `updated_at`，`FormalSourceCatalog` 按整数 `change_seq` 游标分页（取代 O(N) `json_each` 全量 Map），并在目录项中直接提供 `digest`、`publicationStatus`、`author`、`locator` 与 `metadata`，消除 N+1 查询；
  2. **全量正式来源入库与多模态元数据**：Main 用户消息与助手回复在提交时即刻写入 `exodus_source_refs`（按实际绑定统一 `owner_kind`），不再依赖压缩/换段懒回填；受管多模态附件（`managed_attachment`：图片/音频/视频/文档）登记为带 `filename`/`byteSize`/`sha256`/`parentSourceId` 等有界元数据的 `SourceRef`；
  3. **全生命周期墓碑与统一 `UnifiedSourceReader`**：Bot、Project、Room、线程/Fork、观察订阅与受管附件删除时统一传播 `tombstoneFormalSource`；收敛分散正文读取器为单一 `UnifiedSourceReader`（覆盖全部 6 类 `SourceLocator` 含 `work_artifact`，并预留受权二进制/媒体流读口）；
  4. **受控召回与故障降级**：`ContextAssembler` 继续作为硬授权复验门禁，明确 `ExperiencePort` 故障时的可配置降级策略（区分可选记忆降级与硬安全拒绝），并为二期 `ExperienceQuery` 预留允许受众提示与近期上下文锚点。
- 二期衔接边界：环境事件既可作为召回触发输入，也可按 `sourceId + revision` 与 `ObservationChangeFeed("alaya")` 独立消费游标被回补与召回（与采集游标、可裁剪投影日志严格分离，删除墓碑同步传播；关联边进入上下文前重验受众权限）；高频宿主遥测与运维通知不入 Alaya。
- 关闭状态下：零探测、零运行依赖、零假工具、零空面板、零同步积压，不把 `disabled` 混同于“召回零条”。
- 一次正式发布或去重环境事件对应唯一来源；流式 delta、重连不产生重复来源；Room 一条消息对应单一来源与多观察者；Worker 中间过程默认不入长期记忆。

## 13. 本机隔离、一致备份恢复与多平台发行

- 独立数据目录（`~/.exodus-release` / worktree `.exodus`）、独立端口、Cookie、服务标识、CLI 与锁，绝不读写用户本机正在使用的 `~/.t3`、`~/.pi`、`~/.codex`、`~/.claude` 或 `.env`。
- 彻底移除上游云端遥测（PostHog）、官方反馈上报、企业 MDM 策略、上游营销站以及桌面端内嵌的死 T3 Cloud / Clerk / `cloudflared` 中继具体实现；清理发行产物、CLI/SEA、sidecar 与 SSH 引导中剩余旧品牌命名；保留本地配对、`PeerLinks` / SSH / Tailscale 跨机协议以及极窄 `RelayTransportPort` 细腰接口与 `apps/mobile` 12 项原生技术底座，供后续 **Connect + Mobile** 独立专项干净接入（桌面端不再为待重写的旧 Mobile 维护 `legacy-ade` 运行时或旧 `execution/engine` 双轨）。
- **一致性备份与跨机恢复（D36）**：使用 SQLite `VACUUM INTO` / Online Backup 导出一致库快照，连同 `persona/`、`attachments/`、`avatars/`、`workflows/`、配置文件与服务端持久化 Space 布局、可选 Pi 会话打包并附 `manifest.json`（含迁移头与 SHA-256 清单）；敏感凭据（`secrets/*.bin`、`pi/agent/auth.json`）默认排除，仅用户显式勾选并设口令加密（Argon2id/scrypt + AES-256-GCM）时纳入，绝不导出机器绑定 OS keyring 原文；恢复前强制校验完整度与版本兼容，预留回滚快照，支持跨机项目路径重映射。
- **多平台桌面发行**：通过标准 GitHub-hosted CI 矩阵构建 Linux（AppImage/deb）、macOS（dmg/zip）与 Windows（nsis + 嵌入式 Linux CLI/WSL runtime）及跨平台 `resource-monitor`；正式发布指向 `tdwhere123/Exodus` 镜像并支持可切换 `electron-updater`（开发模式默认关闭）；未在目标硬件/签名环境实测的项诚实标注 `NOT_VERIFIED`。
- 保留上游 MIT 许可证全文与 `NOTICE` 版权及修改说明。
- 自动化测试默认零付费模型调用、零真实用户数据，统一使用仓库内本地可编程模型测试端点。

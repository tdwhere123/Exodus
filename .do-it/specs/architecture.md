# Exodus 架构、数据与运行时合同

产品决定见 [product.md](product.md)，会话行为见 [conversations.md](conversations.md)，富内容见 [rich-content.md](rich-content.md)。现行不变量以本文件为准；历史评审及其去向见 [研究与迁移记录](../research.md)，已验证结果见 [验收记录](../plans/acceptance.md)。

## 1. 运行结构与目录

Exodus 与底层执行底座共用服务端：UI → `client-runtime` → RPC → {Exodus 领域服务, 原生编排与宿主资源准入, 外围能力服务} → Pi。

| 落点                                                    | 内容                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/`                               | 按 12+2 统一领域子路径（`host`, `access`, `source`, `bot`, `conversation`, `execution`, `work`, `observation`, `automation`, `workflow`, `workspace`, `content`, `protocol`, `legacy-ade`）显式导出 wire schema 与命令/投影合同（零根总桶、零 `./exodus` 总壳、零私有 barrel），仅依赖 `effect/Schema`。                               |
| `packages/observation-core/` 与 `packages/connectors/*` | 前者为纯观察端口细腰包（`EnvironmentSourceDefinition`、`ObservationCollectorDriver`、`ObservationFactSink`、`ObservationTruthQuery`、`ObservationChangeFeed`），零服务端依赖；后者收拢外部不可信连接器（现有 `webhook`、`pull-request`、`issue`，新增 `news`、`calendar`、`mail`），经 `ObservationFactSink` 单向写入 `observation/`。 |
| `apps/server/src/`                                      | 按 12+2 统一领域分域，辅以 `platform/{process,filesystem,clock,sqlite}`、`transport/{ws,http,mcp,cli}` 与 `composition/{runtime,startup,drivers,connectors,legacy}`（含生产装配根、连接器挂接、宿主生命周期与物理资源感知/准入；受 11 级无环 DAG 守卫，不再设 `exodus/` 产品壳）。                                                     |
| `packages/client-runtime/src/`                          | 同构 12+2 领域（命令、查询、follower、selector）+ `transport/rpc`，显式领域子路径导出；复用统一连接监管，不另建第二套状态库。                                                                                                                                                                                                          |
| `apps/web/src/{ui,shell,space,gallery,domains}/`        | 现行 personal agent 前端：设计原语、壳层、空间、开发画廊与能力域；检查条归 `observability/debug/`。                                                                                                                                                                                                                                    |
| `test/<domain>/<subdomain>/`                            | 与 `src/` 按统一领域镜像分离（跨域旅程归 `test/integration/`，共享夹具归 `test/testkit/`）；核心改动登记于 `docs/handbook/fork-baseline.md`。                                                                                                                                                                                          |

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

| 权威域                   | 唯一拥有的事实与终态                                                                              | 不可越界约束                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Bot / Main / Room / Fork | Bot 身份/人格/生命周期；Main 当前段指针；Room 提交 `seq` 与逐人交付；Fork 身份与严格切点          | 无 Bot 全局执行锁；Stop 仅作用于指定 Run 与 binding                      |
| 宿主环境感知             | 共享宿主机实时快照、新鲜度、测量域、能力降级与有界内存历史；工作区冲突归属工作区守卫              | 高频采样绝不写正式观察事件库或 Alaya；OOM 归因须有正向证据               |
| 物理资源准入             | 单物理域原子检查与预约、等待原因、受护启动、子进程/scope 寿命、释放与重启对账                     | 不暂停整个 Bot、不改原生暂停版本、不阻塞无关轻量工作                     |
| Observation（事实层）    | 采集订阅、游标 CAS、不可变去重事实与 `SourceRef` 修订、覆盖区间、非授权关联候选                   | 独立于视图/Main/Automation 配额；阅读、忽略或执行永不消费事实            |
| 来源授权与读取           | 宿主可信主体、受众、成员关系、实时授权与披露、修订与删除墓碑                                      | 关联边与外部文本永不赋权；`SourceReader` 按页重验                        |
| Automation               | 持久策略、创建者、责任主体、版本、请求动作、激活/暂停/取消、单次触发处置与预算                    | 唯一持续自动工作入口；跨界增权须经宿主可信审批；后台事件不启动 Main 回合 |
| Work 与 Workflow         | Work 拥有目标、Attempt、冻结快照、受限结果与未知对账；Workflow 拥有持久步骤、等待、信号、审批     | 背景模型步骤一律过 Work 接纳，无虚构父 Run 或伪造用户消息                |
| 原生编排引擎与 Pi        | 编排拥有 binding FIFO、D22、Run 顺序、自包含回执与 Outbox；Pi 拥有 session 生命周期与实际采纳证据 | 业务控制先预约再执行原生动作；Outbox 恢复与 GC 读机器码                  |
| Client-runtime 与记忆    | 每环境/作用域共享唯一 follower、版本化投影与命令；一期保留关闭态 `DisabledExperiencePort`         | 客户端不建竞争业务状态机；关闭视图释放订阅但服务端采集不停               |

**七条基本架构边界与两条设计原则（严禁跨越或合并）**：

1. **`Bot ≠ Runtime`**：Bot 身份、人格与模型就绪独立于底层执行引擎与 Pi session 生命周期（`bot/` vs `execution/`）。
2. **`Bot ≠ Conversation`**：Bot 不拥有或锁死对话，同一 Bot 可跨越 `Main`、多个 `Room` 与同身份 `Fork`（`bot/` vs `conversation/`）。
3. **`Observation ≠ Automation`**：环境采集、游标覆盖与去重事实层（`observation/`，零连接器依赖、不观察内部对话）严格独立于自动策略、提案、授权与触发执行（`automation/`）。
4. **`Persona ≠ Alaya`**：人格四文档（`bot/persona/`：极简产品底线 `public_baseline`、用户资料 `about_me`、用户明确长期约定 `self_agreement`、Bot 自主维护且创建时写入随机开放认知种子的自我认同与习惯 `self_habits`，各自保有独立写权限与版本链）与二期只读 `Alaya` 经验记忆（`source/experience/`）及单轮 `ContextAssembler`（`execution/context/`）严格分离，绝不合并为笼统 `MemoryStore` 或建设第二套长期记忆系统。
5. **`Work ≠ Orchestration`**：单次工作目标、Attempt 与受限结果（`work/`：`WorkItem` / `WorkAttempt`）独立于底层排队、binding FIFO 与原生执行编排（`execution/engine/`）。
6. **`Orchestration ≠ Host`**：编排与会话执行不拥有宿主机进程、连接配对、本机传感、物理资源准入协调与远端执行节点拓扑（`execution/` vs `host/`：`HostResourceAdmission`、`PeerLinks`、`ExecutionHostRegistry`）。
7. **`Resource ≠ Presentation`**：代码、PR、Issue、文件、终端与环境等真实资源及操作权威独立于前端 Space/容器/视图呈现（`workspace/`、`content/`、`source/` vs `protocol/resource-ref` 与 `apps/web/src/{ui,shell,space,gallery,domains}/`）。
8. **`Bot Identity ≠ Execution Location`（D34）**：Bot 身份、人格、主时间线、Fork 本体与正式来源归属主控宿主；本机与已授权远端电脑（SSH 自动引导或直连 Peer）作为统一 `ExecutionTarget` 提供算力与远程工作区（Main/Room/Fork 统一通过跨主机 Worker 调度远端执行，Fork 可显式绑定默认远端工作焦点），绝不因远端执行分裂 Bot 身份、复制人格或隐式外推本地项目权限。

- **「环境统一、经验独立」**：外部不可信连接器（`packages/connectors/*`）与宿主机本机高频传感/关键跃迁（`apps/server/src/host/perception/`）均实现 `@exodus/observation-core` 细腰端口，经 `ObservationFactSink` 单向写入统一事实层 `observation/`，再由 `observation/feed/` 与 `automation/` 按独立游标消费；二期 Alaya 经验记忆（`source/experience/`，一期仅保留关闭态 `DisabledExperiencePort`）作为独立只读消费侧按 `sourceId + revision` 与受众重验接入，绝不把环境采集与经验召回混为一谈。
- **「统一执行原语而非业务状态机」**：底层 `execution/engine/` 提供统一的 binding FIFO、Run 顺序、自包含回执与 `EffectOutbox` 原子原语；`conversation/`、`work/`、`automation/` 与 `workflow/` 只组合并引用这些执行原语，各自维护正交领域真相，不在外围或 `client-runtime` 重造第二套执行队列、重入锁或全局业务状态机。

Room 共享正文是唯一正式记录，成员收到的是带引用的执行输入，不得从成员线程重复导入同一条 Room 消息。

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
  - **硬强制（Hard Enforced）**：仅限已实证落入有效 Linux cgroup/scope 内的受管工作负载（含其子进程与嵌套/后台派生进程）；受保护重型配置在所需容器边界不可验证时 fail-closed。
  - **宿主协作受管（Host-Managed Cooperative）**：受管 Pi `bash` 执行器（授权后预约，不依赖可能中途被拦的早置 hook；封锁或改道受保护运行下的裸 RPC `user_bash`）、结构化 Git/worktree/setup/settle 脚本与本地受管服务，统一在各自真实启动器处纳管。
  - **仅可观测（Observable Only）**：交互终端 PTY 内人工键入的原始命令字节流、工作区外部文件改动。
  - **外部不可控（Uncontrolled External）**：宿主机上独立运行的外部 Agent/IDE/终端与远端设备任务；其内存消耗纳入宿主压力采样，绝不在投影中伪装成已被 Exodus 调度或取消。
- **有界运维日志与内存协同**：仅将有意义的压力跃迁、已证实 cgroup OOM、进入/退出资源等待与真实工作区冲突写入既有正式日志中的有界运维流（如 48h / 256 条上限），零 1Hz 遥测入 SQLite 或 Alaya。继续保留 `ProviderSessionManager` 空闲 Pi 进程低水位淘汰（跳过活跃 Run 与进行中压缩）、`WorkflowEngine` 空载休眠与 `WorkspaceSearchIndex` 按需加载。

## 5. 持久化与接纳

- `exodus_` 表与底座共用 SQLite、迁移与 `SqlClient`；当前迁移以 `apps/server/src/composition/startup/migrations/Migrations.ts` 的 manifest 为权威；本次基线包含 001–003 与 015–020（head 20），不为整理文档再次 squash。保留迁移历史冲突守卫与逐迁移外键校验，拒绝静默改写不兼容旧库。B17 已退役原生 `scheduled_tasks` 写入器；基线 DDL 与 webhook FK、观察独立日程排除、Bot/存储清理仍保留该表，供升级库存量行兼容。`observationRecovery` 对 `["scheduled-task",…]` 订阅在匹配 `enabled = 1` 行缺失时 `denied_auth`。不得为清名而 squash `001` 或在仍有这些读者/FK 时 DROP 表。
- 领域命令在单事务内写领域记录、业务回执（规范化摘要幂等：同键同载荷回原结果，异载荷报冲突）、领域事件与 `EffectOutbox` effect。Main 控制类命令（Stop / 队列变更 / 审批确认）统一先通过 `requestReservation` 在短事务占住请求指纹与冻结原生目标，再执行原生动作。
- 原生 `orchestration_command_receipts` 保存自包含 `result_proof_json`（原目标、结果摘要、队列/暂停版本与受影响 Run），确保 24h 事件日志裁剪后幂等恢复不失效。`orchestration_v2_effect_outbox` 以机器可读 `outcome_code` 驱动恢复、指标与 GC（`last_error` 仅作诊断文本）。
- 派发类 effect 声明穷尽恢复分类，只等原生接纳即释放槽位；超时或缺失回执保持 `unknown` 原位对账，严禁换新键盲重派。时间语义严格分离：外部时间/日历计划/外部过期用民用 UTC；进程内延迟与配额窗用成对 `(generation, mono_ms)` 单调计时且跨重启保守重建；顺序与代次用单调序列/版本。

## 6. 投影、实时连接与重连

- 领域投影、Observation 投影与宿主物理资源等待/运维投影均复用统一连接监管、快照、游标、增量移除（含作用域退出与撤权）与重快照协议（基于 `orchestration_events` 各自独立 stream/cursor，彻底淘汰 250ms 全表轮询与无分页快照）；`client-runtime` 按环境/作用域共享唯一 follower 与命令组合，最后一个读者卸载时释放订阅而不影响服务端采集。
- 客户端 reducer 负责 schema、不可变 ID、单调版本、墓碑与游标校验，**不运行与服务端竞争的独立业务状态机**（如 Room `native_accepted` 后 Run 失败须与服务端及完整快照保持一致）；遇不可变冲突或协议异常触发 resync，绝不静默丢弃实体同时推进游标。
- 物理资源投影暴露 `operationId`、阶段、等待原因、请求/可用/已预约字节、队列位置、epoch/revision、实证控制级别与受权执行引用。跨段 Main 每行保留 `conversationId / bindingId / threadId / runId / messageId`。
- `EventSink` 共享扇出保持 `PubSub.unbounded`，`publishAll` 与 SQLite 提交路径不得因慢消费者阻塞，也不得把事务内原子写入拆成提交后异步监听。每条订阅的 live 尾有界（`LIVE_STREAM_MAX_ITEMS` / 序列化字节上限）。RPC `stream({ bounded: true })`（`streamStoredEventsFrom` 默认，含 WS `threadStreams`）溢出时失败，由客户端按最后序号重连；内部 `stream` / `streamDomainEvents` / reactions 与 `ProviderContinuationService` 的 `run.updated` 监视（`bounded: false`）溢出后按已投递持久序号分页追平并无缝接上 live 尾，禁止静默丢事件、乱序或对已投递序号重复投递。退订必须释放该订阅的 PubSub 与 buffer。

## 7. Pi-only 与执行适配

- 生产依赖、服务注册、配置与发行物只启用 **Pi runtime**，清零退役 runtime 分支；保留窄 `ProviderAdapter` 契约与 `App ID ≠ Provider Ref`，一期零预设多 Runtime 兼容层。
- 固定实际启动的 Pi 制品（`pins.json`）。`PiSessionCore` 将只读依赖与可变 `SessionState` 分离，由单一 session 生命周期所有者管控 install/settle/interrupt/register/close，不在持锁期间等待需 event pump 完成的 RPC。
- `ExodusRuntimeAdapter` 仅做 Bot/项目/冻结配置映射与稳定命令提交，复用底层单线程队列、插话、停止、checkpoint 与审批，用有界引用计数 `KeyedLock` 取代进程级只增不删的 Bot 锁 Map（仅守短变更临界区，绝不扩成 Bot 执行锁）。受管 Pi `bash` 工具在授权通过后接入宿主物理资源准入与受护工作负载 scope。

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

**常驻服务收敛与运行内存纪律**：将分散的周期清理循环（Outbox/StorageCleanup/ReplayMarkers/SecretRequests/PullRequestReadCache/DatabaseStorage 维护）收敛为单一 `MaintenanceScheduler`（走共享 `Scheduler`）；生产默认关闭 `HeapAttribution` 每 Span 同步 `v8.getHeapStatistics()` 与 1s 采样循环（改为显式诊断开关按需启用）；未配置云 Relay 时零启动 `AgentAwarenessRelay`/`CloudLink`/`ConnectReachability` 心跳，无活跃旧线程/订阅时静默遗留 Reactor；为 `TerminalHistory` 非活跃保留池、缓存与内部队列施加明确总字节/容量上限与 LRU 淘汰；TTS 与按需格式转换遵循空闲自动卸载与外部重型工具按需探测降级，零额外常驻守护进程。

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

- 独立数据目录（`~/.exodus` / worktree `.exodus`）、独立端口、Cookie、服务标识、CLI 与锁，绝不读写用户本机正在使用的 `~/.t3`、`~/.pi`、`~/.codex`、`~/.claude` 或 `.env`。
- 彻底移除上游云端遥测（PostHog）、官方反馈上报、企业 MDM 策略与上游营销站；清理发行产物、CLI/SEA、sidecar 与 SSH 引导中剩余的 `t3`/`t3.exe`/`$HOME/.t3`/`pingdotgg` 残留命名；完整保留实时连接/Relay/配对/移动端原生底座（独立专项 1 统一替换 Clerk/T3 Relay 并清退最后 `legacy-ade`）。
- **一致性备份与跨机恢复（D36）**：使用 SQLite `VACUUM INTO` / Online Backup 导出一致库快照，连同 `persona/`、`attachments/`、`avatars/`、`workflows/`、配置文件与服务端持久化 Space 布局、可选 Pi 会话打包并附 `manifest.json`（含迁移头与 SHA-256 清单）；敏感凭据（`secrets/*.bin`、`pi/agent/auth.json`）默认排除，仅用户显式勾选并设口令加密（Argon2id/scrypt + AES-256-GCM）时纳入，绝不导出机器绑定 OS keyring 原文；恢复前强制校验完整度与版本兼容，预留回滚快照，支持跨机项目路径重映射。
- **多平台桌面发行**：通过标准 GitHub-hosted CI 矩阵构建 Linux（AppImage/deb）、macOS（dmg/zip）与 Windows（nsis + 嵌入式 Linux CLI/WSL runtime）及跨平台 `resource-monitor`；正式发布指向 `tdwhere123/Exodus` 镜像并支持可切换 `electron-updater`（开发模式默认关闭）；未在目标硬件/签名环境实测的项诚实标注 `NOT_VERIFIED`。
- 保留上游 MIT 许可证全文与 `NOTICE` 版权及修改说明。
- 自动化测试默认零付费模型调用、零真实用户数据，统一使用仓库内本地可编程模型测试端点。

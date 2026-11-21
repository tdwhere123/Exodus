# E04 — Alaya 可信接线、主体/受众 ACL、撤权防重放与外部历史脱敏导入

**状态：已验收归档（2026-11-21；Wave 1 `c1e10ea` 落盘脱敏导入与渐进开关契约，全栈 Alaya 桥接、ACL/撤权、图谱治理与生命周期清理整合于 `main` `0e6fadd`，并入 [`E11`](E11-end-to-end-zero-mock-closeout-and-ux-signoff.md) 签收）。**

> **已验证边界与诚实 `NOT_VERIFIED` 声明：**
> - 已针对本地同级 `Do-SOUL-Alaya` 锁定构建（提交 `15a435d17c88aad38b681d22e695a3ae09c137e7`，daemon `0.3.11` / `@do-soul/alaya-protocol` `44.0.0`，AGPL-3.0-only 独立子进程边界）完成真实端到端验证：Memory-Optional（`not_configured` → `connected` → `degraded`）渐进体验、`exodus-import/*`（Codex CLI / Claude Code 只读增量扫描与本地脱敏）、`exodus-memory/*`、`alaya-process-client` / `alaya-mcp-session` 进程隔离桥、`Codec v2` 增量解码、`exodus_memory_recall` / `exodus_memory_open_source` DSH 专用工具（公共 `Worker` 物理不装载）、`(Bot 可读 ∩ Room 可交付)` 主体/受众 ACL 与撤权后旧 `Session` 拦截、`correct` + `retire` 治理、以及清空 `UNWIRED_LIFECYCLE_CONSUMERS` 后的三层清理与崩溃恢复。
> - **`NOT_VERIFIED` 外部运行边界：**
>   1. 未种子化的 LLM 驱动 Alaya Garden 后台自动成忆（capture、recall、图谱探索、`Codec v2` 增量解码、`correct` + `retire` 治理与 Host ACL/撤权均已通过 `Do-SOUL-Alaya` `15a435d17` / `0.3.11` / protocol `44.0.0` 真实子进程验证）；
>   2. 付费外部云端 LLM 端点（按仓库隔离策略仅使用本机回环 SSE 与模拟适配器）。

前端阶段（`E05`–`E08` 及首轮视觉基线）已全部归档，本地同级仓库 `Do-SOUL-Alaya` 已锁定精确构建基线（提交 `15a435d17c88aad38b681d22e695a3ae09c137e7`，daemon `0.3.11` / `@do-soul/alaya-protocol` **`44.0.0`**，隔离环境变量 `XDG_CONFIG_HOME` + `DATA_DIR` + `ALAYA_DAEMON_SOCKET` + `mcp stdio`，AGPL-3.0-only 独立子进程边界，绝不静态打包进 Client/Host MIT 产物）。

> **核心产品渐进性原则（「无记忆先完整可用，配记忆后无缝增强」）：**
> 1. **未启用/未配置 Alaya 时（`memoryState: 'not_configured'`）**：Exodus 全站 100% 完整可用，**严禁在主界面、Context 环、记忆浮层或生命周期面板弹出报错感强烈的虚线警告框或阻塞操作**——Context 环正常展示会话内 Token 明细并轻声标注「长期记忆未开启（前往开启）」；记忆浮层展示禅意空态与开启入口；「个人中心 → 记忆」展示优雅的 **Alaya 长期记忆引擎配置与开关面板**（支持检测本机 `alaya.mjs`、配置数据目录并一键启用/停用）；从未启用过长期记忆且无历史授权记录时，Bot 归档/永久删除的 Alaya 清理分项走干净的无需清理收口，而非吓人的“部分未接线”故障态（一旦曾启用或存在历史记录，则严格执行撤权屏障与三态核实）。
> 2. **启用并连接 Alaya 后（`memoryState: 'connected'`）**：本卡按独立 `TypertRemoteService` 命名空间（`exodus-import/*` 与 `exodus-memory/*`）无缝点亮多作者捕获、`(Bot 可读 ∩ Room 可交付)` ACL、撤权防重放、`ContextDeliveryView`、一跳记忆图谱与 `correct` + `retire` 治理闭环。
本卡拥有 Exodus 与独立 `Alaya` 记忆层之间的全部可信宿主边界：专用封装 Alaya 工具（绝不挂为所有执行者自动继承的普通全局工具）、`HostOccurrence` 多作者/观察者与稳定 `sourceRef` 捕获幂等、服务端 `(Bot 当前可读) ∩ (目标受众当前可交付)` 强制门禁、正常 `A → B` 任务内受限摘录委派与结果发布受众继承、撤权贯穿缓存与旧 `Session` 历史重放拦截、请求 `ContextSnapshot` 真实注入账本、`Codex CLI` / `Claude Code` 只读增量扫描 + 本地敏感信息遮盖 + 批次项级恢复（含合法 0 记忆完成态）、记忆核对与纠错闭环、三项治理能力的锁定版成本评估，以及参与 E01 生命周期协调的 grants/Alaya 所有权清理（共享墓碑由 E03 落地）。

全局硬约束归 [`../README.md`](../README.md)；**本领域唯一细节合同归 [`../../specs/alaya-memory-and-source-contract.md`](../../specs/alaya-memory-and-source-contract.md) §1–6**；对应前端替真与交互面分布于 [`Zone 02`](../../ui-ux/zones/02-center-chat-and-identity.md)、[`Zone 04`](../../ui-ux/zones/04-composer-and-queue.md)、[`Zone 05`](../../ui-ux/zones/05-room-collaboration.md) 与 [`Zone 06`](../../ui-ux/zones/06-profile-memory-and-settings.md)。

## 权威规范与 UI 区域索引

| 职责域 | 权威文档与精确章节 | 对接说明 |
| --- | --- | --- |
| Alaya 合同与所有权 | [`alaya-memory-and-source-contract.md`](../../specs/alaya-memory-and-source-contract.md)（[`§2 访问边界`](../../specs/alaya-memory-and-source-contract.md#2-botroom-与委派的访问边界) · [`§3 请求与交付证据`](../../specs/alaya-memory-and-source-contract.md#3-实时状态按需摘要与请求上下文) · [`§4 最小映射`](../../specs/alaya-memory-and-source-contract.md#最小-host--alaya-映射) · [`§5 删除与恢复`](../../specs/alaya-memory-and-source-contract.md#5-归档永久删除与恢复)） | 记忆/来源所有权、多作者 `HostOccurrence`、撤权防重放与清理最高权威 |
| 通用上下文授权与分域状态 | [`core-architecture.md §3.1`](../../specs/core-architecture.md#31-分域状态合同) · [`§6.1 请求上下文接口与证据`](../../specs/core-architecture.md#61-请求上下文接口与证据) | `ContextAuthorizationPort.authorize`、`ContextDeliveryEvidence`、`MemoryProcessing`/`MemoryFormationResult` |
| 前端替真目标 UI 分区（4.6） | [`Zone 02 §2`](../../ui-ux/zones/02-center-chat-and-identity.md#2-身份块迁移与-记忆-浮层)（记忆浮层） · [`Zone 04 §1`](../../ui-ux/zones/04-composer-and-queue.md#1-context-用量环与真实快照明细)（Context 环） · [`Zone 05 §5`](../../ui-ux/zones/05-room-collaboration.md#5-room-共享记忆与撤权边界)（Room 共享记忆与撤权） · [`Zone 06 §1, §3–§4`](../../ui-ux/zones/06-profile-memory-and-settings.md#1-历史会话导入与来源管理)（历史导入、图谱治理与生命周期清理） | 晚期 `4.6` 替换 `E05 5.5`、`E07 7.4/7.5`、`E08 8.3/8.4` 的同端口 `mock_unwired` 适配器 |

## 按需阅读与接口定位

- [架构 §6.1 请求接口](../../specs/core-architecture.md#61-请求上下文接口与证据)：本卡拥有通用 `ContextAuthorizationPort.authorize` / 实际 `ContextDeliveryEvidence`（不只 Alaya 项）；E03 提供 Room 候选并登记消费，DSH 最终装配，E01 处理干净 Session 续接。当前只共同固定接口目标与后续测试分工；E01/E03 先交付正常接纳/路径/成员/生命周期检查与路由/新共享消息，不替代本卡通用最终授权/证据。E03 3.4 联合验收整体留至晚期本卡；最终授权未安装时增强候选/历史注入失败关闭，不由 E03 另设鉴权器、证据出口或 Prompt Builder。
- [Alaya §2 访问边界](../../specs/alaya-memory-and-source-contract.md#2-botroom-与委派的访问边界)、[§3 请求与交付证据](../../specs/alaya-memory-and-source-contract.md#3-实时状态按需摘要与请求上下文)、[§4 最小映射](../../specs/alaya-memory-and-source-contract.md#最小-host--alaya-映射)、[§5 删除与恢复](../../specs/alaya-memory-and-source-contract.md#5-归档永久删除与恢复)。接口：`HostOccurrence`、Recall、治理与真实 delivery 回执，固定版方法由 4.1 记录。
- [架构 §3.1 分域状态](../../specs/core-architecture.md#31-分域状态合同)用于 `MemoryProcessing` / `MemoryFormationResult`；[Zone 06 §1 历史导入](../../ui-ux/zones/06-profile-memory-and-settings.md#1-历史会话导入与来源管理)。按标题定位局部读取，不整读大于 30 KB 文件。

## 1. 职责边界与防走偏红线

- **绝不在 Exodus 重写记忆算法或另建外部会话快照库：**
  - 哪些经历值得形成记忆、证据如何合并、语义索引与条件联想场召回排序全部由 `Alaya` 独立负责；Exodus Host 只负责如实映射可信身份、原作者/观察者、来源修订关系与受众 ACL。
  - `Codex CLI` / `Claude Code` 历史导入默认**只按原本地文件引用**，Host 仅存路径授权、外部会话/消息身份、偏移定位、版本摘要、批次状态和脱敏/撤回标记；**严禁在 Exodus 复制或长期备份整份外部会话快照**。
- **逻辑受众标签绝不等同 Alaya 既有 `scope_class`：**
  - `agent_private`、`room_shared`、`workspace_shared`、`profile_shared` 是 Exodus 业务受众语义，绝不能简单硬塞给 Alaya 的 `project / global_domain / global_core` 就宣称做好了多 Bot 私密隔离！可信主体与受众 `grants` 必须在服务端做真实校验，不能靠隐藏 UI、改工具名或让模型在 Prompt 里“自觉保密”。
- **发送者、原作者、观察者与形成认知的 `Bot` 四者分离且同源不虚增证据：**
  - 同一条 `Room` 正式消息以稳定 `roomMessageId/sourceRef` 只捕获一次原始来源；多个成员阅读并各自形成的私人认知关联同一来源与各自观察者，**重放、转发、摘要或多 Bot 阅读绝不伪造多份独立原始佐证**。`Worker` 默认不写长期记忆；其成果经父 `Bot`/`Room` 正式发布后保留 `Worker` 原作者、发布者与 `WorkItem` 关联再进入捕获管道。
- **单一可信授权出口，DSH 最终装配，真实交付证据：**
  - 本卡不拥有第二套 Prompt Builder；接收 E03 Room 候选与 Alaya 来源，在每次 Provider 请求前授权过滤并检查旧历史/摘要重放，交 DSH 原生扩展点统一装配/预算/裁剪。从实际提交边界记录 `ContextSnapshot` 与 `ContextDeliveryEvidence`，供 E03 消费投影及 E07 展示；准备好的片段不得冒充实际发送。稳定前缀不混入高频变量，Host snapshotId、原生请求身份与 Alaya 实际 delivery 回执分开，绝不自造回执或把交付当模型已采用。
- **导入所有权、合法零结果与永久删除铁律：**
  - 外部导入来源归**用户管理**，提交确认时冻结目标 `botId` 与授权版本（“当前主 Bot”仅作向导初始默认值；后续换主 Bot 绝不迁移在途批次或既有授权，删除该 Bot 也绝不删除用户的导入源或原 `.jsonl` 文件）。
  - Alaya 消费完成但判断无需新增记忆，必须表达为处理 `completed` + 形成结果 `zero_memory_formed`（“新增记忆 0 条”），而不是替代执行终态，严禁挂死在加载中；若锁定版 Alaya 某入口暂不返回异步形成终态，如实落“已提交／处理状态暂不可得”，严禁 Host 伪造完成。

## 2. 上游 `Alaya` 锁定版核查与治理成本评估项

当前仅依据仓库合同及协调者已检查的源码候选 `469e1908d1a9c6e8df101765d457c1a0dcc3a549`（private daemon `0.3.11` / protocol `41.1.0`、AGPL）记录下述逻辑，不再检查/安装/启动同级 Alaya。该候选不是已验证部署组合；下列真实接口核查与治理成本结论在前端阶段完成后的 4.1 运行入口重新固定版本/协议/许可证与实际传输后完成，不能沿用历史 `6d148de` 或候选元数据冒充兼容。

1. **多作者来源入口选择：** 旧核查指出 `host-session` 便捷转换曾将角色压成 `user/assistant` 且置空 `author_ref`、`channel`、`upstream_message_ref`，而底层 `HostOccurrence` 已具备完整字段。必须直接对接或最小补齐保留完整多 Bot 作者/观察者与 `sourceRef` 的入口，**严禁把 Room 内不同 Bot 全部压成匿名 `assistant`**。
2. **三项首版偏好治理动作的成本与语义核定（晚期决定 `E08` 最终真实开放范围，不阻塞前端 Mock）：**
   - *核对来源与提交纠错/补充（已确认必交）：* 对接 Alaya 治理/修订入口（参考 `governance/proposals`），保留旧记录与来源血缘，前端绝不本地改字假装已纠正。
   - *手动记住（先评成本）：* 评估 `workspace/signals`（`user_seed`）接线成本与状态回执（明确 `emitted` 仅代表信号发出 ≠ 记忆对象已生成）。
   - *移除记忆（先评成本）：* 评估 `retire` 软移除路径的可信用户审核要求与 `tombstoned` 语义（明确不删原始来源、不承诺永不再抽取）。
   - *来源授权管理入口（先评成本）：* 评估修改主体/受众未来 `grants` 的最小落点（明确区别于全局 `privacy_erase`）。
   > **硬底线：** 无论上述后三项 UI 按钮首版开放几个，**私密来源隔离与成员移除/撤权/删除后的服务端拦截是系统不变量，必须在首版 100% 生效**。

### 当前接入逻辑评估（源码已核，运行 NOT_VERIFIED）

协调者已在候选 `469e190` 完成以下窄范围只读源码核查（无安装/daemon/调用）；本卡据此记录接入逻辑，不再扩展上游调查：

- `apps/core-daemon/src/mcp/server/mcp-server.ts:37–96` 注入 `contextProvider`、注册 `tools/list` / `tools/call`，返回 tools-only server；`:191–206` 实现 `StdioServerTransport`。`@do-soul/alaya/mcp-server` 导出明确为 `@internal UNSTABLE`，不计划将其当稳定库直接依赖。实际命令、DSH MCP client 兼容与运行配置仍 `NOT_VERIFIED`，4.1 激活时复核。
- 同文件 `:154–189` 返回 `isError` 与 `structuredContent`（`{ok,error}` 或 `{ok:true,tool_name,output}`）；包装须保留错误与真实结果，不能改写为空成功。`apps/core-daemon/src/mcp-memory/tool/tool-catalog.ts` 包含 `soul.recall/open_pointer/report_context_usage/capture_host_session/explore_graph`、proposal/governance 与 `garden.*`；`:116` 将 recall 标为 WRITE（含 delivery 记账），查询类不等于无副作用。
- `attach-profile-tool-allowlist.ts` 按 `agentTarget` 过滤 human-review-only 工具，不证明 Exodus 多 Bot/Room ACL；`packages/protocol/src/surfaces/mcp-types.ts` 严格解析 Schema，`explore_graph` 隐藏由 context 绑定的 `workspace_id`。真实 principal/受众映射及撤权仍 `NOT_VERIFIED`。MCP server instructions 含自动 capture 与 garden host-worker 建议，不能整套导入；公共 Worker 默认一个 Alaya 工具也不装载。

- **包装路径：**Alaya 已有 MCP 操作或 Host 接口 → 可信 Host 专用适配 → 精简稳定的 DSH 原生工具 Schema/结果。按产品用途挑选必要操作，查询/展开与来源捕获、用户治理/管理分别最小授权，不盲目暴露整套 MCP catalog，不把 Alaya 挂为全局继承工具；公共 Worker 默认物理不装载。模型只提供业务参数，不得选择可信 `botId`、principal、audience 或 grants。
- **身份与数据：**Host 从有效 Bot/SessionBinding/WorkItem/Room 绑定主体和受众，每次查询、捕获及交付重验来源版本、有效 grants 与 `(Bot 可读) ∩ (Room 可交付)`；用户管理查询不把跨库权授给 Bot。紧凑可读的结果投影保留类型化引用、sourceRef/作者/观察者、分页/continuation/completeness、delivery_id、真实回执与拒绝/未知/失败，未连接不得返回成功空集或 `zero_memory_formed`。
- **传输与证据：**采用有界 DSH 原生工具包装实际 MCP 传输的方向；源码已有 stdio，实际命令/客户端兼容仍待 4.1 用重新固定版验证，不预设 HTTP 或将任意 REST 接口称为 MCP。仍只有 §6.1 的可信授权出口与 DSH 最终装配，从真实提交边界取证；后台捕获与实际 usage feedback 由可信 Host 生命周期/提交证据驱动，不依赖模型自报。绑定/撤权、旧历史重放、Alaya delivery 与生命周期效果仍为运行 `NOT_VERIFIED`，不抹去上述已核源码事实。
- **当前产出与边界：**以上源码证据与短接入逻辑满足当前逻辑评估范围，不新增实现或大型规划文档。E01 的本地主体、路径与生命周期检查照常交付；E02/E03 后续实现暂停，重新开放时仍须交付自身正常门禁；未接线记忆入口保持不可用/失败关闭，生产无早期 Alaya 工具/记忆候选。真实接入的成功、拒绝、撤权、崩溃恢复及上述成本评估均未完成。

## 3. 分步可执行切片

以下 4.1–4.6 均为**全部前端阶段完成后的真实实现/联调**；当前仅执行上节逻辑评估。

1. **切片 4.1 — Alaya 固定版本契约对齐、专用工具封装与治理成本评估单：**
   重新固定 Alaya 精确提交/协议组合，核实许可、隔离与实际支持传输及 MCP→DSH Schema/结果映射；封装仅向获授权 `Bot`（`Main` / `Room` / `Fork`）暴露、对公共 `Worker` 默认物理不装载的 Alaya 专用工具集；完成 `HostOccurrence`、Recall、图谱/详情查询与治理接口的字段核对及上述 3 项成本评估结论。
2. **切片 4.2 — 捕获时点、幂等重试与版本血缘管线：**
   仅对正文已稳定提交、可恢复的正式消息/独立已发布中间回复或产物触发捕获（流式 delta、空消息壳、UI 缓存与断线回放零捕获；中断片段仅在正式保留且带中断标记时交付）；使用稳定 `sourceRef + sourceVersion` 保证超时先查回执再重试、同 ID 异载荷报错、更正/摘要保留原来源修订关系而不虚增证据数。
3. **切片 4.3 — 可信主体/受众交集门禁、受限 `A → B` 委派与撤权防重放：**
   - 实现服务端鉴权器：区分用户管理视角（个人中心按用户主体查询，切 Bot 仅筛归属视图而不向该 Bot 授跨库权；无权节点严禁通过标题、计数、边连线侧漏）与 `Bot` 执行视角（`Room` 内强制校验 `Bot 可读 ∩ Room 可交付`；私聊可相关召回本人仍获授权的 Room 来源并保溯源，跨另一 Room 则按新受众重验）。
   - 实现 `WorkItem` 受限委派通道：`A → B` 传递必要私人摘录走受限 `Session`，不授 `A` 整库 Recall 权；由受限输入派生的结果默认打上受众约束标记，未经目标 `Room` 全员可交付校验前留存于受限工作视图（原 `Room` 仅投射无泄密状态摘要）。
   - 实现撤权守卫：撤权/离群/归档/删除立即阻断未来 Recall、展开续页、缓存读取与旧 `Session` 历史重放（联动 `E01`/`E03` 触发干净新 `Session` 续接），按架构 §6.1 落盘实际发送内容的证据。旧历史无法可靠过滤时拒绝该次续接并请求 E01 建干净 Session，不能只过滤新候选便放行。
4. **切片 4.4 — `Codex CLI` & `Claude Code` 只读增量扫描、敏感检测脱敏与批次恢复：**
   - 版本化解析器适配器（容忍损坏行、区分格式错误与缺附件，支持手动指定目录/导出文件后备），基于外部会话 ID、消息身份、顺序与摘要做精确增量识别（绝不因 JSONL 整体文件 hash 变化重导全量；无法可靠判定标“需确认”；已撤回/删除源绝不因重扫复活）。
   - 本机敏感信息检测与遮盖（API Key、Token、密码、环境变量与终端输出凭据）：按片段排除或脱敏并保留截断位置标记（**严禁把脱敏截断两侧拼成看似连续的虚假原话**；疑似敏感片段不进入普通日志/明文 UI，也不因单段敏感取消整会话）。
   - 批次状态机：关闭向导不取消；显式取消仅停未提交项，已提交项保留真实回执；失败/未知项重试先查回执；权限失效停止续读；准确表达 `解析数 ≠ 已提交来源数 ≠ 实际形成记忆数` 及合法 `zero_memory_formed`；提供安全只读外部原文件定位接口（重核路径授权、文件身份/版本与脱敏规则；原文件移动/删除时如实报“原始文件不可用”并仅展示 Alaya 已存获授权证据摘录，绝不静默全盘搜索）。
5. **切片 4.5 — 记忆纠错与生命周期清理参与者（随 4.2/4.3 同步）：**
   打通带幂等 `requestId` 的记忆纠错请求及已核准治理动作。来源/授权模型一开始就保存所有权、撤销版本、清理操作身份与回执；首次激活（含接管既有数据）先应用 E01/E03 既有墓碑/撤销和生命周期屏障，未核实清理项不报完成，在允许读/捕获前阻断已删除身份或失权来源；参与 E01 的持久生命周期协调，先撤销/屏障该 Bot grants，再按真实能力清理 Alaya 独占私人认知/来源并记录项级成功、失败或未知，重启先对账再继续。DSH 私有 Session/附件归 E01，Room 墓碑归 E03，本卡不另建跨层总执行器。保留用户导入源、其他 Bot 认知及共享引用；恢复旧备份不倒退撤销/删除版本。这些效果随本卡模型和真实接入一起实现/测试，不再推到其他未来阶段。
6. **切片 4.6 — 全产品最终接线与总验收（承接原 E08 8.5，Astra 协调）：**
   替换 E05 5.5 导入/批次、E07 7.4/7.5 记忆浮层/Context 证据、E08 8.3/8.4 图谱/来源/纠错/治理与分项清理的同端口 Mock，更新全部受影响消费者并去掉临时生产替代绑定；通用 §6.1（含 E03 3.4 的候选→最终授权→DSH 实际证据/消费）与 E01–E03 权限/恢复闭环联合实测。检查生产入口/依赖注入，首版承诺路径不得解析到 Mock；测试夹具与 `DataSource` 可保留 `mock_unwired` 字面量，不能字符串清零冒充接线。复核 `DSH + Exodus Cordis 插件 + Alaya + 打包字体 + NOTICE` 可复现发行组合并执行 §5 完整总验收，不把前端阶段完成当作已通过。

## 4. 完成与真实边界验收（Done means）

当前逻辑评估完成仅表示上节路径/责任/待核项已记录；以下 live 判据全部待晚期 4.1–4.6，不声称实现或运行验收通过。

- **跨主体与受众防泄漏边界测试（连固定版真实本地 Alaya 存储/守护进程及 DSH 请求边界；同构/Mock 仅作补充）：**
  1. `Bot A` 拥有私聊记忆 `M_priv`；将 `Bot A` 与 `Bot B` 拉入 `Room R`（`Bot A` 任 Coordinator）：在 `Room R` 提问时，`M_priv` 绝不因属于 `Bot A` 自动混入 `Room R` 共享上下文；`Bot B` 更无法通过自身或图谱边计数窥探 `M_priv`。
  2. `Bot A` 在 `WorkItem W` 下将 `M_priv` 摘录受限委派给 `Bot B`：`Bot B` 可在受限 `Session` 内使用该摘录，但无法调用 Alaya 展开 `Bot A` 的其他记忆，且派生结果默认被拦截在受限工作视图、不会直接追加进 `Room R` 公共时间线。
  3. 撤回 `Bot A` 对某来源的授权或将 `Bot A` 移出 `Room R` 后：立即验证后续 Recall、指针展开、缓存读取以及旧 `Session` 下一轮重放均无法继续消费已失权内容。
- **最终交付证据回归：** 与 E03/DSH 联测候选过滤、预算裁剪、首 Step 后撤权、旧历史重放拦截和未发送请求；按架构 §6.1 的 fragmentRef/sourceRange 只登记最终发送覆盖，部分发送不标整来源已消费；证据写入中断后幂等补录，不自造 Alaya delivery。接口不存在时保持 `NOT_VERIFIED`，不以候选快照代替真实证据。
- **清理故障恢复回归：** 在撤权后、Alaya 已处理但回执丢失及部分清理后中断，重启不重新开放来源；按稳定操作身份核查后继续剩余项，不重复破坏共享数据。E01/E03 联测归档恢复不恢复旧授权，用户导入源与共享墓碑仍可正确管理。
- **外部历史增量导入与脱敏真实夹具测试：**
  使用合成的 `Codex CLI` 与 `Claude Code` JSONL 临时目录（含多项目、损坏行、嵌入模拟 API Key 的片段、二次追加新消息、移动/删除原文件）：验证首次扫描仅生成草稿不自动提交、冻结目标 `botId` 后换主 `Bot` 不漂移授权、脱敏不拼假连续句、二次扫描仅选新增片段、取消批次不假称撤回已提交项、合法 0 记忆正常完结、删除该 `Bot` 后用户导入源与原 JSONL 文件完好保留。

## 5. 全产品最终关闭门禁（原 E08 总验收，4.6 执行）

- **全链路真实闭环（零 Mock）：** 从干净 Profile 启动 → 首次引导连接真实本地模拟/测试受控模型目录并创建主 `Bot` → 增量脱敏导入合成 `Codex`/`Claude Code` 历史（含合法 0 记忆与有效记忆）→ 主 `Bot` 批量增建 `Bot B`、`Bot C` → `Main` 私聊、忙时排队编辑与 `Stop` → 派发只读无 Alaya 公共 `Worker` 与同身份 `Fork` → 建立多人 `Room` 完成无 `@` 协调、多 `@` 并行流式、按需去重跨成员同步与受限 `A→B` 委派拦截 → 渲染受控富组件并完成块级引用与原作者表单回投 → 在个人中心核对真实 Usage、浏览有界记忆图谱、提交纠错并安全查看外部来源 → 执行成员撤权、归档交接与单个 `Bot` 永久删除（验证「已删除」墓碑、其他 `Bot` 认知完好、用户导入源与原文件未删）→ 模拟 Host 异常重启验证唯一执行租约对账恢复。
- **生命周期与对账组合回归：** 归档/删除与 claim、恢复接管、迟到回交竞态不复活执行；跨层清理中断后 UI 显示部分成功/未知并可安全续查，旧备份不复活授权。Usage 按原生请求/Attempt 去重，回执补录不重复计费；记录 E01–E04 已通过的边界证据，只补本次组合路径缺口。
- **质量与合规门禁：** `pnpm build`、`pnpm typecheck`、结构大小预算与卫生检查、`NOTICE` 许可证核验以及全部 Provider-free / User-data-free 单元与真实边界测试 100% 通过；维护文档与 [`../README.md`](../README.md) 状态同步更新。

### 已确认后置盲区清单（2026-11-19，晚期激活本卡时必须覆盖）

1. **Alaya 守护进程宕机降级与补捕获：** 仅在 Host 可独立证明全部出站上下文无需 Alaya 授权时允许普通聊天继续（必要时切干净 Session）；通过持久来源引用意图/检查点回补捕获，回补前重核当前 grants 与墓碑，并独立呈现捕获待补/跳过状态。
2. **JSONL 预览到提交之间的实时文件变化：** 扫描固定打开文件句柄的有界前缀并仅记录完整行；确认提交绑定文件身份、已审记录版本与脱敏版本，发生截断/轮转/字节变更时要求复核受影响记录，补测预览与提交间行截断与轮转。
3. **AGPL-3.0-only 运行与发行边界：** 4.1 明确“独立安装 vs 同包分发”模型，4.6 核验 Host/Client bundle 未静态引入 AGPL 代码、补齐对应许可证/源码材料，若支持远程网络交互按 AGPL §13 评估。

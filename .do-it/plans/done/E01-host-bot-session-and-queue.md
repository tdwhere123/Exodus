# E01 — Host 插件底座、持久 Bot 身份、Session 绑定与私聊队列控制

**状态：1.1–1.6 已整卡验收并集成为独立主线提交（2026-11-16；E00 主线 `123fa77`）。主检出 build/check 与保留证据的测试均通过（22 文件 / 80 测试）。本轮到此 STOP；E02 及以后全部暂停。**

集成责任：Astra；实施与本地修复来源为 `feat/host-bot-sessions` 至 `475fa64`，独立安全审查与 lead 真实边界复验已闭合本卡发现。独立工作树在证据与提交保留后清理，无后续卡开工。

**交付范围与历史证据：** `feeb309` 已交付整 Turn/可信命令/私有生命周期切片；后续恢复加固闭合真实进程中断的四个投递窗口、丢失 Main 创建回执、撤权/历史资源门禁、项级删除恢复、未知状态投影、严格 RPC/版本与 Stop 后 Steer 隔离。145 项同版完整源码产物已重建并重锁（含原生 llm-retry）；`pnpm build`、canonical `pnpm check` 与仅测试保留证据的 `pnpm test` 均通过，22 个测试文件 / 80 项测试（早期保留测试为 71 项历史证据）。具体命令、范围及已知浏览器偶发失败见 §6。排队项转 Steer 按架构 §8 明确关闭；E02/E03/E04 联合项目保持显式未接线。

**用户确认的原生扩展边界（2026-11-16）：**允许为本卡在隔离本地分支增加必要 DSH 原生接口，首先解决请求级/整 Turn 配置解析；队列 CAS、指定 Turn 停止与持久私有数据清理等其余缺口须经实际边界确认后再补。先完成 E00 原版真实链路验收，再实施/重锁本卡所需修订并复验受影响链路；不重写 Agent Loop、不另造 Harness/队列/Session 引擎、不远端发布。修改及测试、可复现补丁/版本记录、handbook 与本卡验收合为 E01 独立主线 commit；此授权不是对尚未验证能力的验收。排队项转 Steer 若仍无可靠恢复合同，遵守架构 §8 已定降级：不开放转换，保留显式新 Steer。

**启动期接线风险（2026-11-16，只读证据，非运行验收）：** E00 已验收的原版源码基线 `39163dd30f703a79079e2d2446545cff3c453738` 的 `packages/core/agent-loop/src/agent.ts` 在每个 `preStep()` 内 claim 后读取 `agent.model.current()`，随后才组装工具/上下文；`agent/request` 已弃用且禁止覆盖 Provider/Model/Effort。原生 `sessionController.selectModel()` 直接记录 `model/selection`；Step 内重试保留已捕获选择，但工具返回后的下一 Step 会读新选择。已核对 scoped service、setup 与 claim/session 事件：没有已验证的整 Turn 绑定扩展，不能用事后事件恢复或替换原生 projection 冒充支持。本段保留启动时事实；本轮已按上方确认授权，以最小异步 Step resolver + 真实 Cordis service 闭合缺口并完整重建，实测见 §6。候选最小上游扩展是在工具/Prompt 装配前增加受控选择解析入口，绑定已接受请求快照；历史 `639602e63af2cb04e8875b3b991709582d671923` 有 `agentModel.resolveForNextStep` 服务，但其集成/恢复与较新底座差异未验证，不据此降级。
本卡拥有 Exodus 后端在 `DSH Host / Cordis` 上的核心落点：最小本地 SQLite 业务库与短事务机制、持久 `Bot` 身份与默认模型配置、唯一主 `Bot` 指针、`DirectTimeline`、四类 `SessionBinding` 生命周期、接受发送时的配置冻结与 `claim` 权限重检、向 `DSH Session Controller / Inbox` 的私聊收发/排队/`Steer`/未 claim 编辑/`Stop (keepInbox)`/全局紧急停止接线，以及可断线续读的事件游标流。

全局硬约束归 [`README.md`](../README.md)；核心运行语义归 [`../specs/core-architecture.md`](../../specs/core-architecture.md) §2–4、§7–9；创建与发送/停止交互语义归 [`../ui-ux/ux-ui-design.md`](../../ui-ux/ux-ui-design.md) §2、§4、§7、§12、§15。

## 按需阅读与接口定位

- 接纳/状态/整 Turn 冻结：[架构 §3.1](../../specs/core-architecture.md#31-分域状态合同)、[§3.2 跨存储投递](../../specs/core-architecture.md#32-跨存储投递合同)、[§3.3 整 Turn 配置](../../specs/core-architecture.md#33-整-turn-配置合同)。接口目标：`FrozenSendSnapshot`、`NativeDeliveryPort.submit/reconcile`（本卡 owner；E02/E03/E07 消费）。
- 恢复/停止：[架构 §8](../../specs/core-architecture.md#8-恢复停止与业务完成)；归档与删除：[架构 §9](../../specs/core-architecture.md#9-权限归档与数据安全)、[Alaya §5](../../specs/alaya-memory-and-source-contract.md#5-归档永久删除与恢复)、[UX §14](../../ui-ux/ux-ui-design.md#14-设置权限与-bot-生命周期)。接口目标：生命周期命令/项级清理回执（本卡协调，E04 提供授权与 Alaya 清理）。
- 原生 `Session Controller` / Inbox / `keepInbox` 由 E00 handbook 固定版映射定位；不得把旧参考当运行证据。先按标题 `rg -n`，再定向读取章节，不整读大于 30 KB 文件。

## 1. 职责边界与防走偏红线

- **绝不镜像私聊正文数据库：** `Main`、`Fork`、`Worker` 的对话消息正文、流式 delta、Tool Call 参数与输出均以 **`DSH Session` 原生持久日志**为唯一权威；Exodus SQLite 只存 `Bot` 档案、`SessionBinding`、必要的请求冻结元数据/去重 `requestId` 与跨会话关联引用。
- **绝不自建平行队列或第二套凭据仓：** 请求接纳与 FIFO 排队直接走 `DSH Session Controller / Inbox`；Provider 列表、API Key / OAuth 登录状态与模型/Effort 目录直接读写 `DSH` 原生 Provider 服务，Exodus 数据库**严禁存储任何明文密钥或复制凭据表**。
- **同 `Session` 单 `Turn` 铁律与跨绑定无锁并行：** 同一 `DshSessionId` 绝不允许并发跑两个 `Turn`；同一 `BotId` 名下的 `Main`、`Room` 成员、`Fork`、`Worker` 各自绑定不同 `DshSessionId`，任何一条轨道运行中绝不阻塞其他轨道的接受与执行。
- **换主 `Bot` 只是改全局入口指针：** 切换默认主 `Bot` 仅原子更新全局 `primaryBotId` 设置，**严禁**迁移或合并旧主 `Bot` 的私聊历史、Session、记忆主体、外部导入 `grants` 或各 `Room` 已指定的 `Coordinator`。

**Alaya 后置边界：**本卡可独立推进，不安装/运行 Alaya。可信 Host 的主体、Bot/绑定、路径与生命周期授权仍是当前必交；记忆入口未连接即不可用/失败关闭，不挂早期 Alaya 工具、不返回成功空集或 `zero_memory_formed`。生命周期照常随核心模型交付；Alaya 清理项尚未安装须明确未接线/待核实，不得声称既有或接管 Alaya 数据已清理。保留墓碑/撤销与项级进度，晚期 E04 激活前先应用这些屏障；接入后随模型完成真实清理与恢复。

## 2. 上游 `DSH` 接线点（初始风险；本轮实测结论见 §6）

实施时基于 `E00` 锁定的 `DSH` 版本逐项实机验证并记录结论（对照 [`../specs/core-architecture.md`](../../specs/core-architecture.md) §3、§8、§10 线索）：

1. **整 Turn 配置应用能力：** 按架构 §3.3 核对 Agent Loop 每个 Step 的配置读取及全部写入口。冻结必须覆盖工具返回、Steer、允许的重试与续步，不仅 claim/首请求；优先原生 Turn 级不可变配置或插件解析扩展。实测生成中修改 Bot 默认和原生 Session 配置，后续实际请求仍用原快照。若仅有会话级可变配置且无安全扩展，报告确切缺口及替代方案，不靠单次覆盖或 Bot 全局锁冒充通过。
2. **`Inbox` 排队控制语义：** 实测 `followup`（`next-turn` FIFO）、`steer`（`next-step` 补充指令，且绝不同时留在 `next-turn` 重复消费）、未 `claim` 纯文本项按版本编辑/移除，以及 `Stop` 带 `keepInbox: true`（仅中止当前活动 `Turn`，保留后续排队项按 FIFO 推进，且被停 `Turn` 不自动重试）。
3. **主 `Bot` 直接创建权限与批量回执：** 主 `Bot` 在用户明确创建意图（或受托创建工作上下文）下调用的 Host 受控创建工具，必须由服务端校验调用者确为当前主 `Bot`（或获明确委托）且请求带稳定 `requestId`，绝不凭 Prompt 自称“我是主 Bot”放行。

4. **原生持久去重/对账能力：** 按架构 §3.2 验证 requestId 去重作用域、重启持久性、保留期、同键异载荷行为及查询/同键取回回执路径。覆盖原生已接纳但 Host 回执丢失；未知不盲重发，不把 SQLite 事务扩大解释为原生日志事务。

## 3. 核心业务表与状态契约（最小 SQLite 短事务）

仅围绕 `DSH` 原生缺失事实建表，所有写操作走带版本号校验的短事务入口：

- `bots`：`botId`（不可变）、`name`、`avatarSpec`（预置 10 色相身份光球种子或圆形裁切头像资源引用；默认自动选取与现有未归档 Bot 色相距离最大的身份色）、`defaultProviderId`、`defaultModelId`、`defaultEffort`、`skillFilterPolicy`、`readinessState`（区分身份已建 / 凭据已配 / 模型可调用 `ready` vs `model_unavailable`）、`lifecycleState`（`active` | `archiving_pending` | `archived` | `deleted_tombstone`）、`version`、时间戳。
- `workspace_settings`：`primaryBotId`（唯一有效主 Bot 指针）、默认执行权限预设引用（默认对齐 DSH `Workspace Write + ask`）、全局紧急停止标志 `globalEmergencyStop`、`version`。
- `session_bindings`：`bindingId`、`kind`（`bot_main` | `room_member` | `bot_fork` | `ephemeral_worker`）、`botId?`、`callerBotId?`、`roomId?`、`workItemId?`、`dshSessionId`、源切点 `parentBindingId`/`cutPointRef`、绑定 `cwd`/`workspaceTarget`、状态与当前有效执行租约版本。底层因撤权等原因必须更换 `dshSessionId` 时，在 `session_bindings` 链式记录续接关系，保证 `DirectTimeline` 对用户仍为单一连续私聊而不分裂成第二个 `Bot`。
- `accepted_requests`（幂等与冻结快照账本）：`requestId`（主键幂等键）、`payloadDigest`（同 ID 同摘要返回原回执，同 ID 异摘要报 `409 Conflict`）、`bindingId`、冻结的 `FrozenSendSnapshot`（模型、Effort、目录、文件引用及版本）、分立的业务接纳/原生交付与对账状态，以及原生 Turn 状态引用（架构 §3.1），不把客户端 `sending` 与业务、运行终态混成单链。原生接纳/去重已能覆盖的事实优先引用，不重建一份私聊队列。
- 必要的 `outbox` / 原生回执关联：按架构 §3.2 保存固定目标 Session、稳定 `nativeRequestId`、载荷摘要/引用、租约版本、重试计数与 receiptRef；E03 的 Room 事务及 E02 跨 Session 回交复用本卡适配与恢复协议。
- 生命周期操作与项级清理账本：持久化归档/永久删除意图、版本、职责处理结果、撤权屏障及各清理项回执/未知状态；不可逆删除与归档恢复分开，重启先恢复屏障再允许派发。
- `event_log` 与读状态表：单调 `eventSeq`/`cursor`，记录业务对象变更与提醒状态（按 `bindingId`/`roomId` 独立维护 `unreadMessageState`、`workPendingReview`、`actionRequiredCount` 三类分立投影，绝不混成一个数字）。

## 4. 分步可执行切片

1. **切片 1.1 — `Cordis` Host 插件与 SQLite 迁移底座：** 复用 E00 已跑通的插件入口与生命周期接线，补业务迁移、WAL 模式本地 SQLite 连接、前向迁移器与带乐观锁（`expectedVersion`）的事务封装。
2. **切片 1.2 — `Bot` 生命周期、主 `Bot` 指针与 Provider 目录桥接：** 实现首次创建主 `Bot`、日常轻量新增 `Bot`、主 `Bot` 受控批量创建命令（单条正式结果汇总、部分失败按稳定 `requestId` 仅重试失败项而不复制已成功 `Bot`）、未就绪草稿保存（无可用模型时标 `model_unavailable`，禁止假装可聊天）、换绑主 `Bot`（验证零数据迁移副作用）及模型默认配置更新（校验新模型支持的离散 `Effort` 档位，自动回退非法残留档位）。
3. **切片 1.3 — `DirectTimeline` 与 `Main SessionBinding` 收发及配置冻结：** 接通 `Main` 发送链路：校验工作区目录与 `@文件` 引用存在性/权限/版本 → 原子落盘 `FrozenSendSnapshot` → 提交 `DSH Session Controller` → 映射真实 `sending` / `queued` / `running` / 流式正文与折叠工具事件。验证发送入队后立刻修改 `Bot` 默认模型或 Composer 下一目录，已入队消息在整个 Turn（含工具后续 Step）严格使用冻结快照，同时在 `claim` 时重验当前权限与 `Bot` 未归档状态；实现 `NativeDeliveryPort`、必要的持久 Outbox 与丢回执恢复，先对账再补投。
4. **切片 1.4 — 队列控制、`Steer`、`Stop` 与全局紧急停止：** 接通同 `Session` 等待条查询、未 `claim` 纯文本排队项按版本编辑/移除（若竞态已被 `claim` 则拒绝编辑并返回权威状态“已开始处理”）、排队项受控转 `Steer`（按架构 §3.3，执行配置与目标活动 Turn 不一致则拒绝且保留原项；一致时再按原生能力保证原项移除/接纳可恢复、不重复执行）、`Stop` 当前 `Turn`（保留后续 FIFO 队列，新发消息排在队尾并如实返回前面剩余 `N` 条，绝不暗造插队）以及全局紧急停止。
5. **切片 1.5 — 游标事件流、已读投影与聊天全文检索：** 提供基于 `cursor` 的增量事件流与缺口重同步快照接口；按 `(messageId, contentVersion)` 记录已读状态；提供跨可访问 `Bot Main` 与 `Room` 正式聊天的搜索接口（严格排除无权会话、工具原始日志与未授权记忆）。

6. **切片 1.6 — 生命周期随核心模型落地：** 与 1.2/1.3 同步设计并实现归档/恢复/明确永久删除命令、主 Bot 交接、新接纳/claim 屏障与项级恢复账本；联动 E02 处理运行工作、E03 处理 Coordinator/待投递/共享墓碑、晚期 E04 接入后先撤权再清理 Alaya；未接线阶段如实记录缺口，不阻塞本卡已启用模型的清理。DSH 私有 Session/附件清理归本卡，不委托 E04 重写 Session 生命周期。跨层不伪装原子事务，失败/未知保留进度并可重启对账；恢复归档不复活旧角色、旧授权或取消队列。E08 只消费管理接口，不是此切片启动前置。

## 5. 完成与真实边界验收（Done means）

本轮验收覆盖本卡已启用模型及 E00/DSH 真实边界；E02/E03 消费者和 E04 通用上下文/Alaya 联合项目保留为后续接线验收，不假称已通过，也不为等待这些暂停卡而擅自开工。E01 本轮验收后停止。

- 在真实本地 SQLite + 真实 `Cordis` 插件宿主 + 假本地 Provider（Provider-free，无外网调用）下跑通完整闭环：首次无连接建未就绪 `Bot` → 配置模拟连接变 `ready` → 主 `Bot` 批量创建 3 个 `Bot`（模拟第 2 个失败后重试只补建第 2 个，总数精确为 3）。
- **并发与冻结回归：** `Bot A` 的 `Main` 正在流式生成中，连续追加 2 条消息进入 `queued`，期间修改 `Bot A` 默认模型与 `cwd`、编辑第 2 条未 `claim` 文本并测试对已 `claim` 项编辑的竞态拒绝；随后触发 `Stop` 中止当前 `Turn`，验证被停 `Turn` 不重试、剩余队列按原冻结配置 FIFO 继续完成；同时 `Bot A` 的另一独立 `SessionBinding` 可无阻塞并行执行。
- **整 Turn 实际请求证据：** 本地假 Provider 捕获至少两个 Step；在工具执行期间改默认及原生 Session 配置、加入 Steer，后续 Step/允许重试仍用原 Provider/Model/Effort，cwd/资源绑定不漂移；旧排队项保留原快照，新接受项用新默认；模型失效不静默换 Provider。活动 Turn 使用 X、后接受排队项使用 Y 时转 Steer 明确拒绝且队列/快照不变；显式新 Steer 使用目标 Turn 配置，同配置转 Steer 至多消费一次。
- **真实跨存储故障注入：** 分别在 SQLite 提交前、提交后未派发、DSH 已接纳但回执丢失、原生回执收到但 SQLite 未写回时中断并重启；查询/同键安全对账得到同一原生请求，零重复 Turn。去重证据不足时保持未知并阻止重发，撤权/取消不被恢复绕过。
- **生命周期并发恢复：** 归档/删除与 claim、派发恢复竞态下不接纳新任务；中断清理后重启可继续未完成项且不重复效果，保留共享消息及用户导入源，拒绝迟到结果复活已删除身份。本轮先验证本卡 DSH 私有清理/持久屏障和项级恢复；E02/E03 消费者重新开放并接通后补真实组合测试，不以 E08 未开工为延期理由；通用上下文/Alaya 相关组合验收留至晚期 E04，不记为已通过。
- **超时幂等与断线重连回归：** 同一 `requestId` 重复提交不产生第二条消息、篡改载荷报冲突；模拟客户端游标落后或服务实例重启后，客户端能通过权威快照恢复一致状态且未读/待查看/待处理三类计数准确分离。

## 6. 本轮本地完成证据与交接（2026-11-16）

| 切片 | 已闭合的真实边界 | 回归定位 |
| --- | --- | --- |
| 1.1 | 真实 Cordis mount/unload/reload、SQLite WAL/迁移 1–4、单活 owner/版本事务；插件卸载后 managed 入口仍失败关闭 | `store.spec.ts`、`native-lifecycle.spec.ts` |
| 1.2 | 未就绪/目录就绪、唯一主指针、稳定创建与部分失败重试；真实 native tool 验证 Session 绑定用户意图/委托，异步目录返回后重验，归档撤销意图；创建/删除/卸载竞态及迟到批量回执不复活私人资料 | `native-host.spec.ts`、`native-creation.spec.ts`、`native-creation-lifecycle.spec.ts` |
| 1.3 | 真实 Provider 两 Step/工具暂停/Steer/原生重试均沿同一冻结快照；四个独立进程崩溃窗口持久对账；启动恢复安全 FIFO、不重放中断 Turn/Steer、紧急停止阻止恢复；flush 前缀证据不冒认迟到请求，也不因无关尾部活动阻断新请求；资源/历史授权门禁 | `native-execution.spec.ts`、`native-recovery.spec.ts`、`native-source-access.spec.ts`、`native-receipt.spec.ts` |
| 1.4 | 真实 Inbox FIFO/版本编辑/移除/claim 竞态拒绝；捕获 Turn Stop 保留后续 FIFO、清理其未消费 Steer，紧急停止真实取消；同 Bot 不同绑定并行 | `native-execution.spec.ts`、`native-queue-race.spec.ts`、`bindings.spec.ts` |
| 1.5 | 原生消息/终态版本、逐消息单调已读、分域提醒、实例游标与投递重同步；授权冷 Main 搜索不恢复 Agent；Room/记忆搜索明确拒绝 | `native-projection.spec.ts`；严格共享 RPC runtime/负向类型见 `packages/protocol/tests` |
| 1.6 | 不可逆 tombstone 先提交、私有 Session 写者/Agent/scope 释放后 unlink；私有附件/文件名别名/图片变体删除并保留共享/用户/legacy 对象；实际 unlink 后崩溃可续清理；E02/E03/E04 项不伪报成功 | `native-lifecycle.spec.ts`、`native-recovery.spec.ts` |

表内 Host 测试均位于 `packages/host/tests/`。真实边界使用假本地 Provider；
不是只 mock Session/Inbox/JSONL。binding 级 Fork fixture 只验证独立 Session，不实现 E02。

工作树阶段验证（历史路径 `.worktrees/host-bot-sessions`；最新主检出验收见 §7）：

- `pnpm build`：成功；145 项精确源码校验、Host/Client typecheck、隔离原生 Client 构建。最新日志 `../e01-race-closeout/build-final.log`。
- `pnpm check`：成功，退出 0；源码产物、typecheck、structure、isolation policy/launcher、source-cache boundary 及 22 文件/80 测试。最新日志 `../e01-race-closeout/check-final.log`。
- 早期历史证据 `EXODUS_KEEP_ISOLATION_EVIDENCE=1 pnpm test`：成功，20 文件/71 测试；保留 DOM/截图及原生事件来源。日志 `retained-tests.log`、`browser/native-slot.{json,html,png}`。
- `EXODUS_KEEP_ISOLATION_EVIDENCE=1 node packages/test-isolation/src/run.ts node node_modules/vitest/vitest.mjs run packages/native-chain/tests/browser.spec.ts`：诊断 3 次均成功；没有更换断言或扩大超时。
- `git diff --check`、handbook/card 本地 Markdown 链接检查：成功。

上述日志/产物复制到本工作树本地 `.do-it/worklog/e01-closeout/`；
原始 canonical 日志为 `/tmp/exodus-e01-closeout-check.log`，
保留测试为 `/tmp/exodus-e01-retained-tests.log`，浏览器原证据为
`/tmp/exodus-isolation-59EQWW/evidence/`。这些是本地合成数据，不是产品运行依赖。
构建批次仍使用已记录 acquisition → sandbox contracts/bundle/pack → install 分离流程，
编译器上限 4096 MiB；无 Alaya 启动、外部模型调用、用户 secret 读取或远程写入。

最后有界审查修复包含创建/删除并发、迟到批量墓碑回执、同内容私有文件名别名、flush 前缀及安全 FIFO 启动恢复。修复后全套初检发现无关尾部事件也被判未知、导致 Stop 后新消息滞留；`native-receipt.spec.ts` 已先证明失败（`receipt-red.log`），再按请求身份区分未认证尾部，定向 12 项与全套 80 项通过（`receipt-green.log`、`check-final.log`）。这些新增日志在 `.do-it/worklog/e01-race-closeout/`，失败日志保留；未修改原生执行断言或放宽超时。

**如实保留的异常/边界：** 一次完整测试里的原生浏览器 bootstrap 返回 401、等待 Session 超时；
后续保留全量、3 次隔离浏览器及最终 canonical 全量均通过。根因 `NOT_VERIFIED`，
未以重试隐藏该失败；新增诊断只记录路径/cookie 元数据，不记录凭据。
此前对 `pnpm check` 设置保留沙箱导致 cleanup guard 失败是使用方式错误，
已更正为只对 `pnpm test` 保留。模型传输的 `ECONNREFUSED 127.0.0.1:7897`
不属于应用验收失败。

已完成全部本轮启用范围；下述主检出证据完成整卡验收，不扩张后续卡授权。
剩余产品 UI、Room、WorkItem/Fork/Worker 执行、Alaya 和原生客户端重连均不冒充已验收。
E02 及以后仍暂停；本轮到此 STOP。

## 7. 主检出验收与停止（2026-11-16）

- 从已验证工作树 `475fa64` squash 集成；源码、补丁、锁文件与该提交一致，状态/归档及交叉引用随本卡一并提交。145 个源码产物经双边 source-operation lease 和逐项哈希验证后导入，未执行可写缓存中的构建程序。
- 根目录执行 `pnpm install:dependencies`（锁文件未变化）、`pnpm build`、`pnpm check`：全部退出 0；包含 typecheck、结构/隔离/缓存边界及 22 文件 / 80 项测试。
- 根目录执行 `EXODUS_KEEP_ISOLATION_EVIDENCE=1 pnpm test`：80 项通过，保留真实浏览器 Slot DOM/截图、原生事件来源及匿名拒绝证明；未运行外部模型。
- 主检出证据：`.do-it/worklog/e01-integration/`（`dependencies.log`、`build.log`、`check.log`、`retained-tests.log`、`browser/`、`revisions.txt`）；工作树独有证据已保存至 `.do-it/worklog/host-bot-sessions-preserved/`。
- 早期一次浏览器 bootstrap 401 的根因仍为 `NOT_VERIFIED`，失败证据保留；最终工作树和两次主检出全套检查均通过，没有降级断言或增加重试。
- E00 与 E01 分别为独立主线提交。E02+、产品前端、Alaya 运行接入、付费模型与远端写入均未启动。

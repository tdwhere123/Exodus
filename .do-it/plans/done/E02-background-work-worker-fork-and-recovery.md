# E02 — 后台工作模型（WorkItem / Attempt）、公共 Worker、同身份 Fork 与崩溃恢复

**状态：后端阶段已验收归档（2026-11-20；148 精确产物、35 文件 / 305 测试通过落入 `main` `4271d19`）。**
本卡拥有 Exodus 的后台执行与可靠性闭环：`WorkItem`（持续目标）与 `Attempt`（单次执行）状态机、公共临时 `Worker` 与同身份 `Fork` 的创建与严格隔离、UI-only 结果归并与原任务锚点投递、全局/会话级「待处理」收件箱投影、唯一执行权租约与异常重启对账恢复（含最多 3 次不叠乘有界重试与外部副作用未知核查），以及受显式授权约束的最小 `Routine/Subscription` 事件触发边界。

全局硬约束归 [`../README.md`](../README.md)；运行与恢复权威归 [`../../specs/core-architecture.md`](../../specs/core-architecture.md) §3–4、§6–8；工作轨道、Worker 只读与待处理交互归 [`../../ui-ux/ux-ui-design.md`](../../ui-ux/ux-ui-design.md) §5、§7、§10、§14–15。

## 按需阅读与接口定位

- [架构 §3.2 投递](../../specs/core-architecture.md#32-跨存储投递合同)、[§3.3 整 Turn 配置](../../specs/core-architecture.md#33-整-turn-配置合同)、[§4 Worker/Fork](../../specs/core-architecture.md#4-连续私聊后台工作与执行并发)、[§8 恢复](../../specs/core-architecture.md#8-恢复停止与业务完成)。消费 E01 `NativeDeliveryPort.submit/reconcile` / `FrozenSendSnapshot`；本卡拥有 `WorkItem`、`Attempt`、租约和结果回交投影。
- [UX §10 工作轨道](../../ui-ux/ux-ui-design.md#10-工作轨道结果与待处理)；原生 Subagent `delivery`、Fork/Skill 入口见[架构 §6 固定历史线索](../../specs/core-architecture.md#6-上下文记忆与-token-成本)，实际符号按 E00 固定版重新定位。按标题局部读取，不整读大于 30 KB 文件。

## 1. 职责边界与防走偏红线

- **普通交流绝不强制建 `WorkItem`：** 日常问答与轻量工具操作直接在原 `Turn` 完成；只有独立可交办后台任务、同身份分支任务或需跨回合追踪的持续外部目标才创建 `WorkItem`。**严禁**增加专门的“前置意图分类路由模型”，由当前 `Bot` 原有回合自然决定直接回复、派发 `Worker` 或 `Fork`。
- **公共临时 `Worker` 四条死规矩：**
  1. 任意 `Bot` 按需临时创建，**每次都是全新独立 `Session`**，绝不维护按 `Bot` 专属的常驻 Worker 池或复用有状态 Worker Session。
  2. **默认不挂载 Alaya 工具、无长期记忆身份**；所需背景仅由发起 `Bot` 在 `Task Brief` 中按本任务有效授权有界交付。
  3. **Skills 独立发现：** 使用 `DSH` 全局/用户级 + 真实执行 `cwd` 下的项目级 Skills，**不受发起 `Bot` 个人 Skill 筛选开关限制**；但 Skill 可见绝不放大文件、网络、工具或账号权限。
  4. **单向只读控制：** `Worker` 不接受用户直接对话输入；补充或变更指令必须从原发起 `Main` 或 `Room` 发出并携带 `workItemId` 交由负责 `Bot` 处理；停止/取消由 Host 控制。
- **同身份 `Fork` 与 `Worker` 绝不混同：** 仅当用户明确要求“`Bot` 本人亲自做”时走 `Fork`：保留同一 `botId`、从已闭合的历史切点分叉、显式注入 `Task Brief`（不复制未完成 Tool/LLM 中间态），分支不实时自动同步主线后续闲聊，跨分支写同一代码库提醒或引导使用独立 `.worktrees/` 或资源锁（`Session` 分叉本身不自动隔离磁盘文件）。
- **结果归并（Merge/回收）绝不合并 Session：** 回收只把成果引用、来源、必要摘要与终态关联回原发起对话的任务锚点并置 `workPendingReview` 标记，**绝不合并两个可写 `Session`、绝不把 Worker 全量工具日志灌入 `Main`/`Room`、绝不为每次完成强制再调一次模型做总结**（UI-only 完成投递与唤醒 `Bot` 继续整合是两条明确分开的路径）。
- **重试绝不相乘、超时绝不盲目当未执行：** 暂态错误在首次尝试外最多自动重试 **3 次**（持久计数 + 指数退避，累计全部真实 Usage），必须与 `DSH` SDK / 工具层重试协调防止 `3 × 3 × 3` 叠乘；用户主动 `Stop`、取消 `WorkItem`、权限拒绝与确定性配置错误**零自动重试**。外部写超时或崩溃失联必须先查文件/Git/原生回执，无法确证时落 `unknown_pending_reconcile` 并进「待处理」，严禁盲目重跑造成重复副作用。

**Alaya 后置边界：**本卡不依赖 Alaya 构建/安装/运行；Main/Fork 也不提前挂 Alaya 工具或传递记忆候选。当前委派仍校验可信 Host 的主体、任务、路径、受众与生命周期；不具备授权证明的受限输入不可交付，不以无记忆放宽发布权限。含私人记忆的委派/撤权联合验收留至全部前端阶段完成后的 E04，公共 Worker 默认无 Alaya 的约束始终成立。

## 2. 上游 `DSH` 待核接线点（初始 `NOT_VERIFIED`）

对照 [`../../specs/core-architecture.md`](../../specs/core-architecture.md) §4、§6、§8 的历史线索，实机核验锁定版 `DSH`：

1. **两类 Fork 与公共 `Worker` 创建路线核验：**
   - 历史读码显示 `subagent_fork` 使用最后完成 `Turn` 历史但**不支持独立 Preset**，且普通 `Session Fork` 按源 Preset ID 创建时如 `session writable directories` 等动态临时沙箱策略未必自动继承。
   - 因此**严禁直接把 `subagent_fork` 当作公共 `Worker` 实现**；必须实测“显式通用 `Worker Preset`（剔除 Alaya 封装工具 + 绑定真实 `cwd` 发现项目 Skills）+ 独立 Session spawn”路径，并逐项验证临时可写目录与执行权限的实际继承行为。
2. **UI-only 静默结果回交 vs 唤醒父 Turn：**
   - 核实 `DSH Subagent` 的 `delivery='parent'`（会唤醒父 Agent 新 Turn）与 `delivery='caller'` 或 Host Outbox 监听机制；确保默认后台完成能够可靠持久落盘并更新 UI 锚点而不强制唤醒父 `Session` 跑模型，同时保证进程退出/重启时不靠内存 `Promise` 丢回执。
3. **原生阻塞式提问与工具审批投影：**
   - 核实 `DSH` `ui-approval` / `ui-user-questions` 的服务端挂起事件与带版本响应 API，确保 Exodus「待处理」列表直接投影同一原生挂起对象而非自造第二套审批状态机。

## 3. 核心实体与状态机契约

- `WorkItem`：
  - 字段：`workItemId`、`title`、`goal`、`acceptanceCriteria`、`ownerBotId`（当前唯一有效责任人）、`originBindingId`、`originMessageId`、`audienceScope`（继承的受众限制，见 `E04`）、`activeAttemptId?`、`status`（`open` | `running` | `waiting_user` | `completed` | `failed` | `cancelled` | `unknown_pending_reconcile`）、`version`。
  - 不变量：并行辅助 `Worker` 保留真实派发父子链，但只有当前有效 `ownerBotId` / 主有效 `Attempt` 能提交整个 `WorkItem` 终态；子工作完成不自动把父工作标完成；取消意图一旦落盘优先于任何恢复调度，旧 `Attempt` 迟到结果仅归档留痕、**严禁覆盖新终态或复活已取消工作**。
- `Attempt`：
  - 字段：`attemptId`、`workItemId`、`attemptNo`（重试递增，绝不覆盖旧行）、`executorKind`（`direct_turn` | `ephemeral_worker` | `bot_fork`）、`bindingId`、`frozenConfig`、`leaseOwnerId` + `leaseEpoch`（唯一执行权凭证）、`retryCount`、`tokenUsage`（真实分类或显式 `unknown`）、`deliverableRefs[]`、`status`、错误详情。
- `ActionRequiredProjection`（「待处理」视图）：
  - 聚合原生未决审批、阻塞提问、权限/配置阻断与 `unknown_pending_reconcile` 核实请求；每次响应校验对象 ID 与版本，已处理或已随 `WorkItem` 取消而失效的条目返回明确原因；仅“读过/关掉卡片”绝不改变待处理状态。
- `Routine / Subscription`（受控提醒最小边界）：
  - 仅在用户**明确交办**时间/已接通事件源提醒时创建持久化规则，保存条件、授权范围、稳定事件去重键、冷却与投递回执；遵循 `Source → Trigger → Policy/Gate` 后才决定是否投递或调用模型，**无新事件绝不空跑模型，自然聊天中提到的兴趣/计划绝不自动建后台监控**。

## 4. 分步可执行切片

1. **切片 2.1 — `WorkItem`、`Attempt` 与唯一执行权租约存储：** 实现状态机转移、乐观锁与 `leaseEpoch` 抢占校验（旧 epoch 写回一律拒绝并记录迟到回执），保证重试新增 `Attempt` 行并完整保留历史失败原因与 Usage。
2. **切片 2.2 — 公共临时 `Worker` 派发与隔离接线：** 配置通用 `Worker Preset`（强制无 Alaya 工具、按 `cwd` 加载全局+项目 Skills、校验沙箱可写目录边界），实现 `Task Brief` 派发、独立 `SessionBinding` 启动回执（确认 `Main` 在自身 `Turn` 结束后立即恢复可聊，不被运行中的 `Worker` 锁住）及只读过程事件投影。
3. **切片 2.3 — 同身份 `Fork` 闭合切点与返回锚点：** 接通合法已闭合 `Turn` 切点的同身份 `Fork` 创建，保留 `botId` 与独立分支模型配置覆盖（不污染 `Bot` 默认配置），记录源会话消息锚点与 UI-only 成果归并命令。
4. **切片 2.4 — 会话/全局「待处理」投影与三级停止控制：** 接通原生审批/提问投影与多入口幂等提交；严格区分并验证三级停止：① 停止当前 `Turn`（`E01`）、② 取消单个 `WorkItem`（停止有效 `Attempt` 与所属 `Worker`，不误杀无关 `Main`/`Room`）、③ 全局紧急停止。
5. **切片 2.5 — 异常重启恢复对账器与有界重试：** 实现 Host 启动恢复流程：先拿唯一 `leaseEpoch` → 核查各未完结 `Attempt` 的 `DSH Session` 原生记录与外部产物 → 区分“安全续接”、“按退避策略创建新 `Attempt`（≤3 次且不与底层重试叠乘）”与“外部写不明进入 `unknown_pending_reconcile`”；补齐显式授权的最小 `Routine` 门禁。

6. **随 2.1–2.5 落地的投递与生命周期要求：** Worker 启动及跨 Session 结果回交复用 E01 原生去重/对账协议，持久保存意图、原生请求身份和回执；完成结果与待回交意图同事务保存，不靠 Promise。`Attempt.frozenConfig` 覆盖整个 Turn，不因工具续步改变。联动 E01 生命周期屏障，归档/删除先处理责任与未完工作，再允许终态；恢复、claim 与迟到回交重核权限/生命周期版本，不等 E08。普通无 WorkItem 的 Main/Fork 恢复仍归 E01。

Host 已接通：`work-recovery.ts` 启动对账、`worker-ephemeral` Preset、Fork 闭合切点（含完成 `turn/end` 与继承 Inbox）、ActionRequired CAS、共享 ≤3 重试预算、生命周期 `running_work`（Alaya/Room 项仍 `unwired`）。边界证据：`packages/host/tests/native-worker-fork.spec.ts`、`work-recovery.spec.ts`、`native-recovery.spec.ts` 的 Worker 崩溃窗。

## 5. 完成与真实边界验收（Done means）

- **隔离实证测试：** 启动公共 `Worker` 执行任务，在真实插件宿主中验证：① 其可用工具列表**完全不含**任何 Alaya 记忆读写工具；② 当发起 `Bot` 禁用了某个项目 Skill 时，`Worker` 在该 `cwd` 下仍能按规则发现该 Skill，且无法越过 `Workspace Write` 沙箱写入未授权目录；③ 向 `Worker` 直接调用聊天发送接口被 Host 明确拒绝。
- **并发与三级停止回归：** `Main` 派发 2 个并行 `Worker` 与 1 个 `Fork` 后自身 `Turn` 结束，验证 `Main` 立即空闲可继续私聊；取消该 `WorkItem` 精准终止所属 `Worker` 而不影响 `Main` 与其他 `WorkItem`；旧 `Attempt` 模拟迟到写回无法篡改已取消状态。
- **原生丢回执与生命周期竞态：** 在 DSH 已接纳但 SQLite 未存回执、结果已提交但回交未发出时中断重启，验证稳定 requestId 对账、无重复 Worker/Turn 或 UI 结果；租约本身不证明未执行。归档/删除与 claim、接管、迟到发布竞态不复活工作，工具后续 Step 保持冻结配置。
- **崩溃对账与超时不盲重发回归：** 模拟 Host 在外部写提交后、本地标记完成前崩溃重启，恢复器通过唯一租约与回执核查进入正确恢复/待核实分支，零静默丢单、零越权自动重做外部非幂等写、重试总次数严格封顶。

### 已确认盲区补充（2026-11-19，纳入本卡实现与验收）

1. **崩溃期间挂起审批不可原位复活：** DSH `ApprovalService` 应答通道仅存于工具进程内存。重启后未配对的 `approval/asked` 必须投影为 `interrupted` / `reconcile_required` 并禁用旧按钮，仅在核实未执行且仍需授权时发起新审批；绝不跨 `Attempt` 继承 `allowed-once`。
2. **Fork 切点必须验证继承 Inbox 为空：** DSH `buildForkSeed` 会把切点处已入队未消费的父 `next-turn` 消息带入子 Session；Trusted Host Fork 入口在允许子 Session 运行前必须验证继承的可执行 Inbox 为空（不满足则拒绝该切点）。
3. **动态可写目录（`registerWritableRoot`）明确生命周期：** DSH 按内存 `WeakMap` 持有每 Session 动态授权，重启/Fork 即失效；默认按临时处理，仅 Host 显式持久化且在派发/恢复前重核路径与有效权限的授权才重注册。
4. **共享 `cwd` 并发写准入规则（E03 复用）：** 普通聊天与只读并发；对重叠目录的写操作或写集未知工具在派发/执行边界实施目录写范围串行化或隔离准入，防止无人值守并发覆盖。
5. **子 WorkItem 屏障、Routine 漏触发与删除防残留：** 父 `WorkItem` 取消或换主时同步屏障从属子 Worker 的派发/claim/发布；静默长工具超时先核原生执行权与回执，存活不明落 `unknown_pending_reconcile`；`Routine` 休眠漏触发采用“宽限期内补发 1 次、超期标 `missed` 不雪崩”；Bot 永久删除保留最小去重/Usage 账本并擦除私密 Brief/审批载荷/结果摘要。

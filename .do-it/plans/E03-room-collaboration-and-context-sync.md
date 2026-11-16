# E03 — Room 多人协作、正式消息流 `seq` 与按需跨成员上下文同步

**状态：待执行（依赖 `E00`、`E01`，与 `E02`、`E04` 并行）。**
本卡拥有 Exodus 最核心的多 `Bot` 协作差异化语义：`Room` 实体、成员与 `Coordinator` 角色原子交接、无 `@` 与明确多 `@` 的精确投递路由、基于业务 `seq` 的共享正式消息流与多 `Bot` 并行流式原位更新、下次被指派时的按需去重跨成员受限 Context 装配（含长讨论有界临时摘要）、各成员独立忙闲/排队/取消竞态控制、按消息内容版本的精确已读状态，以及追加式自然更正规则。

全局硬约束归 [`README.md`](README.md)；`Room` 架构权威归 [`../specs/core-architecture.md`](../specs/core-architecture.md) §3、§5–8；`Room` 交互细节归 [`../ui-ux/ux-ui-design.md`](../ui-ux/ux-ui-design.md) §4、§6–7、§11；`Room` 受众权限交集与撤权配合 [`E04`](E04-alaya-integration-acl-and-import-pipeline.md)（[`../specs/alaya-memory-and-source-contract.md`](../specs/alaya-memory-and-source-contract.md) §1–3）。

## 1. 职责边界与防走偏红线

- **`Room` 绝不等于 `DSH agent-team` 或单 Lead 会话：** 每个 `Room` 成员都使用自己独立的 `room_member` `SessionBinding`（`roomId + botId`），不是挂在某个主 Agent 底下的子智能体树。`Coordinator` 只是当前某位有效持久 `Bot` 成员担任的可更换职责，**不是新 Agent 类型，无自动成员管理权，更无读取其他成员私库的特权**。
- **严禁全群广播复制与严禁全员相关性判断：**
  - 用户发一条消息**绝不**调用模型让全群 `Bot` 判断“跟自己有没有关”：无 `@` 在接受时只投给当前 `Coordinator`；明确 `@BotA @BotB` 只给 A、B 生成 `Delivery`，不唤醒 `Coordinator` 或未点名成员。
  - **绝不**在后台把每条 `Room` 消息实时塞进所有未发言成员的 `DSH Session`，也**绝不**因为新成员入群、用户打开页面或切换头像聚焦而调用模型或灌入全量历史。
- **严禁 `Coordinator` 画蛇添足复述：** 其他成员已在 `Room` 正式发表结果后，`Coordinator` 不自动再跑一轮把别人的话总结/转述一遍（除非用户显式发消息要求总结）。
- **严禁设 `Room` 全局队列、模型覆盖器或原位改旧消息：**
  - A 空闲而 B 在流式回复时，`@A @B` 中 A 立即开始、B 进入其自身 `room_member` Session 的 FIFO 队列；B 在私聊或其他 Room 忙碌也不阻塞本 Room 其他成员。
  - `Room` 内模型与 `Effort` 严格只读（展示实际目标 `Bot` 的默认配置或已冻结快照），不提供 Room 级选择器或单次覆盖。
  - `Room` 已提交用户消息**不做原位编辑**，统一通过追加新消息并指定收件人自然更正。
- **严禁只按最大 `readSeq` 算已读：** A（`seq=10`）长篇流式未完而 B（`seq=11`）短答先完并被用户读过时，绝不能用 `maxReadSeq=11` 把仍在生成的 `seq=10` 标为已读；已读必须绑定 `(roomMessageId, seenContentVersion, isFinal)`。

## 2. 上游 `DSH` 待核接线点（初始 `NOT_VERIFIED`）

1. **请求前自定义 Context 片段注入扩展点：** 核实锁定版 `DSH`（Prompt Builder / Magic Context / `Session Controller` 请求前钩子）如何在不污染稳定系统前缀缓存的前提下，将“本成员上次消费后新增的其他成员正式消息受限片段”注入本次请求，并确保其他 `Bot` 的发言在角色/格式上明确标明原作者与 `seq`、**绝不被模型误解析为新的用户最高指令**。
2. **流式回复与持久 `roomMessageId` 对齐：** 核实 `DSH Assistant Stream` 事件流如何在首个可见块产生前，与 Host 预先持久分配的 `(roomMessageId, seq)` 稳定绑定，保证断线重连后原位续接同一条正式消息而不重复占楼，且流中断时如实落盘 `interrupted` 半段标记而非伪装已完成。

## 3. 核心业务表与协议契约

- `rooms` 与 `room_members`：
  - `roomId`、`name`、`coordinatorBotId`（外键强约束：必须同时存在于当前有效 `active` 的 `room_members` 中；无有效继任者时 `coordinatorBotId = null` 并进入“暂停无 `@` 模糊协调”显式状态，绝不自动选举）、`coordinatorRoleVersion`、`lifecycleState`、`version`。
- `room_messages`（唯一由 Exodus 维护正文的共享正式时间线）：
  - `roomMessageId`、`roomId`、单调提交序号 `seq`、`authorKind`（`user` | `bot` | `deleted_bot_tombstone` | `delegation_notice`）、`authorId`（永久删除后擦除原 Bot 展示引用，仅留不可反解墓碑）、正文与受控富组件锚点、`contentVersion`、`finalityState`（`streaming` | `committed_complete` | `committed_interrupted` | `failed`）、关联 `attemptId`/`dshSourceRef`、`replyToMessageId?`。
- `room_deliveries`（多收件独立投递账本）：
  - 用户一次发送在单个 SQLite 短事务内写 1 条用户 `room_messages` + `K` 条目标 `room_deliveries`（每个收件人独立 `deliveryId`、目标 `bindingId`、冻结的 `coordinatorRoleVersion` 与该 `Bot` 当前默认 `Model/Effort/cwd` 快照、状态 `sending` | `queued` | `claimed_running` | `completed` | `cancelled` | `rejected_unauthorized`）。
  - 区分 `@Bot` 结构化引用与 `@工作区文件` 引用，代码块/行内代码/引用块或纯文本字面量 `@` **一律不触发派发**。
- `room_member_consumption_ledger`（按需跨成员同步消费账本）：
  - 记录每次 `Bot` 在该 `Room` 真正发起模型请求时实际装配进 Context 的 `roomMessageId` 集合、`contentVersion`、`seq` 范围与对应 `contextSnapshotId`（配合 `E04`），绝不用 UI 已读或粗略最高 `seq` 猜测模型读过什么。
- `room_bounded_summaries`（长讨论按需临时摘要视图）：
  - 仅在长讨论超出窗口且确实处理问题需要时由当前 `Bot` 或受托 `Worker` 对已授权片段生成，记录 `roomId`、覆盖 `[fromSeq, toSeq]`、源 `roomMessageId` 列表、授权版本与生成模型合同；明确标为可重建临时视图，关键决定仍回原消息核验，绝不拿单 `Session` Compaction 充当全 Room 事实。

## 4. 分步可执行切片

1. **切片 3.1 — `Room` 创建、成员管理与 `Coordinator` 受控交接：** 实现创建 `Room`（默认加入当前主 `Bot` 为成员兼协调者，强校验 `Coordinator ∈ 当前有效成员`）、增删成员与同事务更换 `Coordinator`（递增 `coordinatorRoleVersion`，不重建 Room、不改投已接受 `Delivery`、旧协调者不得凭旧版本再发代表全群的新分派；无继任者时准确拦截无 `@` 新消息并放行明确 `@` 投递）。
2. **切片 3.2 — `@` 类型化解析、原子多收件 `Delivery` 与独立队列控制：** 实现无 `@` → 当前 `Coordinator`、多 `@Bot` → 并行独立 `Delivery` 落盘与投递；支持单独取消某条消息下尚未 `claim` 的某个 `Bot` 投递或「取消该消息所有未处理发送」（竞态已 `claim` 则按真实回执返回“已开始处理”，绝不清整个 Room 或误停其他成员正在生成的 `Turn`）；Coordinator 交办成员后在正式流写入简洁可点击交办记录（只列真实接受者）。
3. **切片 3.3 — 正式流 `seq` 分配、并行流式原位更新与断线回放：** 实现 Bot 首次进入正式流时分配稳定 `seq` 与 `roomMessageId`，多 Bot 并行流式原位更新各自消息位置（绝不按答完先后重排顺序），处理断线重连幂等回读与中断片段状态保留；拦截并拒绝任何对 `Room` 已提交消息的原位编辑请求，提供追加更正关联锚点。
4. **切片 3.4 — 下次受指派时的按需去重跨成员 Context 装配：** 在某 `Bot` 的 `room_member` Session 真正 `claim` 下一次请求时，读取该 `Room` 已稳定提交（排除其他 Bot 仍在飘的流式未定稿 delta）且满足 `(该 Bot 可读) ∩ (该 Room 可交付)`（对接 `E04` 权限门禁）的共享消息，与该 `Session` 已消费账本按 `(roomMessageId, contentVersion)` 精确去重后装配为带原作者标识的上下文片段；当成员被移除或来源撤权后，下一请求重新过滤，若旧 `Session` 含已失权内容则自动切新 `Session` + 最小合法背景续接。
5. **切片 3.5 — 多收件独立 Context 查询与按版本已读状态：** 提供按 Composer 当前实际目标（无 `@` 查 Coordinator 的 Room Session、单 `@` 查该 Bot 的 Room Session、多 `@` 分别返回各目标独立用量，绝不相加成一个假百分比且绝不拿私聊 Session 顶替）的 Context 投影接口；落地 `(roomMessageId, seenContentVersion, isFinal)` 已读更新逻辑。

## 5. 完成与真实边界验收（Done means）

- **路由与零多余模型调用回归：** 3 个持久 `Bot`（A 为 Coordinator，B、C 为成员）组成 `Room`：① 新拉 C 入群、打开页面、聚焦头像，验证底层模型请求计数严格为 `0`；② 发无 `@` 消息仅唤醒 A；③ 发 `@B @C`（同时含代码围栏里的字面 `@A` 与一个 `@README.md` 文件引用），验证仅 B、C 产生 `Delivery`，A 不唤醒，且 B 空闲立即流式输出、C 忙时进自身队列；④ B、C 答完后 A 不自动追加总结。
- **按需同步与撤权换 Session 回归：** B、C 完成发言后，下一轮再 `@A`，验证 A 的请求快照精确注入了 B、C 已提交正式消息（无重复注入、不含未完成流式残片，且标明原作者）；随后撤销某来源权限或移除成员，验证后续请求严格剔除受限内容并在必要时切换新 `Session` 阻止旧历史重放。
- **交接、取消竞态与乱序流式已读回归：** 队列中有已接受 `Delivery` 时更换 `Coordinator`，已接受项不重路由；多 `@` 取消未 `claim` 的 C 成功而不影响已 `claim` 的 B；`seq=2` 先答完已读后，`seq=1` 流式完成时仍正确保留未读提醒。

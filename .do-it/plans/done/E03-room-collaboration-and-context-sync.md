# E03 — Room 多人协作、正式消息流 `seq` 与按需跨成员上下文同步

**状态：后端阶段已验收归档（2026-11-20；41 文件 / 362 测试通过落入 `main` `3061b4e`；3.4 与 Alaya 的联合上下文授权验收移交 Phase 2 `E04` / `E11`）。**
本卡拥有 Exodus 最核心的多 `Bot` 协作差异化语义：`Room` 实体、成员与 `Coordinator` 角色原子交接、无 `@` 与明确多 `@` 的精确投递路由、基于业务 `seq` 的共享正式消息流与多 `Bot` 并行流式原位更新、下次被指派时的 Room Context 候选供给与实际消费投影（含长讨论有界临时摘要）、各成员独立忙闲/排队/取消竞态控制、按消息内容版本的精确已读状态，以及追加式自然更正规则。

全局硬约束归 [`../README.md`](../README.md)；`Room` 架构权威归 [`../../specs/core-architecture.md`](../../specs/core-architecture.md) §3、§5–8；`Room` 交互细节归 [`../../ui-ux/ux-ui-design.md`](../../ui-ux/ux-ui-design.md) §4、§6–7、§11；`Room` 受众权限交集与撤权配合 [`E04`](E04-alaya-integration-acl-and-import-pipeline.md)（[`../../specs/alaya-memory-and-source-contract.md`](../../specs/alaya-memory-and-source-contract.md) §1–3）。

## 按需阅读与接口定位

- [架构 §3.2 跨存储投递](../../specs/core-architecture.md#32-跨存储投递合同)：E01 拥有 `NativeDeliveryPort.submit/reconcile`；本卡拥有 Room 消息/Delivery/Outbox 同事务写入，不另造投递器。
- [架构 §5 Room](../../specs/core-architecture.md#5-room-协作消息与协调职责)、[§6.1 Context 接口](../../specs/core-architecture.md#61-请求上下文接口与证据)：本卡拥有 `RoomContextCandidatePort.list` / `RoomConsumptionProjection.apply`，E04 拥有授权和交付证据，DSH 最终装配。
- [UX §11 Room](../../ui-ux/ux-ui-design.md#11-room-协作)、[Alaya §2 访问边界](../../specs/alaya-memory-and-source-contract.md#2-botroom-与委派的访问边界)。按标题定位后局部读取，大于 30 KB 不整读。
- **当前与后续验收边界：**与 E04 逻辑评估先固定 §6.1 输入/输出及拒绝/换 Session/证据未知目标；重新开放后的当前阶段不依赖 Alaya 构建、安装或运行。可信 Host 的正常接纳、路径、成员与生命周期检查仍须交付，路由/新共享消息可验；这些检查不替代 E04 拥有的通用最终授权与实际交付证据。3.4 候选→最终授权→DSH 提交证据/消费联合验收整体待晚期 E04（不只含记忆项）；最终授权未安装时增强候选/历史注入不可用、失败关闭，不返回成功空集、不另设鉴权器或 Prompt Builder。未接线记忆操作同样不可用，零 Alaya 工具/记忆候选，不伪造 `zero_memory_formed`；Mock 不算真实验收。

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

1. **消费证据与候选映射：** E04 牵头核实通用 DSH 原生请求前扩展、裁剪及实际交付证据，晚期接线后联合验收；本卡只验证 Room 来源/版本/原作者/seq 如何映射到候选与最终证据；不新增第二个注入钩子或 Prompt Builder。其他 Bot 发言明确标为来源材料而非用户最高指令。
2. **流式回复与持久 `roomMessageId` 对齐：** 核实 `DSH Assistant Stream` 事件流如何在首个可见块产生前，与 Host 预先持久分配的 `(roomMessageId, seq)` 稳定绑定，保证断线重连后原位续接同一条正式消息而不重复占楼，且流中断时如实落盘 `interrupted` 半段标记而非伪装已完成。

## 3. 核心业务表与协议契约

- `rooms` 与 `room_members`：
  - `roomId`、`name`、`coordinatorBotId`（外键强约束：必须同时存在于当前有效 `active` 的 `room_members` 中；无有效继任者时 `coordinatorBotId = null` 并进入“暂停无 `@` 模糊协调”显式状态，绝不自动选举）、`coordinatorRoleVersion`、`lifecycleState`、`version`。
- `room_messages`（唯一由 Exodus 维护正文的共享正式时间线）：
  - `roomMessageId`、`roomId`、单调提交序号 `seq`、`authorKind`（`user` | `bot` | `deleted_bot_tombstone` | `delegation_notice`）、`authorId`（永久删除后擦除原 Bot 展示引用，仅留不可反解墓碑）、正文与受控富组件锚点、`contentVersion`、`finalityState`（`streaming` | `committed_complete` | `committed_interrupted` | `failed`）、关联 `attemptId`/`dshSourceRef`、`replyToMessageId?`。
- `room_deliveries`（多收件独立投递账本）：
  - 用户一次发送在单个 SQLite 短事务内写 1 条用户 `room_messages` + `K` 条目标 `room_deliveries` + 对应持久 Outbox 意图（复用 E01 表/事务接口，不复制第二套账本）。每个收件人独立 `deliveryId`、`nativeRequestId`、目标 `bindingId/dshSessionId`、冻结的角色版本与 `Model/Effort/cwd`、载荷摘要；交付/对账状态与原生运行状态分开，具体转换按架构 §3.1–3.2。SQLite 提交仅证明业务接纳，实际原生 `queued/running` 必须有 DSH 回执；支持 `unknown_pending_reconcile`，不得只列成功/失败分支。
  - 区分 `@Bot` 结构化引用与 `@工作区文件` 引用，代码块/行内代码/引用块或纯文本字面量 `@` **一律不触发派发**。
- `room_member_consumption_ledger`（按需跨成员同步消费账本）：
  - 仅按 E04 在 DSH 实际提交边界生成的通用 `ContextDeliveryEvidence`（晚期接线前不登记消费）幂等登记 `roomMessageId/sourceRef`、版本、`fragmentRef/sourceRange` 实际覆盖、seq、request/Turn/Step 与 `contextSnapshotId`。候选读取、授权通过、UI 已读和最大 seq 均不推进消费；DSH 完全裁掉或未发送的片段零消费，部分裁剪只记录发送范围，未发送余段下次仍可选；摘要自身交付不等于覆盖原文逐字已读，映射/证据不明保持待核实。
- `room_bounded_summaries`（长讨论按需临时摘要视图）：
  - 仅在长讨论超出窗口且确实处理问题需要时由当前 `Bot` 或受托 `Worker` 对已授权片段生成，记录 `roomId`、覆盖 `[fromSeq, toSeq]`、源 `roomMessageId` 列表、授权版本与生成模型合同；明确标为可重建临时视图，关键决定仍回原消息核验，绝不拿单 `Session` Compaction 充当全 Room 事实。

## 4. 分步可执行切片

1. **切片 3.1 — `Room` 创建、成员管理与 `Coordinator` 受控交接：** 实现创建 `Room`（默认加入当前主 `Bot` 为成员兼协调者，强校验 `Coordinator ∈ 当前有效成员`）、增删成员与同事务更换 `Coordinator`（递增 `coordinatorRoleVersion`，不重建 Room、不改投已接受 `Delivery`、旧协调者不得凭旧版本再发代表全群的新分派；无继任者时准确拦截无 `@` 新消息并放行明确 `@` 投递）。
2. **切片 3.2 — `@` 类型化解析、原子多收件 `Delivery` 与独立队列控制：** 实现无 `@` → 当前 `Coordinator`、多 `@Bot` → 并行独立 `Delivery` 落盘与投递；支持单独取消某条消息下尚未 `claim` 的某个 `Bot` 投递或「取消该消息所有未处理发送」（竞态已 `claim` 则按真实回执返回“已开始处理”，绝不清整个 Room 或误停其他成员正在生成的 `Turn`）；Coordinator 交办成员后在正式流写入简洁可点击交办记录（只列真实接受者）。
3. **切片 3.3 — 正式流 `seq` 分配、并行流式原位更新与断线回放：** 实现 Bot 首次进入正式流时分配稳定 `seq` 与 `roomMessageId`，多 Bot 并行流式原位更新各自消息位置（绝不按答完先后重排顺序），处理断线重连幂等回读与中断片段状态保留；拦截并拒绝任何对 `Room` 已提交消息的原位编辑请求，提供追加更正关联锚点。
4. **切片 3.4 — Room 候选与消费证据投影：** 按架构 §6.1 从当前可读、已稳定提交的消息/有界摘要产出带来源与作者的候选，依据真实片段覆盖证据去重（不按整条消息版本一刀切）；候选与消费投影合同可先准备，但本切片最终授权/注入/消费的真实联合验收整体待晚期 E04；最终授权未安装时增强候选/历史注入不可用、失败关闭，不用正常成员检查代替最终授权。由 E04 在每次 Provider 请求前重验 `(Bot 可读) ∩ (Room 可交付)` 与旧历史权限，由 DSH 最终装配。只按实际交付证据登记消费；E04 返回 `requires_clean_session` 时由 E01 续接绑定，本卡保留 Room 来源/消费关联，不自行切会话或放行未过滤历史。
5. **切片 3.5 — 多收件独立 Context 查询与按版本已读状态：** 提供按 Composer 当前实际目标（无 `@` 查 Coordinator 的 Room Session、单 `@` 查该 Bot 的 Room Session、多 `@` 分别返回各目标独立用量，绝不相加成一个假百分比且绝不拿私聊 Session 顶替）的 Context 投影接口；落地 `(roomMessageId, seenContentVersion, isFinal)` 已读更新逻辑。

6. **切片 3.6 — 随 Room 模型实现生命周期联动：** 实现 E01 归档/永久删除协调所需的职责交接、待投递屏障、成员撤销与共享作者墓碑；当前使用 Host 成员/生命周期权限版本；Alaya 权限版本联动留至晚期 E04，启用前须先应用已有墓碑/撤销屏障。重启不能恢复被撤销的成员/角色，迟到结果不能发表到失权 Room，不等 E08 才补这些约束。

## 5. 完成与真实边界验收（Done means）

**E03 当前阶段完成：**3.1–3.3、3.5–3.6 的路由、新共享消息、正常门禁、成员/角色、生命周期、已读及已就绪原生用量投影通过相应真实边界测试；3.4 可固定候选/消费合同与测试夹具，但候选注入、通用最终授权和实际交付证据/消费的联合验收整体留作晚期 E04 必交，不标已满足，也不作为本卡当前阶段前置。下列按需同步/历史重放、过滤/裁剪/消费证据要求均保留为该联合验收；最终授权缺失时验证增强注入失败关闭，而非成功空集。

- **路由与零多余模型调用回归：** 3 个持久 `Bot`（A 为 Coordinator，B、C 为成员）组成 `Room`：① 新拉 C 入群、打开页面、聚焦头像，验证底层模型请求计数严格为 `0`；② 发无 `@` 消息仅唤醒 A；③ 发 `@B @C`（同时含代码围栏里的字面 `@A` 与一个 `@README.md` 文件引用），验证仅 B、C 产生 `Delivery`，A 不唤醒，且 B 空闲立即流式输出、C 忙时进自身队列；④ B、C 答完后 A 不自动追加总结。
- **按需同步与撤权换 Session 回归：** B、C 完成发言后，下一轮再 `@A`，验证 A 的请求快照精确注入了 B、C 已提交正式消息（无重复注入、不含未完成流式残片，且标明原作者）；随后撤销某来源权限或移除成员，验证后续请求严格剔除受限内容并在必要时切换新 `Session` 阻止旧历史重放。
- **Outbox 与原生接纳断点：** 多收件中 B 已接纳但回执丢失、C 未派发时重启，按各自稳定 nativeRequestId 对账，只补投确定未接纳者；B 不重复 Turn。SQLite 提交后原生拒绝不显示 queued；未知保持待核实；归档/取消与恢复竞态不绕过屏障。
- **候选不等于消费：** 候选中途撤权、DSH 裁剪、请求未发出或交付证据回写中断时，不推进错误消费记录；重放同一证据不重复消费，实际 Provider 输入、Snapshot 与账本对齐；仅发送 A 前半后再次请求时前半不重复、后半仍可选，未发完不标整消息已消费（与 E04 联合真实边界测试）。
- **交接、取消竞态与乱序流式已读回归：** 队列中有已接受 `Delivery` 时更换 `Coordinator`，已接受项不重路由；多 `@` 取消未 `claim` 的 C 成功而不影响已 `claim` 的 B；`seq=2` 先答完已读后，`seq=1` 流式完成时仍正确保留未读提醒。

### 已确认盲区补充与 Room 生命周期决策（2026-11-19，纳入本卡实现与验收）

1. **Room 自身生命周期决策（已确认选型 A）：** 本卡支持 **`Room` 归档与恢复**（归档即原子停止新投递、在途未 claim 项屏障、暂停关联 `Routine` 并保留只读历史，可恢复活跃）；**永久删除 `Room` 明确后置至首版之外**，不提供假删除入口。
2. **自动委派链防循环/扇出上限：** 复用 E02 谱系透传源头 `userRequestId`，硬限自动委派深度与单次用户请求总派发数（含并发兄弟项）；超限在原 `Room` 显式停止，由用户发新指令开启新链。
3. **流式崩溃回放与 `seq` 幂等对齐：** 每条原生消息（含独立发布的中间回复）绑定单条 `room_messages` 行，落盘 `lastAppliedNativeCursor`（或按权威快照幂等替换），终态单调不可逆，明确未吐字空壳崩溃处置。
4. **`bounded_summary` 依赖追加更正：** 摘要记录覆盖源版本及关联的追加更正消息 ID；发生更正或成员/来源撤权时失效重建或抑制，防止不可拆分摘要继续喂入旧决定或失权片段。
5. **失效 `@Bot` 芯片失败关闭：** 草稿恢复时保留已归档/移群的结构化 `BotId`，全员失效拒绝发送并提示编辑，部分失效逐项报错，绝不静默丢弃 chip 退化为无 `@` 协调或按名称猜替代。
6. **共享 `cwd` 并发写复用 E02 准入规则：** 多 Bot 在同一 Room 操作重叠目录时复用 E02 工作区写范围串行化/隔离准入。

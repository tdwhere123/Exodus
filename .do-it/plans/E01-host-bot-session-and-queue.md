# E01 — Host 插件底座、持久 Bot 身份、Session 绑定与私聊队列控制

**状态：待执行（依赖 `E00`，与前端 `E05` 并行）。**
本卡拥有 Exodus 后端在 `DSH Host / Cordis` 上的核心落点：最小本地 SQLite 业务库与短事务机制、持久 `Bot` 身份与默认模型配置、唯一主 `Bot` 指针、`DirectTimeline`、四类 `SessionBinding` 生命周期、接受发送时的配置冻结与 `claim` 权限重检、向 `DSH Session Controller / Inbox` 的私聊收发/排队/`Steer`/未 claim 编辑/`Stop (keepInbox)`/全局紧急停止接线，以及可断线续读的事件游标流。

全局硬约束归 [`README.md`](README.md)；核心运行语义归 [`../specs/core-architecture.md`](../specs/core-architecture.md) §2–4、§7–9；创建与发送/停止交互语义归 [`../ui-ux/ux-ui-design.md`](../ui-ux/ux-ui-design.md) §2、§4、§7、§12、§15。

## 1. 职责边界与防走偏红线

- **绝不镜像私聊正文数据库：** `Main`、`Fork`、`Worker` 的对话消息正文、流式 delta、Tool Call 参数与输出均以 **`DSH Session` 原生持久日志**为唯一权威；Exodus SQLite 只存 `Bot` 档案、`SessionBinding`、必要的请求冻结元数据/去重 `requestId` 与跨会话关联引用。
- **绝不自建平行队列或第二套凭据仓：** 请求接纳与 FIFO 排队直接走 `DSH Session Controller / Inbox`；Provider 列表、API Key / OAuth 登录状态与模型/Effort 目录直接读写 `DSH` 原生 Provider 服务，Exodus 数据库**严禁存储任何明文密钥或复制凭据表**。
- **同 `Session` 单 `Turn` 铁律与跨绑定无锁并行：** 同一 `DshSessionId` 绝不允许并发跑两个 `Turn`；同一 `BotId` 名下的 `Main`、`Room` 成员、`Fork`、`Worker` 各自绑定不同 `DshSessionId`，任何一条轨道运行中绝不阻塞其他轨道的接受与执行。
- **换主 `Bot` 只是改全局入口指针：** 切换默认主 `Bot` 仅原子更新全局 `primaryBotId` 设置，**严禁**迁移或合并旧主 `Bot` 的私聊历史、Session、记忆主体、外部导入 `grants` 或各 `Room` 已指定的 `Coordinator`。

## 2. 上游 `DSH` 待核接线点（初始 `NOT_VERIFIED`）

实施时基于 `E00` 锁定的 `DSH` 版本逐项实机验证并记录结论（对照 [`../specs/core-architecture.md`](../specs/core-architecture.md) §3、§8、§10 线索）：

1. **逐请求/逐 Turn 配置应用能力：** 核实 `DSH Session Controller` 队列项是仅保存纯文本，还是支持绑定单次 `Model / Effort / cwd`；若原生 `Session` 配置为会话级可变状态，Host 插件必须在安全 `Turn` 切换边界（`claim` 时刻、新 `Turn` 启动前）原子应用该请求接受时冻结的快照，**严禁只在 Exodus 表里存一份快照却让底层用新改的全局默认跑模型**。
2. **`Inbox` 排队控制语义：** 实测 `followup`（`next-turn` FIFO）、`steer`（`next-step` 补充指令，且绝不同时留在 `next-turn` 重复消费）、未 `claim` 纯文本项按版本编辑/移除，以及 `Stop` 带 `keepInbox: true`（仅中止当前活动 `Turn`，保留后续排队项按 FIFO 推进，且被停 `Turn` 不自动重试）。
3. **主 `Bot` 直接创建权限与批量回执：** 主 `Bot` 在用户明确创建意图（或受托创建工作上下文）下调用的 Host 受控创建工具，必须由服务端校验调用者确为当前主 `Bot`（或获明确委托）且请求带稳定 `requestId`，绝不凭 Prompt 自称“我是主 Bot”放行。

## 3. 核心业务表与状态契约（最小 SQLite 短事务）

仅围绕 `DSH` 原生缺失事实建表，所有写操作走带版本号校验的短事务入口：

- `bots`：`botId`（不可变）、`name`、`avatarSpec`（预置 10 色相身份光球种子或圆形裁切头像资源引用；默认自动选取与现有未归档 Bot 色相距离最大的身份色）、`defaultProviderId`、`defaultModelId`、`defaultEffort`、`skillFilterPolicy`、`readinessState`（区分身份已建 / 凭据已配 / 模型可调用 `ready` vs `model_unavailable`）、`lifecycleState`（`active` | `archiving_pending` | `archived` | `deleted_tombstone`）、`version`、时间戳。
- `workspace_settings`：`primaryBotId`（唯一有效主 Bot 指针）、默认执行权限预设引用（默认对齐 DSH `Workspace Write + ask`）、全局紧急停止标志 `globalEmergencyStop`、`version`。
- `session_bindings`：`bindingId`、`kind`（`bot_main` | `room_member` | `bot_fork` | `ephemeral_worker`）、`botId?`、`callerBotId?`、`roomId?`、`workItemId?`、`dshSessionId`、源切点 `parentBindingId`/`cutPointRef`、绑定 `cwd`/`workspaceTarget`、状态与当前有效执行租约版本。底层因撤权等原因必须更换 `dshSessionId` 时，在 `session_bindings` 链式记录续接关系，保证 `DirectTimeline` 对用户仍为单一连续私聊而不分裂成第二个 `Bot`。
- `accepted_requests`（幂等与冻结快照账本）：`requestId`（主键幂等键）、`payloadDigest`（同 ID 同摘要返回原回执，同 ID 异摘要报 `409 Conflict`）、`bindingId`、冻结的 `FrozenSendSnapshot`（模型、Effort、目录、文件引用及版本）、生命周期状态（`sending` → `queued` → `claimed_running` → `completed` / `stopped` / `failed` / `unknown_pending_reconcile`）。
- `event_log` 与读状态表：单调 `eventSeq`/`cursor`，记录业务对象变更与提醒状态（按 `bindingId`/`roomId` 独立维护 `unreadMessageState`、`workPendingReview`、`actionRequiredCount` 三类分立投影，绝不混成一个数字）。

## 4. 分步可执行切片

1. **切片 1.1 — `Cordis` Host 插件与 SQLite 迁移底座：** 建立插件入口、生命周期挂载/优雅关闭、WAL 模式本地 SQLite 连接、前向迁移器与带乐观锁（`expectedVersion`）的事务封装。
2. **切片 1.2 — `Bot` 生命周期、主 `Bot` 指针与 Provider 目录桥接：** 实现首次创建主 `Bot`、日常轻量新增 `Bot`、主 `Bot` 受控批量创建命令（单条正式结果汇总、部分失败按稳定 `requestId` 仅重试失败项而不复制已成功 `Bot`）、未就绪草稿保存（无可用模型时标 `model_unavailable`，禁止假装可聊天）、换绑主 `Bot`（验证零数据迁移副作用）及模型默认配置更新（校验新模型支持的离散 `Effort` 档位，自动回退非法残留档位）。
3. **切片 1.3 — `DirectTimeline` 与 `Main SessionBinding` 收发及配置冻结：** 接通 `Main` 发送链路：校验工作区目录与 `@文件` 引用存在性/权限/版本 → 原子落盘 `FrozenSendSnapshot` → 提交 `DSH Session Controller` → 映射真实 `sending` / `queued` / `running` / 流式正文与折叠工具事件。验证发送入队后立刻修改 `Bot` 默认模型或 Composer 下一目录，已入队消息在 `claim` 执行时仍严格使用冻结快照，同时在 `claim` 时重验当前权限与 `Bot` 未归档状态。
4. **切片 1.4 — 队列控制、`Steer`、`Stop` 与全局紧急停止：** 接通同 `Session` 等待条查询、未 `claim` 纯文本排队项按版本编辑/移除（若竞态已被 `claim` 则拒绝编辑并返回权威状态“已开始处理”）、排队项受控转 `Steer`（确保原排队项原子移除不重复执行）、`Stop` 当前 `Turn`（保留后续 FIFO 队列，新发消息排在队尾并如实返回前面剩余 `N` 条，绝不暗造插队）以及全局紧急停止。
5. **切片 1.5 — 游标事件流、已读投影与聊天全文检索：** 提供基于 `cursor` 的增量事件流与缺口重同步快照接口；按 `(messageId, contentVersion)` 记录已读状态；提供跨可访问 `Bot Main` 与 `Room` 正式聊天的搜索接口（严格排除无权会话、工具原始日志与未授权记忆）。

## 5. 完成与真实边界验收（Done means）

- 在真实本地 SQLite + 真实 `Cordis` 插件宿主 + 假本地 Provider（Provider-free，无外网调用）下跑通完整闭环：首次无连接建未就绪 `Bot` → 配置模拟连接变 `ready` → 主 `Bot` 批量创建 3 个 `Bot`（模拟第 2 个失败后重试只补建第 2 个，总数精确为 3）。
- **并发与冻结回归：** `Bot A` 的 `Main` 正在流式生成中，连续追加 2 条消息进入 `queued`，期间修改 `Bot A` 默认模型与 `cwd`、编辑第 2 条未 `claim` 文本并测试对已 `claim` 项编辑的竞态拒绝；随后触发 `Stop` 中止当前 `Turn`，验证被停 `Turn` 不重试、剩余队列按原冻结配置 FIFO 继续完成；同时 `Bot A` 的另一独立 `SessionBinding` 可无阻塞并行执行。
- **超时幂等与断线重连回归：** 同一 `requestId` 重复提交不产生第二条消息、篡改载荷报冲突；模拟客户端游标落后或服务实例重启后，客户端能通过权威快照恢复一致状态且未读/待查看/待处理三类计数准确分离。

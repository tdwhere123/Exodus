# B7 — Room 协作、路由与正式历史装配

| 状态 | 依赖   | 实现                                        | 评审                              |
| ---- | ------ | ------------------------------------------- | --------------------------------- |
| done | B6, B8 | AGY1 Hydrogen + Sol（六片 + 12 项红线修复） | Astra 单评审一轮 + 12 P1 实测收口 |

**规范**：[conversations §7](../../specs/conversations.md#7-room)、[architecture §2–§5](../../specs/architecture.md#2-事实权威与正交边界)、[architecture §10](../../specs/architecture.md#10-项目准入与来源授权)；产品决定 D15–D17、D27。

## 目标

多个持久 Bot 与用户在一条共享时间线里低成本自然协作：无 `@` 只唤醒 Coordinator，点名只唤醒目标成员，Room 共享正式消息（`seq`）与各成员底层执行绑定严格正交，浏览、入群与成员变更零模型请求。

## 范围内（功能与局部架构重整）

- **表、合同与成员权威（先行基座）**：`rooms`、`room_members`（含版本）、`room_messages`（`seq`、revision、发布状态、唯一 `SourceRef`）、`recipient_deliveries` 表与合同；创建（必填 Coordinator，默认主 Bot）、增删成员、原子换 Coordinator（移除或归档时未指定继任一律拒绝）、挂载/取消当前讨论项目（可空，无项目时沿用 `B5` 零探针路径）。
- **单事务接纳与精准路由（D15、D27）**：
  - 结构化区分 Bot 提及与文件/资源提及；无 `@` 仅生成 Coordinator 一份 Delivery，`@A @B` 仅生成两人 Delivery；Coordinator 异常失效时无 `@` 返回可处理错误。
  - **同一 SQLite 事务**原子写入用户正式消息、唯一 `SourceRef`、冻结收件集合、每人 `RecipientDelivery`、稳定 `commandId` 与派发 effect；懒建 `(roomId, botId, scopeProjectId)` binding 时事务内只定稳定目标 ID，提交后幂等建线程派发。
- **逐成员独立执行与队列复用**：各成员在自有 binding 中原生排队，一人忙不锁全群；停止某成员只停其当前 Run 并复用 `B5` 持久暂停语义；取消未开始 Delivery 不影响他人。
- **共享时间线 `seq`、中断隔离与五窗口对账**：回复开始发表时分配单调 `seq`，流式原位更新不重排；未完成时移除作者则保留位置与已产生正文并标“已中断”，排除于后续其他成员上下文之外；移除成员立即停其活跃运行并阻断读/发/发表，受污染 session 重回时按 `B6` 重建干净 binding；覆盖 5 个崩溃窗口对账与单收件人部分重试（`unknown` 先对账）。
- **正式历史按需装配与挂载披露重验（D16、D17、D27）**：仅在成员收到新请求时向 `ContextAssembler` 提供可见正式历史中的引用、回复链与近期片段；打开 Room、翻页、入群、改挂载、Worker 完成一律**零模型请求**。Room 发起 Worker 走 `B8` `work.startWorker`，回交前按**实时**项目挂载与成员关系重验，不可披露时转入受限工作视图。

## 范围外（零兼容与旧壳边界）

- **零捷径红线**：凡 Room 接线路径上遇到把成员线程、transcript 或投影当作官方历史或投递权威的旧捷径，直接移除，统一复用 `B5`/`B8` 接纳与暂停语义。
- **暂不动 / 归属他卡**：无关单线程旧编排壳与 Room 前端界面（`F1`）。

## 写入范围

`apps/server/src/exodus/rooms/`、`apps/server/src/exodus/context/` Room 历史材料提供方、Room 迁移（跨卡共享 `apps/server/src/persistence/Migrations.ts` 单写者领取）、Exodus Room 合同（`packages/contracts/src/exodus/`）、`packages/client-runtime/src/exodus/rooms/`。**可与 `B9` 并行推进；路径已按 `B4R2`/`B4R3` 刷新，开工前执行 Pre-flight 模块重审。**

## 分片与并行计划（表/合同基座先行，五窗口对账置于派发链合入之后）

| 波次                            | 切片  | 模型                | 独占写入范围                                                             | 负责内容与独立自绿检查                                                                                                                                                                                                                       |
| ------------------------------- | ----- | ------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（先行基座）              | `B7a` | AGY2 Hydrogen xhigh | Room SQLite 迁移、Exodus Room 合同、`apps/server/src/exodus/rooms/crud/` | 落地四张 Room 表与严格 Schema、Room/成员/原子换 Coordinator/挂载项目存储与命令基线；通过迁移与 S18 管理边界单测                                                                                                                              |
| Wave 2（并行，基于 `a`）        | `B7b` | GPT-6.2 Sol high    | `apps/server/src/exodus/rooms/{routing,admission,delivery}/`             | 结构化提及纯路由、**单事务原子接纳**（正式消息+唯一 `SourceRef`+冻结 Delivery+outbox）、逐成员独立排队与暂停及单人失败重试（S18、S19）                                                                                                       |
| Wave 2（并行，基于 `a`）        | `B7c` | AGY2 Hydrogen xhigh | `apps/server/src/exodus/rooms/timeline/`                                 | 回复 `seq` 分配与乱序完成不重排、移除成员即时阻断与未完成回复标“已中断”并排除出他人上下文（S21 时间线与移除作者部分）                                                                                                                        |
| Wave 2（并行，基于 `a`）        | `B7d` | AGY2 Hydrogen xhigh | `packages/client-runtime/src/exodus/rooms/`                              | 客户端 Room `seq` 时间线、重连去重与逐收件人投递状态投影及单测                                                                                                                                                                               |
| Wave 3（并行，基于 `b–d` 合流） | `B7e` | GPT-6.2 Sol high    | `apps/server/src/exodus/rooms/recovery/`                                 | 在真实接纳+outbox+回执链路上实现并实测 **5 个崩溃窗口真实 `SIGKILL` 对账恢复**（交付 **S20**，确保不盲重发、不丢正式消息）                                                                                                                   |
| Wave 3（并行，基于 `b–d` 合流） | `B7f` | AGY2 Hydrogen xhigh | `apps/server/src/exodus/rooms/{context,worker}/` 及根层装配              | 正式历史接入 `ContextAssembler`（验证翻页/入群零请求）、对接 `work.startWorker` 与实时挂载披露重验，交付 **S11/S14/S18/S19/S21/S22/S31** 集成部分及 **S34（Room 子证据）**；整卡在 `B7e`+`B7f` 均合流后收齐关闭含 `S20` 在内的全部 Room 验收 |

## 关键事实与落点

- 单事务接纳（正式消息、唯一 `SourceRef`、全部 `RecipientDelivery` 与 outbox）必须保留在同一个切片（`B7b`）内一气呵成，绝不拆散到两个切片破坏事务完整性。

## 验收

- **评审聚焦与分层快门禁（3–5 分钟，不跑全仓旧测试）**：单评审一轮红线快检聚焦单 SQLite 事务原子写入（消息 + 唯一 `SourceRef` + 收件集 + outbox）、单调 `seq` 与乱序完成、移除成员即时阻断、部分重试与全部 5 个真实 `SIGKILL` 窗口；合并前跑通静态快检 + Room/对账定向测试 + 核心 Pi 安全红线烟测。
- **S18**、**S19**、**S20**（五窗口 `SIGKILL` 对账）、**S21**、**S22**（翻页/入群测试端点零请求）全部通过。
- **S14（Room 部分）**、**S11（本卡关闭）**、**S31（Room 多投递同来源，本卡关闭）**、**S34（Room Skills 过滤部分）**全部通过。

## 完成记录

- **合流与收口提交**：`54633d69`（含 `B7a–B7f` 及 Astra 单评审一轮红线快检全部 12 项 P1 + 1 项 P2 实测收口）。
- **核心落地**：
  - `007_ExodusRooms.ts`（`exodus_rooms`、`exodus_room_members`、`exodus_room_messages`、`exodus_recipient_deliveries`）与 Room/CRUD/原子换 Coordinator/挂载项目合同及 `packages/client-runtime/src/exodus/rooms/` 投影。
  - 单 SQLite 事务原子接纳（用户正式消息 + 唯一 `SourceRef` + 冻结收件集合 + 每人 `RecipientDelivery` + 稳定 `commandId` + outbox 派发）、精准路由（无 `@` 仅唤醒 Coordinator；Coordinator 失效返回含角色与 `botId` 的 `room_coordinator_unavailable`）、生产 `EffectWorker` 统一走 `dispatchRoomDelivery` 对账派发、`serverRuntimeStartup.ts` 在启动 `EffectWorker` 前运行 `RoomRecoveryService.reconcile({ processLost: true })`。
  - 单调 `seq` 共享时间线（多块回复逐块原位发布、乱序完成不重排）、按被移除 `bindingId` 精确阻断与中断（保留已完成投递与未完成正文并标 `interrupted` 排除于后续上下文）、逐收件人独立队列与部分失败先查原生回执再重试、6 个真实子进程 `SIGKILL` 崩溃窗口对账恢复。
  - `RoomContextProvider`（保留引用 revision 校验并传播查询故障）、`roomEventObserver`（停机追赶 + 成功后推游标）、`roomWorkerDisclosure`（含无项目切挂载项目变动的实时重验转受限视图）、Room Skills 默认发现与单 Skill 禁用覆盖。
- **协调者分层快门禁验证（`54633d69`，空 `HOME` 隔离 + 固定 Pi `1.6.0`）**：
  - 全部 20 个 Room/outbox/admission/startup/contracts/client-runtime 测试文件 **127/127** 通过（含真实 Pi `roomCollaboration.integration.test.ts` **3/3** 与真实 `SIGKILL` `roomCrashRecovery.integration.test.ts` **6/6**；首轮一次 `during-reply-publication` 命中 WSL2 宿主机 ±20s 墙钟跳变，复跑独立 6/6 + 联合 13/13 + 终验 9/9 均一次全绿）。
  - `pnpm typecheck` **28/28** 通过；`pnpm lint` **0 errors**（6,951 文件）；`pnpm check:structure` **PASS**（6,960 文件 / 28 包，`errors=0 staleRatchets=0`）；`pnpm run knip:check` **3/3**（0 issues）。
  - 关闭 **S11、S14、S18、S19、S20、S21、S22、S31**，补齐 **S34（Room 子证据）**。

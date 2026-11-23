# B7 — Room

| 状态    | 依赖   | 实现                                         | 评审                   |
| ------- | ------ | -------------------------------------------- | ---------------------- |
| planned | B6, B8 | Grok 4.6 xhigh + GPT-6.2 Sol high → Sol 收口 | 双评审（Astra + Neon） |

**规范**：[conversations §7](../../specs/conversations.md#7-room)、[architecture §5](../../specs/architecture.md#5-持久化与接纳)、[architecture §10](../../specs/architecture.md#10-项目准入与来源授权)；产品决定 D15–D17。

## 目标

多个 Bot 与用户在一条共享时间线里聊天：无 `@` 只投 Coordinator，点名只投被点名者，一次发送原子接纳、逐收件人执行与恢复，历史按预算进入成员的下一次请求。

## 范围内

- **Room 与成员**：创建（名称、成员、Coordinator，默认主 Bot）、增删成员、原子更换 Coordinator、挂载/取消当前讨论项目。Room 必须有 Coordinator；Coordinator 被移除或归档时必须指定继任者。
- **表**：rooms、room_members（含版本）、room_messages（`seq`、revision、发布状态）、recipient_deliveries（迁移串行）。
- **接纳**：一个事务提交用户消息、冻结收件集合、每人一个 Delivery、稳定 `commandId`、派发 effect；冻结消息版本、成员与 Coordinator 版本、每人的模型与 binding。同 `requestId` 异载荷冲突。成员 binding 懒创建时，事务内只确定稳定目标 ID，提交后由幂等 effect 建线程再派发。
- **路由**：Bot 提及与文件提及是不同的结构化类型（合同层面区分，Composer 节点在 F1）。无有效 Coordinator 时无 `@` 发送返回可处理错误。
- **执行**：每个成员在自己的 `(roomId, botId, scopeProjectId)` binding 中原生排队。停止只作用于该成员当前 Run，按 [conversations §6](../../specs/conversations.md#6-发送队列插话与停止) 暂停该成员对应队列。取消未开始的 Delivery 不影响他人。
- **时间线**：Bot 回复开始发表时分配 `seq`，流式原位更新，不按完成时间重排。回复已分配 `seq` 而尚未完成时移除作者，标为“已中断”，保留位置与已产生正文，排除于其他成员的上下文。追加更正，不原位修改已提交的用户消息。
- **历史材料**：成员实际收到请求时，向 B4 的公共上下文装配提供已正式提交、当前可见的消息中的明确引用、回复链与近期片段，带作者与引用；预算、去重、授权与交付记录由公共装配负责。打开 Room、翻页、加入成员不产生模型调用。
- **成员变化**：新成员可读入群前的正式消息。移除成员后停止其活跃运行，阻止下一次读取、发送与发表；含受限内容的 session 不能安全重放时重建 binding（复用 B6 的安全失效机制）。
- **挂载项目（D16）**：挂载即允许该项目工作结果贴进本 Room；成员执行项目工作仍检查各自准入。
- **Room 发起 Worker 与回交**：走 B8 的 `work.startWorker`，在接纳时固定执行项目与回交锚点。贴回 Room 前按实时挂载与成员关系重验，不能披露时结果留在受限工作视图。
- **部分失败**：只重试确定未成功且仍有权限的收件人；`unknown` 先对账。
- **投影**：Room 时间线（按 `seq`）、每条用户消息的逐收件人状态。

## 范围外

- Room 界面（F1）。

## 写入范围

`apps/server/src/exodus/rooms/`、上下文装配中 Room 历史部分、Room 迁移（串行）、Exodus 合同中 Room 的命令与投影、`packages/client-runtime/src/exodus/`。

## 分片与并行计划

| 波次           | 切片  | 模型             | 独占写入范围                                                                                                   | 负责内容与交接                                                                                                                                              |
| -------------- | ----- | ---------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行） | `B7a` | Grok 4.6 xhigh   | Room 迁移、Exodus Room 合同、`apps/server/src/exodus/rooms/crud/`、`packages/client-runtime/src/exodus/rooms/` | `rooms`/`room_members`/`room_messages`/`recipient_deliveries` 表与合同、创建/成员增删/原子换 Coordinator/挂载项目 CRUD、Room 时间线与逐收件人状态客户端投影 |
| Wave 1（并行） | `B7b` | GPT-6.2 Sol high | `apps/server/src/exodus/rooms/{admission,routing,delivery,recovery}/`                                          | Room 原子接纳与冻结、结构化 Bot/文件提及路由、每成员原生排队与暂停、`seq` 分配与移除作者“已中断”标记、5 个崩溃窗口恢复与部分失败重试（S18–S21 核心）        |
| Wave 2（合流） | `B7c` | GPT-6.2 Sol high | 基于 `B7a`+`B7b` 合流分支：`apps/server/src/exodus/rooms/context/` 与 `apps/server/src/exodus/rooms/worker/`   | Room 历史材料接入 B4 公共装配（零翻页/入群模型调用）、对接 B8 `work.startWorker` 与挂载变更回交重验、完成 S11/S14/S18–S22/S31 联调验收                      |

## 验收

- S18：无 `@` 只投 Coordinator，`@A @B` 只投两人。分别验证移除 Coordinator 未指定继任时命令被拒，以及 Coordinator 异常失效时无 `@` 发送报可处理错误。
- S19：A 忙 B 闲，一条用户消息两份 Delivery，B 开始、A 排队；让 B 失败后只重试 B。
- S20：五个崩溃窗口（提交前、提交后未派发、原生接受回执丢失、回执回写前、懒建线程后未派发）杀进程重开，均不盲重发、不丢正式消息。
- S21：先开始后完成的回复不重排，重连无重复，成员停止后其队列暂停。移除成员后阻止其下一次读取、发送、发表。回复已分配 `seq` 但未完成时移除作者，消息保留位置与已产生正文并标“已中断”，其他成员的下一次请求不带该正文。验证 Room 发起的 Worker 可在授权仍有效时贴回结果，工作接纳后挂载已变更时仅能从受限工作视图查看。
- S22：Alaya 关闭，正式历史按预算进入成员下一次请求（测试端点检查 payload）；打开 Room、翻页、加入成员时测试端点零请求。
- S14（Room 部分）：同 Bot 的 Room 与 Main 并行。
- S11（本卡关闭）：在 Room 中形成的习惯在 Main 与项目段中生效，项目 `AGENTS.md` 不重复注入。
- S31（Room 部分）：同一 Room 消息的各收件投递对应同一来源，可按授权分页读取。

## 完成记录

（待填写）

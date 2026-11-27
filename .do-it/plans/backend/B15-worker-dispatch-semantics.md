# B15 — Worker 派发、回报、提问路由、准入审批与 Automation 报告送达

| 状态    | 依赖  | 实现                                                                                              | 评审                                         |
| ------- | ----- | ------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| planned | B13R2 | AGY2 Hydrogen（合同与删除）+ Sol（回报与提问路由）+ AGY1 Hydrogen（送达）+ Grok（验收改写与门禁） | Astra 单评审一轮（队列、权限通道与因果红线） |

**规范**：[product](../../specs/product.md) D14、D18、D19、D22、D27；[conversations §3、§8、§10](../../specs/conversations.md#8-worker)；[architecture](../../specs/architecture.md) 权威域表的 Work 与 Automation 行、受控 Automation 执行。来源：F0 产品修订（2026-11-26）。

## 目标

后端行为与修订后的规范一致：

- Worker 与 Bot 身份分离，只能由 Bot 或 Automation/Workflow 派发；
- Bot 派发的 Worker 完成后回报派发 Bot；
- 任务细节提问先路由给派发 Bot，权限审批只认用户；
- 缺项目准入时，以阻塞式审批进入用户待处理；
- 用户明确要求被告知的 Automation 结果以署名报告送达，不启动回合。

## 范围内

1. **删除用户直接派发**：
   - 删除 `origin.initiator.kind = "user"`、`actor.kind === "user"` 的派发分支与 `grantProjectAccessOnConfirm`；
   - 删除 client-runtime `makeStartWorkerEnvelope` 中的用户用法，以及调试条中的对应入口；
   - WorkItem 会话起源只剩 `bot`。
2. **完成回报派发 Bot**：
   - Bot 派发的 Worker 不再强制 `completionWake: "never"`，改为复用原生 durable delegation 的完成唤醒（`always` 或 `settled_only`，在 Pre-flight 选定并记录理由）。
   - 父 Run 已结束时，在原会话该 Bot 的 binding 中排入系统起源的回报项，满足以下约束：
     - 同一 binding 上同时到达终态的多个 Worker 合并为一次回报；
     - 服从 `queuePause` 硬暂停，暂停期间只入队，用户"清空"时一并清除；
     - 继承原因果根，受递归、fan-out 与预算守卫约束；
     - 原会话已归档或负责 Bot 不可用时不回报。
   - Automation / Workflow 派发保持 `never`。
3. **提问路由**：
   - 运行时请求按通道区分，审批通道只认用户主体（保持不变）。
   - 提问通道在 Bot 派发时，先在原会话该 Bot 的上下文中请求回答。Bot 可以回答，也可以声明无法回答并升级给用户；Bot 的回答以 Bot 署名记录，永不作为执行许可，也不冒充用户。
   - Automation / Workflow 派发的提问直接交给用户。
4. **准入阻塞审批**：负责 Bot 缺目标项目准入时，派发不再只返回 `project_grant_required`，而是创建一条用户审批请求，并让派发停在等待状态：
   - 批准则授予持久准入并继续该派发；
   - 拒绝则以可区分的拒绝终止；
   - 主会话切项目缺准入时，复用同一审批类型。
5. **Automation 报告送达**：
   - Automation 策略增加"送达目标会话"，仅在用户明确要求被告知时设置；
   - 结果发表时，向目标会话写入署名为该 Automation 的报告（L1 卡片合同）；
   - 只送达、不启动回合、不唤醒任何 Bot，送达前按目标会话受众重验披露，不可披露时只留在受限工作视图；
   - 报告作为该会话的正式来源，可被 Bot 读取。
6. **验收改写**：按新语义改写 `acceptance.md` 的 S23（Worker 发起）、S24（Worker 不唤醒）、S25（界面已读），以及涉及 D19 的条目；删除专属于已删行为的测试。

## 范围外

- 前端界面（`F1f`）；会话阅读游标（`B16`）；原生编程线程退役（`B17`）。
- 多 Bot 共编与写租约（backlog §4）。

## 写入范围

- 派发与回报：`apps/server/src/work/`、`apps/server/src/execution/`（委派派发模块，原 `executionDispatch.ts`；及 `execution/engine/` 回报接纳，原 `messageAdmission.ts`）、`apps/server/src/transport/mcp/`（委派与控制工具，原 `delegation.ts` / `threadControl.ts`）。
- Automation 送达：`apps/server/src/automation/delivery/` 与 `apps/server/src/observation/`（报告事实写入与送达）、`apps/server/src/conversation/room/`（Room 回报的披露复核，原 `roomWorkerDisclosure.ts`）。
- 合同与客户端：`packages/contracts/src/{work,observation,automation,content}/`（显式导出 `@exodus/contracts/{work,observation,automation,content}`）、`packages/client-runtime/src/{work,observation,automation}/`（显式导出 `@exodus/client-runtime/{work,observation,automation}`）、`apps/web/src/exodus/debug/`（删除用户派发入口）。
- 单写者：SQLite 迁移（`apps/server/src/platform/sqlite/` 及 `apps/server/src/composition/` DDL 注册，对应 `work` 与 `observation`/`automation` 表变更）、`.do-it/plans/acceptance.md`。

## 分片与并行计划

| 波次           | 切片   | 模型          | 独占写入范围                                                                                                                 | 内容与自绿检查                                           |
| -------------- | ------ | ------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Wave 1（基座） | `B15a` | AGY2 Hydrogen | 合同、迁移、用户派发删除                                                                                                     | 第 1 项与第 2、4、5 项所需的合同与表；旧用户派发测试删除 |
| Wave 2（并行） | `B15b` | Sol           | `apps/server/src/work/`（回报）、`apps/server/src/execution/`（派发与 `engine/` 回报接纳）、`apps/server/src/transport/mcp/` | 第 2 项；真实 Pi 回报只出现一次，暂停时不启动            |
| Wave 2（并行） | `B15c` | Sol           | `apps/server/src/work/`（请求路由与回答路径）                                                                                | 第 3 项；审批通道由 Bot 回答被拒                         |
| Wave 2（并行） | `B15d` | AGY2 Hydrogen | `apps/server/src/work/` 准入段、主会话切项目的准入路径（`apps/server/src/conversation/main/`）                               | 第 4 项                                                  |
| Wave 2（并行） | `B15e` | AGY1 Hydrogen | `apps/server/src/automation/` 送达、`apps/server/src/observation/` 与 `content/` 报告 L1 合同的服务端                        | 第 5 项；送达零模型请求、披露拒绝留在受限视图            |
| Wave 3         | `B15f` | Grok          | `acceptance.md`、受影响测试                                                                                                  | 第 6 项与分层快门禁                                      |

`B15b` 与 `B15c` 都改 `apps/server/src/work/`：开工前按文件切分独占范围，或改为顺序执行。

## 关键事实与落点

- 原生委派支持 `completionWake` 取 `always`、`settled_only`、`never`（`packages/contracts/src/execution/`，原 `orchestration/v2/v2Delegation.ts:30`）。
- Exodus 目前在以下位置强制 `never`：`apps/server/src/work/`（原 `workReconciler.ts:153,375,502`）、`apps/server/src/execution/`（原 `executionDispatch.ts:158,166`）、`apps/server/src/transport/mcp/`（原 `delegation.ts:46,53,271` 与 `threadControl.ts:260`）。
- 用户派发与一步授予：`apps/server/src/work/`（原 `workAdmission.ts:69,525,592,648` 与 `workService.ts:85,95,152`）；回答入口为 `WorkService.answerRuntimeRequest`（原 `workService.ts:175`）。
- 模型类 Automation 必须有 `responsibleBotId`（`packages/contracts/src/automation/`，原 `observation/observation.ts:223`）；投递渠道 `notification_view / worker_execution / deterministic_execution` 位于 `apps/server/src/automation/`（原 `observationExecution.ts` 与 `observationStore.ts`）。
- 开工前出 1 页核心算法拆解，交用户确认：说明回报项如何进入原生 FIFO 而不另建队列，如何合并，如何与 `queuePause` 版本交互。

## 验收

- **真实边界**：固定 Pi 1.6.0，使用本地可编程模型端点。
  - **派发与回报**：
    - Bot 派发的 Worker 完成后，原会话恰好出现一次 Bot 回报回合；
    - 两个 Worker 同时完成合并为一次；
    - 该 binding 暂停时回报入队不启动，"清空"后消失；
    - Automation 派发零 Bot 请求。
  - **提问与审批**：
    - 提问先由派发 Bot 回答并署名；
    - 由 Bot 回答审批通道被拒；
    - 缺准入时派发停在审批，批准后继续，拒绝可区分。
  - **报告送达**：Automation 报告零模型请求送达；披露被拒时只留在受限视图。
  - **入口**：用户派发命令已不存在。
- 分层快门禁，加核心红线烟测；改写后的 S23–S25 通过。

## 完成记录

（待填写）

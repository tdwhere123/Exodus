# B11 — 生命周期、屏障与恢复收敛

| 状态 | 依赖        | 实现                                       | 评审                             |
| ---- | ----------- | ------------------------------------------ | -------------------------------- |
| done | B5–B10, B12 | AGY1 Hydrogen + Sol（五片 + 6 项红线修复） | Astra 单评审一轮 + 6 P1 实测收口 |

**规范**：[architecture §11](../../specs/architecture.md#11-停止恢复与生命周期)、[architecture §4](../../specs/architecture.md#4-状态域与环境观察六分离)、[conversations §1](../../specs/conversations.md#1-bot-与创建)；产品决定 D27、D28。

## 目标

持久 Bot 的生命周期与底层进程及共享环境订阅正交解耦：Bot 可安全归档、恢复与断点续清永久删除（仅停清该 Bot 专属订阅与执行规则，不误杀共享环境观察）；服务崩溃或重启后按单一可审计的 5 步顺序恢复屏障、环境游标（含三态覆盖区间）与执行对账，不伪造活跃状态、不默认补发离线旧唤醒、不残留幽灵触发器。

## 范围内（功能与局部架构重整）

- **归档影响面检查与环境订阅-执行分离**：
  - 归档前原子检查：担任的 Room Coordinator、未完结 `WorkItem`、待处理 `RecipientDelivery`、经 `B12` 登记由该 Bot 负责的执行规则或专属订阅，以及是否为主 Bot。
  - 若存在其他活跃 Bot 而未指定主 Bot 继任，或仍担任 Room Coordinator / 有未处置阻塞项时拒绝归档并返回精确待办；**若该主 Bot 已是唯一活跃 Bot 且无阻塞项，则允许归档并回到首次创建引导态**（对齐 [conversations §1](../../specs/conversations.md#1-bot-与创建)）。
  - 归档生效后全命令入口拒收该 Bot 新请求，该 Bot 专属订阅及其在共享订阅上的执行规则全部静默暂停；**独立采集凭据仍有效的用户/项目共享环境订阅继续运行**（若采集凭据/项目准入本身被撤，则停止对应采集）。
- **身份恢复**：恢复身份可用，不自动夺回主 Bot 或 Coordinator，不复活已取消投递与工作，不自动重开已暂停的执行规则（零意外模型唤醒）。
- **永久删除与断点续清屏障**：先在单事务立下不可逆删除屏障（即时阻断一切入口与发送屏障），再按持久清理进度表分项幂等续清：私聊段底层线程、Pi session 文件、人格版本（`B4` 接口）、头像、受管附件/`html_render` 附件/`exodus_ui` 视图（`B10` 接口）、执行快照，以及该 Bot 专属订阅和其在共享订阅上的执行规则/待派发效果（`B12` 接口，保留共享环境观察本身）。Room 正式消息保留墓碑，用户外部项目文件绝不触碰。
- **启动恢复链路收敛重整（局部重整，含三态环境同步与副作用门禁）**：
  - 严格固定为 **5 步启动顺序**：① **在启动 `EffectOutbox`、`Scheduler`、环境同步 Reactor 与延续服务之前**先装载删除/撤权/取消屏障 → ② 核实 provider session、原生 Run、outbox/receipt，并恢复环境订阅 `DueHint` 与持久游标（按区间如实记账 `full_catchup / latest_snapshot / history_gap`；离线期间旧事件默认只补事实与视图，仅显式允许补做、未过期、当前权限有效且原回执确认未执行的规则才可派发） → ③ 对账 Delivery、Attempt、结果与未完结清理任务 → ④ 可安全继续的沿原生路径恢复，需重做的显式建新 Attempt，副作用未知的保持 `unknown` 待核实 → ⑤ 客户端先拉快照再续流。
  - 活跃进程内的临时审批回调在进程丢失/重启后统一投影为“已失效”。
- **空闲 Pi 会话进程池内存治理（局部重整，与 `B6` 空闲压缩协同）**：
  - 在 `ProviderSessionManager` 收敛本机温热空闲 Pi 子进程上限，显著缩短已结算后台 `Worker` 与环境规则会话的空闲卸载 TTL；结合 `HostResources`（`MemAvailable`/cgroup）低内存水位优先淘汰**非待压缩**的 LRU 空闲会话，绝不中断活跃 Run 或进行中的 `B6` 空闲压缩（仅当极端低内存必须卸载待压缩空闲会话时跳过该次可选压缩，依赖磁盘 session 文件无损恢复）。

## 范围外（零兼容与旧壳边界）

- **本卡直接替换删除（零兼容）**：删除在屏障装载前抢跑派发、对 `unknown` 盲目重试或复活已过期临时审批的旧启动/恢复路径；调用 `B4`/`B10`/`B12` 各自清理接口而不越权重复实现。
- **暂不动 / 归属他卡**：生命周期管理前端界面（`F1`）；单会话内即时停止与队列暂停（`B5`、`B7`、`B8` 已落地）；历史迁移压平与死驱动分支清理已前置至 `B4R4`。

## 写入范围

`apps/server/src/exodus/{lifecycle,recovery}/`、`apps/server/src/orchestration-v2/projection/queries/recoveryQueries.ts`、`apps/server/src/orchestration-v2/reactions/ProviderRuntimeRecoveryService.ts`、`apps/server/src/orchestration-v2/sessions/ProviderSessionManager.ts`（空闲进程池上限与低内存卸载）、`apps/server/src/orchestration-v2/runtimeLayer.ts` / `apps/server/src/server.ts` / `Scheduler` 启动顺序接线、生命周期与清理进度迁移（`apps/server/src/persistence/Migrations.ts`）、Exodus 生命周期与恢复合同（`packages/contracts/src/exodus/`）、`packages/client-runtime/src/exodus/{lifecycle,recovery}/`。调用 `B4`、`B10`、`B12` 暴露接口。**路径已按 `B4R2`/`B4R3` 刷新，开工前执行 Pre-flight 模块重审。**

## 分片与并行计划（单切片 15–25 分钟自绿预算）

| 波次                 | 切片              | 模型                                            | 独占写入范围                                                                                                                                                                                     | 负责内容与独立自绿检查                                                                                                                                                                                              |
| -------------------- | ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行顺序组） | `B11a`（`a1→a2`） | `a1` AGY2 Hydrogen xhigh；`a2` GPT-6.2 Sol high | `apps/server/src/exodus/lifecycle/`、生命周期与清理进度迁移、Exodus 生命周期合同、`packages/client-runtime/src/exodus/lifecycle/`                                                                | `a1` 可恢复归档影响面检查（含唯一活跃主 Bot 回首次创建）与归档/恢复屏障；`a2` 永久删除不可逆屏障、分项断点续清（区分专属订阅清理与共享订阅规则解绑）及 Room 墓碑（S30 存储/服务层）                                 |
| Wave 1（并行）       | `B11b`（`b1→b2`） | `b1` GPT-6.2 Sol high；`b2` AGY2 Hydrogen xhigh | `b1`：`apps/server/src/exodus/recovery/`、`ProviderRuntimeRecoveryService`、`packages/client-runtime/src/exodus/recovery/`；`b2`：`ProviderSessionManager` 空闲卸载与 `HostResources` 低水位回收 | `b1` 原生 session/receipt/Attempt 对账、环境订阅三态区间恢复与离线默认零唤醒、取消防复活、失效审批与快照续流；`b2` 温热 Pi 进程上限、Worker 快速卸载与低内存优先淘汰非待压缩会话（保护活跃 Run 与进行中 `B6` 压缩） |
| Wave 2（合流顺序组） | `B11c`（`c1→c2`） | GPT-6.2 Sol high                                | 基于 `B11a`+`B11b` 合流分支及服务端启动根装配                                                                                                                                                    | `c1` 在持久屏障与根启动装配就位后，先实测证明“步骤 ① 屏障早于生产 outbox、`Scheduler` 与环境同步 Reactor 生效”；`c2` 再接入可继续执行的恢复派发与 `B4`/`B10`/`B12` 跨进程续清联调，闭合 **S26、S29、S30**           |

## 关键事实与落点

- **卡前核心算法审视（开工前 1 页拆解给用户确认）**：审视 `ProviderRuntimeRecoveryService` 恢复编排与 `ProviderSessionManager` 空闲 Pi 进程池 LRU + 内存水位回收策略，去掉 T3 偏重保活逻辑并确保与 `B6` 空闲压缩协同简洁无冲突。
- 生产启动顺序证明必须在 `B11c1` 先行通过，之后 `B11c2` 才开放可继续工作的恢复派发，杜绝启动竞态期放行已归档/已撤权规则。

## 验收

- **评审聚焦与分层快门禁（3–5 分钟，不跑全仓旧测试）**：单评审一轮红线快检聚焦真实生产 5 步启动顺序与断点续清、`unknown` 效应保持待对账、有效共享订阅与外部项目文件零误伤、内存回收保护活跃 Run 与进行中压缩；合并前跑通静态快检 + 生命周期/恢复定向测试 + 核心 Pi 安全红线烟测。
- **S26（本卡最终关闭）**、**S29**（含跨重启三态同步覆盖区间如实记录与离线旧事件默认零补发唤醒）、**S30**（含多 Bot 未继任阻断、唯一活跃主 Bot 回首次创建、断点续清、该 Bot 执行规则零残留且独立有效共享环境订阅持续工作）全部通过。

## 完成记录

- **合流与收口提交**：`a4e31bd7`（含 `B11a1` `ee1bcbc8`、`B11b1` `6da1bdf3`、`B11a2` `f053fcfd`、`B11b2` `aeb17df0`、`B11c` `00fd0604` 及 Astra 单评审一轮红线快检全部 6 项 P1 + 1 项 P2 实测收口）。
- **核心落地**：
  - `012_ExodusLifecycleAndCleanup.ts`（`exodus_bot_deletion_jobs`、`exodus_bot_deletion_steps`）、`packages/contracts/src/exodus/lifecycle/`、`apps/server/src/exodus/lifecycle/`、`packages/client-runtime/src/exodus/lifecycle/`：原子归档影响检查（Room Coordinator、未完结 `WorkItem`、待处理 `RecipientDelivery`、主 Bot 继任；唯一活跃主 Bot 无阻塞归档退回首次创建引导态）、归档屏障即时阻断与静默暂停专属订阅/规则（共享观察不断）、安全恢复绝不夺回主 Bot/Coordinator 或重开规则、单事务不可逆永久删除屏障（同步取消未启动工作与待派发效果、保留在途派发走未知对账）及 8 步幂等断点续清（调用 `B4` 人格清理、`B10` 富内容/HTML 附件清理、`B12` 观察规则清理，清 Room 执行快照以释放人格引用、严格按 `baseDir/pi/agent/sessions` 与 `stateDir` 规范边界清理 Pi 会话与头像，保留 Room 墓碑、`PRAGMA foreign_key_check` 为空、零误伤共享观察/他 Bot/外部用户项目文件）。
  - `apps/server/src/exodus/recovery/`、`ProviderRuntimeRecoveryService.ts`、`EffectOutbox.ts`、`serverRuntimeStartup.ts`、`server.ts`、`runtimeLayer.ts`、`WorkReconciler.ts`、`ScheduledTaskService.ts`、`PullRequest{Sync,Watch}Reactor.ts`、`WorkflowRuntime.ts`、`ProviderContinuationService.ts`、`IdleCompactionService.ts`、`packages/client-runtime/src/exodus/recovery/`：严格 5 步启动顺序（Step ① 装载持久屏障并仅取消非清理类被阻断效果，放行 `scheduled-tasks.cleanup` 等幂等收尾效果；`EffectWorker`、`WorkReconciler`、`Scheduler`、PR Reactors、`WorkflowRuntime`、`ProviderContinuationService`、`IdleCompactionService` 全部门控于屏障之后；Step ② 对账原生会话/回执、使临时进程内审批及受阻线程请求失效为 `expired` 同时保留非受阻持久 `user_input` 提问转 `message`、恢复三态观察游标并默认零离线唤醒且对账 `unknown` 唤醒回执；Step ③ Room/Work/未完结删除任务断点续清；Step ④ 不盲目重发 `unknown` Exodus 效应；Step ⑤ 客户端先拉快照再续流）。
  - `apps/server/src/orchestration-v2/sessions/{idleSessionPool,ProviderSessionManager}.ts`：本机温热空闲 Pi 上限（默认 4）、Worker 与观察规则更短空闲 TTL、`HostResources` 低内存 LRU 优先淘汰非待压缩空闲会话（仅极端低内存才跳过可选压缩，绝不中断活跃 Run 或进行中 `B6` 空闲压缩）。
- **协调者分层快门禁验证（`a4e31bd7`，空 `HOME` 隔离 + 固定 Pi `1.6.0`）**：
  - 全部 23 个生命周期/恢复/工作/会话/启动/outbox/接纳与真实 Pi 测试文件 **207/207** 通过（含 `lifecycleRecovery.integration.test.ts`、`workerExecution.integration.test.ts`、`piIdleCompaction.integration.test.ts`、`CommandAdmission.test.ts`、`ProviderSessionManager.test.ts` 81/81、`idleSessionPool.test.ts`、`permanentDeletion.test.ts`、`archiveLifecycle.test.ts`、`recovery.test.ts`）。
  - `pnpm typecheck` **28/28** 通过；`pnpm lint` **0 errors**（6,999 文件）；`pnpm check:structure` **PASS**（7,008 文件 / 28 包，`errors=0 staleRatchets=0`）；`pnpm run knip:check` **3/3**（0 issues）。
  - 正式关闭 **S26、S29、S30**。

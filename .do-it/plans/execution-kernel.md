# 专项 · 执行内核替换与旧引擎退役

**目标。** 按[架构 §1.1、§2、§5、§7](../specs/architecture.md#2-权威拓扑与正交边界)彻底退役继承自 T3 的 `execution/engine`，不保留旧引擎、双投影或包装层。Main、Room、Fork、Worker 只组合同一个 Exodus 执行内核：唯一 binding FIFO、Run 顺序、D22 停止与暂停、单一命令回执、`exodus_effect_outbox` 和单一领域投影流。Pi 继续拥有会话树、工具循环和压缩，隔离进程与预加载护栏不降级。

**完成标准。**

- 删除 `apps/server/src/execution/engine/` 和 `packages/client-runtime/src/execution/engine/`，同批删除对应测试、导出与结构守卫例外。
- 按[架构 §5](../specs/architecture.md#5-持久化010-压平基线与接纳)收敛表：`exodus_domain_events` 取代 `orchestration_events`，`exodus_effect_outbox` 取代 `orchestration_v2_effect_outbox`，合并 `orchestration_command_receipts`。删除 22 张 `orchestration_v2_projection_*` 影子与 FTS 表及 11 个引擎触发器。
- `AgentRuntimeProtocol` 收窄到 10 项原语、9 种事件、4 个宿主端口，不再把运行时事件转回 T3 V2 概念。
- [验收场景](acceptance.md) S01–S37 在新实现上重新取证，真实 Pi 边界覆盖成功与拒绝、撤权、恢复。

## 现状（基线 `4d89d3387`）

| 项                    | 实测                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 服务端引擎源码        | 约 8.1 万行：`commands` 2.27 万、`projection` 1.23 万、`sessions` 0.84 万、`execution` 0.73 万、`threads` 0.71 万、`reactions` 0.53 万，其余共约 1.8 万 |
| 引擎测试              | 服务端约 11.4 万行，client-runtime 约 1.4 万行                                                                                                          |
| client-runtime 双投影 | `execution/engine` 约 1.56 万行，Web 经 `@exodus/client-runtime/execution` 消费                                                                         |
| 运行时适配            | `AgentRuntimeProtocol.ts` 640 行（目标 350–450）；`providers/core` 约 5.7k 行，`execution/provider` 约 4.5k 行                                          |
| 引擎外依赖            | 服务端引擎外有 103 个文件导入引擎；约 73 个引擎、transport 与迁移之外的文件直接用 SQL 读写 `orchestration_*` 表                                         |
| 事件日志              | 4 个模块各自 INSERT `orchestration_events` 并自算 `stream_version`，`bot/lifecycle/deletionResources.ts` 另有 UPDATE                                    |
| 命令回执              | `orchestration_command_receipts` 与 `exodus_command_receipts` 并存，`protocol/command/EvidenceQuery.ts` 需要联表                                        |
| Worker 生命周期       | `work/attempt/workReconciler.ts` 同时读引擎 subagent 投影并调用 `requestDelegatedTask`，靠对账对齐两套状态                                              |
| 恢复                  | 引擎自有约 5.8k 行重启与恢复逻辑，产品层另有 Work、Room 对账、`nativeEffectRecovery` 与 `startupBarriers`；重试是否跨层叠加未核实                       |
| 共享装配              | `composition/runtime/runtimeLayer.ts` 799 行，紧贴 800 行上限，含 38 处引擎导入                                                                         |

## 执行规则

- 每张卡迁完最后一个消费者后，同批删除旧路径、导出、表、测试与守卫例外。不写包装旧引擎的适配层。确需短期桥接时写明消费者与移除卡，且与新实现共用同一权威。
- `Migrations.ts`、`packages/contracts` 导出、`runtimeLayer.ts`、`repository-structure-policy.json`、`package.json` 与 `pnpm-lock.yaml` 由协调者串行合入，并行卡不同时修改。
- 跨 SQLite、Outbox、Pi 运行时或权限边界的卡至少有一项真实边界检查，同时覆盖成功和拒绝、撤权或恢复。重型检查按[仓库规则](../../AGENTS.md)交协调者在远端串行执行。
- 每卡交付源码与测试的增删行数、删除清单、复跑命令、实测结果和 `NOT_VERIFIED` 项。

## 工作卡

| 卡                      | 交付                                                                                                                                                                                                                                                                        | 回归场景                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| K0 · 盘点与守卫         | 列出引擎每个入口、调用者、状态所有者和目标归属，写回本文件。把现有 27 条迁移压回单一基线并更换格式标识，验证新建库、旧库拒绝和旧备份拒绝。结构守卫禁止新增引擎外导入和 `orchestration_*` 裸 SQL，把 `exodus` 加入禁用目录名，修正失效的 `scheduledTaskContractBridges` 范围 | 结构守卫、S01、S55      |
| K1 · 单一事件日志       | 所有写入经同一个 append 所有者，删除 5 处内联写入，再按规范更名为 `exodus_domain_events`。验证并发追加的序号、事务内原子性、投影重同步与崩溃重开                                                                                                                            | S04、S29、S31           |
| K2 · 单一命令回执       | 引擎回执并入 `exodus_command_receipts`，Room 投递、Work 提问回答与原生效果恢复只读产品回执，`EvidenceQuery` 不再联表                                                                                                                                                        | S04、S20、S26           |
| K3 · 单一 Outbox 与恢复 | `exodus_effect_outbox` 取代引擎 Outbox。引擎恢复与产品恢复合成一条启动顺序，按 `outcome_code` 分类，未知先对账，任何层不叠加重试                                                                                                                                            | S20、S26、S29           |
| K4 · 执行内核           | 新内核拥有 binding FIFO、Run 顺序、插话、停止与队列暂停，以及 `exodus_runs`、`exodus_runtime_interactions`、`exodus_messages`。Main、Room、Fork 从 `ThreadManagementService` / `OrchestratorV2` 切到内核                                                                    | S06–S09、S13–S22、S27   |
| K5 · Worker 生命周期    | WorkAttempt 成为唯一所有者，委派只保留内核派发原语，删除 subagent 投影和两套状态间的对账                                                                                                                                                                                    | S23–S26、S42            |
| K6 · Runtime Protocol   | 按 10 原语、9 事件、4 端口收窄协议，删除到 V2 turn item 的桥接，同步缩减 `providers/core` 与 `execution/provider`                                                                                                                                                           | S03、S07、S08、S16、S37 |
| K7 · 单一投影           | 服务端只发领域投影流，`exodus_messages` FTS5 取代旧影子表与触发器。`ProjectionSnapshot` 从 transport 移到 `protocol/projection`。client-runtime 删除双投影，Web 与移动端同批改读领域投影                                                                                    | S17、S21、S29、S31      |
| K8 · 编码能力归位       | checkpoints、checkpoint diff、PR 同步、Issue 与 worktree 同步约 4.4k 行移入 `workspace/source-control`，作为按需激活的内置应用；`pullRequests/handlers.ts` 的编排下沉为服务，transport 只做解码、鉴权、单次调用和错误映射                                                   | S13、S38                |
| K9 · 删除与终验         | 删除引擎目录、旧线协议契约、退役测试与函数长度例外（其中 132 项在引擎内）。同一候选跑全量门禁、S01–S37 与真实 Pi 安全边界，复测 R7 基准                                                                                                                                     | S01–S37、R7             |

**顺序。** K0 先行。K1 与 K8 互不依赖，可并行。随后 K2 → K3 → K4 → K5 → K6 → K7 → K9 依次推进。K4 风险最高，开工前先在 K0 的消费者清单上确认切换步骤和回退点。前端 [Composer 状态与投影订阅](web-client.md)先收口到 client-runtime，K7 只替换 client-runtime 内部数据源。

## 已确认

- **库结构直接改单一基线。** 不保留现有开发数据库和旧备份。基线之后已追加的 26 条迁移（`releaseDatabaseFormat.ts` 清单 2–27）在 K0 先压回 `1_ExodusV010`，之后各卡的表结构变更直接写进基线，不再追加迁移。格式守卫只比对 `application_id` 与迁移记录的编号和名称，不比对表结构，所以压平时须同时更换 `RELEASE_APPLICATION_ID`，旧库与旧备份一律按不兼容拒绝，不静默改写。架构 §5 的“已压平至单一基线”随 K0 更新为实测状态。用户外部项目文件与凭据文件仍不触碰。
- **移动端同批迁移。** 移动端现在消费 `deriveThreadQueueWorkflowState` 等引擎投影，K7 与 Web 一起改读领域投影，不为移动端保留双投影。移动端改动按[移动端验证](../../.agents/skills/test-exodus-mobile/SKILL.md)取证，原生设备未跑时记 `NOT_VERIFIED`。

# B2 — 领域骨架、接纳与投影

| 状态        | 依赖 | 实现                                              | 评审                   |
| ----------- | ---- | ------------------------------------------------- | ---------------------- |
| in_progress | B0   | GPT-6.2 Sol high 基座 → Sol + Grok 4.6 xhigh 并行 | 双评审（Astra + Neon） |

**规范**：[architecture §1–§6](../../specs/architecture.md#1-运行结构与目录)、[architecture §10](../../specs/architecture.md#10-项目准入与来源授权)、[architecture §12](../../specs/architecture.md#12-alaya-二期合同)。

## 目标

Exodus 的身份、合同、表、业务回执、effect、领域投影与订阅就位，后续业务卡只需在上面加自己的命令与表。

## 范围内

- **合同**：品牌化 ID（`BotId`、`ConversationId`、`BindingId`、`RoomId`、`MessageId`、`DeliveryId`、`WorkItemId`、`WorkAttemptId`、`SourceId`、`AnchorId`）；[architecture §3](../../specs/architecture.md#3-领域对象与身份) 中对象的 Schema；命令信封（`requestId`、`expectedVersion`）；可区分的错误类型（配置不可用、目标失效、版本冲突、权限拒绝、结果未知、内部故障）；领域投影与游标。合同放在 `packages/contracts` 的独立子路径。
- **表与迁移**：`exodus_` 前缀的核心表：bots、bot_project_grants、conversations、execution_bindings（含当前新发送指针与版本）、source_refs，以及业务回执与生命周期屏障字段。Room、WorkItem、人格、章节等表由各自的卡新增（迁移串行）。
- **来源读取**：定义 `SourceReader` 合同，通过 `source_refs` 按 `sourceRef + revision` 分页读取正式正文，区分不存在、版本不符、已删除、无权限。B3 接入实时来源授权，B7 为同一 Room 消息的多份投递保留同一来源。
- **业务回执**：保存规范化请求摘要。同 `requestId` 同载荷返回原结果，异载荷返回冲突。T3 现有 receipt 只有 project/thread 两类、重复 `commandId` 直接取旧结果（`apps/server/src/persistence/OrchestrationCommandReceipts.ts:18`、`apps/server/src/orchestration-v2/EventSink.ts:788`）。
- **同事务提交**：领域记录、回执、领域事件/投影更新与 outbox effect 在同一个 `SqlClient` 事务内（`EventSink.ts:346`、`:846`）。事件读取当前按 project/thread 分流（`apps/server/src/persistence/OrchestrationEventStore.ts:248`），需加入 Exodus 领域事件的解码路径。
- **effect 基础**：在 `EffectOutbox` 注册 Exodus effect 类型与 owner（`apps/server/src/orchestration-v2/EffectOutbox.ts:195`），每个类型声明进程丢失后的恢复分类（`:144`）；派发类 effect 只等原生命令接纳，不占住同线程执行位置（`EffectWorker.ts:756`）。提供“稳定目标 ID → 提交后幂等创建 T3 thread → 派发”的通用模式，事务内不做 ThreadLaunch 与 I/O。
- **投影与订阅**：领域投影走 T3 同一连接的快照 + 增量流（`apps/server/src/ws.ts:1005`）与 WS 命令（`ws.ts:2023`）；重复事件按实体版本去重，游标过旧时回读快照。
- **开发期证据查询**：按 request/receipt/attempt 查询受限证据的只读 RPC，需认证，不暴露原始 prompt。
- **Alaya 关闭接口**：`ExperiencePort` 只定义供上下文装配使用的只读检索（二期作为一种动态材料接入 B4 的公共装配），`DisabledExperiencePort` 返回 `disabled`。关闭状态零进程、零工具、零积压。
- **生命周期屏障字段**：Bot 生命周期状态与删除屏障，供所有命令入口检查（行为在 B11 完成）。

## 范围外

- 任何业务流程：发送（B5）、Room（B7）、Worker（B8）等。
- 运行时冻结、工具策略、授权判定（B3）。
- 前端。

## 写入范围

`packages/contracts` 的 Exodus 合同子路径、`apps/server/src/exodus/`（persistence、domain 基础、effects、projections）、`apps/server/src/orchestration-v2/{EventSink,EffectOutbox,EffectWorker}.ts`、`apps/server/src/persistence/`、`apps/server/src/ws.ts`、`packages/client-runtime/src/exodus/`（订阅与命令基础）。共享合同与迁移在本卡期间独占。与 B1 并行时，不新增 workspace 包，不改 `package.json`、lockfile 或 `packages/contracts/src/settings.ts`。若需新增包导出，按共享文件规则由协调者排期。

## 分片与并行计划

| 波次           | 切片  | 模型             | 独占写入范围                                                                                                                                                                                                                      | 负责内容与交接                                                                                                                                                    |
| -------------- | ----- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（基座） | `B2a` | GPT-6.2 Sol high | `packages/contracts` Exodus 独立子路径、`apps/server/src/persistence/` Exodus 核心表迁移                                                                                                                                          | 落地全部品牌化 ID、领域对象/命令信封/错误域/投影游标 Schema、`SourceReader` 与 `ExperiencePort` 合同，以及 `exodus_*` 核心 SQLite 表与生命周期屏障字段            |
| Wave 2（并行） | `B2b` | GPT-6.2 Sol high | `apps/server/src/exodus/{persistence,admission,effects,sources}/`、`apps/server/src/orchestration-v2/{EventSink,EffectOutbox,EffectWorker}.ts`、`apps/server/src/persistence/OrchestrationEventStore.ts`、`apps/server/src/ws.ts` | 规范化请求摘要业务回执、同事务提交、Exodus 事件解码、EffectOutbox 恢复分类与稳定目标 ID 懒建线程模式、`SourceReader` 实现与 WS 快照/增量流接入（S04、S31 存储层） |
| Wave 2（并行） | `B2c` | Grok 4.6 xhigh   | `packages/client-runtime/src/exodus/`、`apps/server/src/exodus/experience/`、`apps/server/src/exodus/evidence/`                                                                                                                   | 客户端领域订阅/实体版本去重/游标过旧回读快照与测试、`DisabledExperiencePort` 与 S05 验证、开发期受限证据只读查询服务（不暴露原始 prompt）                         |

> 合流：协调者合并 `B2b` + `B2c` 并把 `B2c` 的证据只读查询挂载到 `ws.ts`（小接线），统一进入双评审。

## 验收

- S04：真实文件 SQLite 上的并发接纳测试；同键同载荷收敛、异载荷冲突；在“事务提交前 / 提交后 effect 未执行 / effect 执行中”杀进程重开，均可对账且不重复派发。
- S05：关闭时检索返回 `disabled`，零进程、零工具、零积压。
- S31（与 B3、B7 共同验收）：在 SQLite 上核对来源版本、分页及错误合同，实时授权和 Room 投递对应的来源由后续卡验证。
- 客户端订阅：断线重连、游标过旧回读快照、重复事件去重的测试。
- 在交付说明中列出 T3/Pi 核心改动与理由。

## 完成记录

- **已合入本地 `main`**（双评审通过，待同车道 B1 合入后补挂 `packages/client-runtime/package.json` `./exodus` 导出并跑独立全量门禁，门禁通过后置 `done`）：
  - `81412e2`（B2a）：`@t3tools/contracts/exodus` 独立合同子路径与 SQLite 迁移 `111_ExodusDomainFoundation.ts`。
  - `25f4331`（B2b）：`CommandAdmission` 规范化回执与同事务提交、Exodus 事件解码、`EffectOutbox`/`EffectWorker` 独立通道与懒建线程、`SourceReader`、WS 投影流与真实 `SIGKILL` 崩溃恢复实测。
  - `e481e2d`（B2c）+ `a2d8212`（合流接线）：客户端投影 reducer/订阅、`DisabledExperiencePort`、`EvidenceQuery` 挂载 `ws.ts`。
  - `456bdc3`（R1 修复）+ `c3fcade`（R2 修复）：补齐认证命令入口 `exodus.command.dispatch` 与 `createEnvironmentRpcCommand` 绑定、T3 监管流订阅（断线/空 EOF 退避恢复与游标续订）、防冒号碰撞复合键、keyset 分页一致快照、瘦身并改用只读索引与持久 T3 回执关联 `messageId` 的 `EvidenceQuery`、专用类型化 `attempt_id` 列、`exodus_source_refs` `STRICT, WITHOUT ROWID` 墓碑防线、Admission testkit 切 Pi。
- **双评审结论**：Astra R3 `APPROVE`（0 Critical/Major/Minor/Nit），Neon R3 `APPROVE`（0 Critical/Major/Minor）。
- **验证结果（提交 `c3fcade`，WSL2 Linux x64 / Node `26.13.1` / pnpm `12.14.0`）**：
  - `pnpm --filter @t3tools/contracts run typecheck`、`pnpm --filter @t3tools/client-runtime run typecheck`、`pnpm --filter t3 exec effect-tsgo tsrs --noEmit`：全部通过。
  - 定向测试（`--maxWorkers 2`）：`packages/contracts` `src/exodus/` **8/8 通过**；`packages/client-runtime` `src/exodus/` + `src/rpc/` **57/57 通过**；`apps/server` `src/exodus/`（含 S04 三断点真杀子进程恢复、S05、S31 存储层、EvidenceQuery 全生命周期与裁剪后查询、5 表分页快照）、`Migrations.test.ts`、`111_ExodusDomainFoundation.test.ts`、`ws.test.ts`、`RpcAuthorization.test.ts` **99/99 通过**。
  - `vp fmt --check` / `vp lint`（0 errors / 0 warnings）与串行 `vp run --concurrency-limit 1 knip:check`（3/3）均通过。
- **T3 核心改动台账**：已登记于 [`docs/handbook/fork-baseline.md`](../../../docs/handbook/fork-baseline.md)。
- **`NOT_VERIFIED` 与待收尾项**：
  - 全量门禁（`pnpm install` / `build` / `typecheck` / `lint` / `test`）：待 B1 合入后同车道合并执行一次独立全量门禁。
  - `packages/client-runtime/package.json` 的 `"./exodus"` 导出：因并行期间该 manifest 归 B1e，待 B1 合入 `main` 后一并补充。
  - S31 实时项目/Room 来源授权归 B3、Room 多份投递同来源归 B7；浏览器端真实 WS 套接字重连与 F1 React 消费归 F1/B13。

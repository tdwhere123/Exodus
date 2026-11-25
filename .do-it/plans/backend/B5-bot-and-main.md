# B5 — Bot、无项目去 ADE 化与 Main 发送/队列/停止

| 状态 | 依赖                          | 实现                                                            | 评审                                          |
| ---- | ----------------------------- | --------------------------------------------------------------- | --------------------------------------------- |
| done | B3, B4, B4R2, B4R3, B14, B4R4 | GPT-6.2 Sol high + AGY2/AGY1 Gemini 4 Hydrogen xhigh（a/b/c/d） | Astra 单评审一轮 + 8 项 P1 定向修复与实测收口 |

**规范**：[conversations §1](../../specs/conversations.md#1-bot-与创建)、[conversations §6](../../specs/conversations.md#6-发送队列插话与停止)、[architecture §1](../../specs/architecture.md#1-运行结构与目录)、[architecture §7](../../specs/architecture.md#7-pi-only-与执行适配)；产品决定 D01、D02、D22、D25、D27。

## 目标

用户能直接或经主 Bot 代建持久 Bot，在彻底摆脱 ADE 仓库假设的无项目或项目 Main 中自然连续聊天，并以单一清晰的状态流完成排队、插话与按版本停止。

## 范围内（功能与局部架构重整）

- **Bot 持久身份与命令**：创建（名称、头像/身份色、默认 Pi 实例/模型/Effort、可选人格种子）、改名、换头像、改默认模型、设为主 Bot。第一个 Bot 自动成为主 Bot。模型就绪状态投影（无可用模型时如实保存为未就绪，不伪造可聊状态）。
- **主 Bot 受限代建工具**：仅主 Bot 的非 Worker binding 可见可调；`sourceRef` 必须指向真实用户消息；支持批量并逐项返回真实成功/失败回执，“只重试失败项”不复制已成功项。定义批量创建结果 L1 卡片合同。
- **Bot Skills 配置合同**（[conversations §1](../../specs/conversations.md#1-bot-与创建)）：按稳定 Skill ID 存储启用/禁用（默认全部启用），仅用户命令可改；投影可用 Skills 列表（区分 Pi 全局与当前项目）；发送时将配置与当前执行项目可用 Skills 的交集冻结进 `ExecutionSnapshot.allowedSkillIds`，核实并记录 Pi 原生同名优先级。
- **单线程队列、插话与停止机制重整（局部重整，D22）**：
  - 在 `B4R2` 拆出的回合/队列决策模块与 `provider-pi` 队列退回模块上直接重整暂停状态流，**删除“下一次普通发送自动隐式解除 `queueHeld`”的旧分支**。
  - FIFO 无 Bot 全局锁；未开始纯文本项版本化编辑/取消与 claim 竞态以回执为准；插话绑定活动 Run 并沿用冻结配置（仅能原子移除原项时允许队列项转插话）。
  - 按版本停止指定 `runId` 后对应队列进入持久暂停，Pi `clear_queue` 清出的未消费插话退回暂停队列；暂停期间的新发送必须显式携带处置选择（继续后再发 / 清空后发送），断线重连保持暂停状态与暂停条数投影（供 `B7` 直接复用）。
- **无项目会话彻底去 ADE 化与 `ExodusRuntimeAdapter`（局部重整，D25）**：
  - 每个 Bot 一个 Main，首个 `bot_main` 段业务 `projectId = null`；`managed scratch` 严格封装在内部目录解析边界内。
  - 无项目会话运行期跳过 Git/VCS 状态广播、自动 fetch、PR 同步探针与 `WorkspaceSearchIndex` 文件索引实例化（同时保留真实项目检索与探针的正对照测试，并核验 `ResourceTelemetry` 在零订阅者时保持 `retainCount === 0` 休眠）。
  - `ExodusRuntimeAdapter`（与 `apps/server/src/exodus/runtime/` 衔接）解析目标 Bot 与当前段 → 校验生命周期屏障与模型就绪 → 冻结 `ExecutionSnapshot` → 以稳定 `requestId` 提交。Main 中改模型/Effort 更新 Bot 默认配置，仅影响后续新接纳请求。

## 范围外（零兼容与旧壳边界）

- **本卡直接替换删除（不留旧分支/旧测试）**：删除“下一次普通发送自动隐式解除 `queueHeld`”、旧文本归并插话恢复逻辑及无项目 Main 路径上的强制 ADE 仓库探测假设；保留真实项目 Git/检索正对照与内部 `managed scratch` 目录封装。
- **暂不动 / 归属他卡**：桌面/安装器/更新器及前端队列界面（`F1`）；切项目、换段、章节、空闲压缩与交接（`B6`）；Room（`B7`）、Worker（`B8`）、Fork（`B9`）；归档/恢复/永久删除完整编排（`B11`；本卡仅检查生命周期屏障）；通用环境观察改造（`B12`）。

## 写入范围

`apps/server/src/exodus/{bots,main,runtime}/`、`packages/contracts/src/orchestration/v2/{v2ExecutionCommands,v2RunRecords,v2Events,orchestrationV2}.ts` 与 `packages/contracts/src/transport/rpc/rpcExecution.ts`（`run.interrupt` / 队列暂停与新发送处置契约及稳定队列项回执身份）、`apps/server/src/orchestration-v2/commands/execution/{messageAdmission,messageDispatchPlanning,queueMutations,queuedRunStart,steerDispatch}.ts`、`apps/server/src/orchestration-v2/commands/stop/runInterrupt.ts`、`apps/server/src/orchestration-v2/policy/QueuedRunOrder.ts`、无项目 VCS/PR 旁路点（`apps/server/src/orchestration-v2/reactions/PullRequestSyncReactor.ts`、`apps/server/src/orchestration-v2/projects/RuntimePolicy.ts`、`apps/server/src/git/`）、`apps/server/src/workspace/WorkspaceSearchIndex.ts`（按需驻留守卫与测试）、`apps/server/src/resourceTelemetry/ResourceTelemetry.ts`（无订阅者 `retainCount === 0` 休眠验证范围）、`packages/provider-pi/src/server/{execution/promptLifecycle,protocol/commands}.ts`（未消费插话退回模块）、Bot 相关迁移（`apps/server/src/persistence/Migrations.ts` 单写者领取）、声明式 MCP toolkit 清单（`apps/server/src/exodus/mcp/`）、Exodus Bot/Main 合同（`packages/contracts/src/exodus/`）与 `packages/client-runtime/src/exodus/{bots,main}/`。**路径已按 `B4R2`/`B4R3` 合入结果刷新，派发前执行 Pre-flight 模块重审。**

## 分片与并行计划（单切片 15–25 分钟自绿预算）

| 波次                 | 切片             | 模型                | 独占写入范围                                                                                                                                                                                                                                                                                                                                                         | 负责内容与独立自绿检查                                                                                                                                                                                                             |
| -------------------- | ---------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行）       | `B5a`            | AGY2 Hydrogen xhigh | `apps/server/src/exodus/bots/`、Bot 迁移、Exodus Bot/Skills/批量代建卡片合同、`packages/client-runtime/src/exodus/bots/`                                                                                                                                                                                                                                             | Bot CRUD 与默认主 Bot、未就绪模型投影、主 Bot 批量代建服务方法（只重试失败项）、用户 Skills 配置与可用列表投影（S12 存储/服务层）                                                                                                  |
| Wave 1（并行顺序组） | `B5b`（`b1→b2`） | GPT-6.2 Sol high    | `packages/contracts/src/orchestration/v2/{v2ExecutionCommands,v2RunRecords,v2Events,orchestrationV2}.ts`、`packages/contracts/src/transport/rpc/rpcExecution.ts`、`apps/server/src/orchestration-v2/{commands/execution,commands/stop/runInterrupt.ts,policy/QueuedRunOrder.ts}`、`packages/provider-pi/src/server/{execution/promptLifecycle,protocol/commands}.ts` | `b1` 先落地版本化暂停、稳定队列项回执身份、新发送显式处置选择与编辑/claim 竞态；`b2` 再接通 Pi `clear_queue` 未消费插话退回暂停队列（替代旧文本归并提示）                                                                          |
| Wave 2（基于 `a+b`） | `B5c`（`c1→c2`） | AGY2 Hydrogen xhigh | `apps/server/src/exodus/{main,runtime}/`、`apps/server/src/orchestration-v2/{reactions/PullRequestSyncReactor,projects/RuntimePolicy}.ts`、`apps/server/src/{git,workspace,resourceTelemetry}/`、`packages/client-runtime/src/exodus/main/`                                                                                                                          | `c1` `ExodusRuntimeAdapter`、懒建 Main 段与冻结快照/队列对接；`c2` 无项目会话零 Git/VCS/PR 探针、零 `WorkspaceSearchIndex` 实例化（仅项目检索打开时按需加载）与无订阅者 `ResourceTelemetry`（`retainCount === 0`）休眠（含正对照） |
| Wave 3（基于 `B5c`） | `B5d`            | GPT-6.2 Sol high    | `apps/server/src/exodus/mcp/` 声明式 MCP toolkit 清单与根装配                                                                                                                                                                                                                                                                                                        | 挂载主 Bot 批量代建 MCP 工具（严格校验主 Bot 非 Worker binding 与真实用户 `sourceRef`），串联闭合 S06、S12、S13、S14（Main）、S34（Main）                                                                                          |

## 关键事实与落点

- **卡前核心算法审视（开工前 1 页拆解给用户确认）**：核查 `messageAdmission`/`QueuedRunOrder`/`steerDispatch`/`runInterrupt` 中哪些 T3 队列/插话分支可直接简化重写为纯 FIFO + 显式暂停处置，不背 T3 旧状态机包袱。
- 先在 `B5b` 把持久暂停状态与恢复做稳，再接 Pi `clear_queue` 未消费项退回，避免两处状态同时漂移。
- `apps/server/src/exodus/runtime/` 明确归 `B5c` 独占修改，不与其他切片交叉。

## 验收

- **评审聚焦与分层快门禁（3–5 分钟，不跑全仓旧测试）**：单评审一轮红线快检聚焦真实 Pi 停止 → 未消费插话退回 → 持久暂停 → 显式处置（含重连与编辑/claim 竞态）、无项目零探针/零索引（带授权项目正对照）、冻结快照与越权代建拒绝，以及旧隐式续队/文本归并分支已删净；合并前跑通静态快检 + 本卡定向与核心 Pi 安全红线烟测。
- **S06（本卡关闭）**：在真实 Main 队列验证排队期间修改默认模型与人格后，各排队项严格按接纳时冻结快照执行。
- **S12**：用户直接创建；主 Bot 批量代建失败项可单独重试且不复制成功项；无可用模型保存为未就绪；非主 Bot、Worker、缺 `sourceRef` 或非真实用户消息代建均被拒；无 Bot 私下互开会话命令。
- **S13**：真实 Pi + 测试端点验证无项目 Main 全程零 Git/VCS 状态、零 PR 探针、零 `WorkspaceSearchIndex` 实例化，且无订阅者时 `ResourceTelemetry` 保持休眠（有项目/有检索订阅模式正对照正常）；停止只作用于指定 Run，未消费插话退回暂停队列，无显式选择的新发送被拒，“继续后再发”与“清空后发送”准确，编辑与 claim 竞态一致。
- **S14（Main 部分）** 与 **S34（配置存储与 Main 路径；完整 S34 待 B7/B8/B9 齐备后关闭）** 通过。

## 完成记录

- **关键提交（本地 `main`）**：
  - `54d12d2f`（`B5a`）：落地迁移 `004_BotSkillsConfig.ts`（`exodus_bot_skill_configs`、`exodus_bot_batches`、`exodus_bot_batch_items` 与防复写触发器）、`BotService` CRUD/默认主 Bot/诚实模型就绪投影、主 Bot 受限批量代建保存点与只重试失败项、Pi 1.6.0 同名技能优先级（项目先于全局且禁用胜者不暴露被遮蔽项）及 `client-runtime/exodus/bots`。
  - `fa0e7ed2`（`B5b1`）：删去隐式自动释放 `queueHeld`、队列重排、插话改模型与跨 Run 停止扇出旧分支；实现线程级版本化 `user_stop` 持久暂停（含 0 排队项与重连/回执重放保持）、显式处置选择（`resume_then_send` / `clear_and_send`）、版本化编辑/取消/转插话与 claim 竞态、`reconcileSteerClear` 宿主契约。
  - `051bd094`（`B5b2`）：删去 Pi 适配器扁平文本提示与失败转 `[]` 旧分支，实现 `steering`/`followUp` 双道精准未消费插话 ID 退回并接通 `EffectWorkerSteerClear` -> `reconcileSteerClear`（真实 Pi 含附件保真端到端实测）。
  - `1e47de85`（`B5c1`）：实现 `ExodusRuntimeAdapter`、`MainService`、懒建无项目 `bot_main` 段（业务 `projectId = null`）、冻结快照/人格/Skills 准入、`main.updateModel` 不改已排队快照与真实 Pi `S06` 集成实测。
  - `5a34ee1e`（`B5c2`）：在 `RuntimePolicy`、`RunExecutionService`、`RunFinalizationService`、`PullRequestSyncReactor`、`git/`、`WorkspaceSearchIndex` 与 `ResourceTelemetry` 落实无项目 Main 全链路去 ADE 化（含授权项目与订阅者正对照）。
  - `2b9d2e84`（`B5d`）：挂载 `exodus_create_bots` 声明式 MCP 工具（仅活跃主 Bot 非 Worker binding 可见可调且严格校验真实用户 `sourceRef`）、补齐 Main 生产态 `exodus_source_refs` 原子写入与 `EventSink` 编辑版本递增、`ProviderTurnStartService` 真实 Pi 技能发现与根层装配，实测闭合 `S12`、`S14(Main)`、`S34(Main)`。
  - `599b8e53` & `a4ffbe79`（Astra 单评审一轮 8 项 P1 全闭环）：绑定 Main 未消费插话克隆冻结快照退回、`clear_queue` 超时持久化 `unknown` 可解防死锁、原生压缩期 `heldPrompts` 纳入退回、`heldQueueDisposition` 绑定 `expectedPauseVersion`、Main 队列变更崩溃重放先查原生回执、改 Bot 默认模型不误拦健康活动 Run 插话、技能发现失败 fail-closed 防静默丢技能、`VcsStatusBroadcaster` 对无项目/scratch 路径零广播零轮询。
- **分层快门禁与实测收口**：
  - `pnpm typecheck`（28/28）、`pnpm lint`（0 errors）、`pnpm check:structure`（`errors=0 staleRatchets=0`）、`knip:check:{files,exports}`（0 问题）全部通过。
  - 空 `HOME` 隔离 + 固定 Pi 1.6.0 + `localModelEndpoint` 实测：`contracts`（3 套件）、`client-runtime`（3 套件）、`provider-pi/adapter.test.ts`、以及服务端 20/20 套件 316/316 测试全部通过（关闭 **S06**、**S12**、**S13**，交付 **S14 Main** 与 **S34 Main** 子证据）。
  - `NOT_VERIFIED`：全仓 2.5 万条旧测试与 Web/Mobile 界面（留待 `B13` / `F1`）。

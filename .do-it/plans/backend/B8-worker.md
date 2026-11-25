# B8 — Worker、子执行解耦与完成零唤醒

| 状态    | 依赖 | 实现                                                        | 评审                                      |
| ------- | ---- | ----------------------------------------------------------- | ----------------------------------------- |
| planned | B5   | AGY2 Gemini 4 Hydrogen xhigh + GPT-6.2 Sol high（三波四片） | 单评审一轮（Astra，零唤醒与权限红线快检） |

**规范**：[conversations §8](../../specs/conversations.md#8-worker)、[conversations §10](../../specs/conversations.md#10-workitem-与结果归属)、[architecture §2–§4](../../specs/architecture.md#2-事实权威与正交边界)；产品决定 D14、D18、D19、D27。

## 目标

用户（含空闲 Main）或 Bot 均可通过唯一接纳器发起后台 Worker（含跨项目），Worker 与 Bot 身份/人格解耦，且子任务事件、结果交付、界面已读感知与父会话模型唤醒彻底分离——完成与提问永不自动唤醒父 Bot。

## 范围内（功能与局部架构重整）

- **`WorkItem` / `WorkAttempt` 独立状态域**：表与迁移；`origin` 创建时固定；维护当前有效 Attempt，旧 Attempt 迟到结果归档不覆盖终态；全部失败且无活跃执行时进入 `waiting` 并写明原因；开放 `B3` 预留的 `restricted_work` 来源授权读取。
- **子执行显式构造与 `completionWake: never` 消费链重整（局部重整，D27）**：
  - **根除父线程隐式继承**：直接重整 `packages/provider-core/src/server/sessions/subagentProjection.ts`（及 `packages/provider-pi/src/server/execution/subagentProjection.ts`）子线程构造，目标 `projectId`、`cwd` 与工作区字段一律从目标范围显式生成，只从父端读取 lineage/锚点。
  - **先打通全部消费方认识 `never`，再开放入口**：依托 `B4R2` 拆出的委派/完成投递规划模块，明确区分**子结果持久化交付**、**UI 已送达/用户已查看**与**父模型观察消费**（严禁用 `observedByRunId: null` 冒充已读）；将 `never` 统一贯通核心 cohort 完成投递、`DelegatedTaskQuestionReactor`（子提问绝不向父线程派消息）、`RemoteDelegation`（不支持的远端明确报错）、MCP `wait` 超时/中断、follow-up 与重启恢复，确保普通委派 `always`/`settled_only` 不受影响。
- **唯一接纳器 `work.startWorker`、双路径与用户专属回答（D14、D18、D19）**：
  - UI 命令与受限 MCP 工具共用同一单事务接纳器，Exodus binding 下的裸 `delegate_task` 强制收口至此；跨项目无准入时引导用户一步确认授予持久准入。
  - 有父 Run 走持久子委派链（放开同项目硬限制）；空闲 Main 零父 Run 经线程启动服务建独立目标线程并由 `WorkAttempt` 追踪原生终态（不伪造父回合）。
  - Worker 零人格、零人格工具，Skills 取发起 Bot 启用集与目标项目可用集交集；子线程审批与提问**仅人类用户主体**可回答（幂等防重），任何 Bot 代答一律拒绝，同步 `wait` 仅回状态不泄露可代答问题正文。定义 L1 Worker 委派行合同。

## 范围外（零兼容与旧壳边界）

- **本卡直接替换删除（零兼容）**：删除子线程隐式继承父工作区逻辑、Exodus binding 下的裸 `delegate_task` 旁路以及 Worker 路径上的父自动唤醒；不支持的远端 Worker 直接显式拒绝（不写兼容兜底）；保留现存非 Worker 委派的 `always`/`settled_only` 控制路径但绝不扩写冗余兼容层。
- **暂不动 / 归属他卡**：Worker 前端界面（`F1`）、远端能力扩展（`backlog`）、Fork（`B9`）、环境订阅触发后台工作的规则配置与接纳接线（`B12` 复用本卡 `work.startWorker` 接纳器，携带正式环境事件 `SourceRef` 与显式责任 `botId`，不伪造父 Run）。

## 写入范围

`apps/server/src/exodus/work/`、`apps/server/src/exodus/authorization/`（`restricted_work`）、`apps/server/src/orchestration-v2/commands/delegation/{completionCohort,delegationRequests,subagentFinalization,delegationRecovery,remoteDelegation}.ts`、`apps/server/src/orchestration-v2/reactions/{DelegatedTaskQuestionReactor,ProviderContinuationService,ProviderRuntimeRecoveryService,RestartContinuation}.ts`、`apps/server/src/peer/RemoteDelegation.ts`、`apps/server/src/mcp/orchestrator/{delegation,delegationState,delegationStatus,threadControl}.ts`、`apps/server/src/mcp/toolkits/orchestrator/handlers.ts`、`packages/provider-core/src/server/sessions/subagentProjection.ts`、`packages/provider-pi/src/server/execution/subagentProjection.ts`、`packages/contracts/src/orchestration/v2/{v2Delegation,v2RunRecords,v2Events,orchestrationV2}.ts`、`packages/contracts/src/transport/rpc/rpcDelegation.ts`、WorkItem 迁移（跨卡共享 `apps/server/src/persistence/Migrations.ts` 单写者领取）、Exodus 工作合同（`packages/contracts/src/exodus/`）、`packages/client-runtime/src/exodus/work/`。**可与 `B6` 并行推进；路径已按 `B4R2`/`B4R3` 刷新，开工前执行 Pre-flight 模块重审。**

## 分片与并行计划（先让全消费链认识 `never`，最后才开放正式接纳入口）

| 波次                      | 切片             | 模型                                            | 独占写入范围                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 负责内容与独立自绿检查                                                                                                                                                                                                                               |
| ------------------------- | ---------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行）            | `B8a`            | AGY2 Hydrogen xhigh                             | WorkItem/WorkAttempt 迁移、Exodus 工作合同（含 L1 委派行与独立 UI 送达/已查看合同）、`packages/client-runtime/src/exodus/work/`                                                                                                                                                                                                                                                                                                                                                        | `WorkItem`/`WorkAttempt` 表与状态域、独立界面已读/已查看记录与客户端投影及单测（S25/S26 合同层）                                                                                                                                                     |
| Wave 1（并行顺序组）      | `B8b`（`b1→b2`） | `b1` AGY2 Hydrogen xhigh；`b2` GPT-6.2 Sol high | `packages/provider-core/src/server/sessions/subagentProjection.ts`、`packages/provider-pi/src/server/execution/subagentProjection.ts` 及仓内调用方（含 `apps/server/src/mcp/linkOrigin.test.ts` 等）、`packages/contracts/src/orchestration/v2/{v2Delegation,v2RunRecords,v2Events,orchestrationV2}.ts`、`packages/contracts/src/transport/rpc/rpcDelegation.ts`、`apps/server/src/orchestration-v2/commands/delegation/{completionCohort,delegationRequests,subagentFinalization}.ts` | `b1` 显式目标项目/目录子线程构造并同步更新全部调用方；`b2` 落地 `completionWake: never` 契约与核心完成投递/cohort siblings 隔离逻辑                                                                                                                  |
| Wave 2（基于 `a+b`）      | `B8c`            | AGY2 Hydrogen xhigh                             | `apps/server/src/orchestration-v2/reactions/{DelegatedTaskQuestionReactor,ProviderContinuationService,ProviderRuntimeRecoveryService,RestartContinuation}.ts`、`apps/server/src/orchestration-v2/commands/delegation/{delegationRecovery,remoteDelegation}.ts`、`apps/server/src/peer/RemoteDelegation.ts`、`apps/server/src/mcp/orchestrator/{delegation,delegationState,delegationStatus,threadControl}.ts`、`apps/server/src/mcp/toolkits/orchestrator/handlers.ts`                 | 将 `never` 贯通子提问不转父线程、远端协商、同步 `wait` 超时/follow-up 不升级、重启恢复不唤醒，以及 D19 拦截非人类主体代答（S24 消费链闭环）                                                                                                          |
| Wave 3（基于 `B8c` 合入） | `B8d`            | GPT-6.2 Sol high                                | `apps/server/src/exodus/work/`、`apps/server/src/exodus/authorization/`（`restricted_work`）、裸 `delegate_task` 路由与根层装配                                                                                                                                                                                                                                                                                                                                                        | 在全部 `never` 消费方就绪后开放唯一单事务接纳器 `work.startWorker`（分别验证有父 Run、空闲 Main 零父 Run、取消与迟到结果归档/`waiting`），闭合 **S23–S25** 并交付 **S26（Worker 子证据，完整跨重启 S26 待 `B11` 关闭）** 与 **S34（Worker 子证据）** |

## 关键事实与落点

- **卡前核心算法审视（开工前 1 页拆解给用户确认）**：审视 `completionCohort` / `ProviderContinuationService` / `DelegatedTaskQuestionReactor` / `RestartContinuation` 中的多 provider 续跑历史复杂度，优先砍平冗余分支并清晰隔离 `never`。
- 当前仓库 `completionWake` 跨越约 22 个文件（含测试）；拆成 `B8b`（核心契约+子线程构造+cohort 投递）与 `B8c`（提问/远端/wait/恢复）两步自绿推进，单次修改集中且每条路径均同时断言“Worker 零父唤醒 + 普通 sibling 唤醒如常”。

## 验收

- **评审聚焦与分层快门禁（3–5 分钟，不跑全仓旧测试）**：单评审一轮红线快检聚焦有父 Run 与空闲 Main 双接纳、混合 siblings、子提问、wait/超时、follow-up 与重启恢复，证明 Worker 零父唤醒、普通 sibling 唤醒准确、仅人类可回答与旧 Attempt 迟到隔离；合并前跑通静态快检 + Worker/委派定向测试 + 核心 Pi 安全红线烟测。
- **S23**、**S24**（含混合 siblings、提问、超时、远端、重启；人类回答成功、Bot 代答被拒）、**S25**（零 `observedByRunId: null` 伪已读）、**S26（Worker 部分）**、**S34（Worker Skills 交集部分）**全部通过。

## 完成记录

（待填写）

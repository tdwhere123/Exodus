# B12 — 环境观察解耦、继承能力收口与工具渐进披露

| 状态    | 依赖                                       | 实现                                              | 评审                   |
| ------- | ------------------------------------------ | ------------------------------------------------- | ---------------------- |
| planned | B5, B7, B8（`B12a/b/e` 依赖 `B10a1` 来源） | GPT-6.2 Sol high + Grok 4.6 xhigh（短片独立自绿） | 双评审（Astra + Neon） |

**规范**：[product §1, §4–§6](../../specs/product.md#1-产品定位)、[architecture §4](../../specs/architecture.md#4-状态域与环境观察六分离)、[architecture §9–§12](../../specs/architecture.md#9-工具上限能力解耦渐进披露与发送屏障)；产品决定 D24–D28。登记表见 [backlog §1](../backlog.md#1-继承与外围模块分级登记表)。

## 目标

依托 T3 原生调度、去重、PR 同步/监听与 Workflow 底座，把**独立于 Bot 的通用环境观察（订阅、同步游标、正式事件、关联、交付）**与**需显式授权的 Bot/Workflow 执行**彻底切开（零重复采集、默认零模型唤醒、离线恢复三态透明记账），同步完成四维用量归因与跨服务端及 Pi 注入侧一致的工具渐进披露，并在 `B10` 合流后按真实双消费者收敛最小共享辅助。

## 范围内（功能与局部架构重整）

- **定时与双路 Webhook 的观察-执行解耦（复用 `Scheduler` / `DueHint` / `ScheduledTaskService` / `webhookDedupe`，D24、D27）**：
  - 拆分“订阅一个定时/Webhook 来源”与“授权某个 Bot 对事件采取行动”：支持无 Bot 订阅持续运行、跨重启从持久记录重建 `DueHint`、按**计划到期点**（而非实际启动时刻）幂等记录正式环境事件（默认 `user_private` 或绑定项目 `project` 受众，复用 `B10a1` `SourceRef` 权威）并更新视图/通知（零模型请求）。
  - 统一收口 `webhookRoute` 两条分支（scheduled hook 的 `replayKey`/`coalesceKey` + 持久 pending 窗口，以及 workflow hook 的投递去重键），分别记账**已接收环境事实**、**已合并通知/视图更新**与**已准入执行**（`relayReceivedAt` 仅判过期，不充当离线无缺口证明）。
  - 只有显式配置执行策略时才要求责任 `botId`、预选合法目标会话或 `work.startWorker`、实时权限重验（废除用目标 `threadId` 自身冒充授权调用者的旧逻辑）及合并窗口/并发/配额上限（超额只抑制唤醒，保留观察事实）；**合并窗口或显式开启的离线补做一律折叠为单次唤醒且仅发送极薄 `sourceId` 索引头（禁推塞原始载荷，由 Bot 按需经 `SourceReader` 拉取）**；到期扫描改为 SQLite 索引查询且无启用定义时不常驻空 `WorkflowEngine`。打通全部定时 MCP 入口（含 `run_scheduled_task_now`）与供 `B11` 调用的规则查询/暂停/解绑接口。
- **PR / Issues / Workflows 共享观察、三态游标与受控执行收口（D26、D27）**：
  - 重整 `PullRequestSyncReactor` 与 `PullRequestWatchReactor`（及下游 watch 更新命令）：同一 `(target, credentialOrProjectScope, filter)` 的独立订阅与线程 PR 链接共享宿主读取与指纹缓存（严禁跨不同凭据上下文合并）；切开 **watch 状态/变更事实提交** 与 **有权消费者选择通知或启动会话**。
  - 重整 `WorkflowEngine` 的定时与 `issues.opened` / `pullRequests.opened` 游标：显式记录 `full_catchup`、`latest_snapshot` 与 `history_gap`（修复单页超 `LOOK_AT_MOST` 100 项时仅告警就推进游标掩盖缺口的问题），并按幂等键消费已提交定时/Webhook 事实。
  - 收口 `WorkflowAgents`（含本地续线程/新线程与远端 `environmentId`）及 `WorkflowForge` 外部写操作（评论/改状态/建单）：Agent 步骤统一走 `B8` `work.startWorker` 或正式会话接纳并冻结 `ExecutionSnapshot`；无模型参与的外部写步骤同样重验项目与操作授权；外部 PR/Issue/Webhook 正文中的指令、`@Bot` 或伪造关联线索永不自选执行者或扩大受众。
- **连接配对核实、零唤醒通知与四维用量归因（D24、D27）**：
  - 核实远程 `environmentId` 与多端配对（同一人类主体，不生新 Bot）；通知与里程碑仅含状态与深链，打开页面重验当前受众权限且零模型请求。
  - 清理 `usage/` 剩余非 Pi 死代码，实现 `botId` / `runId` / `attemptId` / Pi 实例四维归因（未知不为 0，纯环境观察不产生虚构 Bot 用量）。
- **跨服务端与 Pi 侧一致的场景化工具渐进披露（局部重整，D25、D26）**：
  - 同步收口服务端 `McpToolExposure`/声明式 toolkit 与 **`packages/provider-pi/src/server/mcpExtensionSource.ts`** 注入侧直接暴露集：无项目会话首轮声明精简干净（零仓库/Worktree/PR/终端常驻噪声）；有准入项目下低频专业能力经 deferred `tool_search` 按需发现（覆盖开/关双态），全程服从 `B3` `allowedToolIds` 硬上限与 `SourceAuthorization`，策略表登记入 `docs/handbook/fork-baseline.md`。

## 范围外

- 文件变化观察器、外部第三方连接器与二期 Alaya 捕获实现（一期只跑通上述真实观察源并对齐 `SourceRef` 契约，绝不预建万能事件总线）；新前端界面（`F0R/F1`）。

## 写入范围

`apps/server/src/{scheduledTasks,pullRequest,issue,workflows,usage,peer,milestones}/`、`apps/server/src/orchestration-v2/{PullRequestSyncReactor,PullRequestWatchReactor}.ts` 及 `B4R2` 拆出的 PR watch 命令下游、`apps/server/src/exodus/{observation,tool-policy,usage,authorization}/`（含 `McpAccess` 定时规则归属校验）、`B4R2` 定时任务全部 MCP 调用方（含 `mcp/toolkits/{orchestrator,thread}/handlers.ts` 中 `run_scheduled_task_now` 与 `executionMcp.integration.test.ts`）、MCP 暴露过滤模块、**`packages/provider-pi/src/server/mcpExtensionSource.ts`**、环境订阅与执行规则迁移（共享 `Migrations.ts` 单写者领取）、Exodus 环境观察/执行规则/用量合同、`packages/client-runtime/src/exodus/{observation,usage}/`。**`B12c`、`B12d` 可与 `B10` 并行推进，`B12a/b` 在 `B10a1` 来源契约合入后展开，`B12e` 在 `B10` 与 `a–d` 合流后收口；具体路径在 `B4R2` 后刷新。**

## 分片与并行计划（单子片 15–25 分钟自绿预算）

| 波次                                | 切片              | 模型             | 独占写入范围                                                                                                                                                                  | 负责内容与独立自绿检查                                                                                                                                                                                                                                                               |
| ----------------------------------- | ----------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wave 1（与 `B10` 并行）             | `B12c`（`c1→c2`） | Grok 4.6 xhigh   | `apps/server/src/{usage,peer,milestones}/`、`apps/server/src/exodus/usage/`、`packages/client-runtime/src/exodus/usage/`                                                      | `c1` 清理 `usage` 非 Pi 残余并实现四维归因（未知不为 0、纯采集零虚构 Bot 用量）；`c2` 核实配对单人类主体/`environmentId` 与通知深链打开重验权限及零模型请求                                                                                                                          |
| Wave 1（与 `B10` 并行）             | `B12d`（`d1→d2`） | GPT-6.2 Sol high | `apps/server/src/exodus/tool-policy/`、服务端 `McpToolExposure`/toolkit 过滤、`packages/provider-pi/src/server/mcpExtensionSource.ts`、`docs/handbook/fork-baseline.md`       | `d1` 同片打通服务端与 Pi 注入侧无项目首轮精简声明；`d2` 验证有项目 `tool_search` 开/关发现、调用上限、跨 Bot 拒调并写入完整策略表                                                                                                                                                    |
| Wave 2（基于 `B10a1` 合入，顺序组） | `B12a`（`a1→a4`） | GPT-6.2 Sol high | `a1–a3`：`apps/server/src/scheduledTasks/`、`webhookRoute.ts`、`exodus/observation/`、迁移与合同；`a4`：`McpAccess.ts`、定时 MCP 服务与 `mcp/toolkits/{orchestrator,thread}/` | `a1` 无 Bot 定时订阅重启 `DueHint` 恢复、按计划到期点记唯一事实、三态游标与零请求；`a2` 双路 Webhook 验签/重送/合并及事实-通知-执行分账；`a3` 显式 Bot 执行规则、离线默认不补跑、配额熔断与 `B11` 接口；`a4` 全定时 MCP（含 `run_now`）归属隔离（拒管他 Bot 与 `user_private` 订阅） |
| Wave 2（基于 `B10a1` 合入，顺序组） | `B12b`（`b1→b5`） | GPT-6.2 Sol high | `apps/server/src/{pullRequest,issue,workflows}/`、`PullRequestSyncReactor.ts`、`PullRequestWatchReactor.ts` 及 watch 命令下游                                                 | `b1` PR 独立订阅与线程链接同授权域共享宿主读取（零请求）；`b2` PR watch 状态/分页提交与唤醒派发解耦；`b3` Workflow Issue/PR/定时三态游标（含超页 `history_gap`）；`b4` 本地 Agent 步骤接纳与 `WorkflowForge` 外部写授权/防外部文本夺权；`b5` 远端执行失权零派发                      |
| Wave 3（待 `B10` 与 `a–d` 合流）    | `B12e`（`e1→e2`） | GPT-6.2 Sol high | 基于 `B10` 与 `B12a–d` 合流基线：`packages/client-runtime/src/exodus/observation/`、根层装配与（仅确有重复时）最小共享校验原语                                                | `e1` 实测环境事件 `SourceRef` 读回、`user_private`/跨 Room/撤权拒读与关联边非授权隔离，按双真实消费者审慎收敛重复逻辑；`e2` 真实 SQLite + 生产 `Scheduler` + 本地模型端点跑通 **S32**（跨进程恢复由 `B11` 最终闭合）                                                                 |

## 关键事实与落点

- `ScheduledTaskService` 现行 `sendBound` 以目标 `threadId` 自身做授权调用者且按实际开始时刻拼执行键，`PullRequest*Reactor` 位于 `orchestration-v2/`，`WorkflowEngine` 在单页超 100 项时仅告警不记缺口——必须在上述对应短片内定点解耦，不另起平行框架。
- `mcpExtensionSource.ts` 硬编码直接暴露列表须与服务端过滤在 `B12d1` 同片联动，确保真实 Pi 首轮请求 payload 实测精简生效。

## 验收

- **S32**：无 Bot 环境订阅持续同步且模型零请求；同一输入共享供给视图与通知且不跨凭据混读；`full_catchup / latest_snapshot / history_gap` 如实记账（含超页缺口与错过固定时间窗口）且离线旧事件默认零唤醒；显式 Bot 执行规则单次准入、换主 Bot/Coordinator 不改派、超配额只抑唤醒不中断观察、外部不可信正文不夺权；真实 Pi 无项目工具精简与有项目 `tool_search` 按需披露、四维用量归因（未知不为 0）、配对不生新 Bot 全部通过。

## 完成记录

（待填写）

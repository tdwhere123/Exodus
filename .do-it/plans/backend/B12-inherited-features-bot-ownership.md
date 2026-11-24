# B12 — 继承功能 Bot 化、渐进披露与三层能力解耦（二）

| 状态    | 依赖                        | 实现                                               | 评审                   |
| ------- | --------------------------- | -------------------------------------------------- | ---------------------- |
| planned | B5, B7, B8（`B12e` 看 B10） | 3×Grok 4.6 xhigh + GPT-6.2 Sol high → Sol 合流收口 | 双评审（Astra + Neon） |

**规范**：[product §6](../../specs/product.md#6-bot-化与能力演进方向)、[architecture §4](../../specs/architecture.md#4-状态域与事件--交付--感知--唤醒四分离)、[architecture §9–§10](../../specs/architecture.md#9-工具上限能力解耦渐进披露与发送屏障)；产品决定 D24–D27。登记表见 [backlog §1](../backlog.md#1-继承与外围模块分级登记表)。

## 目标

将保留的高价值能力（定时与 Webhook、实时连接与配对、浏览器预览、设备、用量、PR/Issues/Workflows）全面收口到持久 Bot 归属、**事件-交付-感知-唤醒分离**与**跨服务端及 Pi 注入侧一致的按场景渐进披露**体系下，并在 `B10` 合流后对比两个真实消费者按需收敛最小共享原语。

## 范围内（功能与局部架构重整）

- **主动工作登记与定时/Webhook 重整（局部重整，D24、D27）**：
  - 重整 `ScheduledTaskService`、Webhook 与主动监听登记：强制绑定执行责任 `botId`、发布目标（`conversationId` 或 `roomId`）与幂等触发键，放开 `B3` 预留的受保护定时任务变更（仅允许管理当前 Bot 自身任务）。
  - 触发与重派发实时重验责任 Bot 生命周期、Room 成员与项目准入；归档、移出 Room 或撤权立即静默暂停/拒绝（不改派主 Bot/Coordinator）；重复 Webhook 幂等丢弃零唤醒；提供供 `B11` 调用的查询/暂停/改派/删除接口。
- **PR / Issues / Workflows 交办入口收口（D26）**：统一经 `B8` `work.startWorker` 或正式会话接纳建立 `WorkItem` 并固定 `origin` 与资源引用，清理绕过接纳器直接起线程的捷径及无消费者的旧单字段兼容冗余。
- **连接配对核实、零唤醒通知与四维用量归因（D24、D27）**：
  - 核实远程 `environmentId`（执行地点）与设备/手机配对（映射同一人类主体，不生成新 Bot）；通知与里程碑载荷仅含状态与深链，打开页面零模型请求。
  - 清理 `usage/` 剩余非 Pi 死代码，实现按 `botId`、`runId`、`attemptId`、Pi 实例四维归因（区分报告值、估算值与 `unknown`，未知不为 0，父子不重复计费）。
- **跨服务端与 Pi 侧一致的场景化工具渐进披露（局部重整，D25、D26）**：
  - 同时收口服务端暴露过滤（`McpToolExposure` / 声明式 toolkit 策略）**与 `packages/provider-pi/src/server/mcpExtensionSource.ts` 注入侧直接暴露集合**：
    1. **无项目日常助理场景**（`projectId = null`）：首次声明精简干净，仅暴露核心沟通、人格自写与富内容工具，不常驻暴露本地仓库/Worktree/PR/终端噪声；
    2. **有准入项目与协作场景**：低频专业能力（PR、Issues、Workflows、预览自动化、设备、跨环境等）通过 deferred `tool_search` 按需发现，且无论 `tool_search` 是否可用，声明、搜索与 `tools/call` 均严格服从 `B3` 单一 `allowedToolIds` 硬上限与 `SourceAuthorization`。
  - 输出完整工具暴露与披露策略表收录至 `docs/handbook/fork-baseline.md`。

## 范围外

- 新前端次级入口与移动端界面（`F1` 及二期 Exodus Connect）。

## 写入范围

`apps/server/src/{scheduledTasks,pullRequest,issue,workflows,usage,peer,milestones}/`、`apps/server/src/exodus/{proactive,tool-policy,usage,authorization}/`（含 `McpAccess.requireNativeScheduledTaskMutation` 放开本 Bot 自身任务）、`B4R2` 拆出的定时任务全部 MCP 调用方（原 `OrchestratorMcpService` 定时段、`mcp/toolkits/orchestrator/handlers.ts` 以及 **`mcp/toolkits/thread/handlers.ts` 中的 `run_scheduled_task_now`**，含 `executionMcp.integration.test.ts` 对应断言更新）及 MCP 暴露过滤模块、**`packages/provider-pi/src/server/mcpExtensionSource.ts`**、主动工作迁移（跨卡共享 `Migrations.ts` 单写者领取）、Exodus 主动工作与用量合同、`packages/client-runtime/src/exodus/{proactive,usage}/`。**Wave 1 可与 `B10` 并行推进，`B12e` 收口在 `B10` 合流后对比双消费者；具体路径在 `B4R2` 后核刷新，开工前执行 Pre-flight 模块重审。**

## 分片与并行计划（单切片 15–25 分钟自绿预算）

| 波次                      | 切片              | 模型             | 独占写入范围                                                                                                                                                                                                                                                 | 负责内容与独立自绿检查                                                                                                                                                                                                 |
| ------------------------- | ----------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行顺序组）      | `B12a`（`a1→a2`） | GPT-6.2 Sol high | `a1`：`apps/server/src/scheduledTasks/`、`exodus/proactive/`、迁移与合同；`a2`：`exodus/authorization/McpAccess.ts`、定时任务 MCP 服务、`mcp/toolkits/{orchestrator,thread}/handlers.ts`（含 `run_scheduled_task_now`）与 `executionMcp.integration.test.ts` | `a1` 落地必填责任 `botId`/目标/幂等触发键、Webhook 去重、归档/撤权静默暂停与 `B11` 接口；`a2` 统一复用共享归属授权打通全部定时任务与立即运行 MCP 入口（实测本 Bot 自身任务允许管理/立即运行，同项目其他 Bot 任务被拒） |
| Wave 1（并行顺序组）      | `B12b`（`b1→b3`） | Grok 4.6 xhigh   | `apps/server/src/{pullRequest,issue,workflows}/`                                                                                                                                                                                                             | 按 `b1` PR、`b2` Issues、`b3` Workflows 逐个收口正式接纳入口（`work.startWorker`/会话接纳）与监听重派发权限重验，各自独立跑绿验证                                                                                      |
| Wave 1（并行顺序组）      | `B12c`（`c1→c2`） | Grok 4.6 xhigh   | `apps/server/src/{usage,peer,milestones}/`、`apps/server/src/exodus/usage/`、`packages/client-runtime/src/exodus/usage/`                                                                                                                                     | `c1` 清理 `usage` 非 Pi 残余并实现四维归因（未知不为 0）；`c2` 核实配对单人类主体/`environmentId` 与通知深链打开零请求                                                                                                 |
| Wave 1（并行）            | `B12d`            | GPT-6.2 Sol high | `apps/server/src/exodus/tool-policy/`、服务端 `McpToolExposure`/toolkit 过滤、`packages/provider-pi/src/server/mcpExtensionSource.ts`                                                                                                                        | 打通服务端与 Pi 扩展模板一致的无项目/有项目渐进披露（首次声明 + deferred `tool_search` + 调用拦截，覆盖 `tool_search` 开/关双态）与策略表                                                                              |
| Wave 2（待 `B10` 合入后） | `B12e`            | GPT-6.2 Sol high | 基于 `B12a`–`B12d` 与 `B10` 合流基线：根装配与（仅确有重复时）最小共享资源/操作校验辅助提取                                                                                                                                                                  | 核对 `B10` 与 `B12` 两处真实消费者，仅提炼确实重复的最小辅助原语（无重复不强抽），跑通真实 Pi **S32** 与全表工具正反测试                                                                                               |

## 关键事实与落点

- Pi 注入模板 `mcpExtensionSource.ts` 内原本硬编码了直接暴露工具列表，必须与服务端 `McpToolExposure` 在同一切片（`B12d`）联动收口，才能在真实 Pi 首轮请求 payload 中实测证明无项目工具精简生效。

## 验收

- **S32**：责任 Bot 绑定执行、换主 Bot/Coordinator 不改派、归档/撤权静默暂停、Webhook 重复零重跑、通知仅带状态深链且打开零请求、真实 Pi 首轮声明无项目精简与有项目 `tool_search` 按需发现及越权拒调、四维用量归因（未知不为 0）、配对不生新 Bot 全部通过。

## 完成记录

（待填写）

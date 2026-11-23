# B12 — 继承功能的后端 Bot 化

| 状态    | 依赖       | 实现                                            | 评审                   |
| ------- | ---------- | ----------------------------------------------- | ---------------------- |
| planned | B5, B7, B8 | 2×Grok 4.6 xhigh + GPT-6.2 Sol high → Grok 收口 | 双评审（Astra + Neon） |

**规范**：[product §6](../../specs/product.md#6-bot-化方向)、[architecture §10](../../specs/architecture.md#10-项目准入与来源授权)；产品决定 D24。登记表见 [backlog §1](../backlog.md#1-t3-继承功能登记表)。

## 目标

T3 自带的、会主动产生工作或对 Bot 暴露能力的功能，在后端有明确的 Bot 归属与权限约束，不会绕过 Exodus 的身份、准入与 Worker 规则。前端呈现与完整 Bot 化体验不在本卡。

## 范围内

- **主动工作归属**：定时任务、Webhook 与保留的主动监听分别记录必填的执行责任 `botId`，以及发布位置 `conversationId` 或 `roomId`。定时任务扩展 `apps/server/src/scheduledTasks/ScheduledTaskService.ts:418` 现有的 `projectId/threadId/threadMode`，保留项目与稳定触发键。触发与重派发时重新解析该 Bot 的绑定与权限。执行责任 Bot 归档、被移出发布 Room 或遭项目撤权时暂停或拒绝。更换主 Bot 或 Coordinator 不改变执行责任，重复触发按触发键幂等。
- **主动工作登记接口**：提供按执行责任 Bot 查询、暂停、重新指定责任 Bot、删除登记及其触发器的接口，供 B11 的归档与永久删除编排调用；编排本身归 B11。
- **PR / Issues / Workflows 交办**：“交给某个 Bot/Room”的命令，经 B8 的 `work.startWorker` 或对应会话的正常发送路径建立 WorkItem 并固定 origin；不新增绕过接纳器的派发路径。
- **通知**：推送载荷只含工作状态与指向 Bot/Room 锚点的深链；打开后重新鉴权；进入页面不唤醒模型。
- **远程环境与手机配对**：透传并保留 T3 现有 `environmentId`。核实设备配对映射到同一个人类主体且不生成新 Bot，记录结论。
- **用量归因**：按 Bot、Run、WorkAttempt、Pi 实例归因；区分报告值、估算值与未知，未知不记为 0；父子结果投影不重复计费（T3 Pi usage 见 `packages/provider-pi/src/server/usage.ts:83`、`driver.ts:102`）。
- **T3 内置 MCP 工具对 Bot 的暴露策略**：逐项确定 Exodus binding 下哪些 T3 工具可用及其约束，沿用 B3 的无项目默认工具集合与权限上限。例如 `schedule_task` 只能创建由当前 Bot 负责的任务，`t3_theme_set` 关闭或仅主 Bot，线程/项目管理工具经来源授权入口，预览与设备工具受项目准入约束。交付说明附策略表，由协调者收录至 `docs/handbook/fork-baseline.md`。

## 范围外

- 所有界面呈现（F1）。
- 手机端改造为 Bot/Room 优先的随身聊天、浏览器工作台归属、按 Bot 的用量界面、每个 Bot 的声线等完整体验（[backlog](../backlog.md)）。
- 远程环境失联恢复（[backlog](../backlog.md#4-其他后置)）。
- 删除任何继承功能（D24：全部保留）。

## 写入范围

`apps/server/src/scheduledTasks/`、`apps/server/src/pullRequest/`、`apps/server/src/issue/`、`apps/server/src/workflows/`（只改交办与归属入口）、保留的主动监听派发入口、通知与配对相关服务、`apps/server/src/usage/`、`apps/server/src/exodus/`（归属与工具暴露策略）、相关迁移（串行）、`packages/client-runtime/src/exodus/` 下的归属与用量投影目录。

## 分片与并行计划

| 波次           | 切片   | 模型             | 独占写入范围                                                                                                        | 负责内容与交接                                                                                                                                         |
| -------------- | ------ | ---------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wave 1（并行） | `B12a` | Grok 4.6 xhigh   | `apps/server/src/scheduledTasks/`、`apps/server/src/exodus/proactive/`、主动工作迁移                                | 定时任务/Webhook/主动监听的执行责任 `botId` 与发布目标、幂等触发键、归档/撤权/移出 Room 暂停拒绝，以及供 B11 调用的主动工作登记查询/暂停/改派/删除接口 |
| Wave 1（并行） | `B12b` | Grok 4.6 xhigh   | `apps/server/src/{pullRequest,issue,workflows,usage}/`、通知与配对服务、`packages/client-runtime/src/exodus/usage/` | PR/Issues/Workflows 经统一接纳器交办、通知仅含状态与深链、透传 `environmentId` 与配对核实、按 Bot/Run/Attempt/实例用量归因（未知不为 0）               |
| Wave 1（并行） | `B12c` | GPT-6.2 Sol high | `apps/server/src/exodus/tool-policy/`                                                                               | T3 内置 MCP 工具对 Bot 的逐项暴露策略实现、安全边界测试（遵循 B3 无项目默认工具集合与来源授权）与策略表交付                                            |
| Wave 2（合流） | `B12d` | Grok 4.6 xhigh   | 基于 `B12a`–`B12c` 合流分支                                                                                         | 串联 S32 验收、核对所有继承功能构建启动与整理工具暴露策略表（供协调者收录至 `fork-baseline.md`）                                                       |

## 验收

- S32：定时任务以执行责任 Bot 的当前绑定执行，更换 Coordinator 不改派，owner Bot 归档后暂停。Webhook 重复触发不重复执行，保留的主动监听重派发按原执行责任重验权限。通知载荷只有工作状态与深链，用量按 Bot/Run/Attempt/实例归因且未知不为 0。
- 远程派发保留既有 `environmentId`，设备配对不生成新 Bot。
- 策略表中每个 T3 工具在 Exodus binding 下的行为有对应测试。
- 保留的继承功能仍能启动，构建证据由集成门禁提供。

## 完成记录

（待填写）

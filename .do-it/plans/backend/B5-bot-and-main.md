# B5 — Bot 与 Main 发送、队列、停止

| 状态    | 依赖   | 实现                                         | 评审                   |
| ------- | ------ | -------------------------------------------- | ---------------------- |
| planned | B3, B4 | Grok 4.6 xhigh + GPT-6.2 Sol high → Sol 收口 | 双评审（Astra + Neon） |

**规范**：[conversations §1](../../specs/conversations.md#1-bot-与创建)、[conversations §6](../../specs/conversations.md#6-发送队列插话与停止)、[architecture §7](../../specs/architecture.md#7-pi-only-与执行适配)；产品决定 D01、D02、D22。

## 目标

用户能创建 Bot（直接或让主 Bot 代建），在 Main 中与 Bot 连续聊天，并正确地排队、插话、停止。

## 范围内

- **Bot 命令**：创建（名称、头像/身份色、默认 Pi 实例/模型/Effort、可选人格种子）、改名、换头像、改默认模型、设为主 Bot。第一个 Bot 自动成为主 Bot。模型就绪状态投影（无可用模型时保存为未就绪）。
- **主 Bot 代建工具**：受限 MCP 工具，仅主 Bot 的非 Worker binding 可用。`sourceRef` 必须指向真实用户消息。支持批量并逐项返回真实成功/失败回执，“只重试失败项”命令不复制已成功项。本卡定义批量创建结果的 L1 卡片数据合同。
- **Bot Skills 配置合同**（[conversations §1](../../specs/conversations.md#1-bot-与创建)）：按稳定 Skill ID 存储启用/禁用（默认全部启用），只有用户命令可修改；可用 Skills 列表投影（按来源：Pi 全局 / 当前项目）；发送时把 Bot 配置与当前执行项目可用 Skills 的交集写入 `ExecutionSnapshot.allowedSkillIds`，执行过滤由 B3 完成。核实并记录 Pi 原生的同名优先级。
- **Main conversation**：每个 Bot 一个 Main；首个 `bot_main` 段懒创建在 T3 managed scratch（业务 `projectId = null`）。
- **`ExodusRuntimeAdapter`**：薄映射层，经 T3 ThreadManagement、ThreadLaunch 与 Orchestrator 命令提交（`apps/server/src/orchestration-v2/ThreadManagementService.ts:131`），只负责 Bot/项目/用途、确定配置、稳定命令 ID 与结果关联。
- **发送**：解析目标 Bot 与当前段 → 检查生命周期与模型就绪 → 冻结 `ExecutionSnapshot`（含人格版本）→ 以稳定 `requestId` 提交。“发送中 / 排队 / 运行”状态只来自原生回执。
- **默认配置**：Main 中修改模型/Effort 更新 Bot 默认值，影响之后接受的 Main 与 Room 请求。
- **队列**：FIFO，无 Bot 全局锁；未开始的纯文本项可编辑或取消，与 claim 的竞态以 Host 回执为准。
- **插话**：绑定当前活动 Run，沿用其冻结配置；只有能可靠移除原队列项时才允许“队列项转插话”。
- **停止（D22）**：只停指定 `runId`（带版本，防误停下一轮），对应队列置为暂停，提供“继续”“清空”命令。T3 `queueHeld` 在停止时暂停队列（`apps/server/src/orchestration-v2/Orchestrator.ts:13461`），下一次普通发送会自动解除（`:7965`）。Exodus 暂停期间的新发送必须携带用户选择（继续后再发 / 清空后发送），重连保持暂停。Pi 经 `clear_queue` 清掉的未消费插话（`packages/provider-pi/src/server/adapter.ts:1774`）以普通排队项退回暂停队列。投影包含暂停状态与暂停条数，供 B7 复用队列行为。

## 范围外

- 切项目、换段、章节、压缩与交接（B6）。
- Room（B7）、Worker（B8）、Fork（B9）。
- 归档、恢复、永久删除的完整流程（B11）；本卡只检查生命周期屏障。
- 批量创建结果卡片的界面（F1）。

## 写入范围

`apps/server/src/exodus/`（bots、main、runtime adapter）、`apps/server/src/orchestration-v2/Orchestrator.ts`（队列）、Bot 相关迁移、Exodus MCP toolkit 索引、Exodus 合同中 Bot 与 Main 的命令与投影、`packages/client-runtime/src/exodus/` 对应目录。共享文件串行修改。

## 分片与并行计划

| 波次           | 切片  | 模型             | 独占写入范围                                                                                                                                                                                     | 负责内容与交接                                                                                                                                      |
| -------------- | ----- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行） | `B5a` | Grok 4.6 xhigh   | `apps/server/src/exodus/bots/`、Bot 相关迁移、Exodus Bot/Skills/批量代建卡片合同、`packages/client-runtime/src/exodus/bots/`                                                                     | Bot CRUD 与默认主 Bot、模型就绪状态投影、主 Bot 批量代建 handler（只重试失败项）、Bot Skills 配置合同与可用 Skills 列表投影（含 S12、S34 配置部分） |
| Wave 1（并行） | `B5b` | GPT-6.2 Sol high | `apps/server/src/exodus/{main,runtime-adapter}/`、`apps/server/src/orchestration-v2/Orchestrator.ts`（队列暂停与新发送选择）、`packages/provider-pi/src/server/adapter.ts`（`clear_queue` 退回） | `ExodusRuntimeAdapter`、Main 懒建段、发送冻结与 FIFO 队列、插话、D22 按版本停止与暂停队列/继续/清空、未消费插话退回暂停队列（含 S13、S14）          |
| Wave 2（合流） | `B5c` | GPT-6.2 Sol high | 基于 `B5a`+`B5b` 合流分支：Exodus MCP toolkit 索引、`packages/client-runtime/src/exodus/main/`                                                                                                   | 注册主 Bot 代建 MCP 工具、接通 `allowedSkillIds` 快照交集与 Bot 默认模型更新联动、联调 S06/S12/S13/S14/S34                                          |

## 验收

- S06（本卡关闭）：结合 B3、B4 的前置证据，在真实 Main 队列验证配置修改后模型与人格仍按各自接纳时的版本执行。
- S12：用户直接创建；主 Bot 批量代建失败项可单独重试；无可用模型时为未就绪。非主 Bot 或 Worker 代建被拒，缺少 `sourceRef` 或引用非真实用户消息被拒，所有命令均不能让 Bot 与另一 Bot 新开私下会话。
- S13：真实 Pi + 测试端点验证发送状态与原生回执一致，停止只作用于指定 Run，重连后暂停状态与条数仍正确。未消费插话被清掉时退回暂停队列。暂停期间无选择的新发送被拒，验证“继续后再发”按序执行及“清空后发送”丢弃旧项。编辑未开始项与 claim 并发时结果与回执一致。
- S14（Main 部分）：同一 Bot 的 Main 与另一个绑定同时运行互不阻塞。
- S34（配置部分，本卡关闭）：用户禁用某 Skill 后，该 Bot 之后接受的 Main 请求不加载它；只有用户命令能改配置；快照中的 `allowedSkillIds` 与配置和项目可用集合的交集一致。

## 完成记录

（待填写）

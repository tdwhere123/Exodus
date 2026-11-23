# B4 — 人格

| 状态 | 依赖 | 实现 | 评审 |
| --- | --- | --- | --- |
| planned | B2, B3 | Grok 4.6 xhigh | Astra |

**规范**：[conversations §2](../../specs/conversations.md#2-人格)；产品决定 D03–D07（[product §4](../../specs/product.md#4-已确认的产品决定)）。

## 目标

每个 Bot 有一份全局人格，Bot 能通过受限工具自己更新；用户能只读查看、回退、重置，并编辑“关于我”；人格在每次运行开始时按冻结版本注入。

## 范围内

- **存储**：人格版本以不可变文件存放在 Exodus 数据目录（不在项目、scratch、worktree），同 Bot 同文档内容去重；SQLite 保存每个文档的当前指针、版本链、时间与触发来源。按 `expectedRevision` 在事务中切换指针，冲突返回最新内容。崩溃留下的未引用版本可回收。外部手改版本文件按完整性异常处理并报告。
- **四类文档**：公共行为基线（随产品版本发布，只读）、关于我（用户命令写入）、Bot 长期约定、Bot 行为习惯。
- **MCP 注册**：本卡建立 Exodus MCP toolkit 及其服务端注册，沿用 `apps/server/src/mcp/McpHttpServer.ts` 的 toolkit 导入与注册机制（如 `ThreadToolkit`，`:74`、`:1344`）。`packages/provider-pi/src/server/mcpExtensionSource.ts:423` 只把服务端工具映射给 Pi 并转发。后续卡在各自领域目录加 handler，公共注册文件串行修改。
- **两个自写工具**：`update_self_agreement(expectedRevision, change, sourceRef)` 与 `update_self_habits(expectedRevision, change)`。`botId` 从调用 binding 推导，`update_self_agreement` 校验 `sourceRef` 指向真实用户消息。只为带人格的 binding（`bot_main` / `room_member` / `bot_fork`）注册，Worker 不注册。在 T3 权限钩子中明确允许这一受限的应用状态写入，不把它伪标为只读工具来绕过审批。
- **注入**：通过 T3 Pi 扩展的 `before_agent_start` 注入稳定 sections（`mcpExtensionSource.ts:530`）。项目 `AGENTS.md` 与 Skills 由 Pi 原生 loader 加载（Pi `core/resource-loader.ts:215`），不重复注入。稳定前缀不含请求 ID、当前时间或变化的任务列表；大文档设置上限并给出明确状态，不悄悄截断。
- **冻结**：消息接受时把所用版本写入 `ExecutionSnapshot.personaVersionRefs`（B3 预留字段）；被引用的版本保留到相关队列、运行与恢复释放引用。
- **用户命令**：读取当前人格（正文、更新时间）、读取改动记录、回退到上一版、重置为空、编辑关于我。回退与重置生成新版本，不删除历史。
- **创建种子接口**：供 B5 在创建 Bot 时写入 Bot 长期约定的首个版本。
- **工具提示**：写入工具的描述明确“只写长期行为与相处习惯；先确认‘这样’指什么；保存成功后才答复记住了；‘这次先别说’不写入”。

## 范围外

- 人格页面 UI（F1）。
- Bot 创建流程本身（B5）。
- Bot 永久删除时的人格清理（B11 调用本卡提供的清理接口）。
- 自动脱敏、人格审核队列、每轮反思（不做）。

## 写入范围

`apps/server/src/exodus/persona/`、`apps/server/src/mcp/McpHttpServer.ts`、Exodus MCP toolkit 索引（注册文件串行）、人格相关迁移（串行）、`packages/provider-pi/src/server/mcpExtensionSource.ts`（注入部分）、Exodus 合同中人格相关的命令与投影、`packages/client-runtime/src/exodus/persona/`。

## 验收

- S10：两个 binding 并发写同一文档，只有一个成功，另一个拿到最新内容；回退与重置生成新版本；外部手改版本文件被识别；Worker 的工具列表中没有写入工具、注入内容中没有人格。用户编辑“关于我”后，多个 Bot 的下一次新接纳请求均注入新版本。
- S06（人格部分）：两条排队消息之间人格被更新，测试端点观察到各自使用接受时的版本。
- S11（Main 与项目段部分；Room 部分在 B7 完成）：在一个段写入的习惯，在另一个段的下一次请求中出现；项目 `AGENTS.md` 只出现一次。

## 完成记录

（待填写）

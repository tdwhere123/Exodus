# B4 — 人格与上下文装配

| 状态 | 依赖   | 实现                                          | 评审  |
| ---- | ------ | --------------------------------------------- | ----- |
| done | B2, B3 | Grok 4.6 xhigh + GPT-6.2 Sol high → Grok 收口 | Astra |

**规范**：[conversations §2](../../specs/conversations.md#2-人格)；产品决定 D03–D07（[product §4](../../specs/product.md#4-已确认的产品决定)）。

## 目标

每个 Bot 有一份全局人格，Bot 能通过受限工具自己更新；用户能只读查看、回退、重置，并编辑“关于我”。建立**公共上下文装配服务**——送入模型的 Exodus 上下文的唯一出口，人格是第一个接入的材料；之后 B6 的交接摘要、B7 的 Room 历史、二期 Alaya 都只作为材料接入，不各自注入。

## 范围内

- **存储**：人格版本以不可变文件存放在 Exodus 数据目录（不在项目、scratch、worktree），同 Bot 同文档内容去重；SQLite 保存每个文档的当前指针、版本链、时间与触发来源。按 `expectedRevision` 在事务中切换指针，冲突返回最新内容。崩溃留下的未引用版本可回收。外部手改版本文件按完整性异常处理并报告。
- **四类文档**：公共行为基线（随产品版本发布，只读）、关于我（用户命令写入）、Bot 长期约定、Bot 行为习惯。
- **MCP 注册**：本卡建立 Exodus MCP toolkit 及其服务端注册，沿用 `apps/server/src/mcp/McpHttpServer.ts` 的 toolkit 导入与注册机制（如 `ThreadToolkit`，`:74`、`:1344`）。`packages/provider-pi/src/server/mcpExtensionSource.ts:423` 只把服务端工具映射给 Pi 并转发。后续卡在各自领域目录加 handler，公共注册文件串行修改。
- **两个自写工具**：`update_self_agreement(expectedRevision, change, sourceRef)` 与 `update_self_habits(expectedRevision, change)`。`botId` 从调用 binding 推导，`update_self_agreement` 校验 `sourceRef` 指向真实用户消息。只为带人格的 binding（`bot_main` / `room_member` / `bot_fork`）注册，Worker 不注册。在 T3 权限钩子中明确允许这一受限的应用状态写入，不把它伪标为只读工具来绕过审批。
- **公共上下文装配服务**（[conversations §2](../../specs/conversations.md#2-人格) “公共上下文装配”）：唯一负责装配顺序、预算分配、按 `sourceRef` 去重、发送前调用 B3 来源授权入口重验每份动态材料、最小请求证据（所用文档版本、所选来源与片段、裁剪或拒绝原因、`prepared / submitted / unknown`，不存完整 prompt）。提供材料接入接口：人格 sections 由本卡接入；当前请求/Worker brief、交接摘要（B6）、Room 历史（B7）、显式引用、Alaya 片段（二期，经 B2 `ExperiencePort`）按同一接口接入。不为尚无消费者的材料预建实现。
- **注入**：装配出的稳定 sections 通过 T3 Pi 扩展的 `before_agent_start` 送达（`mcpExtensionSource.ts:530`）。项目 `AGENTS.md` 与 Skills 由 Pi 原生 loader 加载（Pi `core/resource-loader.ts:215`），不重复注入。稳定前缀不含请求 ID、当前时间或变化的任务列表；大文档设置上限并给出明确状态，不悄悄截断。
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

`apps/server/src/exodus/persona/`、`apps/server/src/exodus/context/`（公共装配）、`apps/server/src/mcp/McpHttpServer.ts`、Exodus MCP toolkit 索引（注册文件串行）、人格相关迁移（串行）、`packages/provider-pi/src/server/mcpExtensionSource.ts`（注入部分）、Exodus 合同中人格相关的命令与投影、`packages/client-runtime/src/exodus/persona/`。

## 分片与并行计划

| 波次           | 切片  | 模型             | 独占写入范围                                                                                                                                                    | 负责内容与交接                                                                                                                                        |
| -------------- | ----- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行） | `B4a` | Grok 4.6 xhigh   | `apps/server/src/exodus/persona/`、人格相关迁移、Exodus 人格合同、`packages/client-runtime/src/exodus/persona/`                                                 | 不可变文件存储/去重/外部手改检测、四类文档、并发 `expectedRevision` 事务指针、用户读/回退/重置/编辑“关于我”命令、创建种子与清理接口                   |
| Wave 1（并行） | `B4b` | GPT-6.2 Sol high | `apps/server/src/exodus/context/`                                                                                                                               | 公共上下文装配服务（稳定装配顺序、预算裁剪、按 `sourceRef` 去重、发送前调用 B3 来源授权重验、最小请求证据与材料接入接口，不预建无消费者材料）         |
| Wave 2（合流） | `B4c` | Grok 4.6 xhigh   | 基于 `B4a`+`B4b` 合流分支：`apps/server/src/mcp/McpHttpServer.ts`、Exodus MCP toolkit 索引、`packages/provider-pi/src/server/mcpExtensionSource.ts`（注入部分） | 注册 Exodus MCP toolkit 与两个自写工具（Worker 不注册、权限钩子显式放行）、Pi `before_agent_start` 注入与 `personaVersionRefs` 冻结、联调 S06/S10/S11 |

## 验收

- S10：两个 binding 并发写同一文档，只有一个成功，另一个拿到最新内容；回退与重置生成新版本；外部手改版本文件被识别；Worker 的工具列表中没有写入工具、注入内容中没有人格。用户编辑“关于我”后，多个 Bot 的下一次新接纳请求均注入新版本。
- 公共装配：用测试端点检查 payload——sections 顺序稳定；超预算时裁剪动态材料并记录原因、人格不被截断；同一 `sourceRef` 只出现一次；撤权后对应材料被拒并记录原因。
- S06（人格部分）：两条排队消息之间人格被更新，测试端点观察到各自使用接受时的版本。
- S11（Main 与项目段部分；Room 部分在 B7 完成）：在一个段写入的习惯，在另一个段的下一次请求中出现；项目 `AGENTS.md` 只出现一次。

## 完成记录

- **集成提交**：`main` 合并提交 `cf7061e`（区间 `01dc005..cf7061e`，103 文件，+9456/-483；含 Wave 1 `B4a` `571ac10`、`B4b` `dff8b3d`，Wave 2 `B4c` `ca0c297`，及评审修复 `f08cb73`..`aae4a7c`）。
- **评审结论**：单评审 **Astra R10 `APPROVE`**（`aae4a7c`）。前 9 轮修复覆盖了 Run 绑定回环上下文交付与正向确认、Linux `O_NOFOLLOW` 目录句柄不可变文件落盘与 SQLite 串行回收、接纳时 `personaVersionRefs` 冻结、`update_self_agreement` 真实用户消息 `sourceRef` 事务重验、Pi 权限钩子受控白名单与桥接来源校验、发送屏障与 `assemblyId` 证据原子结算、以及 8 类 Pi API（含 Anthropic OIDC 令牌交换、Azure `openai-completions` 空 `baseUrl`、Google MLDev/Vertex/双斜杠/query/fragment）的精确推理路由分类。
- **独立全量门禁（Grok 4.6 xhigh，Node `v26.13.1` / pnpm `12.14.0` / 固定 Pi `1.6.0`，基于 `cf7061e`）**：
  - `pnpm install --frozen-lockfile`（0）、`pnpm build`（8/8 通过，零 `.do-it/` 导入）、`pnpm typecheck`（33/33 通过，0 TS 错误）+ `t3` / `@t3tools/desktop` `effect-tsgo tsrs --noEmit`（0 错误）、`pnpm lint`（0 错误，7094 文件）、`pnpm run knip:check`（3/3 通过）、`vp fmt --check`（102 个 B4 非文档文件全过）。
  - 结构与命名审计：49 个新增文件均 `<500` 行（最大 `PersonaDocuments.test.ts` 435 行）；102 个非文档改动文件零卡号/决定号/场景号残留；零 `utils`/`helpers`/`misc`/`common` 目录；零 `.do-it/` 产物导入。
  - **B4 场景与 B1–B3 回归定向运行**：**25 文件 / 134 用例全绿（0 失败、0 跳过）**——S06 人格冻结 `personaFreeze.integration.test.ts`（4/4）；S10 `PersonaDocuments.test.ts`（12）、`PersonaCommands.test.ts`（2）、`PersonaFilesystem.test.ts`（2）、`personaMcp.integration.test.ts`（4）、`personaRpc.integration.test.ts`（3）、`113_PersonaDocuments.test.ts`（2）、`packages/contracts/src/exodus/persona.test.ts`（6）、`packages/client-runtime/src/exodus/persona/persona.test.ts`（3），共 34/34；公共装配 `ContextAssembler.test.ts`（8）、`ContextAssembler.sources.test.ts`（7）、`personaAssembly.integration.test.ts`（2），共 17/17；S11（Main/项目段与 Pi 交付/证据）`personaInjection.integration.test.ts`（6）、`mcpExtensionSource.context.test.ts`（4）、`executionPermit.integration.test.ts`（4）、`piModelEvidence.integration.test.ts`（9）、`piNodeTransportGuard.integration.test.ts`（7），共 30/30；B1–B3 回归 8 文件共 49/49。
  - **全工作区串行测试**：29/30 个包全绿（含 `apps/web` 全部 395 个 unit 文件 / 5810 用例）；共 2194 文件 / 27802 用例，2187 文件 / 27765 用例通过，23 跳过。
- **已知基线项（非 B4 引入）**：`apps/web` 中 7 个既有浏览器测试文件（14 用例：`ChatView.browser.test.tsx`、`ChatView.handoffCompaction.browser.test.tsx`、`ChatView.modelPick.browser.test.tsx`、`ProviderUpdatesAction.browser.test.tsx`、`useDraftEnvironmentRouting.browser.test.tsx`、`ProviderSettingsPanel.environment.browser.test.tsx`、`SidebarProviderUpdatePill.browser.test.tsx`）因仍引用 B1 已退役的 `codex`/`claudeAgent` provider/模型标签而失败；B4 区间 `01dc005..cf7061e` 未改动 `apps/web/` 任何文件。
- **`NOT_VERIFIED`**：
  - S11 的 Room 部分归 B7（本卡已提供 `room_member` 夹具验证，Room 正式授权与注入待 B7 关闭）。
  - 真实商业模型外网端点未调用（隔离约束；Anthropic/Azure/Google/Codex 均通过固定 Pi 1.6.0 本地回环端点实测）。
  - 非 `linux-x64` 平台（darwin/win32/aarch64）Pi digest 未验证。
  - `pnpm graphqlgen --check` 根脚本不存在。

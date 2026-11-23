# B3 — Pi 执行边界：冻结、工具上限、发送屏障、准入

| 状态        | 依赖   | 实现                                           | 评审                   |
| ----------- | ------ | ---------------------------------------------- | ---------------------- |
| in_progress | B1, B2 | 2×GPT-6.2 Sol high + Grok 4.6 xhigh → Sol 收口 | 双评审（Astra + Neon） |

**规范**：[architecture §8–§10](../../specs/architecture.md#8-接受时冻结)、[architecture §7](../../specs/architecture.md#7-pi-only-与执行适配)。

## 目标

Exodus 的执行配置在接受时冻结、起跑时校验；禁用的工具在任何路径都调不到；撤权后受保护的内容不会再发给模型；项目准入与来源授权有唯一入口，覆盖 T3 原生工具。

## 范围内

- **`ExecutionSnapshot`**：在接受时冻结并持久化（字段见规范 §8；`personaVersionRefs` 字段预留，由 B4 填充）。所有 Exodus 发送显式传 `modelSelection`，不依赖 `followsThreadSelection`（`apps/server/src/orchestration-v2/Orchestrator.ts:1069`、`:7946`）。
- **Skills 执行约束**：按快照中的 `allowedSkillIds` 在 Pi 加载侧过滤全局与项目 Skills，恢复、切模型后仍生效；只加载当前执行项目的 Skills；Skill 不增加工具权限。配置来源由 B5 提供，本卡以快照字段为输入（B5 之前用测试构造的快照验证）。
- **起跑校验**：比较 workspace identity；识别 `RuntimePolicy` 的多根查询失败降级为单目录（`apps/server/src/orchestration-v2/RuntimePolicy.ts:165`）；失配时明确失败并给出原因。工具续步、插话、重试保持同一 Run 的冻结值；保存实际采用值供诊断。
- **工具上限**：一份策略同时驱动 Pi `--tools/--exclude-tools`（`packages/provider-pi/src/server/mcpInjection.ts:266`）、声明与发现过滤、`tool_call` 调用检查。定义无项目会话的默认工具集合。检查放在审批判断之前（Full access 在 `packages/provider-pi/src/server/mcpExtensionSource.ts:365` 早退）。覆盖：嵌套调用（Pi `core/agent-session.ts:813` 经 `beforeToolCall` 带 `parentToolCallId`）、codemode/deferred（`:1652`）、`tool_search` 重新激活（Pi `extensions/tool-search/tool.ts:309`）、别名重算（`mcpExtensionSource.ts:504`）、动态注册、恢复、切模型。canonical tool ID 规范化只在一处。Pi 非空 `--tools` 若不含 `mcp__` 选择项可能保留未匹配的 MCP 工具注册（Pi `core/agent-session.ts:539`），需验证。
- **发送屏障**：Pi hook 抛错只记日志并继续发送（Pi `core/extensions/runner.ts:1334`、`:1394`、`:1474`），不能依赖扩展异常阻断。从以下两种方案选定一种，将适用的连接类型与理由报协调者确认后再实现：
  1. 在固定 Pi 制品的 provider 调用路径（Pi `core/model-runtime.ts:744`、`core/sdk.ts:412`）加入不可被普通扩展绕开的实时许可校验（需维护 Pi 补丁或自建 Pi 构建）；
  2. 所有 Pi 模型请求经 Exodus 本地回环代理转发，代理按每个 session 的凭据核对 binding 许可后再转发（需验证 Pi 各供应商与订阅登录方式能否走代理）。
     两种方案都必须覆盖主回合、工具续步、重试、压缩、摘要与缓存保温（Pi `core/cache-warmer.ts:261`）。若选 Pi 补丁，更新 `pins.json`，用补丁制品重跑 B1 兼容合同。
- **MCP 身份绑定 Run**：T3 scope 只有 `threadId/providerSessionId`（`packages/provider-core/src/server/mcpSession.ts:10`）。接管同线程凭据复用与签发（`apps/server/src/orchestration-v2/ProviderSessionManager.ts:654`、`apps/server/src/mcp/McpSessionRegistry.ts:128`），在受信路径绑定实际 `runId` 与 binding generation，拒绝上一 Run 的迟到请求。`mcpExtensionSource.ts:386` 检查缺少 MCP endpoint/token，缺失时阻止需要授权上下文的 Exodus 运行。
- **项目准入与来源授权入口**：实现 `BotProjectGrant` 的授予/撤销命令，授权判定来自真实 binding。B2 的 `SourceReader` 与 T3 原有跨线程/跨项目 MCP 工具（`apps/server/src/mcp/OrchestratorMcpService.ts:1479`）接入统一入口。撤权后阻止新读取、派发与发表，并把依赖受限来源的 binding 标为不可重放（Main 换段归 B6，Room 重建 binding 归 B7）。

## 范围外

- 人格内容与注入（B4）；只预留 `personaVersionRefs`。
- 公共上下文装配（B4，本卡只提供它调用的来源授权入口）；换段与交接材料（B6）、Room 历史材料（B7）。
- Bot Skills 配置的存储与命令（B5，本卡只按快照字段执行）。
- `html_render` 加固（B10）。
- 新 OS 沙盒。

## 写入范围

`packages/provider-pi/src/server/`、`packages/provider-core/src/server/mcpSession.ts`、`apps/server/src/orchestration-v2/RuntimePolicy.ts`、`apps/server/src/orchestration-v2/ProviderSessionManager.ts`、`apps/server/src/mcp/McpSessionRegistry.ts`、`apps/server/src/mcp/OrchestratorMcpService.ts`（授权接入部分）、`apps/server/src/exodus/`（runtime、authorization、`SourceReader` 授权接入）、Pi 补丁或回环代理所需目录、`pins.json`。

## 分片与并行计划

| 波次           | 切片  | 模型             | 独占写入范围                                                                                                                                                                            | 负责内容与交接                                                                                                                                                                |
| -------------- | ----- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行） | `B3a` | GPT-6.2 Sol high | `apps/server/src/exodus/runtime/`、`apps/server/src/orchestration-v2/RuntimePolicy.ts`、Pi Skills 加载过滤部分                                                                          | `ExecutionSnapshot` 冻结与持久化（预留 `personaVersionRefs`）、显式 `modelSelection`、起跑 workspace/多根降级校验、按 `allowedSkillIds` 过滤 Skills（S06 前置、S34 执行部分） |
| Wave 1（并行） | `B3b` | GPT-6.2 Sol high | `packages/provider-pi/src/server/{mcpInjection,mcpExtensionSource}.ts`、Pi 补丁或回环代理目录、`pins.json`（若需更新）                                                                  | canonical tool ID 唯一规范化、工具上限全路径拦截（含嵌套/deferred/`tool_search`/别名/Full access）；先报协调者确认发送屏障方案（Pi 补丁或本地回环代理）再实现（S07、S08）     |
| Wave 1（并行） | `B3c` | Grok 4.6 xhigh   | `apps/server/src/exodus/authorization/`、`apps/server/src/exodus/sources/`、`apps/server/src/mcp/OrchestratorMcpService.ts`（授权接入部分）                                             | `BotProjectGrant` 授予/撤销命令与投影、统一来源授权入口接入 `SourceReader` 与 T3 跨线程/跨项目 MCP 工具、撤权标记 binding 不可重放（S31 授权部分、S09 跨项目部分）            |
| Wave 2（合流） | `B3d` | GPT-6.2 Sol high | 基于 `B3a`–`B3c` 合流分支：`packages/provider-core/src/server/mcpSession.ts`、`apps/server/src/orchestration-v2/ProviderSessionManager.ts`、`apps/server/src/mcp/McpSessionRegistry.ts` | MCP 身份绑定实际 `runId` 与 binding generation，拒绝旧 Run 迟到请求；缺失凭据阻止运行；全边界联调 S06/S07/S08/S09/S31/S34                                                     |

## 验收

- S06 前置证据（B5 关闭）：测试端点观察到执行使用接受时冻结的模型，验证多根降级与 workspace 失配均明确失败、工具续步保持配置。
- S07：测试端点 + 真实 Pi 验证所有路径无法实际调用禁用工具；Full access 不取消上限。
- S34（执行部分）：快照中未允许的 Skill 不被 Pi 加载；切到项目 B 时不加载项目 A 的 Skills；Skill 不带来额外工具。
- S08：撤权后测试端点收到的受保护请求数为零（含续步、重试、压缩、保温）；扩展缺失或授权查询异常时阻止执行。
- S09：通过 T3 原生跨线程/跨项目工具访问无准入项目被拒。同一线程 Run A 结束、Run B 开始后，A 的迟到 MCP 请求被拒，B 的合法请求成功。
- S31（授权部分）：`SourceReader` 按实时授权分别验证合法分页读取与撤权后的拒绝。
- 在交付说明中列出 T3/Pi 核心改动与理由，含发送屏障方案。

## 完成记录

（待填写）

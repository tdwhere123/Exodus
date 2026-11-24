# B3 — Pi 执行边界：冻结、工具上限、发送屏障、准入

| 状态 | 依赖   | 实现                                           | 评审                   |
| ---- | ------ | ---------------------------------------------- | ---------------------- |
| done | B1, B2 | 2×GPT-6.2 Sol high + Grok 4.6 xhigh → Sol 收口 | 双评审（Astra + Neon） |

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

- **集成提交**：本地 `main` 合并提交 `dc4ab62`（合入 `B3a` `a251eff`、`B3b` `3e65449`、`B3c` `d06865a`、`B3d` `13636f6` 与双审修复 `c425472`、`873994c`、`588eda3`、`69125c3`、`06590af`、`089cefb`）。
- **固定版本与发送屏障方案**：Pi `1.6.0`（`earendil-works/pi@69a6993486acee850d14a4a1547daa4a167228ad`，未改写 `~/.pi/`）。因实测 Pi `before_provider_request` 抛错仅记日志不阻断，且 `HTTP_PROXY` 无法覆盖复用连接与 Codex WebSocket `response.create` 帧，经协调者确认采用方案 1 的 Exodus 自有 Node preload 传输守卫：校验 `pins.json` 中固定 Pi bundle 块 SHA-256，并在 `fetch`、Node `http`/`https` 首次 socket 写入及 Codex WebSocket 升级/帧发送前实时调用回环 `POST /mcp/execution-permit`，同时将已鉴权 MCP 回环 `fetch` 固定在 preload 自有 loopback `node:http` Agent（免疫 Undici per-request/global dispatcher 与 3xx 重定向）。核心改动已登记至 [`docs/handbook/fork-baseline.md`](../../../docs/handbook/fork-baseline.md)。
- **双评审签收**：Astra R7 `APPROVE`、Neon R7 `APPROVE`（全部安全、并发、DI 装配与反膨胀项闭环）。
- **独立全量验证门禁（Grok 4.6 xhigh，WSL2 Linux x64 / Node `v26.13.1` / pnpm `12.14.0`）**：**`PASS`**
  - `pnpm install --frozen-lockfile`（0）、`build` 8/8（0，源码与 `dist/` 零 `.do-it/` 引用）、`typecheck` 33/33 + `t3` & `@t3tools/desktop` `effect-tsgo`（0）、`pnpm lint`（0 errors，7045 文件）、`vp run knip:check` 3/3（0）、`graphqlgen --check`（0）。
  - 全仓串行测试（`--maxWorkers 2`）：**1,928 文件，26,192 通过，0 失败，23 跳过**（含 `apps/server` 489 文件 7,239 通过、`@t3tools/provider-pi` 9 文件 265 通过、`@t3tools/contracts` 34 文件 219 通过、`@t3tools/client-runtime` 191 文件 2,424 通过、`@t3tools/web` unit 395 文件 5,810 通过、`@t3tools/mobile` 328 文件 3,735 通过、`@t3tools/desktop` 126 文件 1,257 通过）。
  - 验收场景真实边界覆盖：S06 前置（5 文件 32 用例）、S07（5 文件 58 用例，真实 Pi 1.6.0）、S08（3 文件 37 用例，真实 Pi 1.6.0 + Node HTTP/S + Codex WS + 标题生成跳过）、S09（13 文件 194 用例，真实 HTTP MCP + 生产 `RuntimeLayer` + 远程委派/定时任务/Fork 祖先隔离）、S31 授权部分（4 文件 16 用例，含跨项目来源依赖撤权失效）、S34 执行部分（3 文件 19 用例，真实 Pi 1.6.0）、B1/B2 回归（2 文件 11 用例）。
  - 结构与命名审计：33 个新增文件全部 `<800` 行，新增源码文件全部 `<500` 行；`8ff46f7..dc4ab62` 源码/测试 diff 零卡号/决定号/场景号。
- **已知限制与 `NOT_VERIFIED`**：
  - 受保护调用方对定时任务的创建/更新/删除/立即执行统一 fail-closed 返回 `capability_denied`，待 B12 引入定时任务 Bot 归属与冻结快照派发后放开；`restricted_work` 来源读取统一 fail-closed 返回 `source_scope_denied`，待 B8 引入持久化 WorkItem 归属后放开。
  - `apps/web` browser 项目（~250 文件，上游 Vitest browser mocker 问题）、打包桌面安装器 E2E、商用模型外网端点、S31 Room 多投递同来源（B7）、非 `linux-x64` 平台 Pi digest 与 46 个 B3 之外既有的 `vp fmt --check` 上游漂移文件记为 `NOT_VERIFIED`。

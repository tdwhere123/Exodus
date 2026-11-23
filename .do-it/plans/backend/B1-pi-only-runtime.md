# B1 — 只保留 Pi

| 状态 | 依赖 | 实现 | 评审 |
| --- | --- | --- | --- |
| planned | B0 | Grok 4.6 xhigh | Neon |

**规范**：[architecture §7](../../specs/architecture.md#7-pi-only-与执行适配)、[architecture §13](../../specs/architecture.md#13-本机隔离与发行)。

## 目标

生产依赖树、服务注册、可写配置、UI、安装器与发行物都只能启动 Pi；Pi 内多家模型供应商与模型选择可用；建立后续所有卡复用的本地可编程测试端点与 Pi 兼容合同测试。

## 范围内

- **删除非 Pi driver**：Codex、Claude、Cursor、Grok、Fx、OpenCode、Antigravity、Kiro、Muse、ACP Registry。包括独立 driver 包（7 个，约 202 个文件）、`apps/server/src` 中的内联实现与适配器（路径含 Codex/Claude/Antigravity 的约 275 个文件，含测试与 fixture）、它们的 SDK 依赖。先查反向依赖再删。
- **注册与配置收敛**：`apps/server/src/provider/builtInDrivers.ts:33`（driver）与 `:57`（usage reader）、`packages/client-runtime/src/providerClients.ts:32`、`packages/contracts/src/settings.ts:1647`（默认启用实例当前是 Codex/Claude，改为 Pi）、配置 union、默认值与 settings 迁移。产品未上线、无旧数据，不保留旧 driver 的配置 decoder。
- **安装与登录**：移除非 Pi runtime 的探测、安装、升级、登录、凭据适配与菜单。
- **前端最小清理**：去掉 runtime 选择器与非 Pi 的设置页，保留 Pi 实例、账号与模型选择。其余 UI 不动。
- **构建与发行**：workspace、dependencies、脚本、CI、测试项目、录制器、资源、lockfile 同步清理。
- **固定 Pi 制品**：确定实际启动的 Pi 可执行文件（版本 `1.6.0`，源码 `earendil-works/pi@69a6993486acee850d14a4a1547daa4a167228ad`），把路径、版本、摘要写入 `pins.json` 并列在交付说明中，供协调者登记。
- **本地可编程测试端点**：一个仓库内测试工具，提供 Pi 可连接的模型端点，可编排响应（文本、工具调用、延迟、错误）、计数请求并保存完整 payload。之后所有卡的真实 Pi 边界测试复用它。
- **Pi 兼容合同测试**：用真实 Pi 进程 + 测试端点验证：RPC 启动、模型目录、发送与流式、工具调用与结果、嵌套工具事件、停止、Run 终态、原生 resume、基础原生 fork。T3 现有 replay fixtures（`apps/server/src/orchestration-v2/testkit/PiReplayFixtures.integration.test.ts`）保留为回归，但不作为兼容证据。

## 范围外

- 工具上限、发送屏障、冻结（B3）。
- `IdleCompaction` 推广到 Pi（B6）。删除 Claude driver 时保留完整调度链：`IdleCompaction.ts`、`IdleCompactionService.ts`（`:40` 目前只筛 Claude 实例）、设置中的 `idleCompaction` 解析与 `@t3tools/shared/claudeCompaction`。只删除 Claude 专属的调用方。
- `provider-core` 与 `ProviderSwitchService` 中 Pi 依赖的部分必须保留（`packages/provider-pi/package.json:29`、`packages/provider-core/src/server/mcpSession.ts:10`、`apps/server/src/orchestration-v2/ProviderSwitchService.ts:67`）；只删跨 runtime 的死分支。
- 不误删 source-control provider、secret provider，或 Pi 内的 OpenAI/Anthropic/Google/OpenRouter/自定义模型连接。
- MCP Apps 代码保留（Pi 未实现，见 [backlog](../backlog.md)）。
- T3 Connect 客户端协议、Relay 合同、设备配对及相关实现保留；清理 driver 时只删其中与非 Pi runtime 直接耦合的分支，不删模块，不破坏其构建与测试。

## 写入范围

`apps/server/src/provider/`、`apps/server/src/orchestration-v2/Adapters/`、非 Pi 的 `packages/provider-*`、`packages/contracts/src/settings.ts`、`packages/client-runtime/src/providerClients.ts`、设置相关前端路由与组件、根与各包 `package.json`、lockfile、CI 与发行脚本、`pins.json`、新增测试端点目录。

与 B2 并行时，`package.json`、lockfile 与 `packages/contracts/src/settings.ts` 归本卡。

## 验收

- S02：在生产构建产物、服务注册、设置 RPC、安装器中都无法启用非 Pi runtime（列出检查方法）；保留的继承功能（PR、Issues、Workflows、设备、手机端、预览）仍能构建。
- S03：通过测试端点验证显式 Pi 实例 + 模型 + effort 被实际采用。
- Pi 兼容合同测试全部通过，记录 Pi 制品摘要。
- 受影响包的 typecheck、lint 与针对性测试通过，S02 的构建证据由集成门禁提供。

## 完成记录

（待填写）

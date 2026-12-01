# BE-07 — Pi 模型提供商登录、API Key 与自定义端点认证接入

| 类型                                        | 依赖 | 单写者共享文件                                                      |
| ------------------------------------------- | ---- | ------------------------------------------------------------------- |
| 后端高优可用性闭环（阻塞 `FE-09` 真机登录） | —    | 若扩展 `packages/contracts/src/{execution,host}` 则按单写者顺序合入 |

**规范与依据**：[AGENTS.md（Pi-only runtime & strict isolation）](../../../AGENTS.md)、[product D01、D25](../../specs/product.md)、[architecture §§4、6](../../specs/architecture.md)。

## 目标

解决当前用户在 Exodus 图形界面无法登录和配置模型提供商的根因：为唯一的 `PiDriver` 补齐 `ProviderAuthController`（对接 Pi 1.7.0 原生 `pi auth login/logout/check` 与受管 `PI_CODING_AGENT_DIR` 下的 `auth.json` / `models.json`），支持各上游模型提供商的 OAuth/设备码/浏览器回调登录、API Key 保存与移除、以及 OpenAI 兼容自定义端点与模型配置，使前端模型设置彻底脱离“去终端手动跑命令”的断头路。

## 范围内

- **补齐 `PiDriver` 认证控制器（`packages/providers/pi/src/server/`）**：
  - 当前 `PiDriver.create`（`driver.ts:220–254`）未挂载 `auth` 控制器，导致 `provider.setup?.canAuthenticate` 恒假，且调用 `ProviderAuthService` 直接抛 `"This provider does not support sign-in in T3 Code."`（`ProviderAuthService.ts:82`）；
  - 基于受管实例隔离目录 `PI_CODING_AGENT_DIR`（严禁读写宿主 `~/.pi`），接入 Pi 1.7.0 原生认证能力（`pi auth login <provider> [--api-key] [--no-browser]`、`pi auth logout <provider>`、`pi auth check --provider <provider> --json`），暴露各子提供商（如 Anthropic、OpenAI、Google/Gemini、xAI、DeepSeek、OpenRouter、GitHub Copilot 等）的可用认证方式（OAuth / Device Code / API Key）、当前就绪状态与登出/移除凭证操作；
  - 支持受管 `models.json` 中自定义 OpenAI 兼容提供商（Base URL、API Key 绑定、模型 ID/名称/上下文能力声明）的安全增删改查与模型列表即时刷新。
- **清理遗留错误文案与状态同步**：
  - 将 `ProviderAuthService.ts:82` 中的 `"T3 Code"` 遗留文案清理为 Exodus 准确语义；
  - 凭证或自定义端点变更后自动触发 `ProviderRegistry` 快照刷新与受影响会话凭证失效重绑（保留 `ProviderAuthService.stopSessions` 安全语义）。

## 范围外

- 恢复任何非 Pi 的退役 Agent Driver（严守 Pi-only）。
- 前端设置与首次引导界面重设计（归 `FE-06`、`FE-08`、`FE-09`）。

## 写入范围

`packages/providers/pi/src/**`、`apps/server/src/execution/provider/credentials/ProviderAuthService.ts`、必要的 `packages/contracts/src/{execution,host}/` 协议字段扩展及 `packages/providers/pi/test/` / `apps/server/test/execution/provider/` 真实边界测试。

## 关键源码事实

- `packages/providers/pi/node_modules/@earendil-works/pi-coding-agent`（1.7.0）已内置 `pi auth login/logout/check` 与 `auth.json` / `models.json` 机制；测试必须使用临时隔离 `HOME` 与 `PI_CODING_AGENT_DIR`、本地可编程端点，零付费调用、零触碰 `~/.pi`。

## 验收门禁

- 隔离 `PI_CODING_AGENT_DIR` 实测覆盖：查询子提供商认证列表与就绪态、保存/更新/移除 API Key、启动与取消 OAuth/设备码交互流、增删自定义兼容端点与模型、保存后 `ServerProvider.models` 即时发现新模型且重启持久保持。
- 凭证脱敏检查（日志、错误详情与快照绝不泄露明文 Key/Token）；通过受影响包 `vp run typecheck`、真实子进程边界测试与 `pnpm check:changed`。验收通过后删卡。

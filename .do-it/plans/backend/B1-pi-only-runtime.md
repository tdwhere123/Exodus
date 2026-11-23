# B1 — 只保留 Pi

| 状态 | 依赖 | 实现                                            | 评审 |
| ---- | ---- | ----------------------------------------------- | ---- |
| done | B0   | 3×Grok 4.6 xhigh + GPT-6.2 Sol high → Grok 收口 | Neon |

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

与 B2 并行时，`package.json`、lockfile 与 `packages/contracts/src/settings.ts` 归本卡 Wave 2 收口切片 `B1e`。

## 分片与并行计划

| 波次           | 切片  | 模型             | 独占写入范围                                                                                                                                                              | 负责内容与交接                                                                                                                                                                     |
| -------------- | ----- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行） | `B1a` | Grok 4.6 xhigh   | 非 Pi `packages/provider-*`、`packages/effect-acp`、`packages/effect-codex-app-server`（查清反向依赖后删除）                                                              | 删除独立非 Pi provider 包及其专用支撑包；不改 `apps/` 与根 `package.json`/lockfile，输出待清依赖清单交 `B1e`                                                                       |
| Wave 1（并行） | `B1b` | Grok 4.6 xhigh   | `apps/server/src/provider/`（不含 `builtInDrivers.ts`）、`apps/server/src/orchestration-v2/Adapters/` 与内联 Codex/Claude/Antigravity 实现、探测/安装/登录代码及 fixture  | 删除服务端内联非 Pi driver 实现与测试；保留 `IdleCompaction` 调度链、`provider-core`/`ProviderSwitchService` 的 Pi 路径与 T3 Connect 非耦合部分；不改 `package.json`/`settings.ts` |
| Wave 1（并行） | `B1c` | Grok 4.6 xhigh   | `apps/web/`、`apps/desktop/`、`apps/mobile/` 中的 runtime 选择器与非 Pi 设置/登录/安装入口                                                                                | 前端/桌面/移动最小清理，保留 Pi 实例、账号、模型选择与 T3 Connect；输出待移除的 `client-runtime`/`contracts` 引用清单交 `B1e`                                                      |
| Wave 1（并行） | `B1d` | GPT-6.2 Sol high | `pins.json`、新增本地可编程测试端点目录与真实 Pi 兼容合同测试目录                                                                                                         | 确定真实 Pi 1.6.0 可执行路径与摘要写入 `pins.json`；构建可复用本地测试端点，用真实 Pi 进程跑通 RPC/模型目录/流式/工具/嵌套工具/停止/resume/fork 合同测试（含 S03）                 |
| Wave 2（合流） | `B1e` | Grok 4.6 xhigh   | 基于 `B1a`–`B1d` 合流分支：`builtInDrivers.ts`、`providerClients.ts`、`packages/contracts/src/settings.ts`、根与各包 `package.json`、`pnpm-lock.yaml`、CI/录制器/发行脚本 | 统一收口全局注册、默认实例改为 Pi、清理 workspace/依赖/lockfile 与脚本，跑通 S02、S03 与受影响包检查                                                                               |

## 验收

- S02：在生产构建产物、服务注册、设置 RPC、安装器中都无法启用非 Pi runtime（列出检查方法）；保留的继承功能（PR、Issues、Workflows、设备、手机端、预览）仍能构建。
- S03：通过测试端点验证显式 Pi 实例 + 模型 + effort 被实际采用。
- Pi 兼容合同测试全部通过，记录 Pi 制品摘要。
- 受影响包的 typecheck、lint 与针对性测试通过，S02 的构建证据由集成门禁提供。

## 完成记录

- **已合入本地 `main`**（最终验证基线 `0a54447`，独立全量门禁 R2 `PASS`）：
  - `14af38f`（B1a）：反向依赖审计并删除 10 个独立非 Pi 包（266 文件）。
  - `c0a5265`（B1b）：删除 `apps/server/src/` 内联非 Pi 驱动、适配器、登录/安装代码与夹具（634 文件），保留 `IdleCompaction` 链、T3 Connect 与历史迁移。
  - `ca0bfd2`（B1c）：Web / Desktop / Mobile 最小 Pi-only 清理（74 文件）。
  - `aed76c3`（B1d）：`pins.json` 固定 Pi `1.6.0`（源码 `earendil-works/pi@69a6993486acee850d14a4a1547daa4a167228ad`，Linux x64 `cli.js` SHA-256 `e79626f2dd6f94aa45d30f3fa63cd84319a6eefcd150b353cfaf274366926774`）、新增本地可编程测试端点 `apps/server/src/exodus/testkit/localModelEndpoint.ts` 与真实 Pi 1.6.0 兼容合同测试。
  - `81b1d4a`（B1e）+ `86ec8cf`（R1 修复）+ `c2ca395`（合入 `main`）+ `3345186`（注释去卡号）：全局收口 `builtInDrivers.ts` / `providerClients.ts` / `settings.ts`（默认启用 Pi、禁用非 Pi 项目覆盖与设置 RPC 写入）、`pnpm-workspace.yaml` / `pnpm-lock.yaml` / `evals`，恢复 MCP Apps 与 Claude-only `IdleCompaction`，移植 `pins.json` 为 `~/` 路径。
  - `d3e4ce6` / `a66ff22` / `6a3657f`（门禁补齐）：将 39 个继承 T3 测试文件迁至 Pi-only，顺带修复 4 处真实生产问题（`apps/mobile/src/lib/modelOptions.ts`、`apps/web/src/composerDraftStore.ts`、`apps/server/scripts/migrate-dev-db.ts`、`apps/server/src/usage/cliproxyUsageParsers.ts`）。
- **评审结论**：Neon R2 `APPROVE`（0 Critical / 0 Major；Minor 注释卡号已于 `3345186` 清零）。
- **独立全量门禁结果（R1 `3345186` + R2 `0a54447`，WSL2 Linux x64 / Node `26.13.1` / pnpm `12.14.0`）**：
  - `pnpm install --frozen-lockfile`：通过（0）。
  - `pnpm build`：通过（8/8），且审计构建产物 `apps/server/dist/`、`pnpm-lock.yaml`、`node_modules/` 零退役非 Pi 运行时/SDK。
  - `pnpm typecheck`：通过（33/33），`apps/server` 与 `apps/desktop` `effect-tsgo tsrs --noEmit` 均 exit 0。
  - `pnpm lint`：通过（0 errors，15 条上游既有警告）；`vp run --concurrency-limit 1 knip:check`：通过（3/3）。
  - 单元测试（分包串行）：24 个未改包在 `3345186` 全绿 + 5 个修复包在 `0a54447` 全绿（`@t3tools/evals` 496/496、`@t3tools/client-runtime` 2424/2424、`@t3tools/mobile` 3735/3735、`@t3tools/web` unit 5810/5810、`apps/server` 479 文件 7167/7167 通过、17 条主机/平台条件跳过）。
  - S02（`runtimeRegistry.test.ts` 8/8）、S03（`piProductionDriver.integration.test.ts` 2/2）、Pi 1.6.0 兼容合同（`piCompatibility.integration.test.ts` 5/5）、`PiReplayFixtures`（8/8）全通过。
- **T3/Pi 核心改动台账**：已登记于 [`docs/handbook/fork-baseline.md`](../../../docs/handbook/fork-baseline.md)。
- **`NOT_VERIFIED`**：`apps/web` 完整 ~250 文件 browser 测试套件（沿用 B0 上游 Vitest browser mocker 跨文件异常）；打包后的桌面安装包/独立安装器端到端运行未实测；根部并发 `pnpm test` 因 WSL2 ~11 GB 内存改由全包串行验证替代。

# B4R1 — 无价值外围模块清除、历史兼容退役与边缘隔离

| 状态        | 依赖           | 实现                                                      | 评审                   |
| ----------- | -------------- | --------------------------------------------------------- | ---------------------- |
| in_progress | B1, B2, B3, B4 | Grok 4.6 xhigh + GPT-6.2 Sol high（单能力短片端到端自绿） | 双评审（Astra + Neon） |

**规范**：[product §1–§2](../../specs/product.md#1-产品定位)、[product §4 D24](../../specs/product.md#4-已确认的产品决定)、[architecture §1](../../specs/architecture.md#1-运行结构与目录)、[architecture §7](../../specs/architecture.md#7-pi-only-与执行适配)、[architecture §13](../../specs/architecture.md#13-本机隔离与发行)。

## 目标

在大规模拆解核心大文件（`B4R2`）之前，按**一次派发只退役一个独立能力族、当次同步收口其全部调用方/注册表/manifest/lockfile/CI 脚本并自绿提交**的节奏，彻底清除无价值外围模块、退役协议、T3 V1 运行时导入链与已核实非 Pi 死分支，并将暂不启用的参考模块从启动与回合热路径摘除。

## 前置检查与硬性保留边界

- **前置基线**：`B4` 已合入 `main` 并结项（`cf7061e` / `073584b`，`S10` 证据已登记，29/30 包门禁全绿；`B4` 完成记录第 61 行登记的 7 个仍引用已退役 `codex`/`claudeAgent` 标签的 `apps/web/*.browser.test.tsx` 基线遗留文件，统一纳入本卡子片 `3e` 闭环清理或迁至 Pi）。
- **端到端自绿铁律**：取消一切“本片只删目录、把 `package.json`/注册表/`server.ts` 留给收尾片”的做法。每个派发短片直接拥有目标能力的最后一批调用方、服务端/共享注册表、`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`knip.jsonc`、发行脚本/CI 工作流与对应测试，提交前必须在自身分支通过 `typecheck`、局部 `lint` 与定向测试。
- **严禁误删的保留项**：
  1. **保留 `IdleCompaction*` 与 `@t3tools/shared/claudeCompaction` 完整链路**（交由 `B6` 连同 Web/Mobile/Client 全部活跃消费者一次性原子替换为 Pi 压缩）；
  2. **保留 `ProviderTurnStartService.ts:180` 错误分类中仍在使用的 `ExodusTurnPrepareError`** 及 `B3`“明确拒绝 vs 结果未知”语义；
  3. **保留本地 `observability/` 与 `resourceTelemetry/`**（只删 PostHog 云端上报 `apps/server/src/telemetry/`）；
  4. **保留通用源控包**（`github`、`gitlab`、`forgejo`、`bitbucket`、`azure-devops`）及 Connect/Relay/配对/移动端能力底座。

## 范围内

1. **营销站、上游专属自动化与三个内部小众源控包退役**：
   - 删除 `apps/marketing/`，同批清理根 `package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`knip.jsonc`、`scripts/release-smoke.ts`、`.github/workflows/release.yml` 营销构建部署作业及 `.github/scripts/vercel-deployment-output.test.cjs` 步数断言；删除 `.agents/skills/{contribution-triage,launch-video}/`、`.macroscope/`、`.coderabbit.config.ts` 与 `@coderabbitai/config` 依赖；更新根 `AGENTS.md`（`D01–D28` 与技能列表）并清理工作区未跟踪空包目录。
   - 退役 `packages/source-control-{cursor-origin,tanstack-source,gitcafe}`，同批清理 `packages/source-control-definitions` 注册与转导出、`apps/server/src/sourceControl/sourceControlDefinitions.ts` 静态驱动导入、`apps/server/package.json` 依赖、`apps/server/src/pullRequest/pullRequestTarget.ts`（如 GitCafe helper 调用）、`scripts/release-smoke.ts`、`knip.jsonc` 与 `pnpm-lock.yaml`。
2. **历史 V1 导入移除、参考模块按需化隔离与非 Pi 死分支清理**：
   - 完整移除 `apps/server/src/orchestration-v2/legacy/`（`LegacyV1ThreadImporter`、`LegacyV1Cutover` 测试）及其在 `ProjectService`、`ThreadManagementService`、`ProjectionMaintenance`、`runtimeLayer`、`serverRuntimeStartup.ts`、`ws.test.ts` 的全部导入。
   - 将 `AgentSessionScanner` / `AgentSessionImporter` 改造为按需加载边界（同步调整 `runtimeLayer.ts` 与 `ws.ts` 服务获取点，脱离默认启动常驻）；隔离 `guest/` 核心写分支与 `mcpApps/` 无消费者回合热路径；逐项清理已核实无消费者的非 Pi 死分支（`FULL_CATALOG_DRIVERS`、`antigravitySuffixedModel`、旧 `goalDriverFor`、Codex 裁剪特判、`usage/cliproxy*` 死分支，以及 `apps/web` 中 7 个仍引用退役 `codex`/`claudeAgent` 标签的 `*.browser.test.tsx` 遗留夹具）。
3. **跨层废弃协议逐项退役**：
   - 独立退役 `triage`（`apps/server/src/triage/`、`cli/triage.ts`、`docs/user/triage.md`、WS/合同/测试）；
   - 独立退役 `acpRegistry` / `AcpRegistryIcon`（先清 Web/Mobile/Client 展示与模型选择消费点，同批删 `packages/contracts/src/acpRegistry.ts`）；
   - 独立退役 PostHog `telemetry/`（退订各处产品埋点调用方并删 PostHog 服务，保留本地 `observability`/`resourceTelemetry`）；
   - 独立退役官方报错上传 `feedback/`（含 `mcp/toolkits/feedback`、`cli/feedback.ts`、`Orchestrator` `feedback_request.record`、WS/Server/合同）；
   - 独立退役企业 MDM `policy/` / `ManagedPolicy` / `managedPolicy`（从客户端/provider/启动认证消费点一路收口至删除合同与 `managedPolicyFile.ts`）。

## 范围外

- 五大核心单体的结构拆解与 `apps/server/src/` 顶层散落文件搬迁（归 `B4R2`）。
- `B5–B12` 的新业务行为与 `B14` 的统一重命名。

## 写入范围

上述被退役/隔离模块及其在 `apps/{server,web,desktop,mobile}`、`packages/{contracts,client-runtime,shared,source-control-definitions}`、`scripts/`、`.github/`、根 `package.json`/`pnpm-workspace.yaml`/`pnpm-lock.yaml`/`knip.jsonc`/`AGENTS.md` 中的全部直接消费点，`docs/handbook/fork-baseline.md`。

## 派发计划（每次派发仅含单一能力族，15–25 分钟独立编译测试全绿）

因多项跨层退役共同穿过 `package.json`、`knip.jsonc`、`server.ts`、`runtimeLayer.ts`、`ws.ts`、`contracts/src/rpc.ts`，本卡按**串行短周期单能力派发（无冲突子项可同波双片）**推进，每片合流即绿，彻底消除跨片断链：

| 顺序    | 派发单位（每次一个 Agent 任务）                   | 模型             | 负责范围与当片必过自绿检查                                                                                                                                                                                                                                                                                                                                                   |
| ------- | ------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Step 1  | `B4R1-1`（营销站与上游自动化）                    | Grok 4.6 xhigh   | 删除 `apps/marketing/`、`.agents/skills/{contribution-triage,launch-video}`、`.macroscope/`、`.coderabbit.config.ts`，同步更新 `release-smoke.ts`、`.github/workflows/release.yml`、`vercel-deployment-output.test.cjs`、根 `package.json`/workspace/lockfile/`knip.jsonc`/`AGENTS.md`；验证 `pnpm install --frozen-lockfile`、`knip:check` 与 workflow/release 脚本测试全绿 |
| Step 2  | `B4R1-2`（退役三个内部源控包）                    | Grok 4.6 xhigh   | 移除 `source-control-{cursor-origin,tanstack-source,gitcafe}`，同步收口 `packages/source-control-definitions`、`apps/server/src/sourceControl/sourceControlDefinitions.ts`、`apps/server/package.json`、`pullRequestTarget.ts`、`release-smoke.ts`、`knip.jsonc` 与 lockfile；验证保留源控驱动注册、PR URL 解析、`server` `typecheck` 全绿                                   |
| Step 3a | `B4R1-3a`（LegacyV1 运行时迁移链移除）            | GPT-6.2 Sol high | 彻底删除 `LegacyV1*` 及其在 `ProjectService`/`ThreadManagementService`/`ProjectionMaintenance`/`runtimeLayer`/`serverRuntimeStartup`/`ws.test` 的引用；跑绿空库初始化、项目/线程创建与 `server` `typecheck`                                                                                                                                                                  |
| Step 3b | `B4R1-3b`（外部会话扫描导入按需化）               | GPT-6.2 Sol high | 将 `AgentSessionScanner/Importer`（含 `runtimeLayer.ts` 与 `ws.ts:1551` 服务获取点）改为按需加载边界，脱离默认常驻；跑绿 `ws.test`、启动与按需导入单测                                                                                                                                                                                                                       |
| Step 3c | `B4R1-3c`（`guest` 写消息分支隔离）               | GPT-6.2 Sol high | 剥离 `guest/` 侵入核心编排的访客写消息分支（仅保留边缘只读分享参考），更新受影响接线；跑绿 `guest` 与编排定向测试                                                                                                                                                                                                                                                            |
| Step 3d | `B4R1-3d`（`mcpApps` 回合热路径解耦）             | GPT-6.2 Sol high | 将 `mcpApps/` 从无消费者的回合执行与控制热路径（`RunExecutionService`/`ProviderTurnControlService`/`runtimeLayer`）解耦为可选边缘挂点；跑绿回合执行与控制定向测试                                                                                                                                                                                                            |
| Step 3e | `B4R1-3e`（已核实非 Pi 死分支与前端遗留夹具清理） | Grok 4.6 xhigh   | 清理已核实无消费者的非 Pi 分支（`FULL_CATALOG_DRIVERS`/`antigravitySuffixedModel`/旧 `goalDriverFor`/Codex 裁剪特判/`usage/cliproxy*`，严守 `IdleCompaction` 与 `ExodusTurnPrepareError` 保留边界），并将 `B4` 记录的 7 个引用退役 `codex`/`claudeAgent` 标签的 `apps/web/*.browser.test.tsx` 迁至 Pi 或清理死断言；跑绿对应测试                                             |
| Step 4a | `B4R1-4a`（退役 `triage`）                        | Grok 4.6 xhigh   | 端到端删除 `triage` 全链路（服务端、CLI、文档、WS/合同/测试）；跑绿受影响包 `typecheck`、`knip:check` 与单测                                                                                                                                                                                                                                                                 |
| Step 4b | `B4R1-4b`（退役 `acpRegistry`）                   | Grok 4.6 xhigh   | 先清 Web/Mobile/Client 展示与模型选择消费点，同批删除 `packages/contracts/src/acpRegistry.ts` 与 `AcpRegistryIcon`；跑绿全客户端/合同 `typecheck`、`knip:check` 与单测                                                                                                                                                                                                       |
| Step 5a | `B4R1-5a`（退役 PostHog `telemetry`）             | Grok 4.6 xhigh   | 退订产品埋点调用方并删除 `apps/server/src/telemetry/`（完整保留本地 `observability`/`resourceTelemetry`）；跑绿 `server` `typecheck` 与资源观测单测                                                                                                                                                                                                                          |
| Step 5b | `B4R1-5b`（退役官方报错上传 `feedback`）          | Grok 4.6 xhigh   | 端到端删除 `feedback` 全链路（含 `mcp/toolkits/feedback`、`Orchestrator` 分支、CLI、WS、合同与测试）；跑绿 `server`/`contracts` `typecheck` 与 WS/MCP 测试                                                                                                                                                                                                                   |
| Step 6a | `B4R1-6a`（退役客户端与 provider 侧 MDM 消费）    | Grok 4.6 xhigh   | 移除 Web/Mobile/Desktop/Client 设置与 provider 侧对 `ManagedPolicy` 的消费点（保留合同供下一步收尾，确保本片独立编译全绿）                                                                                                                                                                                                                                                   |
| Step 6b | `B4R1-6b`（退役启动与配对认证侧 MDM 消费）        | GPT-6.2 Sol high | 移除服务端启动与认证（含 `auth/EnvironmentAuth.ts:1207` 等）的 `ManagedPolicy` 消费点；跑绿单用户认证、配对与 Run 鉴权允许/拒绝测试                                                                                                                                                                                                                                          |
| Step 6c | `B4R1-6c`（删除 MDM `policy` 服务与合同收口）     | Grok 4.6 xhigh   | 在最后一批消费者清空后删除 `apps/server/src/policy/`、`packages/contracts/src/managedPolicy.ts`、`packages/shared/src/managedPolicyFile.ts` 及专属旧测试，跑绿 `knip:check` 与 `S01–S05`/`S07–S10` 前置回归                                                                                                                                                                  |

## 验收

- **S36（前半部分：减负与隔离核验）**：
  - 上述退役模块与协议在源码、workspace、CI/发行脚本、`knip` 与构建产物中零残留；本地 `observability`、`resourceTelemetry`、`IdleCompaction` 链与保留源控驱动完好。
  - `S01–S05`、`S07–S10` 以及 `S06`/`S31`/`S34` 已落地前置子场景回归全绿。
- 独立全量门禁通过。

## 完成记录

（待填写）

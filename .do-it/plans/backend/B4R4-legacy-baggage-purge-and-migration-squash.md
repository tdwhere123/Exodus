# B4R4 — 历史包袱清零、SQLite 迁移前置压平与冻结边缘清理

| 状态    | 依赖 | 实现                                                                               | 评审                                                 |
| ------- | ---- | ---------------------------------------------------------------------------------- | ---------------------------------------------------- |
| planned | B14  | AGY2→AGY1 Hydrogen xhigh + Grok 4.6 xhigh + GPT-6.2 Sol high（4 互斥短片，零兼容） | 协调者核验 + 快门禁（`a` 基线 DDL 增补单人定点快检） |

**规范**：[architecture §1–§4](../../specs/architecture.md#1-运行结构与目录)、[product §4 D24–D28](../../specs/product.md#4-已确认的产品决定)、[backlog.md](../backlog.md)、[fork-baseline.md](../../../docs/handbook/fork-baseline.md)。

## 目标

在 `B5` 业务开工前一次性彻底清零仓库里残存的 T3 历史包袱与零价值兼容层（预发布阶段零历史升级/兼容负担），让 `B5–B12` 从第一天起就在极简基线库、纯净 Pi-only 代码路径和极快本地测试上推进，同时完好保留 [backlog.md §1.1](../backlog.md#11-核心保留并演进的能力域) 列出的有用外围能力包。

## 范围内（只删减、压平与简化，不新增抽象层）

1. **SQLite 113 历史迁移前置压平与僵尸表清零（`B4R4a`）**：
   - 基于真实 SQLite `sqlite_master`，将 `apps/server/src/persistence/Migrations/` 下 113 个开发期历史迁移一次性压平为 **2–3 份按领域划分的清晰基线建表文件**（引擎基座表 + 调度/Workflow 表 + Exodus 领域基座表）；
   - 彻底删除 0 消费僵尸表（`agent_feedback`、`orchestration_v2_legacy_imports`、`projection_thread_{messages,pull_requests,sessions}` 及开工前实查确认 0 消费的遗留表）、T3 V2 预览升级垫片 `reconcileV2PreviewMigration.ts`（含 `Migrations.ts`/`servicePreflight.ts` 引用）以及历史数据回填专属旧测试；
   - 更新少量直接按编号导入旧迁移的测试（`Workflow*.test.ts`、`ProjectionRecovery.test.ts` 等）与 `shardWeights.json`，以确定性 `sqlite_master` DDL 等价测试证明除显式退役僵尸表外所有存活表/列/索引/触发器/外键/CHECK 约束 100% 等价。
2. **残留非 Pi / 多 Provider 切换兼容与旧 Composer 兼容清零（`B4R4b`）**：
   - 删除 `serverRuntimeStartup` 的 `codex` 默认构造，以及 `ProviderTurnStartService`、`runInterrupt`、`TextGeneration`、`providerMaintenanceRunner`、`maintenanceResolver`、`ModelCatalog`、`snapshotProbe`、`compatibility.ts` 等处残留的非 Pi / 多 driver 兼容死分支；
   - 清理纯多 Provider 切换兼容路径与专属测试（`ProviderSwitch` 等）；
   - 删除 `packages/shared/src/orchestration/composer/composerContextLegacy.ts` 及其导出、调用方与专属测试。
3. **旧版升级器与历史启动器兼容垫片清理（`B4R4c`）**：
   - Pre-flight 逐一核实活调用方后，删除无活消费者的历史桌面升级器兼容逻辑（`apps/server/src/desktopUpdate/`、`AppImage` 历史版本改名符号链接垫片、旧版 pre-lock / 历史启动器迁移兼容分支）及对应旧测试，仅保留当前本地 `exodus` CLI/服务启动所需的最小路径。
4. **彻底删除 3 个原“冻结参考”边缘模块（`B4R4d`）**：
   - 删除 `apps/server/src/guest/`（只读访客分享）及关联路由/合同/测试；
   - 删除 `apps/server/src/mcpApps/`、`packages/shared/src/mcpApp.ts`、`apps/web` `McpAppFrame` 与 WS/`ServerEnvironment` 中的 MCP Apps 挂点及专属测试；
   - 删除 `apps/server/src/project/AgentSessionScanner.ts`、`AgentSessionImporter.ts`、`AgentSessionJson.ts` 与 WS `agentSessionsScan`/`agentSessionsImport` 挂点及专属测试（Git 历史与 `dsh-v1-final` 标签永久保留参考，不占活仓库编译与维护心智）。

## 范围外

- **保留有用外围能力包**：`source-control-{github,gitlab,forgejo,bitbucket,azure-devops}`、`issue-tracker-linear`、`secret-provider-onepassword`、`packages/ssh`、`packages/tailscale`、`apps/desktop`、`apps/mobile`、`device`、`speech`、`preview`、`workflows` 等按 [backlog.md §1.1](../backlog.md#11-核心保留并演进的能力域) 完整保留（本卡仅移除它们对被删模块 `guest`/`mcpApps`/`AgentSession*`/`composerContextLegacy` 的死导入，不砍外围功能）。
- `claudeCompaction` 五包原子替换留给拥有新 Pi 压缩实现的 `B6` 一并完成（避免在 `B4R4` 造过渡占位）。
- 业务领域新功能（`B5–B12`）与前端整体视觉重整（`F0R/F1`）。

## 写入范围

`apps/server/src/persistence/{Migrations.ts,Migrations/**,reconcileV2PreviewMigration*,databaseMigrationHead.ts}`、`apps/server/src/cloud/servicePreflight.ts`、`apps/server/src/{guest,mcpApps,desktopUpdate}/`、`apps/server/src/project/AgentSession*`、`apps/server/src/{ws,http,environment,orchestration-v2,provider,textGeneration,cli,cloud}/`、`packages/provider-core/src/server/`、`packages/shared/src/{mcpApp*,orchestration/composer/composerContextLegacy*}`、`packages/contracts/src/`（退役挂点字段）、`packages/client-runtime/src/`、`apps/web/src/`、`apps/desktop/src/`、`shardWeights.json`、`scripts/ci/repository-structure-policy.json`（仅单向收缩白名单）与 `docs/handbook/fork-baseline.md`。

## 分片与并行计划（四片紧凑自绿，开工前核实活消费者）

| 波次           | 切片    | 模型                | 独占写入范围                                                                                                        | 负责内容与独立自绿检查                                                                                         |
| -------------- | ------- | ------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行） | `B4R4a` | GPT-6.2 Sol high    | `apps/server/src/persistence/{Migrations*,reconcileV2PreviewMigration*}`、`servicePreflight.ts`、编号迁移单测、权重 | 113 迁移压平为 2–3 份基线 DDL、删僵尸表与 V2 预览垫片；通过 `sqlite_master` DDL 等价测试与持久化/迁移测试      |
| Wave 1（并行） | `B4R4b` | Grok 4.6 xhigh      | `packages/provider-core/src/server/`、服务端非 Pi 死分支与 `ProviderSwitch`、`composerContextLegacy*` 及调用方      | 清零残留非 Pi/多 provider 兼容与旧 composer 兼容；通过受影响包 `typecheck`、provider/orchestration 定向测试    |
| Wave 1（并行） | `B4R4c` | Grok 4.6 xhigh      | `apps/server/src/desktopUpdate/`、`apps/desktop/src/app/` 与 `apps/server/src/{cli,cloud}/` 历史升级/启动兼容垫片   | Pre-flight 核清活消费者后删净旧升级/历史启动器兼容分支；通过 CLI/桌面启动与配置定向测试                        |
| Wave 2（串行） | `B4R4d` | AGY2 Hydrogen xhigh | 基于 `a–c` 合流：`guest/`、`mcpApps/`、`AgentSessionScanner/Importer` 及跨层（`contracts`/`shared`/`ws`/`web`）清理 | 一次性删净 3 个原冻结参考模块与跨端挂点、单向收缩结构守卫白名单，跑通 3–5 分钟分层快门禁与核心 Pi 安全红线烟测 |

## 关键事实与落点

- `B4R4a` 必须先保存压平前 `sqlite_master` 快照作为对照基线，再以确定性测试逐项核验“存活表/索引/触发器/约束 100% 一致 + 退役僵尸表清零”。
- `B4R4b/c/d` 删除任意导出或字段时同步更新全部跨包消费者并删除过时专属测试，确保 `pnpm typecheck` 与 `knip:check:{files,exports}` 一次过绿。

## 验收

- **零兼容与体量真实缩减**：113 历史迁移压平为 2–3 份基线 DDL 且 `sqlite_master` 存活结构等价测试通过；`reconcileV2PreviewMigration`、僵尸表、残留非 Pi 兼容分支、`composerContextLegacy`、`guest/`、`mcpApps/`、`AgentSessionScanner/Importer` 全部清零。
- **分层快门禁（3–5 分钟，不跑全仓 2.5 万条旧测试）**：`pnpm typecheck`、`pnpm lint`、`pnpm check:structure`（`errors=0 staleRatchets=0`）、`knip:check:{files,exports}`、本卡定向测试（持久化/DDL 等价/WS/CLI/Provider）+ 固定 Exodus/Pi 核心红线烟测（~60–90 秒）全部通过。
- **评审重点**：本卡以协调者核验 + 快门禁为主；仅对 `B4R4a` SQLite 基线 DDL 等价与迁移清理做 1 次单人定点快检（Astra `medium`/`high`），不进入多轮复审。

## 完成记录

（待填写）

# B13 — 全局架构审计、冗余清理与后端整体验收

| 状态    | 依赖                       | 实现                                                                                            | 评审                           |
| ------- | -------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------ |
| planned | B0–B4, B4R1–3, B14, B5–B12 | 双评审分域只读审计 → AGY2→AGY1 Hydrogen/Sol/Grok 按问题独立派修与消肿 → 同一最终 SHA 全旅程终验 | 双评审（Astra + Neon）+ 协调者 |

**规范**：[product §1–§2](../../specs/product.md#1-产品定位)、[architecture §1–§6](../../specs/architecture.md#1-运行结构与目录)、[acceptance.md](../acceptance.md)。

## 目标

在 `B4R1/B4R2` 集中重整与 `B5–B12` 业务落地之后，对整个后端与共享层执行一次跨模块全局架构审计与收敛清理，消除演进留下的重复权威、死路径与多余耦合，并在**所有代码改动全部合入后的同一个最终候选 SHA** 上跑通调试检查条、隔离并存启动与真实 Pi 全旅程验收，封板后端功能与结构阶段。

## 范围内

1. **阶段 1：双评审全局只读审计（Astra `xhigh` + Neon `high` 并行）**
   - 按三个正交维度输出可定位到文件与行号的审计清单：
     1. **身份与执行维**：`Bot` / `Conversation` / `ExecutionBinding` / `WorkItem` 及人格四文档、`ExperiencePort`、`ContextAssembler` 是否存在双状态权威或越层直写捷径；
     2. **资源、权限与去 ADE 维**：无项目会话是否残留隐式仓库/PR 探针，文件/附件/工具/动作是否全部经统一 `SourceAuthorization`，隔离模块（`guest`、`mcpApps`、`AgentSessionScanner`）是否零反向泄漏；
     3. **环境观察六分离、死代码、残余兼容与体量预算维**：是否严格遵守“订阅/同步/事件/关联/交付/唤醒”六分离（共享观察零默认唤醒、关联发现零隐式赋权、本地与远端执行入口无旁路），是否存在 `B5–B12` 替代后失去消费者的旧函数/表字段、透传空壳模块、超预算大文件，以及残余非 Pi 死分支（如 `serverRuntimeStartup` 的 `codex` 默认构造、`ProviderTurnStartService`/`runInterrupt`/`TextGeneration`/`providerMaintenanceRunner`/`maintenanceResolver` 的旧 driver 死判断）与 0 消费历史僵尸表，并核查 `scripts/ci/repository-structure-policy.json` 中已具备移除条件的后端/共享包历史例外以执行单向收缩。
2. **阶段 2：按因果问题独立派发修复、消肿与终版 SQLite 基线迁移压平（AGY2→AGY1 Hydrogen `xhigh` + Sol `high` + Grok `xhigh` 短切片）**
   - 协调者将确认项拆为独立的短周期自绿切片派发：**正确性/安全缺陷修复**按因果精准闭环（不受行数增减约束）；**冗余、残余非 Pi 死分支与死代码清理**必须真实减少概念与代码体量，禁止借整理之名新增抽象层。
   - **终版 SQLite 基线迁移压平（阶段 2 收口独立短片，零存量历史负担）**：待一期后端全部表结构定型且阶段 2 其他清理合流后，基于真实 SQLite `sqlite_master` 将开发期 110+ 个历史迁移一次性压平为 **2–3 份按领域划分的清晰基线建表文件**（如引擎基座表 + 调度/Workflow 表 + Exodus 领域表），同步彻底删除 0 消费僵尸表（`agent_feedback`、`orchestration_v2_legacy_imports`、`projection_thread_{messages,pull_requests,sessions}` 及审计确认已退役的表）、T3 V2 预览升级垫片 `reconcileV2PreviewMigration.ts`（含 `Migrations.ts`/`servicePreflight.ts` 引用）与历史回填专属旧测试，更新少量直接导入编号迁移的测试（`Workflow*.test.ts`、`ProjectionRecovery.test.ts`）与 `shardWeights.json`，并以确定性 `sqlite_master` DDL 等价测试证明除显式退役僵尸表外所有存活表/列/索引/触发器/外键/CHECK 约束 100% 一致。
3. **阶段 3：调试检查条、隔离启动形态与同一最终 SHA 全旅程终验**
   - **极薄调试检查条**：现有前端开发期检查入口（生产构建可关），仅调正式 RPC 与订阅：切换 Bot/Room/Project（含无项目）、查看环境订阅同步状态、触发 Worker/Fork/重新开始、查看只读运行标识/交接/人格版本与正文。
   - **WSL2 独立服务端启动脚本与隔离并存复验**：输出 Exodus 独立启动脚本/服务单元；并存验证**严格沿用 `B0` 临时 `HOME` + 模拟端口/目录隔离方案**（严禁触碰用户本机正在使用的 `~/.t3` 或真实运行实例）。
   - **模块化旅程套件 + 跨域贯通 E2E**：复用既有边界测试底座，按短文件拆分为四组清晰旅程（① Main/无项目/执行段/压缩、② Room/跨项目 Worker/零唤醒、③ 严格 Fork/富内容回交、④ 环境观察共享/受控唤醒/工具披露/生命周期与缺口恢复）外加一条端到端贯通冒烟，防止单个巨型测试文件超时难排错。
   - **同一最终 SHA 封板门禁**：所有阶段 2/3 代码合入后，在**同一最终 SHA** 上串行跑完 `S01–S36` 全部必验项（含对 `B14` 前置命名统一与 `B5–B12` 随卡去 T3 品牌清扫的全仓零回流复审，各自保留规定的静态审计、真实 `SIGKILL`、真实 Pi 与调试条证明方式）及独立全量门禁，登记 [acceptance.md](../acceptance.md) 与 `docs/handbook/fork-baseline.md`。

## 范围外

- personal agent 正式产品 UI（`F1`）；`B14` 已在 `B4R3` 后前置完成全仓包名/MCP/环境变量统一，本卡仅复核零回流与收尾清理。

## 写入范围

阶段 1 核准的有界修复/清理文件、`apps/server/src/persistence/{Migrations.ts,Migrations/**,reconcileV2PreviewMigration*}`、`apps/server/src/cloud/servicePreflight.ts` 与直接按编号导入旧迁移的测试及 `shardWeights.json`、`apps/web/` 开发期调试检查条目录、WSL2 启动脚本、全旅程 E2E 测试目录、`.do-it/plans/acceptance.md`、`docs/handbook/fork-baseline.md`。

## 分片与并行计划（单切片 15–25 分钟自绿预算）

| 波次                         | 切片              | 模型                                                    | 独占写入范围                                                                                                                                               | 负责内容与独立自绿检查                                                                                                             |
| ---------------------------- | ----------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（只读并行）           | `B13-audit`       | Astra `xhigh` + Neon `high`                             | 只读全仓审计（零文件写入）                                                                                                                                 | 按三维度输出问题、残余非 Pi 死分支、0 消费僵尸表与冗余清单，交协调者拆分阶段 2 独立切片                                            |
| Wave 2a（按问题切薄）        | `B13a` / `B13b1`  | GPT-6.2 Sol high + AGY2 Hydrogen xhigh + Grok 4.6 xhigh | 按协调者锁定的互斥文件范围（状态/安全缺陷由 Sol、跨特性接线由 Hydrogen、确定性删减与 6 处非 Pi 死分支清理由 Grok 独立提交）                                | 每个切片各自跑绿 `typecheck`、局部 `lint` 与定向回归并经复审                                                                       |
| Wave 2b（阶段 2 收口，1 片） | `B13b2`           | AGY2 Hydrogen xhigh（或 Sol high）                      | 基于 Wave 2a 合流：`apps/server/src/persistence/{Migrations.ts,Migrations/**,reconcileV2PreviewMigration*}`、`servicePreflight.ts`、少量编号迁移测试与权重 | 将 110+ 个历史迁移压平为 2–3 份终版基线建表文件，删除确认的 0 消费僵尸表、V2 预览垫片与过时回填测试，跑绿 `sqlite_master` 等价校验 |
| Wave 3（并行，基于 Wave 2b） | `B13c`            | AGY2 Hydrogen xhigh                                     | `apps/web/` 极薄调试检查条目录                                                                                                                             | 仅调正式 RPC 的开发期调试检查条（生产可关）与组件/交互验证（S33 支撑）                                                             |
| Wave 3（并行，基于 Wave 2b） | `B13d`            | Grok 4.6 xhigh                                          | WSL2 服务端独立启动脚本/服务单元 + 隔离并存验证脚本                                                                                                        | 独立端口/数据目录启动形态与临时 `HOME` 隔离并存实测（不碰本机真实 `~/.t3`）                                                        |
| Wave 3（按旅程分片）         | `B13e`（`e1→e5`） | GPT-6.2 Sol high                                        | 全旅程 E2E 测试目录（每次派发仅写并跑绿 1 组旅程：`e1` Main/无项目/压缩、`e2` Room/Worker、`e3` Fork/富内容、`e4` 主动工作/生命周期，最后 `e5` 贯通冒烟）  | 在压平后的终版基线库上按旅程逐片独立交付与复审，杜绝单 Agent 一次性调 5 组端到端套件                                               |
| Wave 4（终验封板）           | 协调者 + 独立门禁 | 协调者 + Grok 4.6 xhigh（独立门禁实例）                 | `.do-it/plans/acceptance.md`、`docs/handbook/fork-baseline.md`                                                                                             | 在**同一最终合流 SHA** 串行跑完全量门禁与 `S01–S36` 全部证明，封板进入 `F0R`                                                       |

## 验收

- 全局审计确认的因果问题、残余非 Pi 死分支与死路径冗余全部闭环，通过双评审复核。
- SQLite 历史迁移完成终版压平（仅留清晰领域基线建表文件，0 消费僵尸表与 `reconcileV2PreviewMigration` 清零），`sqlite_master` 存活表/索引/触发器/约束等价性实测通过。
- **同一最终 SHA** 上 **S01–S36** 全部必验项与独立全量门禁全绿并填齐证据（`NOT_VERIFIED` 仅限用户明确接受的可选外部项）。

## 完成记录

（待填写）

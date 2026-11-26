# B13 — 全局架构审计、第一性原理收敛、物理资源准入与后端整体验收

| 状态 | 依赖                       | 实现                                                                                                                                             | 评审                                                    |
| ---- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| done | B0–B4, B4R1–4, B14, B5–B12 | Stage A 清理(`bf4ba695`) → Stage B 链路修整(`953fcb4b`) + B13c/d → **Option C + 第一性原理 + 物理资源准入 `W0–W8`** → 4 模型评审闭环(`1d8bf10d`) | 4 视角独立只读深审（Astra/Sol/Hydrogen/Grok）+ 全量门禁 |

**规范与权威决策**：[product.md](../../specs/product.md)、[architecture.md](../../specs/architecture.md)、[conversations.md](../../specs/conversations.md)、[acceptance.md](../acceptance.md)、[B13-architecture-decisions.md](../../reviews/B13-architecture-decisions.md)、[B13-deep-audit.md](../../reviews/B13-deep-audit.md)。

## 目标

在 `B4R1–B4R4` 减负清包袱、`B5–B12` 业务跑通以及 Stage A/B 清理修整之后，作为后端与前后端统一层的唯一**里程碑总审与定型封板关口**：按七项原则（**持久个体独立、环境感知共享、正式事实统一、认知与记忆个体化、自动工作受控、执行轨道独立、物理资源统一协调**）完成架构收敛与 Option C 深度重构——彻底退役后台向 Exodus Main 的自动派发，统一 **Automation**（持续执行授权 + 独立 Worker / 确定性执行）、落地 **`user_private` 三权分立最小披露闭环**、建立**宿主环境感知与重型操作原子物理资源准入**、修复全部已证实正确性/回执/投影/17 条队列失败债务、完成 **W3→W4 `B13b2` 终版 3 文件 DDL 压扁**与 **6 大核心工作区 `996` 路径 `src/`→`test/` 镜像分离**，并在**同一个最终候选 SHA** 上串行跑通 `B13e1–e5`、6 项物理资源实边界验收、`B13d` 隔离并存、`S01–S36` 与全量门禁，封板进入 `F0R/F1`。

## 范围内

1. **已完成历史基线（归属各自原 SHA，最终仍须在单终版 SHA 重验）**
   - **Stage A 清理与双轨清除**（`bf4ba695`，−4,687 net LOC，全量静态/构建/隔离 Pi 门禁通过）。
   - **Stage B Wave 2B-a 链路修复（`W2B-1..6`）**（`953fcb4b`，全量静态门禁 28/28、`B13c` 调试检查条 3/3 Chromium、`B13d` WSL2 独立启动与隔离并存 8/8 单元测试通过）。
2. **已锁定核心收敛（Option C + `Q06` + `W0–W8`，详见 [B13-architecture-decisions.md](../../reviews/B13-architecture-decisions.md) 与 [B13-deep-audit.md](../../reviews/B13-deep-audit.md)）**
   - **零后台自动派发进 Main + 统一 Automation**：退役 `Observation → Main`（含 `bot_conversation`、PR-watch 受保护 Main 发送与 Workflow 后台 `target: main`），保留临时原生编程线程消费方隔离栅栏与退出登记表；落地五维持续执行授权（`exodus_automation_grants`）、`user_private` 三权分立最小披露闭环（`exodus_source_disclosure_grants` + 人类认证读边界 + Worker 三点重验）、非会话 `WorkItem`/`WorkDelivery`/`ExecutionBinding` 起源、确定性单一启动归口、PR 基线/事实同提交（`G-R02`）与采集/预算解耦（`G-R03`）、因果递归守卫。
   - **宿主环境感知与物理资源原子准入**：扩展共享 `HostResources` 感知快照，实现单物理域原子检查/预约、WSL 保守重型槽位与安全内存水位、受管 Pi `bash`/结构化脚本启动器与 Linux cgroup/scope 全子进程寿命租约、取消与重启对账/隔离、有界运维跃迁日志及资源等待态投影（零 1Hz 遥测入 SQLite/Alaya，绝不锁无关轻量工作）。
   - **原生队列/回执/客户端/Runtime 正确性清零**：单一 binding 级可执行性判定与有界 FIFO（逐条关闭 17 例 `Q-R01–R17`）、Main 控制先预约再执行（`G-R05`）、原生回执自包含 `result_proof_json` 耐 24h 裁剪（`G-R06`）、Outbox 机器 `outcome_code`（`G-R11`）、Room 服务端终态权威（`G-R07`）、Observation 统一 `orchestration_events` 投影与 `client-runtime` 共享订阅组合（`M6`/`G-R08`）、规范有效模型/Effort/Skills 解析（`M1`/`M2`/`H1`/`G-R09`）、Pi 403/5xx 发送屏障与采纳证据出处（`D-A02`/`G-R12`）、Persona 窄事务与分页历史（`G-R13`）及 `Sol D-A01–D-A04`/`C01–C14`/`H1–H6`。
   - **Option C 拓扑、终版 3 文件 DDL 压扁与 `src/`→`test/` 镜像分离**：先在原路径完成全部行为与查询计划实证（`W0–W3`）→ 单一负责人以 `W3` 为基线压扁为 `001_EngineBaselineV2`、`002_WorkflowsBaseline`、`003_ExodusBaseline` 并按具名预期差异比对 `sqlite_master`（`W4`）→ 协同落定 `host/composition/runtimeLayer.ts`、`exodus/`、`client-runtime/`、`contracts/` 最终目录并将 6 大核心工作区 `996` 个测试/testkit/资产路径一步搬迁至 `test/<domain>/` 镜像（`W5`）→ 按 14 组行为/生命周期拆分 `runtimeLayer.test.ts` 与巨型服务职责边界并收紧结构棘轮（`W6`）。
3. **模块化全旅程 E2E 与同一最终 SHA 封板门禁（`W7–W8`）**
   - `B13e1→e5` 四组旅程 + 跨域贯通冒烟，并入 **6 项物理资源实边界验收场景**与 `G-§9` 崩溃/竞态验收。
   - **同一最终集成 SHA** 上串行跑完 `docs/handbook/README.md` 冻结安装、构建、`typecheck`、`lint`、`check:structure`、两项 `knip`、`i18n:check`、全量测试、隔离并存实测与 `S01–S36`（扩展 `S13/S14/S23–26/S29–33`），回填 [acceptance.md](../acceptance.md) 与 `docs/handbook/fork-baseline.md`。

## 范围外

- personal agent 正式产品 UI 与前端视觉实现（`F0R`/`F1`/`F2`）；新闻/邮件/文件连接器扩展（`backlog §3`）；Alaya 二期记忆召回实现；新 OS 沙盒或通用集群/GPU 调度器。`Q06` 受控外围修改严格限于 `apps/mobile/metro.config.js`、测试 setup/fixtures、`B13c` debug 订阅方迁移及移除废弃 `legacyThreadMigration` 的 web 消费清理。

## 写入范围

- `apps/server/src/{host,process,resourceTelemetry,exodus,orchestration-v2,persistence,pullRequest,scheduledTasks,workflows,mcp,ws,terminal,project,vcs,preview,htmlRender,device}/**` 及对应 `apps/server/test/**`
- `packages/{contracts,shared,client-runtime,provider-core,provider-pi}/{src,test,package.json,vite.config.ts,tsconfig*.json}/**`
- 受控外围（`Q06`）：`apps/mobile/metro.config.js`、共享测试 setup/mobile fixture 消费方、`apps/web/src/exodus/debug/**`、废弃 `legacyThreadMigration` web 消费清理
- 根配置与脚本：`vite.config.ts`、`package.json`、`scripts/ci/{check-changed.ts,repository-structure-policy.json}`、`.github/scripts/ci-changes.cjs`、`.gitignore`、`apps/server/scripts/migrate-dev-db.ts`、`scripts/exodus/**`
- 文档与验收台账：`.do-it/{specs,plans,reviews}/**`、`docs/handbook/fork-baseline.md`

## 分片与执行波次（`W0–W8`，全部已合入本地 `main`，最终代码 SHA `1d8bf10d`）

| 波次  | 状态 | 独占写入归属                                                                 | 核心交付与退出证据                                                                                         |
| ----- | ---- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `W0`  | done | 协调者独占测试发现、selector、CI/shard 权重、ignore、setup 与 `996` 路径台账 | 启用 `src/`+`test/` 双布局发现；固定原生遗留清单、宿主覆盖矩阵与基线用例名，零业务改动                     |
| `W1a` | done | 原生队列/控制唯一写者（含未拆 `runtimeLayer.test.ts` 全部语义修订）          | 单一 `Q04` 可执行性判定与有界 FIFO、关闭 `Q-R01–R17`、`D-A05/06`、Main 控制 `G-R05` 预约（原路径）         |
| `W1b` | done | 契约/持久化唯一写者                                                          | 冻结闭环 DDL 增量（授权/披露/Automation/非会话 Work/自包含回执/Outbox 机器码/覆盖区间/诊断契约）           |
| `W1c` | done | Runtime 与宿主进程唯一写者（指定单人编辑当前 `runtimeLayer.ts`）             | `M1/M2/H1/G-R09/G-R12`、`D-A01/02/04`、Pi 受管 bash、扩展 `HostResources`、物理资源准入与 `AgentScope`     |
| `W2a` | done | 生产源与接纳唯一写者（单集成人管 `ExodusRuntimeAdapter`）                    | PR 基线/事实同提交(`G-R02`)、预算解耦(`G-R03`)、Automation CRUD/认领/递归守卫、独立 Worker、确定性归口     |
| `W2b` | done | 恢复/生命周期 + 投影/客户端两位互斥写者                                      | 启动代次(`M3/M5/H6`)、三点 `user_private` 披露、资源启动对账、统一事件流(`M6`)、Room reducer、共享订阅     |
| `W3`  | done | `EventSink` 单写者 + `Persona` 单写者 + C/H/G 收尾                           | 同事务 `EventSink` 参与回调、Persona 窄事务与分页、`C01–C14`/`H3–H5`、实测 `DB09/10/13` 查询计划           |
| `W4`  | done | 单一持久化负责人（禁止并发迁移/改名/测试改写）                               | `B13b2` 压扁为 3 基线文件，对标 `W3` 完整 `sqlite_master` + 预期差异清单 + 旧库守卫 + FK/触发器校验        |
| `W5`  | done | 协同迁移列车（单写者管公共配置/导出/Metro/策略）                             | Option C 最终目录（`host/composition/runtimeLayer.ts` 等）+ 6 工作区 `996` 路径直迁 `test/<domain>/`       |
| `W6`  | done | 运行时套件与单体拆解负责人                                                   | 按 14 组拆分 `runtimeLayer.test.ts` + 单体收口（`D11–D16`）；核验 996 原始路径处置与全量发现并集           |
| `W7`  | done | 旅程 E2E 负责人（逐组交付：`e1 → e2 → e3 → e4 → e5`）                        | 四组旅程 + 跨域冒烟 + **6 项物理资源实边界验收**（含 Main 暂停下 0 后台 Main 启动 + 独立 Worker 正常）     |
| `W8`  | done | 协调者 + 独立门禁（单一终版 SHA `1d8bf10d`）                                 | 4 模型深度评审闭环(`e3d14586`..`1d8bf10d`) + 串行全量门禁、实时 SQLite 计划、实时隔离启动与 `S01–S36` 封板 |

## 验收

- 所有 `W0–W6` 缺陷与重构台账（[B13-deep-audit.md](../../reviews/B13-deep-audit.md)）及四项核心合同（[B13-architecture-decisions.md](../../reviews/B13-architecture-decisions.md)）闭环且无静态规范冲突。
- `W4` 终版 3 文件 SQLite 基线相对 `W3` 完整 `sqlite_master` 等价性（含具名预期差异）、外键、触发器、索引计划与旧库防误改守卫实测通过。
- `W6` 6 工作区 `996` 原始路径与 `Q-R01–R17` 均有明确处置且 root/workspace/shard 发现并集零遗漏，结构白名单单向收缩。
- **最终代码 SHA `1d8bf10d`** 上完成 `B13e1–e5`、6 项物理资源实边界场景、实时构建产物隔离启动并存（端口 `4877` 返回 `HTTP 200`，四保护目录零改动）、14/14 条 `DB09/10/13` 索引计划零全表扫描、`S01–S36` 证据回填与全仓串行终验门禁（外部可选项 `cargo` `native/resource-monitor`、`/usr/bin/strace`、原生 Windows/iOS/Android、桌面/SEA 发行包与未分片 245 份 Chromium 全扫如实标为 `NOT_VERIFIED`）。

## 完成记录

- **最终验证代码 SHA：** `1d8bf10d`（本地 `main`，含 Stage A `bf4ba695` → Stage B `953fcb4b` → `W0–W8` `9976555f` → 4 模型多视角评审闭环 `e3d14586` → `d611b707` → `822da3d6` → `1d8bf10d` 静态 Undici 打包修复）。
- **Stage 1 全量静态/构建/性能门禁（`1d8bf10d`）：** `pnpm install --frozen-lockfile`（PASS）、`pnpm build`（6/6 PASS，`node apps/server/dist/bin.mjs --version` → `exodus v0.1.11`）、`vp run -r --cache --concurrency-limit 1 typecheck`（28/28 PASS）、`pnpm lint`（0 errors）、`pnpm check:structure`（`7100 code files across 28 workspaces | errors=0 staleRatchets=0`）、`knip:check:{files,exports}`（0/0）、`pnpm i18n:check`（PASS）、`test:perf:v2-wire`（16/16 文件 310/310 PASS）。
- **Stage 2 测试矩阵：** 22 个非服务端工作区 + Exodus 浏览器套件（`d611b707`，与 `1d8bf10d` 间零非服务端改动）1,432 文件 / 18,196 测试全绿（含 `ExodusDebugBar` 3/3 与 `BrowserDocumentFrame` 11/11 Chromium）；`apps/server` 全量 552 套件在 `d611b707` 跑通 547/552（7,336 PASS），全部 5 处失败定位并修复后，在 `1d8bf10d` 串行 `--maxWorkers 1` 复验 75 份核心服务端套件（含 `B13e1–e5` 全旅程、6 项物理资源实边界场景、3 文件持久化校验、全部 MCP 套件、`GitVcsDriverCore` 372/372、`SteeringCompletion` 68/68、`CheckpointCaptureService`、`EffectWorker`、`piStrictFork` 4/4 与 `piIdleCompaction` 全部 7 条用例均获实测通过，并记录宿主机 WSL2 `tsc` 时钟周期性 ~20s 跳变对短 TTL 窗口的影响）。
- **Stage 3 实证（`1d8bf10d`）：** 构建产物 `node apps/server/dist/bin.mjs serve` 隔离启动绑定默认端口 `4877`，`GET /.well-known/t3/environment` 返回 `200`（`databaseMigration: 3`），`.t3`/`.pi`/`.codex`/`.claude` 哨兵 mtime/内容零改动、无遥测出站引用、`SIGTERM` 后 `server-runtime.json` 干净回收；实测 3 文件基线（97 表 / 168 索引 / 45 触发器、`PRAGMA foreign_key_check` 0、`integrity_check` `ok`）全部 14 条 `DB09/10/13` 查询均走精确/覆盖索引（0 全表扫描）；`scripts/exodus/verify-isolated-coexistence.test.ts` 8/8 PASS。
- **后续后端打磨规划：** 详见 [B13-deep-audit.md](../../reviews/B13-deep-audit.md) §5（含 4 模型深度评审台账与 Track P0–P3 后端清理优化路线图）。

# B4R2 — 核心大模块职责拆解、Pi 适配器重整与服务端顶层归拢

| 状态    | 依赖 | 实现                                                             | 评审                   |
| ------- | ---- | ---------------------------------------------------------------- | ---------------------- |
| planned | B4R1 | 4 条独立宿主车道（单宿主内按子域短片交付）→ WS 薄化 → 纯目录归拢 | 双评审（Astra + Neon） |

**规范**：[product §1–§2](../../specs/product.md#1-产品定位)、[architecture §1–§2](../../specs/architecture.md#1-运行结构与目录)、[architecture §7–§9](../../specs/architecture.md#7-pi-only-与执行适配)。

## 目标

在 `B4R1` 清空死模块与废弃协议后的干净基线上，将 `Orchestrator`、`ProjectionStore`、`provider-pi/adapter`、`mcp`、`ws` 五大核心单体按真实状态权威与读写/传输边界拆解精简，最后以独立纯移动提交收拢 `apps/server/src/` 顶层散落文件并同步全仓导入路径，解除 `B5–B12` 的并行阻塞并刷新下游全部卡片的真实代码落点。

## 拆解与单次派发预算铁律

- **不造新抽象层**：保持“单一事务/状态/鉴权宿主 + 无多余 Service/Interface 包装的领域决策函数/只读查询模块/静态路由组”。
- **按子域拆成短周期顺序工作组**：下方表格中每个宿主车道如包含多个子域（如 `Orchestrator` 四个命令域、`ProjectionStore` 四个查询域、`mcp` 两个独立宿主文件），协调者按标号子项**逐个短片顺序派发**（每次仅提取 1–2 个内聚子域，目标 **15–25 分钟、≤800 行语义编辑**，当次自绿提交），禁止让单个 Agent 一次性搬空上万行宿主文件。
- **目录移动与语义拆解严格分离**：`apps/server/src/` 顶层散落文件归拢放在最后一步按目录族做**纯文件移动 + 全仓真实 importers 路径改写提交**（零逻辑改动）。

## 范围内

1. **`Orchestrator.ts` 车道（独占 `Orchestrator.ts`）**：保留唯一线程锁、回执幂等、`ExecutionSnapshot` 绑定与 `commitCommand` 提交权威；按顺序工作组依次提取：① 线程组织元数据与 PR/Issue 关联；② 回合派发、队列、插话与中断（供 `B5`）；③ 子执行委派、完成投递与唤醒规划（供 `B8`）；④ 分叉、合并与交接规划（供 `B6`、`B9`）。
2. **`ProjectionStore.ts` 车道（独占 `ProjectionStore.ts`）**：保留写一致性与单次查询共享 SQLite 读事务边界；按顺序工作组依次提取：① 时间线与分页窗口（供 `B6`）；② 委派与子任务状态（供 `B8`）；③ 恢复候选（供 `B11`）；④ PR 与外部关联（供 `B12`）。
3. **`provider-pi` 车道（独占 `packages/provider-pi/`、`packages/provider-core/`、`apps/server/src/provider/`）**：按顺序工作组拆解 `adapter.ts`：① session 分支遍历与 fork 切点推导、UI 提问/审批协议映射；② 流式块与压缩状态辅助及 `provider-core`/`provider` 无消费者死文件清理；保持 `B3/B4` 发送屏障、工具上限与上下文注入零退化。
4. **`mcp/` 车道（独占 `apps/server/src/mcp/` 两个独立宿主）**：按顺序工作组推进：① 固定共享调用方鉴权上下文，将 `OrchestratorMcpService.ts`（4,027 行）按线程控制、委派/等待、定时任务、能力目录拆出；② 独立提交将 `McpHttpServer.ts`（1,674 行）改为声明式静态 toolkit 清单装配。
5. **`ws.ts` 薄化与服务端顶层目录纯移动归拢（Wave 2 顺序推进）**：
   - 先按顺序短片拆解 `ws.ts`：① 提取流订阅桥与环境发现；② 按领域提取静态 RPC handler 组，并将 PR 修改后触发刷新等业务后置动作迁回 `pullRequest/` 等对应领域服务（拆解时保持“环境状态同步/游标更新”与“会话回合/唤醒命令派发”边界清晰分离，不在本卡改行为或预加新表，供 `B12` 直接接入）。
   - 最后按目录族执行 `apps/server/src/` 顶层散落文件纯移动归拢（如 `http/`、`ws/`、`host/`、`attachments/`、`settings/`，根部仅留 `bin*.ts`、`server.ts`、`config.ts`），**同批更新全仓所有真实 importers 与可执行路径清单**（含包外 `evals/thread-titles/run.ts` 及根 `package.json` 中 `test:perf:v2-wire` 等硬编码测试路径）。
6. **仓库结构自动守卫与单向收缩白名单基线（`Wave 2` 收口）**：移植适配 Alaya 成熟的 `scripts/ci/check-repository-structure.mjs` 与 `scripts/ci/repository-structure-policy.json`，接入根 `package.json`（`check:structure` 与 `check:changed`），用机器规则固化：文件/函数体量阈值与声明式豁免、同级目录审查线（10–12）、禁建 `utils`/`helpers`/`misc`/`common` 与卡号/波次目录、包依赖单向无环、`.do-it/` 零生产导入、`B4R1` 已退役路径禁回流及私有 barrel 禁令；对尚未进入 `F0R` 的 `apps/web` 存量单体建立带理由的冻结棘轮白名单（只许随重构单向删除，禁止新增超标单体）。

## 范围外

- `B5–B12` 的任何新产品行为与 `B14` 的统一重命名；`git/`、`vcs/`、`sourceControl/` 保留驱动的内部重写。

## 写入范围

`apps/server/src/orchestration-v2/`、`apps/server/src/mcp/`、`apps/server/src/provider/`、`packages/provider-pi/`、`packages/provider-core/`、`apps/server/src/ws.ts`、`apps/server/src/pullRequest/`（承接后置同步下沉）、`apps/server/src/` 顶层被移动文件及**仓内全部真实 importers 与脚本路径**（含 `apps/`、`packages/`、`evals/`、`scripts/`、根 `package.json` 测试与结构守卫脚本）、`docs/handbook/fork-baseline.md`、`docs/handbook/README.md`、`.do-it/plans/backend/B5–B12`。

## 分片与并行计划

| 波次                                       | 车道 / 顺序工作组  | 模型                               | 独占写入范围                                                                                                                                | 派发粒度与独立自绿检查                                                                                                                              |
| ------------------------------------------ | ------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（四车道并行，车道内按子片顺序自绿） | `B4R2a`（`a1→a4`） | GPT-6.2 Sol high                   | `apps/server/src/orchestration-v2/Orchestrator.ts` 及同目录新增决策模块                                                                     | 按①外围链接 → ②队列回合 → ③委派唤醒 → ④分叉交接分次提取；每子片跑绿对应命令重放/竞态/委派/插话测试                                                  |
| Wave 1（四车道并行，车道内按子片顺序自绿） | `B4R2b`（`b1→b4`） | GPT-6.2 Sol high                   | `apps/server/src/orchestration-v2/ProjectionStore.ts` 及同目录新增只读查询模块                                                              | 按①时间线分页 → ②委派查询 → ③恢复候选 → ④PR 关联分次提取，保持单事务一致读；每子片跑绿 `ProjectionStore`/分页/恢复测试                              |
| Wave 1（四车道并行，车道内按子片顺序自绿） | `B4R2c`（`c1→c2`） | GPT-6.2 Sol high                   | `packages/provider-pi/`、`packages/provider-core/`、`apps/server/src/provider/`                                                             | `c1` 提取 session/fork 切点与提问审批映射；`c2` 提取流/压缩辅助并清理 `provider-core` 无消费者文件；每子片跑绿真实 Pi 兼容与安全边界套件            |
| Wave 1（四车道并行，车道内按子片顺序自绿） | `B4R2d`（`d1→d2`） | GPT-6.2 Sol high（`d2` 可用 Grok） | `apps/server/src/mcp/`                                                                                                                      | `d1` 固定 caller 鉴权并按域拆 `OrchestratorMcpService`；`d2` 独立提交 `McpHttpServer` 静态 toolkit 装配；每子片跑绿真实 HTTP MCP 鉴权/搜索/调用测试 |
| Wave 2（顺序工作组 1）                     | `B4R2e`（`e1→e2`） | GPT-6.2 Sol high                   | 基于 Wave 1 合流：`apps/server/src/ws.ts` 及新增 `ws/` 子模块、`pullRequest/` 后置同步承接点                                                | `e1` 提取流订阅桥与发现逻辑；`e2` 提取领域静态 RPC handler 组并下沉 PR 后置刷新；跑绿 `ws.test.ts`、权限与重连测试                                  |
| Wave 2（顺序工作组 2）                     | `B4R2f`            | Grok 4.6 xhigh                     | 基于 `B4R2e` 绿灯：`apps/server/src/` 顶层散落文件移动 + 全仓真实 importers（含 `evals/`、根 `package.json` 测试路径）                      | 按目录族纯文件移动与路径改写独立提交（零逻辑变更）；跑通全仓 `typecheck`、`lint`、`knip:check`、`evals` 与 `test:perf:v2-wire`                      |
| Wave 2（顺序工作组 3）                     | `B4R2g`            | Grok 4.6 xhigh                     | 基于 `B4R2f` 绿灯：`scripts/ci/*repository-structure*`、根 `package.json`（`check:structure` / `check:changed`）、`docs/handbook/README.md` | 落地仓库结构守卫与单向棘轮白名单，锁死 `B4R1` 退役路径与 `B4R2` 新边界；跑通 `pnpm check:structure` 及守卫自测                                      |
| 收尾（必做）                               | 协调者             | 协调者                             | `docs/handbook/fork-baseline.md`、`.do-it/plans/backend/B5–B12`                                                                             | 更新模块地图；在实际合入路径上逐卡写实 `B5–B12` 的分片表、精确写域与验收命令                                                                        |

## 验收

- **S36（本卡最终关闭）**：
  - 五大单体完成解耦且零空壳透传层，顶层目录归拢清晰；`pnpm check:structure` 落地全绿且历史白名单分类清晰；逐一指出 `B5` 队列/无项目旁路、`B6` 时间线/交接、`B8` 委派唤醒的独立修改文件。
  - `S01–S05`、`S07–S10` 及 `S06`/`S31`/`S34` 已落地前置子场景与保留能力全部核心测试通过，独立全量门禁全绿，`B5–B12` 落点已同步刷新。

## 完成记录

（待填写）

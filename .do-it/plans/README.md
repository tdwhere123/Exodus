# Exodus 一期实施计划与编排规则

本文件是执行总表：路线图、卡片状态、依赖、编排规则与卡片模板。产品与技术合同见 [`../specs/`](../specs/)，验收场景见 [acceptance.md](acceptance.md)，一期之后的事项见 [backlog.md](backlog.md)。

## 1. 路线图

1. **后端阶段（`B0–B4 → B4R1 → B4R2 → B5–B14`）**：
   - **基座与安全边界（`B0–B4`）**：导入并本机隔离 → Pi-only 收敛 → 领域骨架、事务接纳与投影 → Pi 执行与安全边界 → 人格存储与唯一公共上下文装配。
   - **两步集中减负与核心解耦（`B4R1 → B4R2`）**：分成两张可独立门禁验证的短周期卡——`B4R1` 先以端到端自绿切片清空 `marketing`、`triage`、云端 `telemetry`、`feedback`、企业 `policy`、`LegacyV1` 导入链与退役协议残余并隔离边缘参考模块；`B4R2` 再在干净基线上拆解 `Orchestrator`、`ProjectionStore`、`provider-pi/adapter`、`mcp`、`ws` 并归拢 `apps/server/src/` 散乱顶层，彻底破除后续并行锁。
   - **业务实现与随卡深度局部重整（`B5–B12`）**：实现 Bot/Main（无项目彻底去 ADE 化）、执行段与 Pi 空闲压缩、Room、Worker（事件/交付/感知/唤醒四分离）、严格 Fork、三层富内容与产物、继承功能 Bot 化与工具渐进披露、生命周期与恢复。每张卡同步重整所属模块的旧假设并清理被取代路径。
   - **全局架构审计重整与收口（`B13 → B14`）**：`B13` 先做跨模块全局架构与简洁度审计，按问题独立派发有界消肿与修复，再在**同一最终候选 SHA** 上完成调试检查条、隔离并存启动与真实 Pi 全旅程 E2E 验收；随后在 `B14` 静默窗口完成 `@exodus/*` 包名 codemod 及运行时/MCP/Prompt/`EXODUS_*` 环境变量统一。
2. **前端阶段（`F0–F2`）**：F0 与用户讨论并定稿设计，产出 ui-ux 规范与 F1 卡片；F1 在 `B14` 之后直接基于 `@exodus/*` 与整洁后端实现 personal agent Web；F2 完成 ui-craft 收尾（天象光球、字体、动效）。
3. **二期及远期**：Alaya 多模态关联记忆、Exodus Connect 自有部署与移动端重塑、外部程序化资源/设备/世界接口，见 [backlog.md](backlog.md)。

## 2. 卡片总表

状态取值：`planned` / `in_progress` / `in_review` / `done` / `blocked`。完成时在卡片“完成记录”写提交与验证结果，并更新本表。

| 卡                                                     | 名称                                              | 状态        | 依赖                     | 实现（分片配比）                                   | 评审                |
| ------------------------------------------------------ | ------------------------------------------------- | ----------- | ------------------------ | -------------------------------------------------- | ------------------- |
| [B0](backend/B0-repo-import-and-isolation.md)          | 仓库导入与本机隔离                                | done        | —                        | Grok + Sol 收尾                                    | 协调者检查          |
| [B1](backend/B1-pi-only-runtime.md)                    | 只保留 Pi                                         | done        | B0                       | 3×Grok + Sol → Grok 收口                           | Neon                |
| [B2](backend/B2-domain-skeleton-and-admission.md)      | 领域骨架、接纳与投影                              | done        | B0                       | Sol 基座 → Sol + Grok                              | 双评审              |
| [B3](backend/B3-execution-boundary.md)                 | Pi 执行边界：冻结、工具上限、发送屏障、准入       | done        | B1, B2                   | 2×Sol + Grok → Sol 收口                            | 双评审              |
| [B4](backend/B4-persona.md)                            | 人格与上下文装配                                  | done        | B2, B3                   | Grok + Sol → Grok 收口                             | Astra               |
| [B4R1](backend/B4R1-dead-module-and-legacy-purge.md)   | 无价值外围模块清除、历史兼容退役与边缘隔离        | in_progress | B1, B2, B3, B4           | Grok + Sol（单能力自绿短片）                       | 双评审              |
| [B4R2](backend/B4R2-core-decomposition-and-layout.md)  | 核心大模块职责拆解、Pi 适配器重整与服务端顶层归拢 | planned     | B4R1                     | 4×Sol 单宿主子片 → Sol/Grok 收拢 WS 与顶层         | 双评审              |
| [B5](backend/B5-bot-and-main.md)                       | Bot、无项目去 ADE 化与 Main 发送/队列/停止        | planned     | B3, B4, B4R2             | Grok + Sol（三波紧凑切片）                         | 双评审              |
| [B6](backend/B6-segments-and-continuity.md)            | 执行段、Pi 空闲压缩、交接与轨道投影               | planned     | B5                       | 2×Sol + Grok → Sol 收口                            | 双评审              |
| [B7](backend/B7-room.md)                               | Room 协作、路由与正式历史装配                     | planned     | B6, B8                   | Grok 基座 → 2×Sol + Grok → 2×Sol 收口              | 双评审              |
| [B8](backend/B8-worker.md)                             | Worker、子执行解耦与完成零唤醒                    | planned     | B5                       | Grok + Sol（三波四片）                             | 双评审              |
| [B9](backend/B9-fork.md)                               | 严格原生 Fork 与带摘要续接                        | planned     | B6, B8                   | Sol + Grok → Sol 收口                              | Astra               |
| [B10](backend/B10-rich-content-and-artifacts.md)       | 富内容、产物与三层能力解耦（一）                  | planned     | B5, B7                   | Grok + Sol → Grok 收口                             | 双评审              |
| [B11](backend/B11-lifecycle-and-recovery.md)           | 生命周期、屏障与恢复收敛                          | planned     | B5–B10, B12              | Grok + Sol → Sol 收口                              | Astra               |
| [B12](backend/B12-inherited-features-bot-ownership.md) | 继承功能 Bot 化、渐进披露与三层能力解耦（二）     | planned     | B5, B7, B8（收口看 B10） | 3×Grok + Sol → Sol 收口                            | 双评审              |
| [B13](backend/B13-backend-acceptance.md)               | 全局架构审计、冗余清理与后端整体验收              | planned     | B0–B4, B4R1/2, B5–B12    | 双评审审计 → Sol/Grok 收敛 → 全旅程 E2E 终验       | 双评审 + 协调者检查 |
| [B14](backend/B14-exodus-naming-unification.md)        | Exodus 引擎包名、运行时、MCP 与环境变量命名统一   | planned     | B13                      | Grok（Codemod/外围）+ Sol（协议族串行）→ Grok 收口 | 双评审              |
| [F0](frontend/F0-frontend-design.md)                   | 前端设计                                          | planned     | —                        | 协调者 + 用户                                      | Neon                |
| F1                                                     | personal agent Web 实现                           | planned     | F0, B14                  | F0 后拆卡                                          | F0 后定             |
| F2                                                     | ui-craft 收尾                                     | planned     | F1                       | F0 后拆卡                                          | F0 后定             |

## 3. 依赖、并行车道与单切片粒度预算

```text
B0 ─────────────────┬─→ B1 ─┬─→ B3 ─┬─→ B4 ─→ B4R1 ─→ B4R2 ─→ B5 ─┬─→ B6 ─┬─→ B7
                    └─→ B2 ─┴───────┘                             └─→ B8 ─┴─→ B9
                                                                  B5 + B7 ──────→ B10 ─────┐
                                                                  B5 + B7 + B8 ─→ B12a..d ─┴─→ B12e
                                                                  B5–B10 + B12 ──────────────→ B11
                                                                  B0–B12 ────────────────────→ B13 ─→ B14
F0 + B14 ────────────────────────────────────────────────────────────────────────────────────→ F1 ─→ F2
```

- **单切片时长与变更预算（防长跑失控与评审返工）**：
  - 单个语义实现切片按 **15–25 分钟编码、≤30 分钟拿到定向检查结果**规划；需人工理解的有效语义增删目标 **≤800 行，超过 1,200 行或同时横跨两个复杂子系统必须在卡前再切薄**。
  - **独立自绿铁律**：每个切片必须在自身 worktree 内独立通过受影响包的 `typecheck`、局部 `lint` 与定向测试后才算完成；严禁规划“A 片删模块导致不编译、等合流片去修”的半成品任务。纯目录搬迁或确定性脚本 codemod 不受行数限制，但必须**单独纯机械提交**、零语义改动混杂。
- **表与合同先行规则**：若同一张卡的业务实现切片依赖新 SQLite 表与新合同 Schema（如 `B7`），必须将“迁移 + 合同 + 基础存储”作为轻快的先行基座波次先合流，再并行展开各业务切片，禁止同波次切片盲猜未落地的表结构。
- **并行度与跨卡共享文件单写者**：
  - 编码阶段不设固定 4 个并行上限：只要各 worktree 切片的**写入范围严格互斥**且不争抢共享单写者文件，即可多切片并发推进编码与定向自绿检查。
  - 跨卡并行车道（如 `B6 ∥ B8`、`B7 ∥ B9`、`B10 ∥ B12`）同时推进时，以下**跨卡共享注册文件**在同一时刻只能由协调者指定**唯一单写者**（或在各自合流到 `main` 时顺序领取编号/注册，绝不两个分支同时改）：SQLite `Migrations.ts` 迁移编号注册、Exodus 合同根 `index.ts`、服务端 `runtimeLayer.ts`/`server.ts`、WS 总路由挂载入口、MCP 声明式 toolkit 总表入口、`packages/client-runtime/src/exodus/index.ts`、根与各包 `package.json`/`pnpm-lock.yaml`。
- **本机内存纪律（WSL2 ~11 GB）**：多切片并发时**严禁在多个 worktree 同时跑根全量 `pnpm test` / `pnpm typecheck` / `pnpm build`**；每个并行切片只跑本切片受影响包/文件的定向测试（`vp test run <files>` 或 `--maxWorkers 2`）与局部检查；合流后由独立单实例串行跑全量门禁。
- **B4R2 后路径刷新与 B14 静默窗口**：`B4R2` 合入 `main` 后，协调者须先将 `B5–B12` 的分片表、精确写域与定向验证命令刷新为最新路径再启动 `B5`；`B4R1–B13` 推进期间不穿插全仓 `@t3tools/*` 或 `T3_*` 批量改名，统一留到 `B13` 后的 `B14` 静默窗口执行。

## 4. 编排规则

### 4.1 角色与模型

| 角色     | 模型与调用                                                                  | 职责                                                                                                                                                     |
| -------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 协调者   | 由用户指定                                                                  | 每卡开工前执行模块重审与粒度预算核对，派发互斥自绿切片，管控跨卡共享文件单写者，合流集成到 `main`，维护卡片、总表与 `fork-baseline.md`，只修评审小问题。 |
| 主实现 A | `grok` · `grok-4.6` · `reasoningEffort: xhigh`                              | 外围清理、纯目录移动、CRUD、Schema/合同铺设、客户端投影、静态路由分组与确定性 Codemod 切片（单切片紧凑自绿）                                             |
| 主实现 B | `codex` · `gpt-6.2-sol` · `reasoningEffort: high`                           | 单一宿主核心拆解、状态机重整、Pi 协议与适配器、单事务与崩溃对账、执行安全边界切片（严控单次范围，不跨多个大宿主混改）                                    |
| 评审 A   | `codex` · `gpt-6.2-astra` · `reasoningEffort: high`（全局审计可用 `xhigh`） | 架构清晰度、状态单一权威、依赖方向、并发与恢复、安全边界                                                                                                 |
| 评审 B   | `antigravity` · `gemini-4-neon` · `thought_level: high`                     | 产品语义一致性；**Pi 式简洁与反膨胀审查**（揪出多余抽象层、空壳接口、防御性兜底、未清理的旧兼容残余与重复逻辑）；合同与投影完备性；测试有效性；文档同步  |
| 全量门禁 | `grok` · `grok-4.6` · `reasoningEffort: xhigh`，独立实例，不复用实现实例    | 集成后按内存纪律串行执行 `docs/handbook/README.md` 定义的门禁命令，核对模块边界、无死代码残留与体量预算                                                  |

### 4.2 每张卡的“卡前重审与切薄 → 自绿分片实现 → 合流评审”流程

1. **卡前模块重审与切薄（Pre-flight Review，必做）**：派发前，协调者对照最新 `main` 源码核实：① 哪些旧假设/冗余分支应在本卡一并替代删除；② 每个待派发切片是否满足 **≤25 分钟目标、≤800–1,200 行语义编辑、自身 worktree 可独立编译通过**；若某切片超重或存在隐式表/合同先后依赖，当场拆成两波短切片再派发。
2. **按波次派发**：用 `delegate_task`（`isolation: "worktree"`）派发互斥切片，写明：专属写入范围、局部重整与旧代码清理责任、严禁触碰的共享单写者文件、必读规范章节、本切片独立自绿命令（`typecheck` + `lint` + 定向测试），以及跨文件查调用链时的本地 CodeGraph 初始化提示（`[ -d .codegraph ] || codegraph init -y --local-only`）。
3. **分片自绿交付**：每个切片同步完成功能实现、局部重整与废弃旧测试清理，在本 worktree 跑绿受影响包检查后提交。最后一行列提交 SHA、检查命令与结果、清理摘要、未验证项与交接说明。
4. **波次合流与收口**：协调者合流前置波次（保留清理/移动提交与语义提交分离），再派下一波次或合流收口片完成共享单写者接线与整卡场景联调。
5. **卡片级评审、修复与门禁**：合流后按总表档位做双评审/单评审（每次重审均开新任务；同问题超 2 轮未收敛向用户升级），通过后合入本地 `main`，由独立实例串行跑全量门禁，最后更新卡片、[acceptance.md](acceptance.md) 与 `docs/handbook/fork-baseline.md`。

### 4.3 纪律

- **测试保护有效能力，不为废弃行为续命**：Pi 连接本地可编程测试端点，零付费调用、零真实用户数据（不读 `~/.t3`、`~/.pi`、`~/.codex`、`~/.claude`、`.env`）。删除废弃模块或旧兼容路径时同步删除其专属旧测试，绝不靠删有效断言或 mock 掉真实边界来凑时长。
- **不触碰用户本机正在使用的 T3 Code**：并存验证一律沿用 `B0` 隔离临时 `HOME` 与模拟端口/目录方案，严禁探测或连接用户本机真实 T3 实例。
- **远程操作需授权**：未经用户明确授权，不 `git push`、不建 PR、不发布。
- **命名**：源码、文件名、类型、表名、测试名不出现卡号（`B3`、`B4R1`、`D10` 等），只用领域职责命名；卡号只在 `.do-it/` 与提交信息中出现。
- **证据分级**：设计目标 / 代码已实现 / 真实边界实测通过 / `NOT_VERIFIED`，不得混用。

## 5. 卡片模板

```markdown
# Bxx — 名称

| 状态    | 依赖 | 实现 | 评审 |
| ------- | ---- | ---- | ---- |
| planned | …    | …    | …    |

**规范**：指向 specs 的具体章节（不复制正文）。

## 目标

一句可观察的结果（含功能结果与模块清晰度目标）。

## 范围内（功能与局部架构重整）

- …

## 范围外

- …（归哪张卡）

## 写入范围

允许修改的目录与文件；跨卡共享单写者文件（B4R2 后按真实目录核准）。

## 分片与并行计划

按波次列出各紧凑自绿切片（目标 15–25 分钟、≤800–1,200 行语义变更、独立可编译可测）、分配模型、独占写域与交接物。

## 关键事实与落点

模块现状、重整切入点与已知陷阱（开工前经 Pre-flight 重审核准）。

## 验收

- 针对性检查命令、架构整洁度检查与预期。
- 对应 acceptance 场景编号。

## 完成记录

提交、版本、重整与清理摘要、实际测试结果、`NOT_VERIFIED` 与已知限制。
```

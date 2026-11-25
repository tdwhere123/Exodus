# Exodus 一期实施计划与编排规则

本文件是执行总表：路线图、卡片状态、依赖、编排规则与卡片模板。产品与技术合同见 [`../specs/`](../specs/)，验收场景见 [acceptance.md](acceptance.md)，一期之后的事项见 [backlog.md](backlog.md)。

## 1. 路线图

1. **后端阶段（`B0–B4 → B4R1 → B4R2 → B4R3 → B14 → B5–B13`）**：
   - **基座与安全边界（`B0–B4`）**：导入并本机隔离 → Pi-only 收敛 → 领域骨架、事务接纳与投影 → Pi 执行与安全边界 → 人格存储与唯一公共上下文装配。
   - **三步集中减负、核心解耦与全仓包边界重整（`B4R1 → B4R2 → B4R3`）**：分成三张边界清晰、各自独立门禁验证的架构卡——`B4R1` 清空 `marketing`、`triage`、PostHog `telemetry`、`feedback`、企业 `policy`、`LegacyV1` 导入链、`UsageLimitSources` 与退役协议残余；`B4R2` 切断服务端 3 条运行时环依赖，按 ≤800 行短片拆解 `Orchestrator`、`ProjectionStore`、`provider-pi/adapter`、`mcp`、`ws`，建立 12 级无环 `orchestration-v2/` 目录与服务端顶层归拢，落地 AST 级 `pnpm check:structure` 守卫与棘轮，并并行推进无冲突的上游文档/技能/CI 改造清扫；`B4R3` 在 `B4R2` 稳定后切断 `source-control-*`/`onepassword` 对 `provider-core` 的跨包泄漏，物理重整 `packages/contracts` 与 `packages/shared` 目录并切开 `orchestrationV2`/`rpc` 高冲突接缝，完成剩余上游发布/社区杂项清扫与棘轮收紧，随后按最终真实路径刷新 `B5–B14`。
   - **静默窗口 Exodus 品牌与命名统一（`B14`，前置立基线）**：趁 `B4R3` 收尾后零并行分支的最干净静默窗口，一次性完成全仓 `@t3tools/* → @exodus/*` 包名切换、`apps/server` 包名、MCP Server/前缀/工具名、Prompt 标签与 `T3_MCP_*`/`T3_PI_*`/`T3CODE_*`/内部指标前缀收口，并在 `pnpm check:structure` 锁死防回流（仅依法保留 MIT `LICENSE`/`NOTICE`、原生 Swift/Kotlin/C++ 桥接类名与 Connect 线协议白名单）。
   - **业务实现、随卡深度局部重整与去 T3 品牌清扫（`B5–B12`）**：在纯净 Exodus 基线上实现 Bot/Main（无项目彻底去 ADE 化）、执行段与 Pi 空闲压缩、Room、Worker、严格 Fork、三层富内容与正式来源受众扩展、独立于 Bot 的通用环境观察解耦与受控执行/工具渐进披露（`B12`）、生命周期与恢复（`B11`）。每张卡同步重整所属模块的旧假设与 `client-runtime` 触及域、削减结构守卫白名单，并**顺手清扫触及模块中残留的 T3 文案、注释、Prompt 自称与展示命名**。
   - **全局架构审计重整与后端终验封板（`B13`）**：跨模块全局架构与简洁度审计 + 全仓零 T3 残留复审，按问题独立派发有界消肿与修复，再在**同一最终候选 SHA** 上完成调试检查条、隔离并存启动与真实 Pi 全旅程 E2E 验收，封板后端阶段。
2. **前端阶段（`F0 → F0R → F1 → F2`）**：F0 与用户定稿设计及 `DESIGN.md` 语义契约，并在定稿后复刻 `B4R/B13` 范式拆卡：`F0R` 在 `B13` 后先行完成 `apps/web` 集中减负、百 KB 单体/扁平目录重整、语义 Token 与容器槽位基座及前端结构守卫收紧；`F1` 按“组件优先、页面组合、随卡替代删除旧组件”实现 personal agent Web；`F2` 完成 ui-craft 精修与前端全局架构审计消肿封板。
3. **二期及远期**：Alaya 多模态关联记忆、Exodus Connect 自有部署与移动端重塑、外部程序化资源/设备/世界接口，见 [backlog.md](backlog.md)。

## 2. 卡片总表

状态取值：`planned` / `in_progress` / `in_review` / `done` / `blocked`。完成时在卡片“完成记录”写提交与验证结果，并更新本表。

| 卡                                                         | 名称                                                  | 状态        | 依赖                               | 实现（分片配比）                                                             | 评审                |
| ---------------------------------------------------------- | ----------------------------------------------------- | ----------- | ---------------------------------- | ---------------------------------------------------------------------------- | ------------------- |
| [B0](backend/B0-repo-import-and-isolation.md)              | 仓库导入与本机隔离                                    | done        | —                                  | Grok + Sol 收尾                                                              | 协调者检查          |
| [B1](backend/B1-pi-only-runtime.md)                        | 只保留 Pi                                             | done        | B0                                 | 3×Grok + Sol → Grok 收口                                                     | Neon                |
| [B2](backend/B2-domain-skeleton-and-admission.md)          | 领域骨架、接纳与投影                                  | done        | B0                                 | Sol 基座 → Sol + Grok                                                        | 双评审              |
| [B3](backend/B3-execution-boundary.md)                     | Pi 执行边界：冻结、工具上限、发送屏障、准入           | done        | B1, B2                             | 2×Sol + Grok → Sol 收口                                                      | 双评审              |
| [B4](backend/B4-persona.md)                                | 人格与上下文装配                                      | done        | B2, B3                             | Grok + Sol → Grok 收口                                                       | Astra               |
| [B4R1](backend/B4R1-dead-module-and-legacy-purge.md)       | 无价值外围模块清除、历史兼容退役与边缘隔离            | done        | B1, B2, B3, B4                     | Grok + Sol（单能力自绿短片）                                                 | 双评审              |
| [B4R2](backend/B4R2-core-decomposition-and-layout.md)      | 服务端五大宿主拆解、12 级无环目录拓扑与 AST 结构守卫  | done        | B4R1                               | Sol + AGY1/2 Hydrogen + Grok（多车道并行短片 → WS → 纯移动 → 守卫）          | 双评审              |
| [B4R3](backend/B4R3-monorepo-packages-and-root-cleanup.md) | `contracts`/`shared` 分域重整、跨包泄漏修复与全仓清扫 | done        | B4R2                               | AGY1 Hydrogen + Grok + Sol（包边界切缝 + 物理分域 + 上游收口）               | 双评审              |
| [B14](backend/B14-exodus-naming-unification.md)            | Exodus 引擎包名、运行时、MCP 与环境变量命名统一       | in_progress | B4R3                               | Grok（Codemod/外围）+ AGY2→AGY1 Hydrogen + Sol（协议族串行/修复）→ Grok 收口 | 双评审              |
| [B5](backend/B5-bot-and-main.md)                           | Bot、无项目去 ADE 化与 Main 发送/队列/停止            | planned     | B3, B4, B4R2, B4R3, B14            | Grok + Sol + AGY2 Hydrogen（三波紧凑切片；AGY2 满额回退 AGY1）               | 双评审              |
| [B6](backend/B6-segments-and-continuity.md)                | 执行段、Pi 空闲压缩、交接与轨道投影                   | planned     | B5                                 | Sol + AGY2 Hydrogen（双车道并行 → Hydrogen 收口；满额回退 AGY1）             | 双评审              |
| [B7](backend/B7-room.md)                                   | Room 协作、路由与正式历史装配                         | planned     | B6, B8                             | Grok 基座 → Sol + AGY2 Hydrogen + Grok → Sol + Hydrogen 收口                 | 双评审              |
| [B8](backend/B8-worker.md)                                 | Worker、子执行解耦与完成零唤醒                        | planned     | B5                                 | AGY2 Hydrogen + Sol（三波四片；AGY2 满额回退 AGY1）                          | 双评审              |
| [B9](backend/B9-fork.md)                                   | 严格原生 Fork 与带摘要续接                            | planned     | B6, B8                             | Sol + AGY2 Hydrogen → Hydrogen 收口（AGY2 满额回退 AGY1）                    | 双评审              |
| [B10](backend/B10-rich-content-and-artifacts.md)           | 富内容、产物与三层能力解耦（一）                      | planned     | B5, B7                             | Sol + AGY2 Hydrogen → Grok 收口（AGY2 满额回退 AGY1）                        | 双评审              |
| [B11](backend/B11-lifecycle-and-recovery.md)               | 生命周期、屏障与恢复收敛                              | planned     | B5–B10, B12                        | AGY2 Hydrogen + Sol → Sol 收口（AGY2 满额回退 AGY1）                         | 双评审              |
| [B12](backend/B12-inherited-features-bot-ownership.md)     | 环境观察解耦、继承能力收口与工具渐进披露              | planned     | B5, B7, B8（`a/b/e` 依赖 `B10a1`） | Sol + AGY2 Hydrogen + Grok（短片独立自绿；AGY2 满额回退 AGY1）               | 双评审              |
| [B13](backend/B13-backend-acceptance.md)                   | 全局架构审计、冗余清理与后端整体验收                  | planned     | B0–B4, B4R1–3, B14, B5–B12         | 双评审审计 → Sol/AGY2→AGY1 Hydrogen/Grok 收敛 → 全旅程 E2E 终验              | 双评审 + 协调者检查 |
| [F0](frontend/F0-frontend-design.md)                       | 前端设计与前端架构重整规划                            | planned     | —                                  | 协调者 + 用户                                                                | Neon                |
| F0R                                                        | 前端集中减负、大组件拆解与槽位/Token 基座             | planned     | F0, B13                            | F0 定稿后拆卡                                                                | F0 后定             |
| F1                                                         | personal agent Web 组件优先实现与随卡替代重整         | planned     | F0R                                | F0 定稿后拆卡                                                                | F0 后定             |
| F2                                                         | ui-craft 精修与前端全局架构审计收口                   | planned     | F1                                 | F0 定稿后拆卡                                                                | F0 后定             |

## 3. 依赖、并行车道与单切片粒度预算

```text
B0 ─────────────────┬─→ B1 ─┬─→ B3 ─┬─→ B4 ─→ B4R1 ─→ B4R2 ─→ B4R3 ─→ B14 ─→ B5 ─┬─→ B6 ─┬─→ B7
                    └─→ B2 ─┴───────┘                                            └─→ B8 ─┴─→ B9
                                                                                 B5 + B7 ──────→ B10（`a1` 先解锁 `B12a/b`）─┐
                                                                                 B5 + B7 + B8 ─→ B12c/d ──→ B12a/b ──────────┴─→ B12e
                                                                                 B5–B10 + B12 ──────────────→ B11
                                                                                 B0–B12 + B14 ──────────────→ B13
F0 + B13 ───────────────────────────────────────────────────────────────────────────────────────────────────→ F0R ─→ F1 ─→ F2
```

- **单切片时长与变更预算（防长跑失控与评审返工）**：
  - 单个语义实现切片按 **15–25 分钟编码、≤30 分钟拿到定向检查结果**规划；需人工理解的有效语义增删目标 **≤800 行，超过 1,200 行或同时横跨两个复杂子系统必须在卡前再切薄**。
  - **独立自绿铁律**：每个切片必须在自身 worktree 内独立通过受影响包的 `typecheck`、局部 `lint` 与定向测试后才算完成；严禁规划“A 片删模块导致不编译、等合流片去修”的半成品任务。纯目录搬迁或确定性脚本 codemod 不受行数限制，但必须**单独纯机械提交**、零语义改动混杂。
- **表与合同先行规则**：若同一张卡的业务实现切片依赖新 SQLite 表与新合同 Schema（如 `B7`），必须将“迁移 + 合同 + 基础存储”作为轻快的先行基座波次先合流，再并行展开各业务切片，禁止同波次切片盲猜未落地的表结构。
- **并行度、高并发扇出与跨卡共享文件单写者**：
  - 编码阶段不设固定 4 个并行上限：只要各 worktree 切片的**完整变更集（含测试与调用方改写）严格互斥**且不争抢共享单写者文件，即可扇出 5–8+ 切片并发推进。
  - 跨卡/跨车道并行推进时，以下**共享注册文件**在同一时刻只能由协调者指定**唯一单写者**（或在各自合流到 `main` 时顺序领取编号/注册，绝不两个分支同时改）：SQLite `Migrations.ts` 迁移编号注册、Exodus 合同根与联合体文件、服务端 `runtimeLayer.ts`/`server.ts`、WS 总路由挂载入口、MCP 声明式 toolkit 总表入口、`packages/client-runtime/src/exodus/index.ts`、根与各包 `package.json`/`pnpm-lock.yaml`、各包 `exports` 映射、`scripts/ci/check-changed.ts`、`scripts/ci/repository-structure-policy.json` 与 `docs/handbook/fork-baseline.md`。
- **本机内存纪律（WSL2 ~11 GB，共享 1 个重型执行槽位）**：5–8 个编码 worktree 可并发改码，但**同一时刻最多只允许 1 个重型 `effect-tsgo` / 集成测试 / 构建 / Knip 槽位**，严禁在多个 worktree 同时跑根全量 `pnpm test` / `pnpm typecheck` / `pnpm build` / `knip:check`；每个并行切片只跑本切片受影响包/文件的定向测试（`vp test run <files>` 或 `--maxWorkers 1/2`）与局部检查；合流后由独立单实例串行跑全量门禁。
- **B4R2/B4R3 后路径刷新与前置 `B14` 纯净基线**：`B4R2` 与 `B4R3` 均合入 `main` 并刷新 `B5–B14` 路径后，先在静默窗口执行 `B14` 完成全仓 `@exodus/*`、MCP 与 `EXODUS_*` 命名统一并在 `check:structure` 锁死防回流，随后在 `B5–B12` 推进时顺手清扫触及模块的残留 T3 品牌文案、注释与展示命名，形成纯粹的 Exodus 基线。

## 4. 编排规则

### 4.1 角色与模型

| 角色     | 模型与调用                                                                                                                                                                                 | 职责                                                                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 协调者   | 由用户指定                                                                                                                                                                                 | 每卡开工前执行模块重审、拓扑/依赖方向核对与粒度预算检查，扇出互斥自绿切片，管控共享单写者与内存槽位，合流集成到 `main`，维护卡片、总表与 `fork-baseline.md`，只修评审小问题。                                       |
| 主实现 A | **优先 `antigravity_2`（`AGY2`）**· `gemini-4-hydrogen` · `thought_level: xhigh`；`AGY2` 额度耗尽/受限时自动回退 **`antigravity`（`AGY1`）**· `gemini-4-hydrogen` · `thought_level: xhigh` | 复杂多文件领域拆解、**评审后系统性多文件修复**、依赖反转、跨层业务接线、`Orchestrator`/`ProjectionStore`/`Pi`/`MCP`/`WS` 结构提取、AST 结构守卫解析器、Exodus 领域服务、客户端投影联动与 `F0R–F2` 前端组件/槽位集成 |
| 主实现 B | `codex` · `gpt-6.2-sol` · `reasoningEffort: high`                                                                                                                                          | 锁顺序、SQLite 单事务/outbox/崩溃对账、安全准入、Pi 外部发送屏障与压缩生命周期、并发竞态与核心状态机切片（严控单次范围，不跨多个大宿主混改）                                                                        |
| 主实现 C | `grok` · `grok-4.6` · `reasoningEffort: xhigh`                                                                                                                                             | 低歧义/确定性机械工作：纯目录移动与路径改写（`B4R2f`/`B4R3`）、静态结构守卫规则与自测、上游 CI/文档/外围清理、确定性 Codemod（`B14a`/`c`）、简单 CRUD/夹具与收口接线                                                |
| 评审 A   | `codex` · `gpt-6.2-astra` · `reasoningEffort: high`（架构共商/全局审计 `xhigh`）                                                                                                           | 架构清晰度、目录边界与单向依赖 DAG、状态单一权威、并发与恢复、安全边界                                                                                                                                              |
| 评审 B   | `antigravity` · `gemini-4-neon` · `thought_level: high`                                                                                                                                    | 产品语义一致性；**Pi/Alaya 式简洁与反膨胀审查**（揪出多余抽象层、透传微文件、空壳接口、防御性兜底、未清理的旧兼容残余与重复逻辑）；目录内聚与依赖卫生；组件契约与槽位边界；合同与投影完备性；测试有效性             |
| 全量门禁 | `grok` · `grok-4.6` · `reasoningEffort: xhigh`，独立实例，不复用实现实例                                                                                                                   | 集成后按内存纪律串行执行 `docs/handbook/README.md` 定义的门禁命令（`B4R2` 起含 `pnpm check:structure` 仓库结构守卫与单向棘轮核查），核对模块边界、无死代码残留与体量预算                                            |

### 4.2 每张卡的“卡前重审与切薄 → 自绿分片实现 → 零锚定盲审双评审与独立门禁”流程

1. **卡前模块重审与切薄（Pre-flight Review，必做）**：派发前，协调者对照最新 `main` 源码核实：① 哪些旧假设/冗余分支与残留 T3 品牌痕迹应在本卡一并替代删除；② 每个待派发切片是否满足 **≤25 分钟目标、≤800–1,200 行语义编辑、自身 worktree 可独立编译通过**；若某切片超重或存在隐式表/合同先后依赖，当场拆成两波短切片再派发。
2. **按波次派发**：用 `delegate_task`（`isolation: "worktree"`）派发互斥切片，写明：专属写入范围、局部重整与旧代码/T3 痕迹清理责任、严禁触碰的共享单写者文件、必读规范章节、本切片独立自绿命令（`typecheck` + `lint` + 定向测试），以及跨文件查调用链时的本地 CodeGraph 初始化提示（`[ -d .codegraph ] || codegraph init -y --local-only`）。
3. **分片自绿交付**：每个切片同步完成功能实现、局部重整与废弃旧测试清理，在本 worktree 跑绿受影响包检查后提交。最后一行列提交 SHA、检查命令与结果、清理摘要、未验证项与交接说明。
4. **波次合流与收口**：协调者合流前置波次（保留清理/移动提交与语义提交分离），再派下一波次或合流收口片完成共享单写者接线与整卡场景联调。
5. **零锚定盲审双评审、系统性修复与独立门禁（强制协议）**：
   - **Round 1 完全盲审**：合流后同时派发全新 **Astra + Neon** 只读评审实例。评审 brief **只给客观坐标**——`baseSha..headSha`、分支名、对应卡片与相关规范文件（`.do-it/specs/*.md`、`AGENTS.md`）、只读/隔离边界纪律及各自评审透镜（Astra 架构/状态机/事务/安全穿透；Neon 产品语义/简洁反膨胀/合同投影/测试真实性）。**严禁写入改动摘要、实现说明、自称验收清单或自测结果导览**，杜绝确认偏误，迫使双评审直接从规格与真实 `git diff` 独立发现缺口与隐患。
   - **系统性修复**：收到 `REQUEST_CHANGES` 后，协调者先排查**整类同类不变量与相邻边界**，优先派发 **`AGY2`（`antigravity_2`）· `gemini-4-hydrogen` · `thought_level: xhigh`**（`AGY2` 额度耗尽时无缝回退 `AGY1` `gemini-4-hydrogen` `xhigh`；若涉及高并发/单事务状态机或纯机械 codemod，可按专长配用 `Sol high` / `Grok xhigh`）力争一次修透，避免按条挤牙膏导致多轮返工；同问题超 2 轮未收敛向用户升级。
   - **Round 2+ 无叙事复审**：每次重审均开全新评审实例；brief **严禁写入“我怎么修的”叙事或修复总结**，只给整卡区间 `baseSha..headSha`（附 `prevReviewedSha..headSha` 供参考）与上一轮原始阻塞项原文作为最低底线，要求以整卡 `base..HEAD` 对照规格独立复核、默认不信任任何修复声明并主动排查连带回归与新缺口，直至双方均给出 `VERDICT: APPROVE`。
   - **零预设独立全量门禁**：双评审双 `APPROVE` 后合入本地 `main`，派发全新独立 **Grok 4.6 `xhigh`** 门禁实例，**只给 `HEAD` SHA、门禁清单与隔离/内存纪律，不带协调者自测预设**，按内存纪律串行执行全量验证，全绿后再更新卡片、[acceptance.md](acceptance.md) 与 `docs/handbook/fork-baseline.md`。

### 4.3 纪律

- **测试保护有效能力，不为废弃行为续命**：Pi 连接本地可编程测试端点，零付费调用、零真实用户数据（不读 `~/.t3`、`~/.pi`、`~/.codex`、`~/.claude`、`.env`）。删除废弃模块或旧兼容路径时同步删除其专属旧测试，绝不靠删有效断言或 mock 掉真实边界来凑时长。
- **彻底去 T3 品牌化（随卡清扫 + 法律/桥接白名单）**：`B14` 前置完成全仓包名、MCP、Prompt 标签与环境变量统一后，后续每张卡（`B5–B13`、`F0R–F2`）严禁新增任何 T3 命名或文案，并顺手清扫触及模块中残留的 T3 文案、注释、错误提示与展示标识；仅严格保留 MIT `LICENSE`/`NOTICE`、原生 Swift/Kotlin/C++ 桥接类名、底层定位字段（如 `t3ThreadId`）与 Connect 线协议白名单。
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

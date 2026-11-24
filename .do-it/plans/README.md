# Exodus 一期实施计划与编排规则

本文件是执行总表：路线图、卡片状态、依赖、编排规则与卡片模板。产品与技术合同见 [`../specs/`](../specs/)，验收场景见 [acceptance.md](acceptance.md)，一期之后的事项见 [backlog.md](backlog.md)。

## 1. 路线图

1. **后端阶段（B0–B13）**：导入 T3 并隔离 → Pi-only 与领域骨架 → 执行边界 → 人格、Bot、会话、Room、Worker、Fork、富内容、生命周期、继承功能 Bot 化 → 后端整体验收。后端阶段不做 personal agent 前端，开发观察使用 T3 现有 UI 加 B13 的调试检查条。
2. **前端阶段（F0–F2）**：F0 与用户讨论并定稿设计，产出 ui-ux 规范与 F1 卡片；F1 实现 personal agent Web；F2 是 ui-craft 收尾（天象光球、字体、动效）。F0 可在后端进行期间讨论，F1 在 B13 之后开工。
3. **二期**：Alaya 接入与继承功能的完整 Bot 化，见 [backlog.md](backlog.md)。

## 2. 卡片总表

状态取值：`planned` / `in_progress` / `in_review` / `done` / `blocked`。完成时在卡片“完成记录”写提交与验证结果，并更新本表。

| 卡                                                     | 名称                                        | 状态        | 依赖        | 实现（分片配比）          | 评审       |
| ------------------------------------------------------ | ------------------------------------------- | ----------- | ----------- | ------------------------- | ---------- |
| [B0](backend/B0-repo-import-and-isolation.md)          | 仓库导入与本机隔离                          | done        | —           | Grok + Sol 收尾           | 协调者检查 |
| [B1](backend/B1-pi-only-runtime.md)                    | 只保留 Pi                                   | done        | B0          | 3×Grok + Sol → Grok 收口  | Neon       |
| [B2](backend/B2-domain-skeleton-and-admission.md)      | 领域骨架、接纳与投影                        | done        | B0          | Sol 基座 → Sol + Grok     | 双评审     |
| [B3](backend/B3-execution-boundary.md)                 | Pi 执行边界：冻结、工具上限、发送屏障、准入 | done        | B1, B2      | 2×Sol + Grok → Sol 收口   | 双评审     |
| [B4](backend/B4-persona.md)                            | 人格与上下文装配                            | in_progress | B2, B3      | Grok + Sol → Grok 收口    | Astra      |
| [B5](backend/B5-bot-and-main.md)                       | Bot 与 Main 发送、队列、停止                | planned     | B3, B4      | Grok + Sol → Sol 收口     | 双评审     |
| [B6](backend/B6-segments-and-continuity.md)            | 执行段、空闲压缩、交接与轨道投影            | planned     | B5          | 2×Sol + Grok → Sol 收口   | 双评审     |
| [B7](backend/B7-room.md)                               | Room                                        | planned     | B6, B8      | Grok + Sol → Sol 收口     | 双评审     |
| [B8](backend/B8-worker.md)                             | Worker 与完成不唤醒                         | planned     | B5          | Grok + Sol → Sol 收口     | 双评审     |
| [B9](backend/B9-fork.md)                               | 严格 Fork 与带摘要续接                      | planned     | B6, B8      | Sol + Grok → Sol 收口     | Astra      |
| [B10](backend/B10-rich-content-and-artifacts.md)       | 富内容与产物                                | planned     | B5, B7      | Grok + Sol → Grok 收口    | 双评审     |
| [B11](backend/B11-lifecycle-and-recovery.md)           | 生命周期与恢复                              | planned     | B5–B10, B12 | Grok + Sol → Sol 收口     | Astra      |
| [B12](backend/B12-inherited-features-bot-ownership.md) | 继承功能的后端 Bot 化                       | planned     | B5, B7, B8  | 2×Grok + Sol → Grok 收口  | 双评审     |
| [B13](backend/B13-backend-acceptance.md)               | 后端整体验收与调试检查条                    | planned     | B0–B12      | 2×Grok + Sol → 协调者收口 | 协调者检查 |
| [F0](frontend/F0-frontend-design.md)                   | 前端设计                                    | planned     | —           | 协调者 + 用户             | Neon       |
| F1                                                     | personal agent Web 实现                     | planned     | F0, B13     | F0 后拆卡                 | F0 后定    |
| F2                                                     | ui-craft 收尾                               | planned     | F1          | F0 后拆卡                 | F0 后定    |

## 3. 依赖与并行车道

```text
B0 ─────────────────┬─→ B1
                    └─→ B2
B1 + B2 ──────────────→ B3
B2 + B3 ──────────────→ B4
B3 + B4 ──────────────→ B5
B5 ─────────────────┬─→ B6
                    └─→ B8
B6 + B8 ────────────┬─→ B7
                    └─→ B9
B5 + B7 ──────────────→ B10
B5 + B7 + B8 ─────────→ B12
B5–B10 + B12 ─────────→ B11
B0–B12 ───────────────→ B13
F0 + B13 ─────────────→ F1 ─→ F2
```

- **分片并行上限**：同一波次最多同时跑 **4 个写入范围严格互斥**的 worktree 写任务（可为同一张卡的多个子切片，或跨卡无冲突切片的组合）。
- **本机内存纪律（WSL2 ~11 GB）**：并行切片在各自 worktree 内只跑本切片受影响包的定向测试（`vp test run <files>` 或 `--maxWorkers 2`），不在多个 worktree 同时跑根目录 `pnpm test` / `pnpm typecheck`；合流后再由单实例串行跑集成门禁。
- **共享文件串行**：同一波次只允许一个切片修改以下共享文件；跨切片都需要改动时统一推迟到本卡 Wave 2 收口切片处理。
  - Exodus 共享合同入口、数据库迁移编号、根与各包 `package.json`、lockfile。
  - `apps/server/src/orchestration-v2/` 下的 `Orchestrator.ts`、`ProviderTurnStartService.ts`、`CommandPolicy.ts`。
  - `apps/server/src/mcp/McpHttpServer.ts`、Exodus MCP toolkit 索引、`packages/client-runtime/src/exodus/` 入口导出。
- B1 与 B2 并行时，`package.json`、lockfile 与 `packages/contracts/src/settings.ts` 归 B1（Wave 2 收口切片 `B1e`）；B2 的合同放在独立子路径，不新增 workspace 包。
- B6 与 B8 并行时，`Orchestrator.ts` 归 B8（`B8b`）。B6 需要的 Orchestrator 改动等 B8 集成后再在 B6 收口合并，或由协调者排期。
- 卡片的依赖指“需要前置卡已集成的接口”，不要求前置卡的全部验收都已完成；卡内 Wave 2 依赖本卡 Wave 1 的全部切片合流到卡片集成分支（如 `feat/b1-integration`）后启动。

## 4. 编排规则

### 4.1 角色与模型

| 角色     | 模型与调用                                                               | 职责                                                                                                                                                                   |
| -------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 协调者   | 由用户指定                                                               | 按卡片分片表派发互斥 worktree 任务，把同波次分支合流到卡片集成分支并最终集成到 `main`，更新卡片与总表，与用户同步。不写产品代码，只修评审中的小问题。                  |
| 主实现 A | `grok` · `grok-4.6` · `reasoningEffort: xhigh`                           | 改动面大、批量/机械清理、CRUD、Schema/合同铺设、客户端投影、UI 最小清理与脚本切片（可同波次多实例并行）                                                                |
| 主实现 B | `codex` · `gpt-6.2-sol` · `reasoningEffort: high`                        | 复杂状态机、Pi 协议与测试端点、事务与崩溃恢复、执行安全边界、T3 核心接缝切片（可与 Grok 切片并行）                                                                     |
| 评审 A   | `codex` · `gpt-6.2-astra` · `reasoningEffort: high`                      | 架构、正确性、并发与恢复、T3 接缝、安全边界                                                                                                                            |
| 评审 B   | `antigravity` · `gemini-4-neon` · `thought_level: high`                  | 与规范的产品语义一致性；**防御性代码与不必要的实现**（多余的兜底、未被需要的抽象、空壳接口、重复逻辑），保持代码干净必要；合同与投影是否够前端使用；测试覆盖；文档同步 |
| 全量门禁 | `grok` · `grok-4.6` · `reasoningEffort: xhigh`，独立实例，不复用实现实例 | 集成后按内存纪律串行执行 B0 在 `docs/handbook/README.md` 定义的命令，核对结构与体量预算                                                                                |

### 4.2 每张卡的分片并行与合流流程

1. **按波次派发**：协调者依据卡片“分片与并行计划”，用 `delegate_task`（`isolation: "worktree"`）为当前波次的每个互斥切片各开独立分支与对应模型（Grok / Sol 混合分配）。派发说明包含：卡片与切片编号、专属写入范围、禁止改动的文件（含共享文件边界）、必读规范章节、本切片的针对性检查，以及需要跨文件查调用链时的 CodeGraph 初始化提示（`[ -d .codegraph ] || codegraph init -y --local-only`）。不复制规范正文。
2. **分片实现**：每个切片在自己的 worktree 完成改动；需要跨文件查调用链或反向依赖且 `.codegraph/` 缺失时，先在当前 worktree 运行 `codegraph init -y --local-only` 建立本地隔离索引（不得借用其他 worktree 的 `.codegraph/`，也不提交 `.codegraph/`；单文件小改或内存紧张时跳过）。只跑本切片受影响包的定向测试、局部 typecheck/lint（限制并发，不跑根全量测试），提交到各自 worktree 分支。最后一行列提交 SHA、检查命令与结果、未验证项与交接给下一波次收口切片的清单。
3. **波次合流与收口**：Wave 1 切片完成后，协调者把各切片分支合流到本地卡片集成分支（按清理与功能分开保留清晰提交），基于该合流分支启动 Wave 2 收口切片（统一改共享文件、接通跨切片联调并跑卡片验收场景）。
4. **卡片级评审**（合流完成后按总表档位做一次完整评审，不对碎切片重复全评）：
   - **双评审**：Astra 与 Neon 各开一个新的只读任务并行评审，意见冲突由协调者依 specs 裁决。
   - **单评审**：只派指定的一位，同样检查防御性代码与不必要的实现。
   - **协调者检查**：协调者阅读 diff，跑针对性检查，对照卡片的范围内/范围外逐项核对。
   - 评审输出按严重度列问题，附文件与行号；只评审本卡改动与其直接影响面。
5. **修复**：小问题由协调者直接修，实质问题按模块归属新派修复任务（附卡片与评审意见），优先给原切片模型。修完按原档位重新评审，每次都是新任务。同一问题超过 2 轮修复仍未收敛，向用户升级。确定不修的写进卡片“已知限制”并告知用户。
6. **集成与门禁**：协调者把通过评审的卡片集成分支合入本地 `main`（保持清理提交与功能提交分开），按内存纪律执行门禁；门禁通过才算完成。同一车道同时落地的卡可合并一次门禁。
7. **收尾**：协调者更新卡片状态、完成记录与本表，在 [acceptance.md](acceptance.md) 记录对应场景的证据，并将交付说明中的 T3/Pi 核心改动与理由写入 `docs/handbook/fork-baseline.md`。没有跑过的链路标 `NOT_VERIFIED`，按 B13 的关闭条件处理。

### 4.3 纪律

- **测试零付费调用、零用户数据**：Pi 连接本地可编程测试端点；不读 `~/.t3`、`~/.pi`、`~/.codex`、`~/.claude`、`.env`。实现 agent 自身调用模型不受此限。
- **不触碰用户本机正在使用的 T3 Code**：不读写其数据目录、端口与服务。
- **远程操作需授权**：未经用户明确授权，不 `git push`、不建 PR、不发布。
- **命名**：源码、文件名、类型、表名、测试名不出现卡号（`B3`、`D10` 等），只用领域职责命名；卡号只在 `.do-it/` 与提交信息中出现。
- **证据分级**：设计目标 / 代码已实现 / 真实边界实测通过 / `NOT_VERIFIED`，不得混用。mock 只证明模拟合同，不提升为实测。
- **越界即停**：实现中发现需要改动卡片“范围外”的内容，停下回报协调者，由协调者调整卡片或新开卡，不顺手扩大范围。

## 5. 卡片模板

```markdown
# Bxx — 名称

| 状态    | 依赖 | 实现 | 评审 |
| ------- | ---- | ---- | ---- |
| planned | …    | …    | …    |

**规范**：指向 specs 的具体章节（不复制正文）。

## 目标

一句可观察的结果。

## 范围内

- …

## 范围外

- …（归哪张卡）

## 写入范围

允许修改的目录与文件；需要串行的共享文件。

## 分片与并行计划

按波次（Wave 1 并行互斥 worktree → Wave 2 合流收口）列出各子切片编号、分配模型（Grok / Sol）、独占写入范围、负责内容与交接物。

## 关键事实与落点

固定版 T3/Pi 中的文件与行号、已知陷阱。

## 验收

- 针对性检查命令与预期。
- 对应 acceptance 场景编号。

## 完成记录

提交、版本、实际测试结果、`NOT_VERIFIED` 与已知限制。
```

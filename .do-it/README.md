# Exodus 工作入口

一期底座（`B0–B17`、`F0–F2`、`FE-01–FE-18`、`BE-01–BE-07`、Pi 1.8.0、Bot 主动历史查阅与 Review v2 `R01–R15`）及桌面端完整化主干（合入 `main` `3174bbe82`）已完成。PR #46（`work/p1-p2-closeout`，`70bb395b7` 18/18 CI 全绿，版本统一 `0.1.0`）合入 `main` 后，后续 Agent OS 架构重构（`T00–T10`）将按波次开干净的新 PR 推进：在不退化任何产品功能、行为语义与安全性的前提下，冲击 **桌面生产代码净减 50%、关键操作性能 2x、空闲内存 -50%**，同时为暂不启动的两大独立专项（**Exodus Connect + Mobile** 与 **Alaya**）保留极窄稳定边界。

| 需要什么                                                                  | 入口                                                                                     |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **架构重构总计划、7 层 DAG、12 域减码账本、9 项基准、依赖审计与后置边界** | [plans/README.md](plans/README.md)                                                       |
| **独立可验收实施任务卡总表（`T00–T10`）**                                 | [plans/tasks.md](plans/tasks.md)                                                         |
| 验收场景定义与逐版本证据台账                                              | [plans/acceptance.md](plans/acceptance.md)                                               |
| 产品决定 D01–D37                                                          | [specs/product.md](specs/product.md)                                                     |
| 目标 Agent OS 架构、权威、事务、Runtime Protocol 与资源治理               | [specs/architecture.md](specs/architecture.md)                                           |
| 会话、人格、Room、Worker、Fork 与 Conversational UX 合同                  | [specs/conversations.md](specs/conversations.md)                                         |
| 富内容、生成式 UI Runtime（OpenUI 评估）与 Token 经济账                   | [specs/rich-content.md](specs/rich-content.md)                                           |
| 前端 5 层空间架构、状态所有权与 5 态有界 View Lifecycle                   | [ui-ux/README.md](ui-ux/README.md)、[space-architecture.md](ui-ux/space-architecture.md) |
| 已确认视觉与素材规则                                                      | [ui-ux/DESIGN.md](ui-ux/DESIGN.md)                                                       |

## 协作与归档纪律

- **精简权威分工**：`specs/` 与 `ui-ux/` 保存长期产品、架构与前端契约；`plans/` 只保留 3 份核心文件（总计划 `README.md`、任务卡总表 `tasks.md`、验收台账 `acceptance.md`），已完成的历史开发卡与旧调研快照均归档在 Git 历史。
- **第一性原理 · 零退化 · 禁止虚构收益**：每项机制删改均须有源码证据与非重叠净行核算，不得通过砍功能、删测试、迁目录、压行或放松安全/权限/结构守卫达标；外部库引入以净维护成本与极薄防腐层（ACL）决策。
- **区分决策与实验**：已确定的架构决策与待实验选型严格分开；每轮重构当轮附带前后实测证据；允许实施与独立深度 Review 并行，Review 新发现收敛进对应 `T00–T10` 任务卡而非裂变零散修补卡。
- **按需分段读取**：超过 30 KB 的文档先用 `rg -n '^#{1,4} '` 定位标题再分段读取。提交、合并与远端推送遵循当前会话授权。

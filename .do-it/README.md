# Exodus 工作入口

一期底座（`B0–B17`、`F0–F2`、`FE-01–FE-18`、`BE-01–BE-07`、Pi 1.8.0、Bot 主动历史查阅与 Review v2 `R01–R15`）及桌面端完整化主干（原 `BE-08–BE-21`、`FE-19–FE-29`，历史卡片归档于 `main` `3174bbe82` Git 历史）均已合入 `main`。

当前唯一活跃主线在 [PR #46](https://github.com/tdwhere123/Exodus/pull/46)（分支 `work/p1-p2-closeout`，供云端 dots 与本地协同推进，发版前暂不拆多余 PR）：在**零砍功能、保持既有行为与安全边界不变**的前提下，推进 **架构彻底重构（自研独立 Agent Runtime Protocol + 拆除 T3 双引擎 + 前端归位 `space-architecture.md`）、代码减半（挑战目标 -50%）、Buy vs. Build 防腐层替换与全维运行提速**；剩余桌面发版前真机/外网/双机未验证项集中登记在 [剩余工作与评估清单](plans/legacy-issues.md)。两大独立专项（**Exodus Connect + Mobile** 与 **Alaya**）继续按 [独立专项蓝图](plans/backlog.md) 后置。

| 需要什么                                               | 入口                                                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| **当前活跃实施总计划（云端 / 本地首要入口）**          | [plans/README.md](plans/README.md)                                                       |
| 减码口径、18 桶源码实测、Buy vs. Build 评分与性能门槛  | [plans/p1-p2-baseline.md](plans/p1-p2-baseline.md)                                       |
| 剩余阻塞项、发版前实机 `NOT_VERIFIED` 与依赖评估候选池 | [plans/legacy-issues.md](plans/legacy-issues.md)                                         |
| 独立专项（Connect + Mobile、Alaya）与退役边界          | [plans/backlog.md](plans/backlog.md)                                                     |
| 验收场景定义与历史证据台账                             | [plans/acceptance.md](plans/acceptance.md)                                               |
| 历史源码核查快照（基线 `b4e41ff0a`）                   | [research.md](research.md)                                                               |
| 产品决定 D01–D37                                       | [specs/product.md](specs/product.md)                                                     |
| 权威、事务、权限、运行与恢复                           | [specs/architecture.md](specs/architecture.md)                                           |
| 会话、Worker、Room、Fork 行为                          | [specs/conversations.md](specs/conversations.md)                                         |
| 系统卡、`exodus_ui` 与 `html_render`                   | [specs/rich-content.md](specs/rich-content.md)                                           |
| 前端交互与 5 层空间架构契约（前端重构北极星）          | [ui-ux/README.md](ui-ux/README.md)、[space-architecture.md](ui-ux/space-architecture.md) |
| 已确认视觉与素材规则                                   | [ui-ux/DESIGN.md](ui-ux/DESIGN.md)                                                       |

## 协作与归档纪律

- **权威分工**：`specs/` 与 `ui-ux/` 保存长期产品与设计权威；`plans/` 只保存当前活跃计划、基线门槛、剩余清单、独立专项与验收台账。历史开发卡（`B0–B17`、`FE-01–FE-29`、`BE-01–BE-21`）由 Git 历史永久归档，不在活目录另建归档目录。
- **零砍功能 · 架构优先 · 防腐隔离**：减码与提速靠**拆双轨、压层次、收归既有架构、按总维护成本引入成熟依赖并配防腐层（ACL）**，绝不靠砍功能、删测试、迁目录、压行或放宽权限/结构守卫凑数。
- **先证据后签收**：代码合入、CI 自动化通过、固定 4 维性能基准达标、真实目标平台/外网/双机实测是四件独立的事；未在目标环境验证的项一律如实标 `NOT_VERIFIED`。
- **按需分段读取**：超过 30 KB 的文档先用 `rg -n '^#{1,4} '` 定位标题再分段读取。提交、合并与远端推送遵循当前会话授权。

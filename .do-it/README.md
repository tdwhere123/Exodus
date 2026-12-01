# Exodus 工作入口

一期前后端 38 张计划（`B0–B17`、`F0–F2`）、人格与认知种子调整、Pi 1.7.0 升级及 Bot 主动历史查阅（`S01–S37`）均已合入当前 `main`。当前阶段采用 **一卡一独立可验收切片（1 Card = 1 独立交付任务/PR）** 推进：前端遵循「**先修好底层架构与状态边界 → 再重塑升级北极星样板与 `ui/` 底座（真组件同源） → 随后补齐缺失交互/资源闭环 → 最后对标新北极星收口全站旅程**」四步路线；后端按独立核查/测量/研究切片并行推进。

| 需要什么                           | 入口                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| 当前计划总表、四阶段顺序与编排规则 | [plans/README.md](plans/README.md)                                                       |
| 后端切片卡（`BE-01`–`BE-07`）      | [plans/backend/](plans/backend/)                                                         |
| 前端切片卡（`FE-01`–`FE-18`）      | [plans/frontend/](plans/frontend/)                                                       |
| 完整后置方向与进入条件             | [plans/backlog.md](plans/backlog.md)                                                     |
| 当前源码核查事实、外部参考与边界   | [research.md](research.md)                                                               |
| 产品决定 D01–D33                   | [specs/product.md](specs/product.md)                                                     |
| 权威、事务、权限、运行与恢复       | [specs/architecture.md](specs/architecture.md)                                           |
| 会话、Worker、Room、Fork 行为      | [specs/conversations.md](specs/conversations.md)                                         |
| 系统卡、exodus_ui 与 html_render   | [specs/rich-content.md](specs/rich-content.md)                                           |
| 前端交互与空间规范                 | [ui-ux/README.md](ui-ux/README.md)、[space-architecture.md](ui-ux/space-architecture.md) |
| 已确认视觉与素材规则               | [ui-ux/DESIGN.md](ui-ux/DESIGN.md)                                                       |
| 历史验收与证据                     | [plans/acceptance.md](plans/acceptance.md)                                               |

## 协作与归档纪律

- **权威分工**：`specs/` 和 `ui-ux/` 保存长期产品与设计决定；`plans/` 只保存尚未完成的活动卡片。通用调研、实现、验证和评审流程复用 `do-it` 与仓库 [AGENTS.md](../AGENTS.md)，前端工作叠加 `.agents/skills/` 中的 `frontend-engineering`、`frontend-design`、`frontend-review`、`test-exodus-app`、`test-exodus-mobile`。
- **中立卡片与授权边界**：单个卡片只定义目标、`in scope`、互斥写范围、源码事实和验收门禁，不预绑特定模型或执行环境；调度层面的并行波次、工作树生命周期与实现/审查模型配对统一遵循 [plans/README.md](plans/README.md) `§3`。代码提交、合并、远程推送与 PR 创建严格遵循当前会话的用户授权。
- **收口删卡与工作树清理**：每张卡经独立评审与用户本地验收通过后，先将新增长期规则回写至 `specs/` 或 `ui-ux/`、把必要验收记录与 `NOT_VERIFIED` 边界留证，再删除已完成卡片文件并从 [plans/README.md](plans/README.md) 移除；并行子 worker 使用的独立 git worktree 及对应临时分支在合入 `main` 后立即删除（`git worktree remove` + `git branch -d/-D`）。历史卡片与评审由 Git 历史保留，不另建归档目录。
- **按需分段读取**：先读当前任务卡及所引章节；超过 30 KB 的文档先用 `rg -n '^#{1,4} '` 定位标题再分段读取。设计目标、源码事实、真实运行结果和 `NOT_VERIFIED` 必须严格区分。

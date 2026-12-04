# Exodus 工作入口

一期前后端 38 张计划（`B0–B17`、`F0–F2`）、前端重构对标（`FE-01–FE-18`）、后端专项收口（`BE-01–BE-07`）、Pi 1.8.0 升级、Bot 主动历史查阅（`S01–S37`）及一期 Review v2 整改（`R01–R15`，截至 `b4e41ff0a`）均已合入 `main`。

当前阶段进入 **桌面端完整化与后端最终收口**（`BE-08–BE-21`、`FE-19–FE-29`）：在接入 **Alaya** 与重构 **Exodus Connect + Mobile** 之前，补齐既有能力全量生产接线、SSH 与跨主机自主执行、文件/新闻/日历/邮件环境感知、Space 自由分屏/浮窗/多窗口/悬浮 Composer 与 AI 接管、语音/用量资源/通用编辑转换/一致备份恢复/多平台发行，并完成常驻服务、内存上限与 Alaya 前置 `SourceRef`/`SourceReader` 合同收口，使后续两大独立专项无需大幅调整核心架构。全部活动任务遵循 **一卡一独立可验收切片（1 Card = 1 独立交付任务/PR）**，前后端按互斥写范围独立并行。

| 需要什么                         | 入口                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------- |
| 当前计划总表、收口记录与编排规则 | [plans/README.md](plans/README.md)                                                       |
| 完整后置方向与进入条件           | [plans/backlog.md](plans/backlog.md)                                                     |
| 当前源码核查事实、外部参考与边界 | [research.md](research.md)                                                               |
| 产品决定 D01–D33                 | [specs/product.md](specs/product.md)                                                     |
| 权威、事务、权限、运行与恢复     | [specs/architecture.md](specs/architecture.md)                                           |
| 会话、Worker、Room、Fork 行为    | [specs/conversations.md](specs/conversations.md)                                         |
| 系统卡、exodus_ui 与 html_render | [specs/rich-content.md](specs/rich-content.md)                                           |
| 前端交互与空间规范               | [ui-ux/README.md](ui-ux/README.md)、[space-architecture.md](ui-ux/space-architecture.md) |
| 已确认视觉与素材规则             | [ui-ux/DESIGN.md](ui-ux/DESIGN.md)                                                       |
| 历史验收与证据                   | [plans/acceptance.md](plans/acceptance.md)                                               |

## 协作与归档纪律

- **权威分工**：`specs/` 和 `ui-ux/` 保存长期产品与设计决定；`plans/` 只保存尚未完成的活动卡片。通用调研、实现、验证和评审流程复用 `do-it` 与仓库 [AGENTS.md](../AGENTS.md)，前端工作叠加 `.agents/skills/` 中的 `frontend-engineering`、`frontend-design`、`frontend-review`、`test-exodus-app`、`test-exodus-mobile`。
- **中立卡片与授权边界**：单个卡片只定义目标、`in scope`、互斥写范围、源码事实和验收门禁，不预绑特定模型或执行环境；调度层面的并行波次、工作树生命周期与实现/审查模型配对统一遵循 [plans/README.md](plans/README.md) `§3`。代码提交、合并、远程推送与 PR 创建严格遵循当前会话的用户授权。
- **收口删卡与工作树清理**：每张卡经独立评审与用户本地验收通过后，先将新增长期规则回写至 `specs/` 或 `ui-ux/`、把必要验收记录与 `NOT_VERIFIED` 边界留证，再删除已完成卡片文件并从 [plans/README.md](plans/README.md) 移除；并行子 worker 使用的独立 git worktree 及对应临时分支在合入 `main` 后立即删除（`git worktree remove` + `git branch -d/-D`）。历史卡片与评审由 Git 历史保留，不另建归档目录。
- **按需分段读取**：先读当前任务卡及所引章节；超过 30 KB 的文档先用 `rg -n '^#{1,4} '` 定位标题再分段读取。设计目标、源码事实、真实运行结果和 `NOT_VERIFIED` 必须严格区分。

# Exodus 工作入口

一期前后端 38 张计划、后续人格/认知种子调整、Pi 1.7.0 与 Bot 历史查阅已经完成。现在围绕现有产品继续改善工程质量、补齐真实交互，再打磨组件和页面。本包依据 `f222ee157e34681ba16c87c51320aac2b3f4c09d` 整理；本地收尾完成后，以实际 HEAD 核对差异再开工。

| 需要什么                           | 入口                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| 当前做哪些事、依赖关系             | [plans/README.md](plans/README.md)                                                       |
| 后端计划                           | [plans/backend/](plans/backend/)                                                         |
| 前端计划                           | [plans/frontend/](plans/frontend/)                                                       |
| 完整后置方向与进入条件             | [plans/backlog.md](plans/backlog.md)                                                     |
| 本轮源码发现、外部参考与未验证范围 | [research.md](research.md)                                                               |
| 产品决定 D01–D33                   | [specs/product.md](specs/product.md)                                                     |
| 权威、事务、权限、运行与恢复       | [specs/architecture.md](specs/architecture.md)                                           |
| 会话、Worker、Room、Fork 行为      | [specs/conversations.md](specs/conversations.md)                                         |
| 系统卡、exodus_ui 与 html_render   | [specs/rich-content.md](specs/rich-content.md)                                           |
| 前端交互与空间规范                 | [ui-ux/README.md](ui-ux/README.md)、[space-architecture.md](ui-ux/space-architecture.md) |
| 已确认视觉与素材规则               | [ui-ux/DESIGN.md](ui-ux/DESIGN.md)                                                       |
| 历史验收与证据                     | [plans/acceptance.md](plans/acceptance.md)                                               |

`specs/` 和 `ui-ux/` 保存长期决定；计划只保存尚未完成的工作。通用调研、实现、验证和 review 使用已安装的 do-it，不另建后端流程或重复的通用 skill。仓库前端 skill 补充前端工程、设计与页面验证约束。

计划和 Issue 不指定 bot、模型或运行地点。可以由云端提出 Issue，后续执行者按 Issue 实现，再经云端 review 与用户本地最终 review。提 Issue、提交代码、合并与发布仍分别遵循当前会话授权；本包本身没有创建远程 Issue 或修改生产源码。

完成后先把长期决定更新到规范，将提交、验证环境、实际结果和 `NOT_VERIFIED` 留在 PR/必要验收记录，再删除已通过的计划并从总表移除。旧卡与旧 reviews 由 Git 历史保留，不另建归档目录。

读取时先看当前任务卡和所引章节；超过 30KB 的文件先定位标题再分段读取。设计目标、源码事实、真实运行结果和未验证项必须分开写。

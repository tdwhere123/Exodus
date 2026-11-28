# Exodus `.do-it` 总入口

Exodus 正在从 DSH 实现整体改造为 **T3 Code 固定版 fork + Pi 唯一 runtime** 的 personal agent。旧 DSH 实现与旧文档已停止使用，保留在 git tag `dsh-v1-final`（分支 `archive/dsh-v1`），不是现行依据。

## 1. 文档地图

| 文件                                                                | 回答什么                                                                                                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| [specs/product.md](specs/product.md)                                | 产品定位、底座决定、核心概念、**已确认的产品决定（D01–D33）**、一期范围与完成判定                                                    |
| [specs/architecture.md](specs/architecture.md)                      | 事实权威、领域对象、状态域、事务接纳、投影、Pi-only、冻结、工具上限、发送屏障、准入与授权、生命周期、Alaya 二期、本机隔离            |
| [specs/conversations.md](specs/conversations.md)                    | Bot 创建、人格、Main 与执行段、空闲压缩与交接、章节与轨道投影、发送与队列、Room、Worker、Fork、WorkItem                              |
| [specs/rich-content.md](specs/rich-content.md)                      | 富内容三层分工、`exodus_ui` 组件、动作重验、`html_render` 加固                                                                       |
| [ui-ux/README.md](ui-ux/README.md)                                  | 前端：已确定的约束、十条前端工程准则、默认空间与核心交互（含议题 B–E 定稿）、视觉与素材状态                                          |
| [ui-ux/space-architecture.md](ui-ux/space-architecture.md)          | 前端 Space、容器、视图、资源引用、交互目标、Presence、注意力、动效分层与结构守卫契约                                                 |
| [ui-ux/DESIGN.md](ui-ux/DESIGN.md)                                  | 前端视觉与交互设计契约：浅色默认 `Ember` 暖纸 + `Grove / Ocean` + 纯黑松绿、Phosphor 图标、四大招牌件、离线中文字体与三层动效        |
| [plans/README.md](plans/README.md)                                  | 路线图、卡片总表与状态、依赖与并行车道、**编排规则**（含前端五轨与看图评审）、卡片模板                                               |
| [plans/acceptance.md](plans/acceptance.md)                          | 验收场景与证据记录                                                                                                                   |
| [plans/backlog.md](plans/backlog.md)                                | T3 继承功能登记表、Alaya 二期、ui-craft 候选、其他后置                                                                               |
| `plans/backend/B0–B17`、`plans/frontend/F0, F0R1–F0R3, F1a–F1i, F2` | 任务卡片（`B15–B17` 为前端设计引出的后端回补；`F0R1`/`F0R2`/`F0R3` 为骨架、拆积木与风格立标底座，`F1a–F1i` 按域组装，`F2` 精修封板） |
| `docs/handbook/`（B0 后）                                           | 代码级手册：版本、fork 基线与改动台账、验证命令                                                                                      |

## 2. 边界规则

- **specs** 只写“必须遵守什么”，不写排期、不写实现步骤。
- **卡片**只写“做什么、改哪里、不做什么、怎么验收”，引用 specs 章节，不复制规范正文；与上游源码相关的事实（文件与行号）写在需要它的卡片里。
- **acceptance** 记录实际测到什么；**backlog** 只登记不在一期关键路径上的事。
- 产品决定以 `product.md` 为准，运行、数据与权限语义以 `architecture.md` 为准，会话行为以 `conversations.md` 为准，富内容以 `rich-content.md` 为准。卡片与规范冲突时改卡片。新的产品决定先更新 `product.md` 第 4 节，再改受影响的规范与卡片。

## 3. 阅读路径

- **实现者**：先读自己的卡片，再按卡片顶部“规范”链接读对应章节；需要整体背景时读 `product.md`。
- **评审者**：读卡片的范围内/范围外与验收，再读对应规范章节。
- **协调者**：维护 `plans/README.md` 总表与编排。
- 任何文件超过 30KB 时禁止整读：先 `rg -n '^#{1,4} ' <path>` 定位标题，再按段读取。

## 4. 状态口径

设计目标 / 代码已实现 / 真实边界实测通过 / `NOT_VERIFIED`，四者不得混用。源码存在不等于已接通，mock 通过不等于实测通过。

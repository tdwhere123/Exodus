# Exodus 工作入口

| 需要什么                                                    | 入口                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 当前任务与待讨论事项                                        | [任务总览](plans/README.md)                                                                                  |
| 一期重点专项                                                | [Cordis、插件市场与环境感知](plans/extension-platform.md)                                                    |
| 设置、扩展与本机监听                                        | [用户旅程](plans/settings-and-journey-coverage.md) · [监听验收](plans/capabilities-and-local-observation.md) |
| 产品决定 D01–D37                                            | [specs/product.md](specs/product.md)                                                                         |
| 目标 Agent OS 架构、权威、事务、Runtime Protocol 与资源治理 | [specs/architecture.md](specs/architecture.md)                                                               |
| 会话、人格、Room、Worker、Fork 与 Conversational UX 合同    | [specs/conversations.md](specs/conversations.md)                                                             |
| 富内容、生成式 UI Runtime（OpenUI 评估）与 Token 经济账     | [specs/rich-content.md](specs/rich-content.md)                                                               |
| 设计纲领：产品身份、设计原则、界面契约与已确认审美          | [ui-ux/DESIGN.md](ui-ux/DESIGN.md)                                                                           |
| 前端 5 层空间架构、状态所有权、View Lifecycle 与性能预算    | [docs/internals/web-ui.md](../docs/internals/web-ui.md)                                                      |

## 协作与归档纪律

- **第一性原理 · 零退化 · 禁止虚构收益**：每项机制删改均须有源码证据与非重叠净行核算，不得通过砍功能、删测试、迁目录、压行或放松安全/权限/结构守卫达标；外部库引入以净维护成本与极薄防腐层（ACL）决策。
- **按需分段读取**：超过 30 KB 的文档先用 `rg -n '^#{1,4} '` 定位标题再分段读取。提交、合并与远端推送遵循当前会话授权。

# Exodus 工作入口

| 需要什么                                                    | 入口                                             |
| ----------------------------------------------------------- | ------------------------------------------------ |
| 产品决定 D01–D37                                            | [specs/product.md](specs/product.md)             |
| 目标 Agent OS 架构、权威、事务、Runtime Protocol 与资源治理 | [specs/architecture.md](specs/architecture.md)   |
| 会话、人格、Room、Worker 与 Fork 与 Conversational UX 合同  | [specs/conversations.md](specs/conversations.md) |
| 富内容、生成式 UI Runtime 与 Token 经济账                   | [specs/rich-content.md](specs/rich-content.md)   |
| 设计纲领：产品身份、设计原则、界面契约与已确认审美          | [ui-ux/DESIGN.md](ui-ux/DESIGN.md)               |
| 工程与运行文档总览（架构、前端、服务、开发、测试、发布）    | [docs/README.md](../docs/README.md)              |
| 当前实施规划与任务卡                                        | [plans/README.md](plans/README.md)               |

## 协作纪律

- **第一性原理 · 零退化 · 禁止虚构收益**：每项机制删改均须有源码证据，不得通过砍功能、删测试、迁目录、压行或放松安全/权限/结构守卫达标。
- **按需分段读取**：超过 30 KB 的文档先用 `rg -n '^#{1,4} '` 定位标题再分段读取。提交、合并与远端推送遵循当前会话授权。

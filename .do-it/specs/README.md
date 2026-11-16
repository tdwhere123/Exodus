# Exodus 规范镜像

本目录是 Notion 现行产品规范的仓库内完整原文镜像，供离线阅读与交叉引用。每条规则只在职责所属文档维护完整定义。

## 本目录文件

| 本地文件 | 对应规范 | 负责回答 |
| --- | --- | --- |
| [overview.md](overview.md) | Exodus 总入口 | 做什么、各文档管什么、并行开发路径与未决项 |
| [core-architecture.md](core-architecture.md) | Exodus｜核心架构 | 对象与事实权威、Session 绑定、消息/执行、并发、恢复、权限和生命周期 |
| [alaya-memory-and-source-contract.md](alaya-memory-and-source-contract.md) | Exodus｜Alaya 记忆与来源合同 | 来源与认知归属、捕获/交付、主体与受众、撤权、导入及治理 |

交互与视觉规范不在本目录，见 [`../ui-ux/README.md`](../ui-ux/README.md)。启动计划与任务卡见 [`../plans/README.md`](../plans/README.md)。

## 权威归口顺序

遇到表述差异时，按职责归口，禁止实现自行挑选有利版本：

1. **运行时与对象语义**由 [`core-architecture.md`](core-architecture.md)（核心架构）拥有。
2. **记忆、来源与 ACL 语义**由 [`alaya-memory-and-source-contract.md`](alaya-memory-and-source-contract.md)（Alaya 记忆与来源合同）拥有。
3. **交互与视觉语义**由 [`../ui-ux/`](../ui-ux/README.md) 拥有。

[`overview.md`](overview.md) 只做总纲导航，不维护第二份交互细节或运行语义。

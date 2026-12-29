# 环境观察与宿主资源管理

**下一步先审查后端架构。** 从已交付的公开 Feed、静态网页和可信扩展夹具入手，核对新增一种来源究竟要改几处、哪些地方重复决定同一件事。能复现问题再原地调整。现有边界足够时，记录证据，结束这一项。

这轮已完成下表各卡的主体实现。区域观察、Bot 提案和跨轮游标曾被要求修复，修复后 Neon high 与 Astra xhigh 均通过复核。变更检查通过 839 项，React 编译检查通过 23 项。全仓首跑有失败，Colab 的 Git UTF-16 合并超时在原基线也能复现。详见[最终验证与未验范围](environment-observation-delivery.md#全仓与变更验证)和[历次实施记录](environment-observation-history.md)。

## 下一轮怎么推进

按[后端审查顺序](environment-observation.md#211-后端审查顺序)逐段推进。每段先找真实调用方和失败样例，再决定是否改动。前端仅随已确认的契约变化调整。

1. **来源与写入。** 对照手动创建、Main 委托和本人确认的网页提案，检查目标、过滤、身份与版本各由谁决定。用配置往返、重复提交和撤权验证。
2. **采集与消费。** 对照内置连接器和进程内扩展，沿一次变化追到事实、通知和自动工作，再查暂停、替换、恢复与退出。保留各阶段必要的权限和并发复核。
3. **宿主资源。** 独立检查共享采样、重任务准入、提醒和空闲回收。以取消、过期样本和真实进程退出验证各自的生命周期。

[扩展边界与候选条件](environment-observation.md#212-扩展边界)集中说明何时再考虑动态页面、第三方采集器、Bot 自动修复和更多硬件指标。候选项没有排期。真实账号、外部模型、目标平台和发行物的[未验范围](environment-observation-delivery.md#7-补验与发行检查)单独保留，涉及相应交付时补验。

## 已有能力与验收入口

| 范围       | 实施卡与验收                                                                                                                                                                                                                                                           | 已验证的关键行为                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 来源和配置 | [A 公开网址](environment-observation-delivery.md#a-公开网址关注与首次更新)、[B Forge](environment-observation-delivery.md#b-forge-配置与采集)、[D Gmail](environment-observation-delivery.md#d-gmail-授权与关注)                                                       | 静默首采、项目绑定、账号隔离与重授权              |
| 对话和网页 | [C 对话配置](environment-observation-delivery.md#c-对话配置与可选自动工作)、[J 静态网页](environment-observation-delivery.md#网页范围与提案)                                                                                                                           | 受限委托、样例提案、本人选定区域与保存前复核      |
| 采集和恢复 | [E 文件](environment-observation-delivery.md#e-文件监听恢复)、[F 同步](environment-observation-delivery.md#f-同步状态与恢复语义)、[G 读取复用](environment-observation-delivery.md#g-空闲开销与读取复用)、[I 临时等候](environment-observation-delivery.md#i-临时等候) | 监听缺口、跨轮游标、共享读取与单独取消            |
| 执行宿主   | [H1 资源保护](environment-observation-host.md#h1-受管进程实测)、[H2 电脑关注](environment-observation-host.md#h2-持久关注电脑状态)                                                                                                                                     | WSL2 受管进程限额与释放、共享采样、内存提醒与恢复 |

## 合入与交接

从 [AGENTS.md](../../AGENTS.md) 和[职责边界](environment-observation.md#22-后端的权威边界)核对最新工作树。每段记录实际差异、审查结论、[验证命令](environment-observation-delivery.md#5-验证矩阵)与结果、未验项和下一步。涉及性能或依赖替换，先对照[成本基线](environment-observation-delivery.md#6-成本基线)。

并行时，observationCollectors.ts、runtimeLayer.ts、Migrations.ts、契约导出、清单、锁文件、结构策略及视图目录由整合者单写。提交、推送和 PR 以当次授权为准。

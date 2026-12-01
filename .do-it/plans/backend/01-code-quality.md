# BE-01 后端工程质量：先核查，再按缺陷修复

目的：清理现行后端仍有依据的维护成本与可靠性问题。继续使用 do-it 的通用审计/实现/review；不新增 backend skill，不重做已完成 B13/B13R2/B17，不按文件行数机械拆分。

基线：`f222ee157e34681ba16c87c51320aac2b3f4c09d`。开工前先比较本地收尾提交，把已修项目从调查范围删掉。规范：[architecture §§4–11](../../specs/architecture.md)、[product D18–D28](../../specs/product.md)、[research](../../research.md)。

## 可分别提出的 Issue

| 候选                      | 精确入口与已知事实                                                                                                                                                                                            | 调查/修复完成条件                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EventSink 慢消费者        | `apps/server/src/execution/engine/commit/EventSink.ts:301,1071` 仍创建 unbounded PubSub；1076–1092 的 bounded 是调用方显式选项；1016–1048 已有持久分页 replay                                                 | 查全实际消费者，记录是否可重放、顺序和副作用语义；用慢消费者复现压力。证实风险才选择合适的有界/断连重同步策略，不能简单阻塞发布或静默丢事件                   |
| 退役 native schedule 残余 | `apps/server/src/automation/delivery/observationRecovery.ts:416–435` 仍按旧订阅 ID 查 `scheduled_tasks`；`composition/startup/migrations/001_EngineBaselineV2.ts:516–598` 仍建表/索引；B17 已删原生服务与工具 | 查可达性、数据、FK、真实消费者及当前数据库策略。零消费者才清理；必要保留则给明确理由。不得删除现行 Automation、Webhook 或 Workflow 所需能力                   |
| 宿主退出职责              | `apps/server/src/host/connection/relay/ManagedEndpointRuntime.ts:246–261` 直接注册 SIGINT/SIGTERM，且注释说明子进程与 server 同进程组                                                                         | 对照现有 host 生命周期判断是否有多重 owner/退出竞态；若有再改注入边界，保持子进程先退出的正确对账。无需为形式一致扩建框架                                     |
| 空闲压缩时钟              | `apps/server/src/execution/engine/reactions/IdleCompactionService.ts:147–153` 使用 civil `DateTime.now` 计算窗口；旧 B13 实测曾遇 WSL 时钟跃迁                                                                | 沿 `execution/engine/policy/IdleCompaction.ts` 区分外部时间与相对等待，复现前后跳/重启窗口；需要修复时保持 TTL、阈值、Stop 和 compaction 互斥，不新增模型请求 |

这些是待核查候选，不是四个已复现缺陷。记录反证、已存在保护和不需要修改的结论；不要为了填满计划产生改动。

## 写范围与共享边界

一个 Issue 只选一个候选及其真实调用方、对应测试。EventSink 牵涉 commit/receipt/outbox 的事务参与，不能改成提交后监听；同一批不能同时大改 Pi session、数据库基线和传输协议。迁移注册、运行装配、公共合同、宿主生命周期总入口是共享文件，必要改动顺序合并。

当前 `Migrations.ts` 的 001–003 + 015–020 manifest 为权威，不能照旧 review 再 squash 为 3 项。现有 Workflow skill 的安装包修正要在本地接收时对照生产 `WorkflowAgentThreads`；只对新发现的真实 API/文档不一致开 Issue，不重复实施已经随本包修好的示例。

## 验收

- 每项结论有当前 SHA、调用链、具体影响和最小复现/反证；未知消费者数量或性能不能沿用旧 review 数字。
- EventSink 修改验证提交顺序、回滚/中断、replay 接缝、无丢失/重复、订阅释放与压力下内存；保留 `result_proof_json`、同键幂等和 unknown 原位对账。
- 退役链路修改验证 fresh DB 与受支持历史 DB 策略、外键完整性、Observation/Automation/Workflow/Webhook 的真实使用路径；无关产品功能不退化。
- 生命周期/时钟修改验证正常与信号退出、旧进程清理、时间跳变、Stop、重启与已有回归。使用现有测试入口，只有具体覆盖缺口才加测试。
- 受影响包 typecheck、局部 lint、结构门禁和定向回归；命令以接收时 AGENTS/脚本为准。重型检查按本机资源纪律串行，零付费模型调用，临时隔离 HOME。

收口记录包含被证实问题、修复提交、测试环境、没有复现的候选和 `NOT_VERIFIED`。这一轮已选 Issue 全部通过 review 与本地验收后删卡；新功能和长期大模块拆分进 backlog，避免本卡无期限扩张。

# BE-02 多 Bot 通信简化研究

目的：找出当前通信中真正可以减少的概念、重复状态或维护成本。用户已确认外部候选仓库为 [herdrdev/herdr](https://github.com/herdrdev/herdr)（尚未在本地核查源码与提交 SHA），不预设其优于 Exodus，也不预设要替换 Room。

基线：`f222ee157e34681ba16c87c51320aac2b3f4c09d`。先完成当前实现分析，再按 `https://github.com/herdrdev/herdr` 固定提交 SHA 做同语义比较。这一步不阻塞 FE 或其他后端工作。规范：[product D02、D15–D22、D27](../../specs/product.md)、[conversations](../../specs/conversations.md)、[architecture §§5/10/11](../../specs/architecture.md)。

## 现有边界

- `apps/server/src/conversation/room/routing/roomRouting.ts:13–32` 已是纯 coordinator/mention 路由，不能仅比较代码量说路由复杂。
- `admission/roomAdmission.ts:169–228,360–448` 处理冻结输入、成员/Room 版本、单正式消息与多 RecipientDelivery；`451–478` 走 CommandAdmission。
- `recovery/roomDeliveryReconciler.ts:71–146,156–186` 区分原生 accepted/rejected/absent/unknown、恢复 outbox 并在提交后通知。这些复杂性有可靠性与权限目的。

## 工作与输出

1. 从“用户在 Room 发一条消息”追到 recipients、原生接纳、回复、历史与恢复，画一张紧凑的权威/数据流图，列当前真实状态及消费者，标出可删的重复职责或无消费者环节。
2. 读取 `https://github.com/herdrdev/herdr` 时先固定提交 SHA、核查实现及许可证，按相同场景比较：身份/受众、投递路由、持久化/幂等、顺序/部分失败、忙闲/背压、断线/重启、取消/暂停、撤权与可观测性。候选未实现的能力明确写“未提供”，不能用缺省假设补齐。
3. 给出保留现状、局部借鉴、整体替换的成本与收益。仅当一个具体机制有收益，才做可丢弃的孤立原型和行为对照；生产代码与协议改动另开实施 Issue。

## 验收

比较至少覆盖：无 @、@A @B、A 忙 B 闲、一个接收者失败、Coordinator 失效、接纳后成员移除、原生回执丢失、重启、单 binding Stop，以及 Room 讨论项目不等于成员项目准入。不能引入 Bot 间私聊、把后台事件送入 Main、替换同键幂等或将未知结果当可安全重发。

产物是带固定版本、源码证据、适用范围和未验证项的研究结论；允许结论“当前方案保留”。若执行环境无外网或仓库不可访问，先交付当前实现分析并明确标注外部比较为 `NOT_VERIFIED`，不阻止其他卡收口。被接受的长期决定写入现行规范，研究与讨论留 Issue/PR；review 与本地验收后删卡。

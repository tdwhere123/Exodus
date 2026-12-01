# BE-06 — 多 Bot 通信数据流梳理与 herdr 候选对照研究

| 类型               | 依赖 | 单写者共享文件                  |
| ------------------ | ---- | ------------------------------- |
| 后端架构研究与对照 | —    | —（本卡不改生产协议与业务代码） |

**规范与依据**：[product D02、D15–D22、D27](../../specs/product.md)、[conversations §7](../../specs/conversations.md#7-room)、[architecture §§5/10/11](../../specs/architecture.md)、[research §3/§4](../../research.md#3-后端检查结果)。

## 目标

完整追清当前 Exodus `Room` 从用户发送到多收件人接纳、投递、恢复与呈现的权威数据流，找出内部可删减的重复状态或无消费者环节；并固定 [herdrdev/herdr](https://github.com/herdrdev/herdr) 的提交 SHA 与许可证，在严格相同的产品语义下完成客观优劣对照与演进决策建议。

## 范围内

- **现状权威流图与冗余盘点**：从用户在 `Room` 发送一条消息起，追踪 `roomRouting.ts:13–32` → `roomAdmission.ts:169–228,360–478` → `roomDeliveryReconciler.ts:71–186` → 投影与历史读取，列出每层持久状态、内存状态与真实消费者，明确哪些复杂度服务于幂等/撤权/`unknown` 恢复、哪些属于可简化的内部间接层。
- **固定 SHA 外部对照**：拉取/查阅 `https://github.com/herdrdev/herdr`，先记录精确 commit SHA 与开源许可证；在同一组 Exodus 场景下逐维对比：身份与受众隔离、Coordinator/@ 路由、单正式消息多 `RecipientDelivery`、持久化与同键幂等、乱序完成与部分失败、成员忙闲与背压、断线/进程重启恢复、单 binding `Stop`、接纳后成员移除、以及「Room 讨论项目 ≠ 成员获得项目执行准入」。对方未提供的能力如实标“未提供”。
- **决策建议**：给出「保留现状 / 仅内部瘦身 / 局部机制借鉴 / 整体替换」的成本、风险与收益结论。若确有值得推进的具体改进，输出后续独立实施卡草案。

## 范围外

- 在本研究卡内直接修改生产 `Room` 协议、SQLite 表或客户端状态。
- 引入违反产品决定的 Bot 间私聊暗道、后台事件唤醒 Main 或把 `unknown` 当可安全重发。

## 写入范围

研究结论记录与必要的后续实施卡/规范更新建议；零生产源码写入（若做一次性验证草稿仅限本地 `.do-it/tmp/` 并在收口前清理）。若执行环境无外网访问权限，先完成现状权威流与内部精简分析，并将外部仓库对照如实标为 `NOT_VERIFIED`。

## 关键源码事实

- `roomRouting.ts:13–32` 已是极薄纯函数路由；复杂度主要集中在 `roomAdmission.ts` 的冻结输入/成员版本原子接纳与 `roomDeliveryReconciler.ts` 的 `accepted/rejected/absent/unknown` 四态恢复。

## 验收门禁

- 现状数据流图与状态消费者表精确到当前 `HEAD` 文件与行号；10 个核心边界场景（无 `@`、`@A @B`、`A` 忙 `B` 闲、单接收者失败、Coordinator 失效、接纳后移除成员、原生回执丢失、重启恢复、单 binding `Stop`、项目讨论与执行准入分离）逐项给出结论。
- 外部对照含固定 commit SHA、许可证核验与源码级依据；允许以“现有方案保留、无需新增改造卡”验收收口。经评审与用户确认后回写长期结论并删卡。

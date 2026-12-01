# BE-01 — EventSink 慢消费者核查与背压收敛

| 类型             | 依赖 | 单写者共享文件                                       |
| ---------------- | ---- | ---------------------------------------------------- |
| 后端核查与可靠性 | —    | 若触及 `composition/runtime/` 装配则按单写者顺序合入 |

**规范与依据**：[architecture §§4–11](../../specs/architecture.md)、[product D18–D28](../../specs/product.md)、[research §3](../../research.md#3-后端检查结果)。

## 目标

查清 `EventSink` 当前全部实时订阅消费者的重放能力、顺序依赖与副作用边界，在慢消费者压力下实测内存与投递表现；若证实存在无界堆积风险，在不阻塞事务提交且不静默丢事件的前提下落盘有界缓冲与断连重同步策略；若现有机制已安全覆盖则凭实测反证收口。

## 范围内

- 枚举 `apps/server/src/execution/engine/commit/EventSink.ts`（特别是 `L301`、`L1071` 的 `unbounded` PubSub 与 `L1076–1092` 显式 `bounded` 分支）的全部真实调用方，逐一登记其是否支持从 `L1016–1048` 持久分页 replay 恢复、对事件顺序的假设以及是否含不可重放副作用。
- 构造慢消费者与突发高频事件压力测试，测量队列积压、RSS 增长、消费者滞后及断开恢复行为。
- 仅当实测证实风险时实施修复：针对可重放投影/传输流采用合适的有界队列 + 溢出标记 + 基于持久序号的分页追平/断连重同步；严禁让慢消费者反向阻塞 SQLite 事务提交（`L323–336`），也严禁静默丢弃事件导致客户端投影永久失真。

## 范围外

- 把事务内原子写入（domain records + receipts + domain events + outbox）拆成提交后异步监听。
- 重写 Pi session 事件泵、WebSocket 协议总框架或 SQLite 表结构。

## 写入范围

`apps/server/src/execution/engine/commit/EventSink.ts`、受影响的 `EventSink` 订阅适配点、`apps/server/test/execution/engine/` 对应压力与重同步测试。

## 关键源码事实

- `EventSink.ts:301,1071` 默认使用 `PubSub.unbounded`；`1076–1092` 仅在调用方显式传参时启用 `bounded`；`1016–1048` 已具备持久化分页 replay 能力。
- 提交顺序锁与 `result_proof_json`、同键幂等、`unknown` 原位对账语义必须完整保留。

## 验收门禁

- 给出当前 `HEAD` 下的完整消费者清单、调用链与慢消费者实测数据（不能沿用历史审计旧数字）。
- 若有代码修改：覆盖正常顺序投递、事务回滚/中断、慢消费者触发有界恢复后的 replay 无缝衔接（零丢失、零乱序、零重复副作用）、退订资源释放与压力下内存上界。
- 通过受影响包 `vp run typecheck`、定向测试与 `pnpm check:changed`；记录测试环境与 `NOT_VERIFIED` 边界。验收通过后删卡。

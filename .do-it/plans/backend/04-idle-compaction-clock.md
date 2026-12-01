# BE-04 — IdleCompactionService 时钟跃迁核查与单调预算收敛

| 类型               | 依赖 | 单写者共享文件 |
| ------------------ | ---- | -------------- |
| 后端执行策略与恢复 | —    | —              |

**规范与依据**：[architecture §6、§11](../../specs/architecture.md)、[conversations §4](../../specs/conversations.md)、[research §3](../../research.md#3-后端检查结果)。

## 目标

核查 `IdleCompactionService` 使用墙钟（civil `DateTime.now`）计算空闲压缩窗口在 WSL/休眠唤醒时钟前跳或回拨下的行为；区分外部展示/持久时间戳与相对等待预算，消除时钟跃迁引起的误触发或永久饥饿。

## 范围内

- 对照 `apps/server/src/execution/engine/reactions/IdleCompactionService.ts:147–153` 与纯策略模块 `apps/server/src/execution/engine/policy/IdleCompaction.ts`，梳理外部分段/回执记录时间与进程内相对空闲计时的职责边界。
- 用可控 Effect `TestClock` / 时钟注入复现系统时间前跳（如 WSL 休眠恢复）、时间回拨（NTP 校准）以及跨进程重启后的空闲压缩判定行为。
- 若复现出短 TTL 误压缩、窗口卡死或重复触发：将进程内等待预算收敛至单调时钟（monotonic clock），仅在跨重启持久边界按保守策略对账墙钟，同时严格保持既有 TTL、上下文阈值、用户 `Stop` 与 compaction 互斥语义，且零额外模型调用。

## 范围外

- 更改 Pi 1.7.0 压缩摘要算法、分段交接产品规则或新增后台轮询循环。

## 写入范围

`apps/server/src/execution/engine/reactions/IdleCompactionService.ts`、`apps/server/src/execution/engine/policy/IdleCompaction.ts`、`apps/server/test/execution/engine/` 对应单测与集成测试。

## 关键源码事实

- `IdleCompactionService.ts:147–153` 当前读取 `DateTime.now` 计算空闲窗口；一期 `B13` 实测曾记录 WSL 时钟跃迁对短窗口的影响。
- 用户 `Stop` 后的暂停态与正在运行的回合必须继续阻止冲突压缩，空闲压缩本身不得唤醒新的对话回合。

## 验收门禁

- 覆盖正常空闲到期、时间大幅前跳、时间回拨、活跃回合打断、用户 `Stop` 互斥及重启恢复的确定性测试。
- 确认零新增付费/外部模型调用；通过受影响包 `vp run typecheck`、定向测试与 `pnpm check:changed`。验收通过后删卡。

## 剩余（未收口）

Service 层等待已钉到单调时钟（`idleCompactionNowMs`）。`IdleCompactionSession.compact` 在 session lock 内仍用 `DateTime.now >= input.cacheExpiresAtMs`（墙钟）。service 到期后仍把文明 `window.endMs` 作为 `cacheExpiresAtMs` 下传；墙钟前跳时真实 session 会 `skipped` 且不调用 Pi。该文件超出本卡写入范围。端到端「前跳不误跳过」不得标通过。

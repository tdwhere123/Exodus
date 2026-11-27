# B16 — 会话阅读游标

| 状态 | 依赖  | 实现          | 评审            |
| ---- | ----- | ------------- | --------------- |
| done | B13R2 | AGY2 Hydrogen | Neon 单评审一轮 |

**规范**：[product](../../specs/product.md) D31、D32；[conversations §7](../../specs/conversations.md#7-room)（已读不按最大 `seq` 推断）；[architecture](../../specs/architecture.md) 六类独立感知与执行见证（`user_viewed` 与模型已读分离）。来源：F0 产品修订（2026-11-26）。

## 目标

后端为唯一用户维护每个会话（Main、Room、Fork）的阅读游标，多设备共享；投影给出未读数与首个未读锚点；标记已读零模型唤醒，不影响任何执行。

## 范围内

- **合同与存储**：
  - 游标定位到跨段稳定的展示锚点，Room 使用已提交的 `seq`；
  - 只前进、幂等；
  - 记录设备来源，仅用于诊断，不参与判定。
- **命令**：标记已读到某锚点；"全部已读"。
- **投影**：每个会话的未读计数与首个未读锚点，经现有投影流增量下发。Bot 回复流式进行中不计未读，正式发表后计入。
- **语义**：
  - 与 Worker 结果的 `uiDeliveredAt` / `userViewedAt` 相互独立；
  - 与模型已读（`bot_recalled_or_read`）相互独立；
  - 打开会话、翻页、跳转不自动推进游标，推进条件由前端显式命令决定，规则在 `F1b` 设计门中定。

## 范围外

- 前端未读呈现（`F1a`、`F1b`）；通知提醒强度（`F1f`）。

## 写入范围

`packages/contracts/src/conversation/`（新增阅读游标合同，经显式子路径 `@exodus/contracts/conversation` 导出）、`apps/server/src/conversation/read-cursor/` 新增阅读游标模块、`packages/client-runtime/src/conversation/` 对应选择器与命令信封（经 `@exodus/client-runtime/conversation` 导出）；单写者：SQLite 迁移（`apps/server/src/platform/sqlite/` 及 `apps/server/src/composition/` DDL 注册，对应会话表）、`protocol/projection` 投影根与 `apps/server/src/transport/ws/` 挂载入口。

## 分片与并行计划

| 波次   | 切片   | 模型          | 独占写入范围                            | 内容与自绿检查                 |
| ------ | ------ | ------------- | --------------------------------------- | ------------------------------ |
| Wave 1 | `B16a` | AGY2 Hydrogen | 合同、迁移、服务端模块、投影            | 游标与未读投影；单调与幂等测试 |
| Wave 2 | `B16b` | Grok          | client-runtime 选择器与信封、受影响测试 | 客户端投影与分层快门禁         |

## 关键事实与落点

- 现状：Exodus 合同中没有任何会话已读字段；T3 前端只在本地记 `threadLastVisitedAt`（`uiStateStore`，随 `F1i` 删除）。
- 迁移与领域 SQL 随会话写入权威及 `apps/server/src/platform/sqlite/`、`apps/server/src/composition/` 注册落库。

## 验收

- 在一个客户端标记已读，另一个客户端的投影随之更新；重启后保持。
- Room 游标按已提交 `seq` 计算，乱序完成不产生错误未读。
- 标记已读零模型请求。
- 分层快门禁。

## 完成记录

- **提交范围与基线**：本地 `main` 提交 `563fb224`（`B16a`）、`18ea27c3`（`B16b`）、`546d4faf`（测试修型）、`c9b38487`（`B16-R1`）及本收口提交（零远程推送）。
- **核心交付**：
  - 契约与线协议：`@exodus/contracts/conversation` 新增阅读游标模型、错误明细与人类操作命令（`packages/contracts/src/conversation/read-cursor/readCursor.ts`），并在 `protocol/command` 与 `protocol/projection` 接入命令注册与投影实体同步；
  - 存储迁移：新增 SQLite 迁移 `018_ConversationReadCursors.ts`（`BUILD_MIGRATION_HEAD = 18`），落盘 `exodus_conversation_read_cursors` 表及目标归属与单调前进触发器；
  - 服务端域模块：`apps/server/src/conversation/read-cursor/`（`readCursorCommands.ts`、`readCursorProjection.ts`、`readCursorStore.ts`、`readCursorQuery.ts`、`readCursorObserver.ts`）实现跨段稳定的 Main/Fork 展示锚点、Room 已提交 `seq` 与乱序 read-ahead 压缩（不按最大 `seq` 推断）、纯人类操作权限边界与零模型唤醒/零 outbox 副作用、启动补齐的 `ConversationReadCursorObserver`、快照（`ProjectionSnapshot.ts`）与增量投影同步，以及 Bot 永久删除时的游标清理；
  - 客户端运行时：`@exodus/client-runtime/conversation` 新增命令信封与选择器（`packages/client-runtime/src/conversation/read-cursor/{envelopes,selectors}.ts`），并同步 `projectionReducer.ts` 与 `rpcCoverage.ts` 绑定矩阵。
- **Neon 单评审一轮闭环**：
  - 2 项 P0 阻断（Room 删除与 Main/Fork `rolled_back` 回滚下 `version` 严格单调；已归档/删除中 Bot 与已归档 Fork 未读计数/全部已读对齐及永久删除游标清理）、2 项 P1 问题（read-ahead 背后非 assistant 锚点向后标记保持幂等；`ConversationReadCursorObserver` 启动追赶与 `rolled_back` 监听）、3 项 P2 清理（移除 `CommandDispatch` 重复死注册、复用 `ConversationReadCursorInvalidDetail` 并删除未用 `ConversationReadCursorError`、去重 `readCursorStore.ts` 持久化逻辑）均已修复并补齐回归测试。
- **验证记录（`c9b38487` 同 SHA 验证，并在本收口提交后于本地 `main` 复核）**：
  - `check:structure`（`errors=0 staleRatchets=0`）、`pnpm lint`（0 errors）、`typecheck`（32/32 workspaces）、`knip:check:files` 与 `knip:check:exports`（0 issues），以及 contracts、client-runtime、Migration 018、服务端 read-cursor / bot-lifecycle / room / timeline 套件全部通过。
  - **`NOT_VERIFIED`**：前端未读徽标/自动推进 UI（`F1a`/`F1b`）与通知强度（`F1f`，属范围外）。

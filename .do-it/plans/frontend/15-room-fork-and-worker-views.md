# FE-15 — Room 多 Bot 协作、Fork 临时层与 Worker 只读视图旅程收口

| 阶段                             | 依赖             | 单写者共享文件                                                     |
| -------------------------------- | ---------------- | ------------------------------------------------------------------ |
| Stage 4 · 核心页面与旅程对标收口 | `FE-05`、`FE-08` | 若与 `FE-14` 同期触及 `ConversationTimelineContent.tsx` 则顺序合入 |

**规范与依据**：[product D02、D15–D22](../../specs/product.md)、[conversations §§7–9](../../specs/conversations.md)、[space-architecture §6](../../ui-ux/space-architecture.md)、升级后的 [DESIGN.md](../../ui-ux/DESIGN.md)。

## 目标

基于 Stage 1 去双层壳后的薄接线架构与 Stage 2 新北极星（`FE-08`），在真实多角色并发运行下收口 `Room`、`Fork` 与 `Worker` 三类协作与派生旅程，并实测闭环 `prefers-reduced-motion` 下 Room 搜索跳转滚动行为。

## 范围内

- **Room 多角色协作旅程收口（`domains/conversation/room/`）**：
  - 验证单一干净 `44px` Room 顶栏、房间信息浮卡、`RoomManageDialog`、常驻收件人条（默认 Coordinator、`@` 选定成员、成员移除失效提示）与逐收件人投递条（忙闲区分、单成员失败重试、单 binding 独立 `Stop`）；
  - **Reduced-motion 命令式滚动验证与修复**：在真实浏览器下实测 `ConversationTimelineContent.tsx:323–329` Room 搜索命中跳转 `animated: true` 在 `prefers-reduced-motion: reduce` 下的表现，确保减少动效模式切为即时定位且默认/减少动效两模式均目标可见、焦点准确。
- **Fork 临时层与 Worker 只读旅程收口（`domains/conversation/fork/`、`domains/work/worker/`）**：
  - 验证进出临时层的「返回原对话」空间栈还原、Fork 独立模型覆盖及零模型唤醒的「带回结论」草稿引用；
  - 验证 Worker 只读视图：中性 `WorkerAvatar` + `12px` 责任 Bot 角标、独立工作副本直跳 Git Diff、Bot 代答署名记录（含用户追加覆盖）与仅限用户批准的权限升级闭环（D18、D19）。

## 范围外

- 后端 Room 协议改动（BE-06 已收口：保留现状，无后续实施卡；见 [research.md §6](../../research.md#6-be-06-room-通信研究收口)）。

## 写入范围

`apps/web/src/domains/conversation/{room,fork}/`、`apps/web/src/domains/work/worker/`、`apps/web/src/domains/conversation/timeline/ConversationTimelineContent.tsx`（Room 搜索 `reduced-motion` 定位）及对应浏览器测试。

## 验收门禁

- 隔离真实运行环境下走通 Room 多成员并发/部分失败/单停/移除成员、Room 搜索双动效模式跳转、Fork 全流程与 Worker 查看/跳 Diff/升级审批，视觉与新北极星 1:1 对齐。
- 通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

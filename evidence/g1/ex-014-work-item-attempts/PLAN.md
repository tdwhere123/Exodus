# PLAN｜WorkItem 与 ExecutionAttempt（领域）

- 卡号：EX-014（仅证据/本计划可用；源码符号禁卡号/波次号）
- 勘察 tip（已检出，未改码）：`4c9a94787f94c13e23baa7725c61fc6f1b3e2449`
- 对齐已合 EX-007 tip：`695c7bbe`（PR#9，已是 HEAD 祖先）— **勿重做视图桥/session_map/task_map/outbox**
- 分支 WT：`g1/work-item-attempts` @ `Exodus-ex014`
- 证据根（仓库相对）：`evidence/g1/ex-014-work-item-attempts/`
- 011 桌面合同（只读对齐，本卡不改 UI）：`evidence/g1/ex-011-desktop-chat-vertical/DESKTOP-CONTRACT.md`

## 馆员波次10约束（必须遵守）

1. EX-048 留着不回滚；**本卡不改 011 UI**。
2. 010 划界勿抬（无 room_members / 无裸 `/v1/rooms*`；Pi≠副作用）。本卡不重开消息 HTTP 面。
3. **EX-014 对齐 EX-007 `695c7bbe`**：勿重做 ViewHub/映射；**focus** attempt/epoch、过期 attempt 不覆盖当前结果、长任务不堵聊。
4. tip 变须短抽；`package.json` test 冲突取并集且两侧实测。
5. 禁止 Cloud Agent；禁止 push/合；本任务只勘察+计划草稿。

## 墨线（短）

- **改**：WorkItem/Attempt 域生命周期（目标、验收条件、责任人、状态、等待原因、attempt/epoch）；任务 API + 最小任务卡↔执行映射；`WorkOutcome` 带 epoch 应用守卫；长任务走独立任务会话（task_map / ownerless|task conversation），不阻塞房间聊天会话（session_map）。
- **不改**：011 UI；平台/安全执行内核（013）；重做 007 视图桥/映射；裸 agents/rooms REST。
- **何谓对**：长任务不堵聊；原生终止 ≠ 业务完成；过期 attempt（epoch 落后）不能覆盖当前结果。

## 已有（007/009/010 遗产 · 复用勿重做）

| 能力 | 现状 | 路径 |
| --- | --- | --- |
| schema `work_items` / `attempts` / `task_map` / `session_map` / outbox | 表已在；`BIZ_SCHEMA_VERSION=3` | `apps/runtime/src/biz/schema.sql` |
| CRUD 碎片 | create/get/list WorkItem；create/get Attempt；**无** updateAttemptStatus、bump epoch、waiting_reason、acceptance、applyOutcome | `apps/runtime/src/biz/entities.ts`、`store.ts` |
| 映射 | session_map / task_map + MAP_CONFLICT | `apps/runtime/src/biz/maps.ts` |
| ViewHub | `work_item.updated` 事件类型已定；snapshot 含 workItems | `apps/runtime/src/biz/view/*` |
| WorkOutcome 合同 | zod：workItemId/attemptId/**assignmentEpoch**/status/summary/… | `packages/contracts/src/outcome.ts` |
| Pi → Outcome sketch | `toWorkOutcomeSketch`（填 status/summary；**无**写回 biz 守卫） | `apps/runtime/src/pi/dto-map.ts` |
| Agent freeze | Attempt 写入 config_revision；换模型不改写旧 Attempt | `apps/runtime/src/biz/agent-registry.ts` |
| Desktop 任务卡 UI | **假数据**（owner/attempts/waiting-* demo） | `apps/desktop/renderer/src/pages/WorkItemsPage.tsx` |

## 缺口（本卡主责）

1. **字段**：`waiting_reason`（或等价）；验收条件（acceptance）持久化；责任人（assignee 已有列，缺变更/展示 API）；goal 已有 `goal_json`。
2. **Attempt 生命周期**：`updateAttemptStatus`、started/ended、summary；listAttemptsByWorkItem；终态机（pending→running→waiting|succeeded|failed|cancelled|unknown）。
3. **assignment_epoch**：bump 时机（改派/作废当前执行）；`applyWorkOutcome` **必须**比对 epoch——落后则拒绝覆盖（硬不变量）。
4. **原生 abort ≠ 业务完成**：Pi `aborted` → Attempt `cancelled`/`unknown` 策略钉死；WorkItem 不得因此直接 `succeeded`。
5. **任务会话 vs 聊天会话**：聊天用 `session_map`（room 投递）；长任务用 `task_map` + 独立 Pi conversation（ownership task/ownerless）；同 runtime 并发时聊天 post 不被长任务阻塞。
6. **任务 API + 最小任务卡映射**：域 API（及是否挂 `/v1/biz/work-items*` 另议；默认本卡先域+单测，HTTP 若挂须不碰 011 合同冲突）；Desktop 最小投影可后置，**禁止改 011 Chat UI**。
7. lifecycle 未 open biz（与 011 共享前置；011 先挂则 014 复用句柄）。

## 改什么 / 不改什么

### 改

- schema 迁移（v3→v4 若加列）：waiting_reason / acceptance_json 等——显式 migrate，禁静默重建。
- `entities.ts` / `store.ts`：Attempt 更新、epoch bump、`applyWorkOutcome(outcome)` 守卫。
- 可选薄编排：启动 Attempt → upsert task_map → Pi task；完成走 Outcome。
- 单测探针：epoch 拒绝覆盖；abort≠succeeded；聊天 post 与长 running Attempt 并存。

### 不改

- ViewHub/SSE 协议重做；session_map/task_map 语义推翻。
- 011 Chat/Agent UI；048 视觉。
- 013 执行内核；012 Policy 引擎扩面。
- 源码符号带 `ex014`/波次号。

## 做到什么算对

1. 创建 WorkItem（goal + acceptance + assignee）→ 开 Attempt（冻 config_revision + 当前 epoch）→ running。
2. waiting + 可观察 waiting_reason；恢复/失败/取消路径明确。
3. 提交 Outcome 时 epoch 匹配才写 WorkItem 终态；过期 Attempt 的 Outcome **不覆盖**当前结果（返回冲突码）。
4. Pi/进程 abort → Attempt 非 succeeded；WorkItem 非 succeeded。
5. 长任务 running 时，同 profile 房间 `postRoomMessage` 仍可提交（不堵聊）。
6. 不回归 007：MAP_CONFLICT、outbox、SSE 断≠停仍成立。

## 硬验收探针草案

| 探针 | 期望 |
| --- | --- |
| epoch-stale-reject | bump epoch 后旧 Attempt Outcome → 拒绝；WorkItem 保持新 epoch 结果 |
| abort-ne-success | 模拟 Pi aborted → Attempt cancelled/unknown；WorkItem ≠ succeeded |
| long-task-chat-free | Attempt running + postRoomMessage 同进程 → message committed |
| attempt-freeze | Agent 换 modelRef 后旧 Attempt config_revision 不变 |
| task-vs-session-map | 同 WorkItem 的 task_map 与 room session_map 并存不串写 |

## 与 011 边界

- 011：房间聊天纵链 + `DESKTOP-CONTRACT.md` 挂载；**先做 011** 以 unblock 前端。
- 014：任务/Attempt 域；可并行写码但 **禁止** 改 Chat UI / 合同路由表。
- 共享：lifecycle open biz——011 落地后 014 复用，勿分叉两套 store 打开。

## 已知风险

- schema 加列需迁移路径；与 011 同 tip 变时短抽并测。
- Outcome `unknown` + unresolved 列表勿被 UI 当成成功。
- 007 KNOWN-RISKS：授权 epoch / 全量 Pi 任务图恢复属本卡/后续——本卡至少落地 **assignment_epoch 写守卫**。
- Desktop WorkItemsPage 仍假数据：本卡可不接线 UI；若接仅最小只读，勿改 011。

## 命名

- 符号：`work-item`、`attempt`、`assignment-epoch`、`apply-work-outcome`；禁卡号/波次号。
- 卡号仅 CLAIMS/本 PLAN/提交说明。

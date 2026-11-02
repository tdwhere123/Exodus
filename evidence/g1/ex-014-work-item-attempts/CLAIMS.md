# CLAIMS｜WorkItem 与 ExecutionAttempt（领域）

基线 tip：`569e552d75e25ebda5edc9253e5beee0cb77d724`；实现 tip：`0d82895e6c15460faf84e30f0dc351896dca4738`（分支 `g1/work-item-attempts`；rebase 自有条件通过 tip）；Node / pnpm 见 `raw/rebase-569e552d/versions.txt` 与 `raw/versions/versions.txt`。工程自测通过 ≠ 验证组验收。

权威口径：PLAN `evidence/g1/ex-014-work-item-attempts/PLAN.md`；对齐 EX-007 `695c7bbe`（复用 session_map/task_map/ViewHub，不重做）；011 桌面合同只读对齐，本卡不改 UI。

## Acc 划界（送验必读）

- **`long-task-chat-free`**：仅证明**域层** session_map / task_map 解耦下，running Attempt 时 `postRoomMessage` 仍可提交；**≠** Pi runtime 聊天路径不堵聊，亦非 Pi 全量任务编排/恢复验收。
- **仍缺口**：HTTP `/v1/biz/work-items*` 未接线；Desktop WorkItemsPage 仍假数据未接线。

## 最小可验收契约（本卡）

- **Schema**：`BIZ_SCHEMA_VERSION=4`；空库装 v4；v3→v4 显式 `migrateV3ToV4`（`work_items.acceptance_json` / `waiting_reason`；`attempts.assignment_epoch` / `waiting_reason`）；禁静默重建。
- **生命周期**：create/get/list WorkItem；update/assign/bump epoch；create/get/listAttempts/updateAttemptStatus；终态机 pending→running→waiting|succeeded|failed|cancelled|unknown。
- **waiting_reason / acceptance**：waiting 状态强制可观察 reason；acceptance 持久在 `acceptance_json`；ready/waiting/failed/unknown 不混用。
- **applyWorkOutcome**：比对 `outcome.assignmentEpoch` 与 WorkItem 当前 epoch **以及** Attempt 冻结 epoch；落后 → `ASSIGNMENT_EPOCH_STALE`，不覆盖当前结果。
- **原生 abort ≠ 业务完成**：`applyNativeAbort` → Attempt `cancelled`/`unknown`；WorkItem 不得因此 `succeeded`。
- **长任务不堵聊（域层）**：Attempt/task_map 与 room `postRoomMessage`/session_map 解耦；同 store 并发可提交消息（见 Acc 划界）。

## Claims

1. **Schema v3→v4（过｜硬）** → `raw/schema-migrate-v4/verdict.txt` + unit。
2. **epoch-stale-reject（过｜硬）** → `raw/epoch-stale-reject/verdict.txt`；过期 Outcome 不覆盖。
3. **abort-ne-success（过｜硬）** → `raw/abort-ne-success/verdict.txt`。
4. **long-task-chat-free（过｜硬｜域层划界）** → `raw/long-task-chat-free/verdict.txt`；running Attempt + postRoomMessage committed；**≠ Pi 不堵聊**。
5. **attempt freeze epoch+config_revision（过）** → `work-items.test.ts` / 既有 agent-registry freeze。
6. **task-vs-session-map 并存（过）** → unit；未改 maps 语义 / MAP_CONFLICT。
7. **根脚本仍绿（过）** typecheck / build / test → `raw/full-suite/`；rebase 短抽 → `raw/rebase-569e552d/`。
8. **边界（过）** 未改 011 UI / desktop renderer；未重做 ViewHub；未抬 room_members / global-stop / 048。
9. **缺口自证（声明）** 未挂完整 HTTP `/v1/biz/work-items*`；Desktop WorkItemsPage 仍假数据未接线。

## 硬验收探针 → 证据

| 硬条件 | 路径 | 结果 |
| --- | --- | --- |
| epoch 过期不覆盖 | `raw/epoch-stale-reject/verdict.txt` | PASS |
| abort ≠ succeeded | `raw/abort-ne-success/verdict.txt` | PASS |
| 长任务不堵聊（域层） | `raw/long-task-chat-free/verdict.txt` | PASS（划界见上） |
| schema v4 迁移 | `raw/schema-migrate-v4/verdict.txt` | PASS |
| rebase 短抽 onto 569e552d | `raw/rebase-569e552d/verdict.txt` | PASS |

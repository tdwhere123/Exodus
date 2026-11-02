# NOTES

- 符号命名：`applyWorkOutcome` / `assignment_epoch` / `waiting_reason` / `acceptance_json`；源码禁卡号/波次号。
- 复用 007：`maps.ts` session_map/task_map、`ViewHub` snapshot 仍 `listWorkItems()`（新列随 SELECT * 露出）。
- `WorkOutcomeConflictError.code = ASSIGNMENT_EPOCH_STALE`；HTTP 面若挂可映射 `REVISION_CONFLICT`。
- `messages.test.ts` 新鲜装/迁移断言改为 `BIZ_SCHEMA_VERSION`（随 v4 前进）。

# BE-02 — 退役 Native Schedule 残余核查与清理

| 类型                 | 依赖 | 单写者共享文件                            |
| -------------------- | ---- | ----------------------------------------- |
| 后端清理与数据一致性 | —    | 若触及 `Migrations.ts` 则按单写者顺序合入 |

**规范与依据**：[product D24–D28](../../specs/product.md#4-已确认的产品决定)、[architecture §§8–11](../../specs/architecture.md)、[research §3/§5](../../research.md#3-后端检查结果)。

## 目标

核查 `B17` / `F1i` 退役原生定时任务（native schedules）后仍留在服务端恢复路径与基线 DDL 中的 `scheduled_tasks` 残余，确认零活消费者与外键边界后安全清理死分支（或为必须保留的兼容边界补齐明确约束与证明）。

## 范围内

- 追踪 `apps/server/src/automation/delivery/observationRecovery.ts:416–435` 对 `scheduled_tasks` 的查询路径、`apps/server/src/composition/startup/migrations/001_EngineBaselineV2.ts:516–598` 中的相关表/索引定义及全仓所有引用点。
- 核对当前数据库策略（`Migrations.ts:16–35` 权威列表 `001–003` + `015–020`、`L57–93` 历史冲突守卫、`L102–110` 外键完整性检查）以及现行 `Observation`、`Automation`、`Webhook`、`Workflow` 是否仍有任何运行时读写依赖。
- 若确认零生产消费者：移除 `observationRecovery.ts` 及相关死代码/无用类型与过时测试；对 DDL 的处理严格遵守现行 `Migrations.ts` 约束（绝不按旧文档重新 squash 现有 `001–003` + `015–020` 迁移序列）。若存在必须保留的数据兼容原因，写出精确证据与边界注释并收口。

## 范围外

- 重做已在 `B17` / `F1i` 完成的 native schedules / PR babysitting 退场。
- 修改现行 `Observation`、`Automation`、`Webhook` 或 `Workflow` 的有效业务行为。

## 写入范围

`apps/server/src/automation/delivery/observationRecovery.ts`、必要的清理迁移或相关测试（`apps/server/test/automation/`、`apps/server/test/composition/`）。

## 关键源码事实

- `B17` 已删除原生 schedule 服务与 MCP 工具，但 `observationRecovery.ts:416–435` 仍按旧订阅 ID 分支查询 `scheduled_tasks`。
- `Migrations.ts` 当前以 `001–003` + `015–020` 为唯一权威序列，启动时执行外键与版本冲突校验。

## 验收门禁

- 给出 `scheduled_tasks` 全仓可达性与外键引用核查清单。
- 验证全新建库（fresh DB）与当前受支持迁移升级路径均通过启动校验及外键检查。
- 实跑 `Observation`、`Automation`、`Webhook`、`Workflow` 受影响集成测试，确认零退化；通过 `vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

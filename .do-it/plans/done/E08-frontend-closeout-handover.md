# E04 晚期接线与去 Mock 交接清单（E08 前端阶段收口输出）

> **历史归档说明**：本文件为 `E08` 前端阶段收口快照（已由 Phase 2 活动卡 [`../E09`](../E09-live-session-streaming-workspace-and-ide-wiring.md)、[`../E04`](../E04-alaya-integration-acl-and-import-pipeline.md)、[`../E10`](../E10-organic-motion-choreography-and-spatial-craft.md) 与 [`../E11`](../E11-end-to-end-zero-mock-closeout-and-ux-signoff.md) 接管并扩展覆盖全量前后端真接线）。
> **原交接目标**：[`E04 4.6 / §5`](../E04-alaya-integration-acl-and-import-pipeline.md#5-全产品最终关闭门禁原-e08-总验收46-执行)
> **状态**：本清单记录截至 `E08` 前端阶段收口仍处于 `mock_unwired`、`unwired` 或 `NOT_VERIFIED` 的全部消费端、临时适配器与上游接线缺口。每一项均绑定明确的移除/替真门禁，前端阶段完成不代表首版 v1 关闭。

---

## 1. Alaya 记忆与治理端口（`MemorySurfacePort`）

| 消费端 / 适配器 | 精确路径 | 当前行为 | 替真与移除门禁（`E04 4.6`） |
| --- | --- | --- | --- |
| `unwiredMemorySurface`（全部 7 个方法：`listRecent` / `search` / `getDetail` / `getGraph` / `getSource` / `getContextDelivery` / `submitGovernance`） | `packages/native-client/src/client/data/unwired-surfaces.ts`（注入入口：`packages/native-client/src/client/index.tsx`） | 生产 `live` 模式默认注入；6 个读方法返回 `status: 'unavailable', reason: 'alaya_not_connected'`，`submitGovernance` 以 `MemoryUnavailableError` 拒绝。 | `E04 4.1–4.4` 交付真实 Host RPC / Alaya Bridge 后，在 `client/index.tsx` 替换为真实 `MemorySurfacePort` 实现；生产入口不再解析到 `unwiredMemorySurface`，`unwiredMemorySurface` 仅保留作测试替身或彻底删除。 |
| `createMockMemorySurface`（含合成图谱、详情、不可用外部来源摘录、幂等纠错与 ContextDelivery 样例） | `packages/native-client/src/client/preview/mock-memory-surface.ts`（消费方：`packages/native-client/src/client/preview/state-gallery.tsx`） | 仅在显式 `#mode=mock` 预览模式挂载，持续展示 `mock_unwired` 来源丝带。 | 保留在 `preview/` 仅服务离线设计画廊与 UI 合同测试；`E04 4.6` 核验生产构建路径绝不引入或实例化 `mock-memory-surface.ts`。 |
| Alaya 边类、分层与自然语言分组映射器（`edgeClass` / `layer` / `group`） | 协议契约：`packages/protocol/src/memory-graph.ts`；消费端：`packages/native-client/src/client/profile/{memory-graph-canvas.tsx,memory-detail-drawer.tsx,memory-list-fallback.tsx}` | 前端已按协议支持 `assertion` / `path_projection` / `exploratory` 边类、`source` / `cognition` 分层与三组自然语言标签；真实 Alaya 到该结构的映射尚未接通。 | `E04 4.2–4.4` 在 Host 边界实现 Alaya 原始实体/关系映射器并补齐真实 Alaya 边界回归；严禁把文本相似性映射为 `assertion` 或把排序分映射为边权。 |
| 候选高成本治理按钮（`remember` / `retire` / `manage_grants`） | `packages/native-client/src/client/profile/memory-correction-form.tsx`、`packages/protocol/src/memory-governance.ts` | 前端恒定禁用并标注「待成本评估」；仅 `correct` 在能力为 `available` 时可提交幂等纠错。 | `E04` 锁版实测 Alaya `user_seed` / `retire` / 撤权接口与服务端主体 ACL 后，按成本评估决定开放范围并移除硬禁用分支。 |
| Host 侧记忆搜索与召回失败关闭屏障 | `packages/host/src/projection.ts`（`refuseMemorySearch`）、`packages/host/src/plugin.ts`（`refuseUnconnectedMemory('recall')`） | 未连接 Alaya 时 fail-closed 抛 `MemoryUnavailableError`，绝不返回虚假空集合。 | `E04 4.1–4.3` 接入真实 Alaya Recall/Search 与 `(Bot readable ∩ Room deliverable)` 交集校验后替换屏障。 |

---

## 2. 历史会话导入端口（`ImportSurfacePort`）

| 消费端 / 适配器 | 精确路径 | 当前行为 | 替真与移除门禁（`E04 4.6`） |
| --- | --- | --- | --- |
| `unwiredImportSurface`（10 个方法） | `packages/native-client/src/client/data/unwired-surfaces.ts`（注入入口：`packages/native-client/src/client/index.tsx`） | 生产 `live` 模式读方法返回 `unavailable('alaya_not_connected')`，写方法（`startScan` / `submitBatch` / `cancelBatch`）抛 `MemoryUnavailableError`。 | `E04 4.5` 交付真实 Codex CLI / Claude Code 只读版本化适配器、脱敏检测与后台批次执行器后替换；验证真实 `zero_memory_formed`、原文件缺失与撤权不复活。 |
| `createMockImportSurface` | `packages/native-client/src/client/preview/mock-import-surface.ts`（消费方：`packages/native-client/src/client/preview/state-gallery.tsx`） | 仅在 `#mode=mock` 预览模式展示导入三态树表、脱敏审阅与批次状态合成夹具。 | 仅限预览/UI 合同测试；`E04 4.6` 验收真实 Host 导入与脱敏边界。 |

---

## 3. 生命周期清理未接线项（`UNWIRED_LIFECYCLE_CONSUMERS`）

| 清理分项 | 精确路径 | 当前行为 | 替真与移除门禁（`E04 4.6`） |
| --- | --- | --- | --- |
| `alaya_grants`、`alaya_private_memory` | 声明：`packages/protocol/src/lifecycle.ts`（`UNWIRED_LIFECYCLE_CONSUMERS`）；执行标记：`packages/host/src/lifecycle.ts` | 永久删除与归档操作中标记为 `state: 'unwired'`（提示需在激活 Alaya 前应用既有墓碑与撤销屏障），UI 如实展示未接线而非「已清理」。 | `E04 4.1 / 4.6` 实现真实 Alaya grants 撤销与独占私人记忆清理，启用前重放已有墓碑/撤权屏障，清空 `UNWIRED_LIFECYCLE_CONSUMERS` 并补测跨 SQLite / DSH / Alaya 并发与恢复竞态（含媒体衍生图清理与备份恢复不复活）。 |

---

## 4. DSH 模型凭据、Skill 运行时生效与 Context / PTC 上游接线点（`NOT_VERIFIED`）

| 缺口域 | 精确路径 | 当前行为 | 替真与验证门禁（`E04 4.6` / 上游联调） |
| --- | --- | --- | --- |
| DSH 密钥写入与 OAuth / 设备码 / CPA 管理 | `packages/native-client/src/client/profile/profile-connections.tsx`（及 Host `providerDirectory` 路径） | DSH `0.2.2-rc.3` 仅暴露只读 `LlmNativeAuth { env, oauth }` 能力探测，不暴露 Host 写入 `settingsNs` 凭据接口；前端展示诚实未接线提示，不提供假密钥输入框，不宣称「账号已登录」。 | 锁定版 DSH 暴露安全密钥只写与 OAuth/CPA 交互接口后，接入真实只写流并做不回传明文与切页不中断回归。 |
| Bot Skill 筛选策略运行时生效（`skillFilterPolicy`） | `packages/protocol/src/provider-directory.ts`、`packages/host/src/bot-profile.ts`、`packages/host/src/plugin.ts`、`packages/native-client/src/client/profile/` | `skill_filter_policy` 已做白名单校验与持久化，但 DSH/Host 尚未在 Main / Room 会话运行时按 Bot 过滤加载的 Skills；UI 显式提示「已保存；运行时生效尚未接通」；公共 `ephemeral_worker` 隔离不受其影响。 | 接入 DSH 会话级 Skill 过滤钩子后，在真实 Main / Room / Worker 边界测试过滤生效且 Worker 保持全局 + `cwd` 项目 Skills。 |
| PTC 能力对齐与 `ContextMeter` / 真实注入证据 | `packages/native-client/src/client/shell/{composer-context-popover.tsx,use-context-usage.ts,context-usage-model.ts}`、`packages/host/src/room-context-usage.ts`、`packages/protocol/src/context-authorization.ts` | Context 用量环已接通实时绑定用量，但 Alaya 记忆实际注入片段（`getContextDelivery`）与 Room 候选→最终授权→DSH 实际交付消费闭环在 `live` 模式下未接通；PTC 与 Native 工具在上下文度量与交付证据口径上尚未在真实模型回合联测。 | `E04 4.3 & 4.6` 打通 `ContextAuthorizationPort` → DSH 请求组装 → `ContextDeliveryView` 落盘，并与真实 DSH `ContextMeter` / PTC 回合联合验证完整片段与部分片段覆盖率、无双计。 |
| 其余预览与辅助工作台未接线占位（非 Alaya 核心但须核查生产入口） | `packages/native-client/src/client/preview/{mock-host-port.ts,mock-rich-ui.ts}`、`packages/native-client/src/client/shell/{connector-dock.tsx,ide-workbench-views.tsx,composer-attachments.tsx}`、`packages/protocol/src/port.ts` | 仅在 `#mode=mock` 预览或显式未接线提示态出现（如连接器扩展坞、图片附件传输、IDE 预览占位）；生产路径全部显式标注 `mock_unwired` 或不可用，不伪造成功。 | `E04 4.6` 执行生产入口与依赖注入总检：确认首版承诺路径不解析到任何 Mock 适配器，仅允许测试夹具与 `DataSource` 类型字面量保留 `mock_unwired`。 |

---

## 5. `E04 4.6` 最终关闭核对清单

- [ ] `packages/native-client/src/client/index.tsx` 中 `memoryPort` 与 `importPort` 均切换为真实 Host/Alaya 实现。
- [ ] `UNWIRED_LIFECYCLE_CONSUMERS` 清空，归档与永久删除在真实 SQLite + DSH + Alaya 三层完成清理、墓碑与并发恢复测试。
- [ ] Alaya 图谱（1-hop 邻域、`edgeClass` / `layer` / `group`、`grantVersion` 撤权丢包）、外部来源实时重核与幂等纠错全部经真实边界通过。
- [ ] `ContextDeliveryView` 在 Main 与 Room 多收件人场景返回真实 `requestId` / `snapshotId` / `deliveryRef` 与片段覆盖率。
- [ ] 完整首版发行组合（`DSH + Exodus Cordis 插件 + Alaya + 离线字体 + NOTICE`）通过 `pnpm build && TMPDIR=/tmp pnpm check` 全量门禁。

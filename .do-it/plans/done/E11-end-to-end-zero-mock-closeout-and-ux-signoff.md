# E11 — 全产品零 Mock 总收口、实机全链路验收与体验签收

**状态：已验收归档（2026-11-21；Wave 1 `c1e10ea` 落盘，全栈总汇合于 `main` `0e6fadd`，`E00`–`E11` 全部完成）。**

> **已验证边界与诚实 `NOT_VERIFIED` 声明：**
> - 生产入口 `LiveWorkspaceRoot` 已挂载全部 5 组真实端口（`hostPort`、`workspacePort`、`importPort`、`memoryPort`、`modelConnectionsPort`），`UNWIRED_LIFECYCLE_CONSUMERS` 已清空为 `[]`，并已通过 `Do-SOUL-Alaya` `15a435d17` 真实子进程 + Chromium 全栈闭环验收（`alaya-live-end-to-end.spec.ts`、`model-connections-live.spec.ts` 等）。
> - **`NOT_VERIFIED` 外部运行边界：**
>   1. 付费外部云端 LLM 端点（已通过本机 `127.0.0.1` 回环 SSE 网关与 DSH `0600` 凭据库验证 `ConfigurableLlmAdapter` + `ctx.credentials`；按策略零付费外网调用）；
>   2. 未种子化的 LLM 驱动 Alaya Garden 后台自动成忆（capture、recall、图谱探索、`Codec v2` 增量解码、`correct` + `retire` 治理、Host ACL 与撤权防重放均已针对 `Do-SOUL-Alaya` `15a435d17` / daemon `0.3.11` / protocol `44.0.0` 真实子进程验证）。

本卡是 **Exodus v1** 的最终汇合门禁：在单一主干版本上彻底消除生产入口残留的所有未接线替代品（`unwired*` / 生产路径 `mock_unwired`），完成从首次引导、外部历史脱敏导入、私聊流式与五页签 IDE、后台 Worker/Fork、多人 Room 协作与 Alaya 记忆/撤权防重放，到个人中心图谱治理、生命周期清理与异常重启恢复的**端到端真实闭环验收**，并执行最终全站交互与动效精修签收。

## 1. 生产入口去 Mock 核对清单

- [x] [`packages/native-client/src/client/index.tsx`](../../../packages/native-client/src/client/index.tsx) 中 `LiveWorkspaceRoot` 注入真实 `hostPort`、`workspacePort`、`importPort`、`memoryPort`、`modelConnectionsPort`，生产构建零引用 `preview/mock-*` 且零降级至未接线桩（`#mode=mock` 仅存于显式 `EXODUS_PREVIEW=1` 离线设计画廊）。
- [x] [`packages/protocol/src/lifecycle.ts`](../../../packages/protocol/src/lifecycle.ts) 中 `UNWIRED_LIFECYCLE_CONSUMERS` 清空为 `[]`；归档与永久删除在真实 SQLite + DSH + Alaya 三层完成清理、墓碑与崩溃续查。
- [x] 模型与凭据边界已通过 `exodus-models/*` + `ConfigurableLlmAdapter` + `ctx.credentials`（`0600` 只写不回传）闭合；外部付费云端 LLM 端点保持诚实 `NOT_VERIFIED`。

## 2. 全链路真实闭环门禁（`#mode=live`）

1. **干净 Profile 冷启动 → 首次引导创建主 `Bot`**（根路径 `/` 自动进入工作台）。
2. **增量脱敏导入合成 `Codex CLI` / `Claude Code` JSONL**：验证草稿审阅、API Key 遮盖不拼假连续句、冻结目标 `botId`、二次扫描仅增选新片段、合法 `zero_memory_formed` 正常完结。
3. **`Main` 实时流式会话 + 工具过程折叠 + 五页签 IDE + `@file` 引用**：真实流式回复、`TurnProcessRow` 弹簧折叠、`ConnectorDock` 活跃亮起、右侧 `文件 / 预览 / 更改 / 终端 / PR` 浏览真实工作区文件与只读 `git diff`、长对话右侧高斯刻度条跳转。
4. **后台 `Worker`（公共只读无 Alaya）与同身份 `Fork`**：伴侣栏/悬浮顶栏液态光球分裂与展开、Fork 切点回溯与结果归并。
5. **多人 `Room` 协作 + Alaya 跨主体 ACL 与撤权防重放**：无 `@` 协调、多 `@` 并行流式、`Bot A` 私聊记忆不泄入 `Room`、`WorkItem` 受限 `A→B` 委派拦截、`ContextDeliveryView` 真实片段覆盖率、撤权/移出成员后立即阻断 Recall 与旧 `Session` 历史重放。
6. **受控富组件 + 划词引用 + 个人中心四页签**：`exodus_ui` 交互回投、真实 `usageLedger`、有界一跳记忆图谱 + 悬停关系纸签 + 外部原文件安全重核 + 幂等纠错、单 Bot `skillFilterPolicy` 运行时生效。
7. **归档交接、单个 `Bot` 永久删除与 `process.exit(73)` 崩溃恢复**：验证 Room `"已删除"` 墓碑、其他 Bot 认知完好、用户导入源与原 `.jsonl` 未删、重启后唯一租约对账恢复。

## 3. 最终视觉/动效签收与工程门禁

- **实机视觉与动效复审**：在 `1440×900`、`860×900`、`390×844` 及 `prefers-reduced-motion` 下逐页实测交互帧率、空间过渡与排版呼吸感。
- **全量隔离门禁**：独立验证代理运行 `pnpm build && TMPDIR=/tmp pnpm check` 100% 绿灯，`NOTICE` 许可证与 AGPL 进程隔离核验完备，更新 [`docs/handbook/native-wiring.md`](../../../docs/handbook/native-wiring.md) 与 [`README.md`](../README.md) 收口状态。

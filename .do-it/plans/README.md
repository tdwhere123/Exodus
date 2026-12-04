# 实施计划与编排总表（桌面端完整化与后端最终收口）

一期底座（`B0–B17`、`F0–F2`、`FE-01–FE-18`、`BE-01–BE-07`、Pi 1.8.0、Bot History 与 Review v2 `R01–R15`，截至 `b4e41ff0a`）均已合入 `main`；历史验收见 [acceptance.md](acceptance.md)（`S01–S37`），不重复规划已完成任务。暂不实施的两项独立专项（**Exodus Connect + Mobile** 与 **Alaya**）与远期研究见 [backlog.md](backlog.md)。

本阶段目标：**在接入 Alaya 与重构移动端之前，完成其余桌面端产品功能与后端架构最终收口，使后续两大独立专项无需大幅调整核心架构。** 继续严格执行 **Pi-only、不建新 OS 沙盒、不引入无必要抽象层或大型依赖、一卡一独立可验收切片（1 Card = 1 独立交付任务/PR）**，前后端双轨按互斥写范围独立并行、独立 Review 与验收。

---

## 1. 后端活动卡片（`BE-08`–`BE-21`，共 14 张）

| 卡号    | 卡片文件                             | 归属方向         | 核心目标                                                                                                                                                                                                                                                       | 前置依赖          |
| ------- | ------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `BE-08` | [backend/BE-08.md](backend/BE-08.md) | 现有能力收口     | 补齐 `client-runtime` 缺失封装（`projects.searchContents` 等）、最窄人类可信 `workflows.start`、`task_status` 策略收敛与 `WorkCancel` 停跑故障注入验证                                                                                                         | 基线 `b4e41ff0a`  |
| `BE-09` | [backend/BE-09.md](backend/BE-09.md) | 工程质量         | 收敛 6 处周期清理至单一 `MaintenanceScheduler`、生产默认关闭 `HeapAttribution` 每 Span 采样、静默无配置 Relay/空载旧 Reactor、收紧 `TerminalHistory` 与队列内存上限                                                                                            | 无（Wave 1 并行） |
| `BE-10` | [backend/BE-10.md](backend/BE-10.md) | Alaya 前置终审   | `exodus_source_refs` 增量 `change_seq`+`updated_at` 升级 O(1) `FormalSourceCatalog`、Main 助手回复与多模态附件全量入库、全生命周期墓碑、`UnifiedSourceReader`（含 `work_artifact` 与媒体读口）                                                                 | 无（Wave 1 并行） |
| `BE-11` | [backend/BE-11.md](backend/BE-11.md) | Space 与人机协作 | 服务端 `WorkspaceFileSystem.writeFile` 原子 CAS（`expectedDigest`/`expectedMtimeNs`）、每资源 `ResourceWriterLease` 与草案提案、一键打断接管、Device 单控租约、Space 布局服务端轻持久化                                                                        | 无（Wave 1 并行） |
| `BE-12` | [backend/BE-12.md](backend/BE-12.md) | SSH 与跨主机     | 修复 `@exodus/ssh` 遗留 `t3` 命名并接入服务端自动引导为统一 `PeerLinks` 节点；新增按需/低频远端 Capability & `HostResources` 摘要；落地 `BotHostGrant`/远端项目授权与 `ExecutionBinding.environmentId` 预留                                                    | `BE-09`           |
| `BE-13` | [backend/BE-13.md](backend/BE-13.md) | SSH 与跨主机     | 跨主机 `WorkItem`/`WorkAttempt` 自主选机调度（暴露只读 `exodus_hosts_list`、缺权走 D14 审批）、复用 `PeerMcpClient`/`PeerThreadRelay` 断线幂等对账与结果/审批/产物/用量回传、远端工作区/Preview 代理与清理旧 `RemoteDelegation`                                | `BE-12`           |
| `BE-14` | [backend/BE-14.md](backend/BE-14.md) | 环境感知底座     | `observationCollectors`/`sourceTrustTier`/`observationRecovery` 全面由 `EnvironmentSourceRegistry` 驱动；补 `exodus_observation_correlations` 写入与 canonical kind；落地共享 SSRF 防护、多账号 OAuth2 Token Manager（与 Google Profile 解耦）与外部账号注册表 | `BE-10`           |
| `BE-15` | [backend/BE-15.md](backend/BE-15.md) | 环境感知         | 复用 `@ff-labs/fff-node` + `IgnorePatterns` 实现按活跃订阅挂载的文件变化观察源（`builtin.workspace-files`，去抖/重命名/自写归因/离线基线对账/inotify 上限）                                                                                                    | `BE-14`、`BE-11`  |
| `BE-16` | [backend/BE-16.md](backend/BE-16.md) | 环境感知         | `packages/connectors/news`：基于已有 `saxes` + SSRF 防护实现 RSS 2.0 / Atom 1.0 / JSON Feed 观察源（条件抓取、内容净化、默认 `user_private`）                                                                                                                  | `BE-14`           |
| `BE-17` | [backend/BE-17.md](backend/BE-17.md) | 环境感知         | `packages/connectors/calendar`：Google Calendar（`syncToken`）+ CalDAV（`saxes`）+ 只读 ICS 观察源（三态游标、`410` `history_gap`、默认 `user_private`）                                                                                                       | `BE-14`           |
| `BE-18` | [backend/BE-18.md](backend/BE-18.md) | 环境感知         | `packages/connectors/mail`：Gmail（`historyId`）+ 短连接增量 IMAP（`UIDVALIDITY/UIDNEXT`）观察源（三权分立、不可信正文隔离、默认 `user_private`）                                                                                                              | `BE-14`           |
| `BE-19` | [backend/BE-19.md](backend/BE-19.md) | 语音与资源预算   | 按需空闲卸载的 `TtsService` + Bot 可选 `voiceProfile`；解除 `maxCostUnitsPerWindow` 拒绝实现可强制周期预算；将 `resourceAdmission` 水位/槽位升级为安全有界可配置，补齐磁盘空间与可选 GPU 显存诚实采样                                                          | `BE-09`           |
| `BE-20` | [backend/BE-20.md](backend/BE-20.md) | 转换与备份恢复   | 受控按需格式转换服务（已有依赖实现高频互转 + 宿主可选工具 `pandoc`/`ffmpeg`/`libreoffice` 探测降级）；一致性备份与跨机恢复引擎（SQLite `VACUUM INTO` + 资产清单 + 可选口令加密凭据包 + `exodus backup` CLI/RPC）                                               | `BE-10`、`BE-11`  |
| `BE-21` | [backend/BE-21.md](backend/BE-21.md) | 多平台发行       | 清除 CLI/SEA/Archive/sidecar 中 `t3`/`$HOME/.t3`/`pingdotgg` 残留；配置 `tdwhere123/Exodus` 正式镜像与可切换 `electron-updater`；迁出私有 `blacksmith-*` runner 与 Clerk/Relay 硬依赖，覆盖 Linux/macOS/Windows 产物与冒烟                                     | `BE-09`、`BE-12`  |

---

## 2. 前端与桌面端活动卡片（`FE-19`–`FE-29`，共 11 张）

| 卡号    | 卡片文件                               | 归属方向       | 核心目标                                                                                                                                                                                                                                                                                                                                                             | 前置依赖                                                     |
| ------- | -------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `FE-19` | [frontend/FE-19.md](frontend/FE-19.md) | 现有能力接线   | 补齐全部剩余已实现后端能力 Web 入口（`searchContents`、修文件 `video` 预览、注册 `artifact`/`observation` manifest、Git/Forge/Clone 操作、修 8 槽位硬编码、Preview 停服务/清配置、PR 审阅指南/分布、Workflow 新建/原因/启动、`room.cancelDelivery`、`bot.setMain`、可编辑快捷键、撤权他机），清理重复 RPC 工厂、`PullRequestReadOnlyView` 旧名与无用 `@clerk/*` 渲染 | `BE-08`（搜索与 `workflows.start`；其余可先行）              |
| `FE-20` | [frontend/FE-20.md](frontend/FE-20.md) | 语音交互       | 全量接线 12 个未接 `/api/voice/*` 端点（22 款本地模型管理、GPU/卸载超时、Cloud STT 密钥模型、LLM 后处理、Apple Speech）与 `VoiceInputSetup`；对接 `BE-19` 补齐消息朗读、Bot 声线配置与可随时打断的语音对讲                                                                                                                                                           | Phase A（STT）无前置；Phase B（TTS）依赖 `BE-19`             |
| `FE-21` | [frontend/FE-21.md](frontend/FE-21.md) | 资源与用量     | 修复 `ConnectedSettingsOverlay` 接入 `exodus.usage.query` 点亮按 Bot 归因、汇率刷新、趋势图、Provider 配额、预算阈值与导出；新增按需加载的宿主资源面板（遥测历史曲线、进程/Bot 分摊、准入排队/告警、水位设置与磁盘/GPU 展示）                                                                                                                                        | Phase A（归因/遥测）无前置；Phase B（预算/水位）依赖 `BE-19` |
| `FE-22` | [frontend/FE-22.md](frontend/FE-22.md) | SSH 与跨主机   | Settings/Space 新增「主机与远端环境」工作台（`~/.ssh/config` 发现、一键 SSH 引导、Peer Links 管理与开关、节点资源摘要）、Bot 跨主机/远端项目授权矩阵、Worker/Git/Terminal/Preview 远端节点标识与审批来源展示                                                                                                                                                         | `BE-12`、`BE-13`                                             |
| `FE-23` | [frontend/FE-23.md](frontend/FE-23.md) | 环境感知前端   | 将订阅与 Automation 触发编辑器升级为注册表驱动的动态连接器表单；新增外联账号管理区；完善 `ObservationResourceView` 展示覆盖区间、`history_gap`、相关性线索与分页历史（接线 `exodus.observation.history`）                                                                                                                                                            | `BE-14`（框架）；随 `BE-15–BE-18` 逐源对接                   |
| `FE-24` | [frontend/FE-24.md](frontend/FE-24.md) | Space 演进     | `SpaceLayout` v3 递归二叉分屏树 + 窗内浮窗层（`floating`）、四向边缘液体吸附拖拽、全链路 `KeepAliveViewHost` 浮窗零重挂（兑现 `onFloat`）及服务端布局持久化同步                                                                                                                                                                                                      | 布局引擎可并行；持久化依赖 `BE-11`                           |
| `FE-25` | [frontend/FE-25.md](frontend/FE-25.md) | Space 与交互   | 窗内可脱离悬浮 Composer（常显目标会话/主机/项目，共享唯一草稿权威 D30）；文件预览、编辑器与消息流划词浮动操作条（真实 `excerpt`+行号带入目标草稿与快捷提问）                                                                                                                                                                                                         | `FE-24`                                                      |
| `FE-26` | [frontend/FE-26.md](frontend/FE-26.md) | 桌面端壳层     | Electron `WindowManager` 升级：多独立 Space 窗口、任意资源页签弹出独立原生窗/拖回主窗、独立置顶全局悬浮 Composer 窗、全局呼出快捷键、可选系统托盘与跨平台窗口控制 IPC                                                                                                                                                                                                | `FE-24`、`FE-25`                                             |
| `FE-27` | [frontend/FE-27.md](frontend/FE-27.md) | 人机协作前端   | 精确到单文件的服务端 `ResourceWriterLease` 视图、CAS 冲突 Diff 三选一、结构化草案提案审阅与一键「打断并接管」；贯通桌面/流式 Preview 与 Device 单控权接管条，以及 Terminal 受管命令实时状态与一键中断                                                                                                                                                                | `BE-11`                                                      |
| `FE-28` | [frontend/FE-28.md](frontend/FE-28.md) | 通用资源编辑   | 将 `ProjectFileEditor` 裸 `<textarea>` 升级为轻量 `@codemirror/view`；复用已装 `@tiptap/*` 提供 Markdown/富文「源码/所见即所得/分屏」；新增 CSV/JSON 轻量表格/树编辑；接入「另存为 / 格式转换」弹窗与工具缺失引导                                                                                                                                                    | `BE-11`（CAS）；转换 UI 依赖 `BE-20`                         |
| `FE-29` | [frontend/FE-29.md](frontend/FE-29.md) | 备份与发行前端 | Settings「备份与恢复」分区（范围勾选、可选口令加密凭据、导出/校验/恢复与跨机路径重映射向导）；桌面端关于页与正式更新源检查/通知/关闭开关                                                                                                                                                                                                                             | `BE-20`、`BE-21`                                             |

---

## 3. 并行波次、依赖拓扑与资源纪律

```text
Wave 1（立即并行，2-3 并发）:
  Backend : BE-08 │ BE-09 │ BE-10 │ BE-11
  Frontend: FE-19 │ FE-20(STT) │ FE-21(归因/遥测)

Wave 2（底层锁稳后并行）:
  BE-09 ──▶ BE-12（SSH/Peer 底座）     BE-10 ──▶ BE-14（观察注册表/OAuth2/SSRF）
  BE-09 ──▶ BE-19（TTS/预算/准入配置）  BE-11 ──▶ FE-24（Space v3）、FE-27（AI 接管 UI）

Wave 3（跨主机、四大观察源与编辑器并行，连接器写范围完全互斥）:
  BE-12 ──▶ BE-13（跨主机 Worker 调度）
  BE-14 (+BE-11) ──▶ BE-15（文件）│ BE-16（新闻）│ BE-17（日历）│ BE-18（邮件）
  BE-10 + BE-11  ──▶ BE-20（格式转换 + 备份恢复）
  FE-24 ──▶ FE-25（悬浮 Composer + 划词内联）
  BE-11 (+BE-20) ──▶ FE-28（CodeMirror/Tiptap/表格编辑 + 转换 UI）
  BE-19 ──▶ FE-20(TTS) │ FE-21(预算/水位)

Wave 4（端到端工作台与多平台发行收口）:
  BE-09 + BE-12  ──▶ BE-21（多平台发行管线）
  BE-12 + BE-13  ──▶ FE-22（跨主机/SSH 工作台）
  BE-14..BE-18   ──▶ FE-23（环境观察与外联账号工作台）
  FE-24 + FE-25  ──▶ FE-26（Electron 多窗口/弹窗/托盘）
  BE-20 + BE-21  ──▶ FE-29（备份恢复与发行设置 UI）

──▶ 桌面端实机稳定里程碑 ──▶ 独立专项 1：Exodus Connect + Mobile（CM-1..CM-6 + 终删 legacy-ade）
                         └── 独立专项 2：Alaya（A1..A6，待算法成熟独立接入）
```

### 编排与单写者纪律（沿用并收紧）

- **独立 Worktree 隔离与保守并发（2–3 路）**：每张卡在独立 git worktree 实施，合并入 `main` 后立即 `git worktree remove` + 删临时分支；同波次任务写入范围互斥。
- **跨卡单写者共享文件（严格错峰合入）**：
  - 后端/跨层：`apps/server/src/composition/startup/migrations/Migrations.ts`（涉及卡：`BE-10`、`BE-11`、`BE-12`、`BE-14`）、`packages/contracts/src/` 域子路径导出、`apps/server/src/composition/runtime/runtimeLayer.ts`、`apps/server/src/transport/ws/handlers/` 路由注册、`apps/server/src/composition/connectors/observationCollectors.ts`（`BE-14` 先注册表化后，`BE-15–BE-18` 仅各自增一行注册）、`scripts/ci/repository-structure-policy.json`、`docs/handbook/fork-baseline.md`；
  - 前端：`apps/web/src/space/exodusViewManifests.ts`、`apps/web/src/domains/settings/connected/ConnectedSettingsOverlay.tsx`、`apps/web/src/domains/settings/SettingsSurface.tsx`、`apps/web/src/shell/ExodusAppWorkspace.tsx`、`apps/desktop/src/ipc/channels.ts`、各包 `package.json` / `pnpm-lock.yaml`。
- **WSL2（~11 GB RAM）单槽持锁门禁**：子 worker 仅做源码修改与静态审阅，**严禁跑 `pnpm`/`vp`/`tsc`/`vitest`/`cargo`**；所有重命令由主 `main` 会话串行包裹 `flock /tmp/wsl-heavy-job.lock env NODE_OPTIONS="--max-old-space-size=2048" ...`（执行前确认可用内存 `≥ 2.5 GiB`，`--maxWorkers 1`，单次持锁 `≤ 60s`）。
- **本机严格隔离**：零付费模型调用，零触碰 `~/.t3`/`~/.pi`/`~/.codex`/`~/.claude`/`.env`，禁止 `pkill -f`。
- **卡片收口与证据分离**：每张卡经独立 Review 与验收后，将新增长期约定回写 `specs/` 或 `ui-ux/`，在 [acceptance.md](acceptance.md) 分别登记「代码合入 SHA」「隔离自动化实测」「目标环境 `NOT_VERIFIED` 边界」，随后删除对应已完成卡片文件并从本表移除。

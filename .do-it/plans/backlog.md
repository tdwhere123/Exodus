# 独立专项与远期演进蓝图（暂不实施）

本文件记录**两项已独立规划但暂不启动的专项**（**Exodus Connect + Mobile** 与 **Alaya**）以及其余远期研究候选。

此前 backlog 中的以下成熟能力**已全部升格进入本轮正式实施计划**（不再滞留此处），详见 [plans/README.md](README.md)：

- 既有能力剩余生产接线（`BE-08`、`FE-19`、`FE-20`、`FE-21`）
- SSH 与跨主机自主执行（`BE-12`、`BE-13`、`FE-22`）
- 文件变化、新闻、日历、邮件环境感知（`BE-14–BE-18`、`FE-23`）
- Space 自由递归分屏/浮窗/多窗口/悬浮 Composer 与 AI 观察打断接管（`BE-11`、`FE-24–FE-27`）
- 语音 STT 全量接线 + 按需 TTS、可强制用量预算与宿主资源台、通用资源编辑器与按需格式转换、一致性数据备份恢复、多平台桌面发行、常驻服务/内存收口与 Alaya 前置 `SourceRef`/`SourceReader` 终审（`BE-09`、`BE-10`、`BE-19–BE-21`、`FE-20`、`FE-21`、`FE-28`、`FE-29`）

---

## 1. 独立专项一：Exodus Connect + Mobile（暂不实施）

**启动前提**：本轮桌面端完整化与后端最终收口完成，且**桌面端实机体验连续稳定**后启动。

### 1.1 目标与核心策略

结合现有 T3 Connect 协议层与 `stablyai/orca` Relay 分离架构，打造**自有、可自托管、零 Clerk 绑定**的跨公网连接、身份、配对与 Relay 体系；同时彻底替换 `apps/mobile` 中的旧 T3 ADE 产品逻辑（60+ 路由与旧线程/项目状态），**完整保留高价值原生技术底座**，从零按 Exodus Personal Agent 理念精雕移动端 UI/UX，并在完成迁移后**一次性删除全仓最后残留的 `legacy-ade` 兼容层**。

### 1.2 源码实查：保留 vs. 彻底替换

| 层级                                                                                 | 保留的高价值原生与协议底座                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 必须彻底替换 / 删除的旧包袱                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Relay & Connect (`infra/relay/`, `host/connection/relay/`, `packages/tailscale`)** | 控制面发现与短期凭据签发思路、Ed25519 设备链接证明（`environmentKeys.ts`）、P-256 DPoP 防重放、离线 Webhook 暂存（`HookInboxObject` 思路）、APNs/FCM 推送与 iOS Live Activity 通道、Tailscale/LAN 直连优先探测（`DirectEndpoints.ts`、`@exodus/tailscale`）                                                                                                                                                                                                                                                                           | 强依赖 `@clerk/backend`/`CLERK_*` 认证、`T3ChatAccounts`（`t3.chat` 绑定）、硬编码 `T3CodeRelay` / PlanetScale / `t3coderelay-managedendpoint` / `pingdotgg/t3code` 监控链接；Web/Desktop 中残留的 `@clerk/*` 依赖                                                                                                                                                                                                     |
| **Mobile 原生底座 (`apps/mobile/`)**                                                 | Expo SDK 58 + RN 0.88 + React 19 Compiler + Uniwind + `@legendapp/list` + React Navigation 7 自适应平板/折叠屏框架；13 个 Android/iOS Expo config plugins；**12 个自定义原生模块**（统一重命名为 `exodus-*`：`web-socket`、`native-controls` 含 P-256 DPoP 与硬件键盘、`composer-editor`、`voice-transcription`、`agent-notifications`、`preview-tunnel`、`terminal`、`highlights`、`review-diff`、`source-text`、`widgets`）；`expo-secure-store` + WAL `expo-sqlite`；QR 扫码与手动配对；APNs/FCM/Live Activity；OS Share Extension | 0 Exodus 域导入的旧 T3 ADE 壳：`Stack.tsx`（952 行 60+ 路由）、`features/{threads,pull-requests,home,projects,review,files,issues,diffs,archive,workflows,settings,showcase}`、`state/{threads,thread-outbox*,pull-requests,issues,review,sourceControl,vcs,workspace,shell}`；`app.config.ts` 中 `"T3 Code"`/`pingdotgg`/上游 `appleTeamId`/EAS ID/`t3code-client.db`、`@clerk/expo`、旧 Codex/Claude 订阅额度 Widget |
| **全仓 `legacy-ade` 最终退场**                                                       | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Mobile 迁移完成后立即删除：`apps/server/src/legacy-ade/`、`apps/server/src/composition/legacy/`、`packages/contracts/src/legacy-ade/`、`packages/client-runtime/src/legacy-ade/`（5 子路径 29 文件）、`packages/client-runtime/src/host/settings/server/server.ts` 中 8 个退役 `scheduledTask*` atoms                                                                                                                  |

### 1.3 分阶段实施规划（启动后拆卡）

| 阶段   | 范围与核心交付                                                                                                                                                                                                                                                                    | 主要写范围与验收重点                                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `CM-1` | **自有身份、配对与多路径连接协议**：以单用户多设备 Ed25519 根/设备密钥对 + P-256 DPoP + QR/一次性配对码取代 Clerk；统一「LAN 直连 → Tailscale 直连 → 自有 Relay」三梯队探测与切换，支持撤权吊销与审批                                                                             | `packages/contracts/src/host/`、`apps/server/src/host/connection/`、`packages/client-runtime/src/host/connection/`；真机/双机配对与撤权断连实测 |
| `CM-2` | **轻量化自有 Exodus Relay（参考 Orca 分离模式）**：重构 `infra/relay/` 去除 Clerk 与 `T3ChatAccounts`，提供可一键自托管（单容器/Cloudflare Worker 可选）的控制面 + 认证 WebSocket 帧拼接 + 离线 Webhook 暂存 + APNs/FCM 推送网关                                                  | `infra/relay/`、`apps/server/src/host/connection/relay/`；NAT 穿透降级、离线唤醒、重连幂等与零第三方认证实测                                    |
| `CM-3` | **移动端原生底座去品牌化与状态层重建**：重命名 12 个原生模块与包标识（清零 `pingdotgg`/`T3 Code`/`@clerk/expo`），剥离旧 ADE `Stack.tsx` 与 `state/`，接入 `exodusStreams.domainProjection`、`exodus.observation` 与 `client-runtime` 共享订阅                                    | `apps/mobile/{app.config.ts,modules/,src/connection/,src/persistence/,src/state/}`；iOS/Android 原生构建与断线重连实测                          |
| `CM-4` | **移动端核心 Personal Agent 体验设计（F0 移动版）**：以「单手可达、语音优先、审批瞬达、日常安静」重塑移动 UI/UX——Bot/Room 分组通讯录与六维 Presence、连续 Main/Room/Fork 时间线（含富内容/附件）、原生语音与悬浮极速 Composer、壳层待处理审批（联动推送/Live Activity）与静默动态 | `apps/mobile/src/`；遵循 `DESIGN.md` 色彩/排版/动效精神并按 iOS/Android 人机规范打磨，真机/模拟器走通主链路                                     |
| `CM-5` | **移动端按需工作台与跨主机态势**：按需挂载轻量文件/Diff/Git、远端 Preview（复用 `preview-tunnel`）、Terminal、PR/Issue/Workflow 与多主机/Worker 状态控制（支持在手机上审批远端主机任务与一键停止）                                                                                | `apps/mobile/src/`；复用原生 `review-diff`/`highlights`/`terminal`/`preview-tunnel` 模块                                                        |
| `CM-6` | **全仓 `legacy-ade` 终审清零与真机发布**：移除服务端/契约/client-runtime 全部 `legacy-ade` 残留与 Web/Desktop 残留 `@clerk/*`；iOS/Android 真机、推送、Live Activity、Share Extension 与跨网漫游完整验收                                                                          | 全仓结构棘轮归零、`apps/mobile/` 真机发布验收                                                                                                   |

---

## 2. 独立专项二：Alaya（暂不实施）

**启动前提**：Alaya 核心记忆与多模态关联算法成熟后独立启动。`DisabledExperiencePort` 在本轮继续保持关闭（零进程、零工具、零空面板、零待同步积压）。

**本轮 `BE-10` 提前锁定的底座保证**：`exodus_source_refs` 单调 `change_seq` + `updated_at`（O(1) 增量分页）、Main 用户与助手消息提交即入库、多模态附件（`managed_attachment`）元数据结构化入库、全生命周期墓碑传播、`UnifiedSourceReader`（覆盖全部 6 类 locator + 二进制媒体读口）、`ObservationChangeFeed("alaya")` 独立消费游标与 `ExperiencePort` 故障降级策略。Alaya 接入时**不再需要重做 SQLite 主来源表或核心执行链**。

| 阶段 | 结果与验收重点                                                                                                                                                                                     | 归类与前置                                  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `A1` | **版本与协议锁定**：固定实测 Alaya 版本与 transport，核对多作者、多受众（含 `user_private`）、`environment_event`、`SourceRef + revision`、多模态句柄与召回预算/降级策略                           | 协议研究；backend                           |
| `A2` | **后台捕获适配器与增量回补**：消费 `FormalSourceCatalog` O(1) `change_seq` 与 `ObservationChangeFeed("alaya")`，实现幂等捕获、断电回补、`unknown` 对账与墓碑传播；严格独立内存预算，零前台阻塞唤醒 | `A1` + `BE-10`；backend                     |
| `A3` | **情境关联召回与受众预过滤**：升级 `ExperienceQuery` 支持允许受众提示与近期上下文锚点；候选关联不赋权，`ContextAssembler` + `SourceAuthorization` 按页硬重验并记录采纳/裁剪证据                    | `A2`；backend                               |
| `A4` | **隐私隔离、显式披露、撤权与备份联调**：覆盖 `user_private`/Room/Project/Fork 隔离、撤权后即刻不可召回、Alaya 索引与 `BE-20` 一致性备份恢复协同（可重建或一致导出）                                | `A2`/`A3` + `BE-20`；backend + 必要前端交互 |
| `A5` | **知识库索引、外部历史导入与记忆治理**：接入 PDF/论文/本地文档知识库索引；按现行受众与撤权重新设计外部聊天历史导入（不复活旧 `B4R4` 扫描器）；前端按交互设计落地可解释召回来源与记忆治理/遗忘入口  | `A4`；frontend 先设计，backend 再接能力     |
| `A6` | **多模态统一关联记忆**：通过 `UnifiedSourceReader` 媒体读口将图片、音频、视频、文档与会话/环境事件纳入统一多模态关联图谱，跨模态召回继续带出处、版本、受众与撤权校验                               | `A5`；按真实模态逐个接入                    |

不预建平行 `MemoryStore`、向量索引、强制反思循环或后台模型循环占位。

---

## 3. 其余远期研究候选与已退役参考

### 已退役（仅存 Git 历史与 `dsh-v1-final`，不作为待办复活）

- `apps/marketing`、`triage`、PostHog `telemetry`、`feedback`、企业 MDM `policy`、`LegacyV1ThreadImporter`、`acpRegistry`、上游内部源控驱动（`cursor-origin`/`tanstack-source`/`gitcafe`）、`mcpApps`、`guest` 只读分享、旧 `AgentSessionScanner/Importer`、原生 `scheduled_tasks` 写入器与 PR babysitting。

### 远期按需研究（不排入本轮）

| 方向                                   | 现状与进入条件                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 多 Runtime 连续性（如 DSH）            | 当前严格 **Pi-only**；未来比较或扩展须保住 `botId`、人格、历史与 Alaya 连续性，零预设兼容层                      |
| 新 OS 沙盒 / 容器强隔离                | 本轮不建设新 OS 沙盒，沿用工具上限、项目准入、发送屏障、审批与 cgroup/bwrap 受管边界；待明确威胁模型后再独立设计 |
| 跨 Bot / 全局自然语言检索              | `S37` 已覆盖单 Bot 合法历史检索；跨 Bot 全局检索须先定义权限边界、受众隔离与索引成本，或与 Alaya `A5` 统筹       |
| 去除 `managed scratch` 过渡目录        | 按需研究，先证明实际成本/问题，不阻塞无项目会话                                                                  |
| 独立产品官网与文档站                   | 上游 `apps/marketing` 已删，待产品临近发布独立设计                                                               |
| 多 Bot 同文件高并发协同编辑（CRDT/OT） | 本轮以单写者租约 + 草案提案 + worktree 隔离解决绝大多数协作；仅在确认强实时协同编辑场景后再评估                  |

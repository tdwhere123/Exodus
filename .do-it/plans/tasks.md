# Exodus Agent OS 重构任务卡总表（`T00–T10`）

本文件集中维护全部 11 张独立可验收任务卡（每卡对应 [README.md §2](README.md#2-双基线与-12-域严格互斥减码账本零重复计算) 严格互斥的 12 域源码账本，零重复计算）。每卡均明确：① 具体问题与源码证据；② 目标机制、保留职责与删除范围；③ 前置依赖、独占写范围与可并行任务；④ 未知问题；⑤ 量化收益、等价验证与退出条件。

快速跳转：`rg -n '^## T' .do-it/plans/tasks.md`

---

## T00 · 9 项量化基准套件固化与 Wave 1 启航准备

- **波次 / 性质**：Wave 0 · **已定架构** ｜ **前置**：无（PR #46 `70bb395b7` 已 18/18 全绿）｜ **并行**：先跑通后解锁 `T01`/`T05`/`T06`/`T07`/`T10`
- **问题与证据**：当前仅有 `scripts/exodus/measure-p1-p2-maintenance.mjs`、`architectureBaseline.browser.test.tsx` 与 `test:perf:v2-wire`，缺少可一键复跑的冷启动、空载总 RSS、1k/10k/100k SQLite 读写放大、流式 Markdown 帧率、生成式 UI Token 与并发观察/转换回收基准脚本，导致重构难以每轮即时举证。
- **目标 / 保留 / 删除**：补齐并统一 `scripts/exodus/bench-*` 9 项基准套件（对应 [README.md §3](README.md#3-9-项性能内存token-基准b1b9与-buy-vs-build-5-关标准) `B1–B9`），在合并后的 `main`（或 `70bb395b7`）跑齐并记录双基线真值；保留既有 `measure-p1-p2-maintenance.mjs`、`test:perf:v2-wire` 与 `AgentContextBudget.test.ts` 口径不变；无生产代码删减。
- **独占写范围**：`scripts/exodus/bench-*`、`.do-it/plans/README.md` 基线实测表回填（若新增 `package.json` `bench:*` scripts 则单写）。
- **未知问题**：云端 runner 与本机 WSL2（~11 GB）的 `B8` 空载 RSS 须按进程组（Server 主进程 + SQLite workers + Electron Main/GPU/Renderer）分环境对照，避免跨机误比。
- **收益 / 验证 / 退出**：输出 `B1–B9` 同一环境、构建口径、负载、预热与采样方式下的 2 轮真实原始样本。波动大的指标保留各轮结果和同一口径的最低至最高范围；重构前后以最低对最低、最高对最高，不将波动本身作为单独退出门槛。无样本、失败或条件不匹配仍标为未验；验证 `measure-p1-p2-maintenance.mjs` 12 域总账 `= 875,662` 行；CI 全绿即退出，在本轮同一个 Draft PR 内启动 Wave 1。

**T00 执行对账（2026-12-09）**

- `3174bbe82`（减码分母）：`3,303` 个桌面生产文件、`876,011` 行、`32,523,250` B；合并后 `55cd7c2338`（性能对照）：`3,304` 个文件、`875,662` 行、`32,434,893` B。本轮对两份固定提交的源文件独立复算，只计同口径生产源码；按本页标尺脚本可复查。`55cd7c2338` 与 #46 全绿 `70bb395b7` 的差异仅为项目文档。
- `B1–B9` 尚在固化，不记作已验收，也不使用旧产物代替基线。五路分工：执行核（B4/B7）、平台（B1/B8）、连接/源控（B9 观察）、工作区（B2/B9 转换）、前端/富视图（B3/B5/B6）。每项留复跑命令、固定输入、原始样本、环境和未验项。
- 本轮统一在一个新 Draft PR 跟进 T00–T10，各阶段使用独立、可回退提交。Wave 0 通过再在同一个 PR 推进后续生产批次。

---

## T01 · 自研极窄 Agent Runtime Protocol 与精简 Pi 1.9.0 Driver

- **波次 / 性质**：Wave 1（后端第一前置）· **已定架构** ｜ **前置**：`T00` ｜ **并行**：`T05`/`T06`/`T07`/`T10` Spike ｜ **互斥域**：`D1`（`132` f / `30,393` L）
- **问题与证据**：`packages/providers/core/src/server/adapter/ProviderAdapter.ts`（853L）深度耦合 20+ `OrchestrationV2*` 类型，换 Runtime 仍须实现整套 T3 状态机；`providers/core`（8,076L）+ `server/execution/provider`（5,451L）堆满单固定 Pi Runtime 无需的多供应商注册、`maintenanceResolver.ts`（1,439L）包管理器探测与 `TextGeneration`（2,039L）跨包转发；`providers/pi/src/server/`（15,816L）中 ~9–10.5k 行（`session/runtime` 3,475L、`execution` 2,578L、`IdAllocator` 438L、`adapter/driver` 721L）纯做 V2 事件/9 层假 ID 翻译，`piAuthController.ts:72–98` 维护模块级全局 `AGENT_DIR_LOCKS`。
- **目标 / 保留 / 删除**：
  - **目标**：自研极窄 `AgentRuntimeProtocol`（~350–450L，零 `OrchestrationV2*`：10 操作 `openSession`/`startTurn`/`steer`/`abort`/`respondToInteraction`/`compact`/`forkSession`/`readTranscript`/`setModel`/`listCatalog+auth+completeText`，9 归一化事件，4 宿主端口 `ExecutionPermitPort`/`ResourceTrackerPort`/`ModelAuthPort`/`McpEndpointPort`）；精简 Pi 1.9.0 Driver（~5.3–6.8k，已前置固定升级至 Pi 1.9.0，`google-ai-ultra`/`google-interactions` 在无 Exodus 自注册 Google OAuth 客户端前保持 fail-closed）直连 `--mode rpc` 并原生复用 Pi JSONL 树、压缩、工具循环、`ModelRuntime`/`AuthStorage` 与 `pi-ai` `completeText`。
  - **保留**：完整保留隔离 `--mode rpc` 子进程与 `providers/pi/src/server/protocol/` 约 `2,400` 行 OS/ESM 安全护栏（`transportGuardSource`、`managedBash`、`managedFilesystem`、`protectedHome`、`mcpExtension`、`systemPrompt`、`toolResult`）及合成错误/中止用量记 `unknown` 铁律。
  - **删除**：解散 `packages/providers/core`（仅留 ~450L 协议定义）、删 `execution/provider/{registry,installation,text-generation}`、删 `providers/pi` V2 翻译层与 `IdAllocator`、删 `client-runtime/execution/provider` 多供应商冗余分支。
- **独占写范围**：`packages/providers/**`、`apps/server/src/execution/provider/**`、`packages/client-runtime/src/execution/provider/**`、新 `AgentRuntimeProtocol` 模块（过渡期可留一次性薄桥接并在 `T02` 退出时删除）。
- **未知问题**：隔离进程下高频只读元操作（`readTranscript` / `listCatalog`）能否直读隔离 `agentDir` 或复用轻 RPC 通道以压低首字/分叉延迟且不削弱 `transportGuard`。
- **收益 / 验证 / 退出**：`D1` 净减 **`-22k ~ -24k` 行**（延展 `-25k`），接入第二 Runtime 降至 ~1–2k 行；用固定 Pi 1.9.0 + 本地可编程端点实测多轮/插话/中止/压缩/Fork、403/5xx 发送屏障与 `transportGuard` 拒绝、受管 `bash` 准入与 `unknown` 用量；`pnpm check:structure` 0 errors + `B1` 数据入账。

---

## T02 · 拆除 `execution/engine` + `legacy-ade`、0.1.0 洁净库与检查点迁出

- **波次 / 性质**：Wave 1（最大减码与提速脊梁）· **已定架构**（含方案 A + 保留改造 Git 检查点）｜ **前置**：`T01` ｜ **并行**：`T05`/`T06`/`T07` ｜ **互斥域**：`D2` 核心（`113,093` L）+ `D4`（`86,174` L）
- **问题与证据**：`server/execution/engine`（77,601L）+ `client-runtime/execution/engine`（15,506L）+ `contracts/execution`（7,387L）+ `shared/orchestration`（5,367L）+ `legacy-ade` 三包（7,232L，含仅旧 Mobile 引用的 6,204L）合计 **`113,093` 行**；`v010/engine/` 残留 22 张 `orchestration_v2_projection_*` 表 + 1 FTS5 + 95 索引 + 11 触发器（每次写入双重 JSON 解析），`v010/workspace/` 残留 5 张 B17 已退役 `scheduled_tasks*` 表；实查 62 张 `exodus_*` 表对 `orchestration_v2_*` **零 SQLite FOREIGN KEY 约束**，仅 ~35 个服务端文件经软列查询；`orchestration_command_receipts` 与 `projection_context_{handoffs,transfers}` 重复现有 `exodus_*` 表。
- **目标 / 保留 / 删除**：
  - **目标**：① Exodus 原生最小执行核（~4–6k：`BindingQueue` + D22 暂停版本 + `exodus_command_receipts` + `exodus_effect_outbox` + `exodus_runs`/`exodus_runtime_interactions`/`exodus_messages` FTS5）直连 `T01` `AgentRuntimeProtocol`，消除 `ExodusRuntimeAdapter` 双层转译；② 单一 `exodus_domain_events` 增量流直推 `client-runtime` 淘汰双投影；③ 压平 0.1.0 DB（删 22 张 T3 表 + 11 触发器 + 5 张 `scheduled_tasks*` 表，114→~89 表；保留 `EX01`/`EX02` 守卫与用户文件/`EXB1` 备份安全）；④ **保留每轮 Git 检查点/回滚能力**，从 T3 `checkpoints/`（3.2k 事件节点树）解耦并改造为 `GitService`（`T06` 对接）中 ~300–500 行隐藏 ref 薄快照；⑤ `apps/mobile` 按方案 A 零污染，彻底删后端/契约/`client-runtime` 全部 `legacy-ade` 运行时（仅在 Mobile 侧留最小零运行时类型桩保静态分析绿）。
  - **保留**：100% 保留 Main 连续时间线/换段/空闲压缩/交接、Room 有界协调/逐人交付/挂载项目、严格 Fork、本机与跨机 Worker 派发/对账/审批、`completionWake: "never"`、Workflow 持久步骤、每轮 Git 检查点回滚及 Alaya `SourceRef` 同事务写入与墓碑。
  - **删除**：删 `server/execution/engine/` 全部 T3 子目录（~70–73.5k）、`client-runtime/{execution/engine,legacy-ade}`（~19.7k）、`contracts/{execution/engine,legacy-ade}` 与 `shared/orchestration` T3 辅助（~10–11k）、`server/legacy-ade` + `composition/legacy` 与 `D4` 双引擎桥接/死 `scheduled_tasks` 残留（`D4` -10–16k）。
- **独占写范围**：`server/execution/engine/**`、`server/legacy-ade/**`、`server/composition/legacy/**`、`v010/engine/**`、`client-runtime/{execution/engine,legacy-ade}/**`、`contracts/{execution,legacy-ade}/**`、`shared/orchestration/**` 及 35 个迁移调用点（`Migrations.ts`/`runtimeLayer.ts`/`repository-structure-policy.json` 错峰单写）。
- **未知问题**：`WorkflowAgentLinks.ts` 远端 Peer Agent 步骤迁至 Exodus Worker/Session RPC 时的跨机协议形态；薄 Git 检查点与无项目会话零仓库探测（D25）的边界校验。
- **收益 / 验证 / 退出**：`D2` 核心（`-93k~-102k`）+ `D4`（`-10k~-16k`）= **`-103k ~ -118k` 行**（+ ~120k+ 过时引擎单测删除）；单轮 SQLite 写放大 ≥2x 下降（`B7`）；10k/100k 重连投影 p95 减半（`B4`）；真实 SQLite + Pi 1.9.0 端到端回归 + Git 检查点回滚 + `Mobile Native Static Analysis` 全绿即退出。

---

## T03 · 移除 `effect@4.1.5.patch`、回归 Effect 原生原语与单 Worker SQLite

- **波次 / 性质**：Wave 1–2（立拿 **-80~160 MB 空载内存**与 **-4,086L 补丁**）· **已定架构** ｜ **前置**：删 `mcp/orchestrator` 需 `T02`，其余 `T00` 后即可启动 ｜ **并行**：`T05`–`T10` ｜ **互斥域**：`D2` MCP（`17,010` L）+ `D3` Platform（`11,936` L）+ `effect@4.1.5.patch`（`4,086` L）
- **问题与证据**：核心 MCP 全部直用未打补丁的 Effect 4.1.5 `effect/ai`，`patches/effect@4.1.5.patch`（4,086L）仅服务外部 SEP-3415 webhook（`McpHttpServer.ts:473–522`、`MilestoneEvents.ts` 189L、`McpWebhookTransport.ts` 140L）与 `httpAuth.ts:330` 单处 `Forbidden`；`mcp/orchestrator` + `toolkits/communication/{orchestrator,thread}` 等 5,040L 已在 `delegation.ts:92` 拒绝 Exodus 调用；`Sqlite.ts:154–158` + `nodeSqliteClient.ts:355,932–966` 启动即拉起 **6 个常驻 SQLite V8 Worker（1 writer + 1 checkpoint + 4 永不回收 reader）吃掉 80–160 MB 空载 RSS**；`NonBlockingSpawner.ts:22–53` 手写信号量、`DueHint.ts:16–35` 含模块级全局可变态、`LiveStreamBudget.ts`（454L）兜底巨型 T3 投影、`transcriptJsonReader.ts` 单文件拉 `stream-json`/`stream-chain`。
- **目标 / 保留 / 删除**：
  - **目标**：外部里程碑改标准 `effect/http-api` SSE/WS、`httpAuth.ts:330` 改标准 JSON-RPC/HTTP 403，**彻底删 4,086L `effect@4.1.5.patch`**（不引 `@modelcontextprotocol/sdk`）；SQLite 收敛至 **1-Worker + `wal_autocheckpoint`**（压测确需读线程时仅经 `effect/Pool` 开 1 个带空闲自毁 TTL 的 reader）；手写信号量/全局 `DueHint`/退避 `while (true)` 换 Effect 原生 `Semaphore`/`KeyedLock`/`Ref`/`Schedule.exponential`；Node `readline` 替代 `stream-json`；有界 `Queue`/`Stream` 取代 `LiveStreamBudget.ts`。
  - **保留**：保留全部 Exodus MCP 工具（`exodus/`、`access/`、冻结工具上限、Run 凭据、能力工具集）、`KeyedLock`、`StaleWhileRevalidate`、STM Worker、Windows `SpawnWorker`、`outboundUrlGuard` 与一致备份引擎。
  - **删除**：`patches/effect@4.1.5.patch`（-4,086L）、`McpWebhookTransport.ts`、T3 `mcp/orchestrator` 等（-5,040L）、`platform/sqlite` 旧事件/预算/多隔离体池（-2~2.6k）及 `transport/{ws,http}` 退役 T3 编排路由（-5~9k）。
- **独占写范围**：`patches/effect@4.1.5.patch`、`server/transport/{mcp,ws,http}/**`、`server/platform/**`、`shared/src/persistence/nodeSqliteClient.ts`（`package.json`/`pnpm-lock.yaml` 错峰单写）。
- **未知问题**：1-Worker SQLite 在 100k 历史检索与并发 Bot/Observation 写入同跑时的读尾延迟实测（验证 0 reader vs 1 个 60s 空闲自毁 reader）。
- **收益 / 验证 / 退出**：`D2`（MCP）+ `D3`（Platform/WS/HTTP）净减 **`-12k ~ -17k` 行** + **-4,086L 补丁** + **Server 空载 RSS 直降 80–160 MB（`B8`）**；真实 Pi MCP/403、SQLite 并发读写/备份/重启与多实例隔离单测全绿即退出。

---

## T04 · 静态内置应用按需激活、事件驱动与 Electron 瘦身

- **波次 / 性质**：Wave 2（达标 **-50% 空载内存**与 **2x 冷启**收官）· **已定架构**（静态组合，无 Cordis/热插拔/插件 SDK）｜ **前置**：`T02`、`T03` ｜ **并行**：`T08`/`T09`/`T10` ｜ **互斥域**：`D3` Composition/CLI/Perception（~51.6k）+ `D11` Desktop（`28,354` L）
- **问题与证据**：`serverDependencies.ts`（769L）+ `runtimeLayer.ts`（797L）冷启同步装配 ~120+ 服务（18.14 MB 根包，含顶层 `require("@ff-labs/fff-node")`、`speech/engine/model.ts:2` 3,219L `catalog.json`）；15+ 空载永久轮询 Fiber（`workReconciler` 4×1s、`HostResources` 4.8s、3×1m PR/结算、`EventLoopMonitor` 30s、`observationCollectors` 5s、启动 `autoPullProjects` 全量 `git fetch`）；Electron 主进程急切启动 `DesktopClerk.ts:136`、`previewPasskeys`（439）、1.1 MB `snapShot`（324）与 30s 遥测循环，`desktop/src/electron/`（2,684L）过度薄包装。
- **目标 / 保留 / 删除**：
  - **目标**：定义极简编译期静态 `BuiltInAppDescriptor`（`id`/`lazyLayer` 动态 `import()`/`idleTtl`/`sharedResources`/`mcpTools`/`rpcGroup`/`httpRoutes`）配合 Effect `LayerMap`/`RcMap`，将 Git/PR/Issue、Preview、Device、Terminal、Files/Search/Conversion、Voice、Workflow、SSH/Peer 转为**首次访问/活跃订阅按需激活、空闲超时自动回收**；将 `workReconciler` 改为 outbox/事件唤醒、`HostResources` 0 重任务时暂停高频采样、`autoPullProjects` 改按需；Electron 去掉 `DesktopClerk`、懒加载 `SnapShot`/`PreviewPasskeys`/`DesktopUpdates`、压平 `desktop/src/electron/` 与重复后端/更新样板。
  - **保留**：多窗口 `DesktopWindowManager`、托盘、受控快捷键、Windows WSL2+原生双后端引导、`HostResourceAdmission` 原子物理准入与已启用观察订阅后台同步。
  - **删除**：急切全量装配与 15+ 空载轮询（`D3` -8~11k，含精简 `transport/cli`）；`DesktopClerk` 与 `desktop/src/electron/` 冗余包装（`D11` -8~12k）。
- **独占写范围**：`server/composition/{runtime,startup,drivers}/**`、`server/host/{perception,diagnostics,admission}/**`、`server/transport/cli/**`、`desktop/src/{app,backend,ipc,window,updates,electron,wsl,telemetry}/**`。
- **未知问题**：Server 按 `BuiltInAppDescriptor` 动态 `import()` 拆 chunk 后与 Windows SEA 单文件打包（`build-cli-archive.ts`）的加载兼容性须实测。
- **收益 / 验证 / 退出**：`D3`+`D11` 净减 **`-16k ~ -23k` 行**；Server+Electron 空载 RSS 再降 **85–150 MB**（叠加 `T03` 达成 **-50% `B8`**）；冷启提速 **≥2x（`B1`）**；空载 60s 采样 0 无用轮询 + 懒激活/空闲释放 + `Release Smoke` 绿灯即退出。

---

## T05 · 清除死 T3 Cloud/Clerk 栈、留 `RelayTransportPort` 与契约/共享压平

- **波次 / 性质**：Wave 1 · **已定架构**（模糊/QR 替换包轻评）｜ **前置**：`T00` ｜ **并行**：`T01–T03`/`T06`/`T07`/`T10` ｜ **互斥域**：`D5`（`173` f / `45,835` L）+ `D12` 契约/共享部分（与 `T08` 互斥）
- **问题与证据**：`EXODUS_CLERK_PUBLISHABLE_KEY` 三端默认空串却常驻 ~20k 行死 T3 Cloud/Clerk/`cloudflared` 栈（7 `@clerk/*`、`electron-store`、`AgentAwarenessRelay` 988L、`cloudLinkTunnel` 781L、`ManagedEndpointRuntime` 740L、`CloudLink` 589L、`CliTokenManager` 645L、`cli/auth/connect.ts` 812L、`client-runtime/connection/relay` 2.6k、`web/src/cloud` 1.5k、`routes/-{connect,auth}` ~3.6k、`shared/relay` 1.2k）；`codexMarkdownDirectives.ts`（646L）仍挂在 `markdownPipeline.ts:27`；`shared/usage/`（2,591L）刮取多订阅额度；手写 `qrCode.ts`（726L）与 `paletteSearch.ts`（1,297L）；`ssh/tunnel.ts`（2,277L）与 `connection/service/`（5,890L）；`contracts/`（46.4k）含 ~3.3k 手写 barrel 与 `settingsPatches.ts`（466L）重复 Schema。
- **目标 / 保留 / 删除**：
  - **目标**：定义极窄 `RelayTransportPort` 细腰（~300–500L，供未来 Connect+Mobile 接入）并清退桌面全部 Clerk/T3 Cloud/`cloudflared` 实现；收敛 `EnvironmentAuth` + LAN/Tailscale + `PeerLinks`/`SshManagedPeer`/`ExecutionHostRegistry`；用 `Schema.partial` 等压平 `contracts/` 手写 barrel 与 `settingsPatches`；删 `codexMarkdownDirectives` 与 `shared/usage` 多订阅爬虫；以零补丁轻包替代手写 `qrCode.ts`/`paletteSearch.ts`。
  - **保留**：100% 保留本地配对、LAN/Tailscale 直连、`PeerLinks`、SSH 自动引导、跨主机 Worker、单机/跨机备份与 `apps/mobile` 原生底座。
  - **删除**：`D5` 死 Cloud/Clerk 栈 + 7 `@clerk/*` + `electron-store` + 精简 `ssh/tunnel`/`connection/service`/`qrCode`（`-22k~-28k`）；`D12` 契约 barrel/云契约/`codexMarkdownDirectives`/`shared/usage`/`paletteSearch`（`-20k~-26k`）。
- **独占写范围**：`server/host/connection/**`、`client-runtime/host/connection/**`、`packages/{ssh,tailscale}/**`、`shared/src/{relay,network,usage,content/directives,content/search}/**`、`web/src/{cloud,connection,routes/-connect,routes/-auth}/**`、`contracts/src/{host,protocol}/**`（导出与依赖错峰单写）。
- **未知问题**：逐路由核查 `routes/pair.tsx` 与 `approve-agent.tsx` 本地配对 vs T3 Cloud 边界；核查 `connection/service/`（5.9k）被 Win/Linux `exodus service install` 的实际调用面。
- **收益 / 验证 / 退出**：`D5`+`D12`（契约/共享）净减 **`-42k ~ -54k` 行**；移 7 `@clerk/*` + `electron-store`；缩短冷启与类型检查（`B1`/`B8`）；本地配对、SSH/Peer 撤权、模糊搜索与 QR 回归 + `knip`/`check:structure` 全绿即退出。

---

## T06 · Git（含薄检查点）/ Multi-Forge / Issue / Linear 收敛与 SDK 评估

- **波次 / 性质**：Wave 1 · **架构已定（保留全部产品能力 + 薄 Git 检查点）+ Forge SDK 待 5 关实验** ｜ **前置**：`T00` ｜ **并行**：`T01–T03`/`T05`/`T07`/`T10` ｜ **互斥域**：`D6`（`338` f / `112,300` L + `128,897` L `.graphql`）
- **问题与证据**：`contracts/workspace/vcs.ts:4` 声明 `["git","jj","unknown"]` 却仅注册 `git`，硬叠 `GitVcsDriver`（12.7k）→ `GitManager`（4.3k）→ `GitWorkflowService`（650L）→ `VcsStatusBroadcaster`（1,185L）+ `worktreeCheckoutCache`（838L）（共 22,455L）；`pull-request/`（9,336L）叠 3 套重复缓存（SQLite + 两层内存）+ 3 个 1m 轮询；`packages/source-control/*`（45,816L + 75,217L `github.graphql`）与 `issue-trackers/linear`（7,395L + 53,680L `linear.graphql`，其中 5,433L 是生成 TS）零 SDK 全手写解析（`GitHubPullRequestApi` 3,307L、`GitLabPullRequestCli` 3,073L、`pullRequestReads.graphql.ts` 1,857L）；`client-runtime` 含 1,917L 硬编码 `githubEmojiAliases.ts`；`domains/git`（8.9k）与 `domains/environment/secondary`（~6.1k PR/Issue）及 `connectors/{pull-request,issue}`（3.5k）多处重复。
- **目标 / 保留 / 删除**：
  - **目标**：① 删 `jj` 投机层与 3 层叠层，收敛为单一 `GitService`（保系统 `git` CLI，不换 `isomorphic-git`/`nodegit`）+ 接管 `T02` 迁出的**每轮隐藏 ref 薄检查点/回滚（~300–500L）** + 单一按需状态监听；② 用 SQLite + `StaleWhileRevalidate` 单一 `ForgeReadCache` 取代 3 套 PR 缓存与 1m 永久轮询；③ **5 关 Spike 选型** Forge/Linear 传输（方案 A：`@octokit/core`+`@gitbeaker/rest`+`@linear/sdk` + 其余 3 家共享薄传输；方案 B：零新增 SDK，抽 1.5k 共享分页/重试/鉴权核心 + 各家仅留实际字段极小 Schema），两方案均必删 128.9k `.graphql` 转储与 1.9k Emoji 表；④ 合并重复 PR/Issue UI 与连接器快照。
  - **保留**：**100% 保留完整产品功能**——Git 全流程与每轮检查点回滚、GitHub/GitLab/Bitbucket/Azure DevOps/Forgejo 5 家 Forge PR、Linear Issue、项目权限隔离与 Observation `SourceRef`。
  - **删除**：`jj` 与 3 层 Git 叠层（-10~13k）、3 套重复 PR 缓存（-4~5.5k）、手写单体 Forge/Linear 解析与全量生成 TS（-22~30k，延展 -42k + 删 128.9k `.graphql`）、1.9k Emoji 表与重复客户端/UI 样板（-9~11.5k）。
- **独占写范围**：`server/workspace/source-control/**`、`packages/{source-control,issue-trackers}/**`、`client-runtime/workspace/source-control/**`、`contracts/workspace/{git,vcs,pull-request,issue,forge}*`、`connectors/{pull-request,issue}/**`、`web/src/domains/{git,environment/secondary}/**`。
- **未知问题**：5 关 Spike 实测官方 SDK vs 共享 Effect `HttpClient` 的包体、类型检查耗时、自签名 TLS 与 `gh`/`glab` CLI 凭据复用兼容性；`PullRequestReviewGuideService`/`DiffSweep` 精简边界。
- **收益 / 验证 / 退出**：`D6` 净减 **`-45k ~ -58k` 行**（延展 **`-72k`**）+ **-128,897L `.graphql`**；本地真实 Git 仓（含检查点回滚与路径越界拒绝）+ 5 Forge/Linear 协议夹具与撤权 + Observation 回归 + `check:structure` 0 errors 即退出。

---

## T07 · 内置工作区应用整理（Preview / Device / Office / Search / Terminal / SnapShot / Voice）

- **波次 / 性质**：Wave 1 · **死代码清理已定 + Office / Search / Terminal 待 5 关实验（产品功能零缩水）** ｜ **前置**：`T00` ｜ **并行**：`T01–T03`/`T05`/`T06`/`T10` ｜ **互斥域**：`D7`（`64,935` L）+ `D8`（`54,750` L）= `119,685` L
- **问题与证据**：① **确认死代码与重复打包**：`client-runtime/workspace/device/{scenes,viewer}`（2,528L，唯一导入 `three`，Web/Mobile **0 调用者**）、`desktop/package.json:32` 零引用 `playwright-core`、`heic-to`（2.86 MB）在 `web/dist` 双份打包；② **Device**（15.9k + 11.6k `expo.graphql`）默认禁用，含重型 T3 云设备农场（`Eas`/`ExpoApi`/`Simlock` 2.6k）；③ **Preview 双栈重复**（26.3k：`desktop/src/preview` 12.8k vs `server/workspace/preview` 10k 各自手写 CDP/输入/截屏/Tab/拾取/诊断）；④ **双份 Office 引擎与 95 MB WASM**（`preview-core/documents/` 9.8k 同时养 6.8k `@betteroffice` 含 23.3 MB 编辑器 WASM 开即涨 150–300 MB RSS + `ExtendedOfficeViewer`）；⑤ **Search**（`WorkspaceSearchIndex.ts:44` 顶层急切加载 `fff-node` + 651L 脆弱补丁）；⑥ **Terminal**（13.2k TS + 9.7k `libghostty-vt` 头文件，4.7k 自研 Ghostty Canvas 表面且 `MAX_SCROLLBACK_BYTES = 10 MB`）；⑦ **SnapShot/Files/Editing/Voice**（10.5k SnapShot + 46L `dbus-next` 补丁、1.45k `TaskFolders.ts`、4.6k 重复编辑桥、3.2k `speech/catalog.json` 顶层导入、双 ZIP/双 XML/双实体库）。
- **目标 / 保留 / 删除**：
  - **目标**：① 立即删 3D Device Viewer（+`three`）、死 `playwright-core`、`TaskFolders.ts` 与云设备农场（完整保留 `LocalDeviceHost`/`SshDeviceHost`），修 `heic-to` 双打包，统一 `fflate`/单 XML/单实体，懒加载 `speech/catalog.json`；② 抽出唯一共享 Browser Preview CDP/Tab/拾取/诊断核，Electron 与 Server 只留极薄宿主适配；③ **三项 5 关 Spike**：Office 离线预览（`mammoth`+现有虚拟表+`pdfjs-dist`+服务端 `content/conversion` vs 精简 `@betteroffice`，保证无 LibreOffice 仍可读）、文件搜索（`rg`+`git ls-files` 去 651L 补丁 vs `fff-node`）、Web 终端（`@xterm/xterm`+WebGL vs 精简 Ghostty；无论结果先将 scrollback 10 MB→1–2 MB）；④ 压平 SnapShot 跨 DE 重复胶水与 `domains/editing` 重叠，全部接入 `T04` 按需激活。
  - **保留**：**100% 保留完整产品功能**——Browser Preview、本地/SSH 设备调试、多终端 PTY（含 ConPTY）、Office/PDF/图像/音视频/代码离线只读预览与格式转换、工作区检索、桌面 SnapShot 截屏、本地/云端 STT+TTS 语音及路径/资源准入边界。
  - **删除**：`D7` 死 3D Viewer/云农场/双栈 Preview 重复/SnapShot 冗余/经实验确认的 Terminal 表面精简（`-25k~-34k`，延展 `-42k`）；`D8` 双份 Office 引擎/`TaskFolders`/Search 膨胀/重复编辑语音与重复压缩解析依赖（`-20k~-28k`，延展 `-33k`）。
- **独占写范围**：`server/workspace/{preview,device,terminal,files,projects}/**`、`server/content/{conversion,voice}/**`、`desktop/src/{preview,snapShot}/**`、`packages/preview-core/**`、`client-runtime/workspace/{preview,device,terminal,files}/**`、`web/src/domains/{preview,device,terminal,files,editing,voice}/**`、`native/libghostty-vt/**`、`patches/{@ff-labs__fff-node,dbus-next}*`。
- **未知问题**：无 LibreOffice 环境下纯前端 `.docx`/`.xlsx`/`.pptx` 复杂中文样例保真度；三端 CJK IME 在 xterm.js vs Ghostty 实测；纯净 Windows 缺少 `rg` 时的内置/降级策略。
- **收益 / 验证 / 退出**：`D7`+`D8` 净减 **`-45k ~ -62k` 行**（延展 **`-75k`**）；`web/dist` 减 ~85–95 MB（`B2`）、开 Office 峰值 RSS 降 150–300 MB、删 651L `fff-node` 补丁与 `three`；文件沙箱/PTY/Preview/Office/SnapShot/Voice 回归 + 并发转换取消回收（`B9`）全绿即退出。

---

## T08 · 前端 5 层归位、删 Room Tiptap 与 Settings/`ui`/`client-runtime` 瘦身

- **波次 / 性质**：Wave 2（结构归位与 Room Tiptap 可先行，单投影收口接 `T02`）· **已定架构** ｜ **前置**：`T00` / `T02` ｜ **并行**：`T04`/`T09`/`T10` ｜ **互斥域**：`D10` 结构（`-30k~-42k`）+ `D12` `client-runtime`（`-8k~-12k`）
- **问题与证据**：`space/exodusViewManifests.ts:46,75` 与 `SpaceWorkspace.tsx:30` 反向导入 `~/shell/*` 破坏 5 层 DAG；`domains/interaction/editor/`（35 文件 / **7,381L** Tiptap）仅在 `ExodusComposerView.tsx:512–568` 对 Room 以 `richTextEnabled={false}` 挂载做 `@bot` 提及（Main/Fork 全用 `<textarea>`）；平行 `apps/web/src/state/`（36 文件 / 3,468L，含 16 个 5–33L 微透传与 789L `clientSettings.ts`）；手写 `domains/settings/`（57 文件 / **22,235L**，含 2,797L 分散 CSS 与 6×780L 重复控制器）；`ui/`（15,888L）混入 `ui/code`/`ui/file-tree`/`ui/color-picker`/`ui/crate.css`（1,017L）及双图标集；`shell/`（6,867L）混写 5 个业务模态框；`DiffWorkerPoolProvider` 每主题各启最高 6 Worker。
- **目标 / 保留 / 删除**：
  - **目标**：严格归位 `Shell→Space→Container→View→Component` 与 5 类状态平面（禁 `Space→Shell`、`ui→domains`、新增 `web/src/state`，写进结构棘轮）；用 ~600–900L 统一 `<textarea>` `@mention` 胶囊取代 7.4k Room-only Tiptap；撤销 `web/src/state/` 并入 `client-runtime`；用声明式分区 Schema + `ui/` 原语将 `settings/` 从 22.2k 压至 ~7–9k；纯化 `ui/`、瘦身 `shell/`、收 `DiffWorkerPool` 为全局 ≤2 Worker 空闲自毁池；压平 `D12` `client-runtime` 冗余 atom 与 DTO 包装。
  - **保留**：全部 `--ex-*` token、Solar 视觉基线、多 Space/弹窗/悬浮窗、全部设置与主题、Room `@bot` 提及、命令面板、Work/Workflow/Automation/Observation/Backup 视图与 `gt-react` / 无障碍导航。
  - **删除**：Room-only Tiptap 编辑器（-6.5k）、`web/src/state/`（-3k）、手写 `settings/` 冗余（-11~14k）、`shell/`/`ui/crate.css`/重复胶水（-9.5~18.5k）、`D12` `client-runtime` 样板（-8~12k）。
- **独占写范围**：`web/src/{state,shell,ui,routes}/**`、`web/src/domains/{settings,relations,work,automation,workflow,observation,interaction/editor}/**`、`client-runtime/{bot,access,source,work,observation,automation,workflow,host/settings}/**`（`exodusViewManifests.ts`/`repository-structure-policy.json` 错峰单写）。
- **未知问题**：核实 `domains/editing/` 富文档编辑器与 `interaction/editor/` 无隐式共享扩展；核实 Phosphor 图标全仓残余点是否可统一归 Solar 移除旧图标包。
- **收益 / 验证 / 退出**：合计净减 **`-38k ~ -54k` 行**；首屏包体与 Worker 内存下降（`B2`/`B8`）；Room `@bot` 提及、全设置读写、视觉截图与新增前端结构棘轮全部 0 errors 即退出。

---

## T09 · Conversational UX 管线与 5 态有界 View Lifecycle

- **波次 / 性质**：Wave 2 · **架构与状态机已定 + `wordsHast` Markdown 解析器待实验** ｜ **前置**：`T00`（单投影接 `T02`）｜ **并行**：`T04`/`T08`/`T10` ｜ **互斥域**：`D10` 对话/Space（`-12k~-16k`）
- **问题与证据**：① `queueController.ts:202–282` 对 `main` 走 `CommandEnvelope` 却对 `fork`/`room_member` 回退旧 `OrchestrationQueueCommand`；草稿与交互态割裂在 4 处；`threadStateLive.ts:468–481` 零 rAF 平滑直灌 `SubscriptionRef`；② `markdownStreamBlocks.ts:39` 正则把 `## Step 1: Setup` 误判为引用定义致每 delta 全量重解析；`ChatMarkdown.tsx:274–301,715` 每次 delta 建新 Context 字面量致已完历史块全重走 HAST；`wordsHast.ts`（1,298L）做三重转换且挂 5 个 micromark 补丁（722L）；③ `useTimelineWindow.ts:529–557` 双源拼接 + 150ms 轮询 + 无界 `retainedTimelineWindows`；`TimelineViewport.tsx:118` `<LegendList key={scrollVersion}>` 强拆重建；`ConversationTimelineContent.tsx:458–557` 2,000ms `opacity: 0` rAF 盲等；`RoomReplyAvatar` 订阅全量 `domainProjection`；④ `KeepAliveViewHost.tsx:37–122,288–351,607` 无限 KeepAlive + 每次切换同步 `TreeWalker` 全 DOM 扫描 + 无依赖 `useLayoutEffect` + 布局活跃的 640×480 parking 容器；`RunningThreadKeepAlive` 将后台执行绑死 DOM 挂载。
- **目标 / 保留 / 删除**：
  - **目标**：① 彻底分离权威执行状态（`client-runtime` 唯一拥有，Main/Room/Fork/Worker 统一走 `CommandEnvelope`）与瞬态视觉状态（视图本地 `StreamTextSmoother` rAF 平滑 + Progressive Text Reveal + 尊重 `prefers-reduced-motion` + 终态瞬间 `flush()`；统一滚动锚定状态机 + `ResizeObserver` 零 CLS，删 `key={scrollVersion}` 与 2s 盲等）；② 立修 `DOCUMENT_WIDE_SYNTAX` 正则并稳定 `ChatMarkdownRendererContext`（确保已完块 0 重解析/0 重走 HAST）；5 关 Spike 评估单遍流式 Markdown 替代 `wordsHast.ts` + 722L 补丁；③ 对接 `T02` 单流删 150ms 轮询，限制 `retainedTimelineWindows` LRU 12，精准订阅 `botId`；④ 实现 **`disabled`/`visible`/`hidden-warm`（有界 LRU + 空闲 TTL）/`unmounted-snapshotted`/`background-alive`** 5 态生命周期，用被动 scroll 监听替换 `TreeWalker`，隐藏态切 `content-visibility: hidden` 并暂停高频订阅，删 `RunningThreadKeepAlive`。
  - **保留**：Main/Room/Fork 队列/插话/D22 Stop、离线重连、历史定位、滚动记忆、代码块/引用/附件、以及未挂载后台会话的未读/审批/提问实时角标通知。
  - **删除**：双协议队列与重复分发器（-2.5~3.5k）、双源拼接/150ms/2s 轮询（-3.5~4.5k）、无限 KeepAlive/`TreeWalker`/`RunningThreadKeepAlive`（-2.5~3.5k）、`wordsHast` 冗余包装（-3.5~4.5k，视 Spike 另删 722L 补丁）。
- **独占写范围**：`web/src/domains/conversation/**`、`web/src/domains/interaction/{composer,target}/**`、`web/src/space/**`、`shared/src/content/markdown/**`、`patches/{micromark,mdast}*`。
- **未知问题**：拉齐 `wordsHast.ts` 所有生产词级/自定义指令真实用例集作替换等价基线；实测 `hidden-warm` 默认 LRU 配额（建议对话 3/终端 2/预览 1，TTL 5m）在 `B3`+`B8` 的最优平衡点。
- **收益 / 验证 / 退出**：`D10` 对话/Space 净减 **`-12k ~ -16k` 行**；`B3` 24 次切换 p95 **减半**且 0 长任务；`B5` 已完块 **0 重解析**、60fps 无跳动；关闭视图前端堆回落（`B8`）；`architectureBaseline.browser.test.tsx` + 后台完成角标回归全绿即退出。

---

## T10 · 生成式 UI Runtime（OpenUI 实验门禁）与 Token 瘦身

- **波次 / 性质**：Wave 1（止血 + L1 统一 + OpenUI A/B Spike）→ Wave 2（落地）· **止血与 L1 已定 + OpenUI Lang 待 A/B 实测** ｜ **前置**：`T00` ｜ **并行**：`T01–T09` ｜ **互斥域**：`D9`（`73` f / `22,440` L）
- **问题与证据**：全量 105 MCP 工具目录共 `78,007 B`（~19.5k tok），`exodus_ui` 独占 **`10,755 B`（~2,689 tok，占 13.8%，全仓第 1）**且经 `tool_search` 加载后永久滞留会话；`handlers.ts:186–199` 回显整棵 `components` 数组（867 B 参数回显 1,102 B，**2× Token 浪费**）；`TimelineRow.tsx:283–296,449–461` 绕过 `defaultRichContentRegistry` 硬编码 6 类 L1 卡；L2 实为 10 类固定手写业务卡（`web/domains/rich-content` 11,276L + `server/content/rich-content` 2,322L + `contracts/content` 1,752L 含 320L 违规运行校验），叠加 2,296L 4 份重复 CSS、786L 手写 SVG 图表、590L 重复 `RichHtmlRenderCard` 壳层，且 AI 视图不能保存/复用/钉选。
- **目标 / 保留 / 删除**：
  - **目标**：① **阶段 1 立竿见影止血**：剥离 `exodus_ui` 回显至 `{ viewId, status, sourceVersion, summary }`（`≤200 B`）；6 类 L1 硬编码全收归 `defaultRichContentRegistry`；合并 `RichHtmlRenderCard` 进 `HtmlRenderFrame`；4 份 CSS 收为一处 `--ex-*`；320L 运行校验迁出 `contracts/`；② **阶段 2 生成式 UI Runtime A/B 实测**：围绕 ~12–16 个 `--ex-*` 原语 + 声明式本地状态（`$state`/`@Set`/`@Reset` 筛选/排序/切 Tab **0 LLM 往返**）+ 宿主鉴权 Action + **视图保存/命名/跨会话复用与钉选**，对比 **OpenUI Lang（`@openuidev/lang-core`，严禁 54 组件全量 prompt，延迟语法提示 ≤2.5k tok）vs 自研同构紧凑原语 DSL** 在 5 组典型界面的总 Token（Schema+输出+回执+Action）、首帧延迟与容错率，按数据定案；③ 严守 L3 `html_render` 安全边界（`documentPolicy.ts` CSP、`NAVIGATION_GUARD_SCRIPT`、禁 `allow-same-origin`、`userActivation` 门禁）。
  - **保留**：L1 全交互、L2 全部展示与动作幂等能力、L3 自由交互沙箱、附件存取与跨会话重放。
  - **删除**：`exodus_ui` 2× 回显、契约层运行校验、10 类手写业务卡（含 786L SVG 图表）、2,296L 重复 CSS、590L `RichHtmlRenderCard` 与 ~2k 注册重放胶水（`D9` 净减 **`-8k ~ -12k` 行**，延展 `-14k`）。
- **独占写范围**：`web/src/domains/rich-content/**`、`server/content/{rich-content,artifacts,attachments}/**`、`contracts/src/content/**`、`server/transport/mcp/exodus/handlers.ts`（富内容部分）、`TimelineRow.tsx`（L1 收口，与 `T09` 错峰）。
- **未知问题**：单回合 vs 多回合（3–5 次 UI 生成）下 OpenUI Lang 提示开销与输出节省的真实盈亏平衡点；替换 786L SVG 图表用 ~250L 极薄声明式原语还是超轻零补丁图表库；已保存视图跨会话触发 Action 时实时重验当前会话授权的边界测试。
- **收益 / 验证 / 退出**：`D9` 净减 **`-8k ~ -12k` 行**；`exodus_ui` 回显压至 `≤200 B`、延迟原语提示 `≤2.5k tok`、复杂视图输出 Token 降 ≥50%、本地交互 0 Token（`B6`）；A/B 报告落盘 + L1/L2/L3 沙箱与保存复用回归全绿即退出。

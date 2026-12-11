# Exodus Agent OS 架构重构总计划（0.1.0）

本文件是当前唯一活跃架构重构总计划（含目标架构、双基线与 12 域互斥减码账本、9 项性能基准、全仓依赖/补丁审计、发版前 `NOT_VERIFIED` 与后置边界）；11 张独立任务卡集中在 [tasks.md](tasks.md)，历史验收与逐版本证据在 [acceptance.md](acceptance.md)。

- **推进节奏**：[PR #46](https://github.com/tdwhere123/Exodus/pull/46)（分支 `work/p1-p2-closeout`，版本统一 `0.1.0`）已于 `70bb395b7` 实现 **18/18 CI 全绿**。本轮规划合入 PR #46 后先合并至 `main`，随后 `T00–T10` 按波次开干净的新 PR 分阶段推进与验收。
- **配套权威规范**：[产品决定 D01–D37](../specs/product.md)、[目标 Agent OS 架构](../specs/architecture.md)、[对话与 Conversational UX](../specs/conversations.md)、[富内容与生成式 UI Runtime](../specs/rich-content.md)、[前端 5 层架构与 View Lifecycle](../../docs/internals/web-ui.md)、[设计纲领](../ui-ux/DESIGN.md)。

---

## 1. 核心目标、目标架构与所有权矩阵

1. **三项硬指标 + 零退化底线**：
   - 桌面生产源码相对原始挑战基线 `3174bbe82`（`876,011` 行）净减少 **50%**（`~438,000` 行，压至 `≤ 438,000` 行）；
   - 关键操作性能提升至 **2 倍**（响应型 p95 减半、吞吐型翻倍）；
   - 空闲内存占用降低 **50%**（典型 450–650 MB 桌面+服务端空载 RSS 削减 ~205–390 MB）；
   - **产品功能、行为语义与安全性零退化**：作为完整产品，保留全部对外能力（含每轮 Git 检查点改造保留、5 家 Forge、Office 离线预览、Browser Preview、Device、Terminal、SnapShot、Voice 等），绝不靠砍功能、删测试、迁目录或压行凑数。
2. **七层单向依赖 DAG（从 ADE 壳回归 Agent OS，详见 [architecture.md §1](../specs/architecture.md#1-运行结构目标-agent-os-分层与目录)）**：

```text
Layer 6 · Presentation & Thin Transports
  ├── Frontend 5-Layer: Shell → Space → Container → View → Component (sole state: client-runtime)
  └── Server Transports: WS (effect/rpc) · HTTP (effect/http-api) · MCP (unpatched effect/ai) · CLI
        │
        v
Layer 5 · Static Built-In Apps (BuiltInAppDescriptor + LayerMap/RcMap lazy activation + idle TTL; no Cordis/hot-plug)
  ├── Dev: Git/Forge/PR/Issue · Terminal · Browser Preview · Device (Local/SSH)
  ├── Knowledge/Media: Files/Editor/Preview · Conversion · Voice (STT/TTS) · SnapShot
  └── Perception/Host: Observation Connectors · Workflows · SSH/Peer · Backup · RelayTransportPort
        │
        v
Layer 4 · Exodus Agent Core (Minimal Autonomous Kernel — Single Authority)
  ├── Bot / Persona / Main / Room / Fork / Work / Observation Truth / Automation / Generative UI / SourceRef
  └── Single Execution Runner + Single Command Receipt + Single Domain Projection Stream
        │
        v
Layer 3 · Self-Owned Agent Runtime Protocol (~350–450L: 10 ops · 9 events · 4 Host Ports)
        ▲ implements (isolated subprocess + OS/ESM security guards)
Layer 2 · Runtime Drivers (Pi 1.9.0 Driver today; future DSH / others plug in cleanly here)
        │
        v
Layer 1 · Host Runtime & Security Infrastructure (Auth · Grants · SourceAuthorization · ExecutionPermit · HostResourceAdmission · WorkspaceFileSystem CAS)
        │
        v
Layer 0 · Effect 4.1.5 Native Primitives + Minimal Platform Adapters (1-worker NodeSqliteClient · Scoped Scheduler · EffectOutbox · SpawnWorker · EX01 Guard)
```

3. **唯一所有权矩阵与旧→新→删总映射**：

| 关注点                       | 目标唯一所有者 / 新机制                                                                                            | 彻底消除的重复 / 旧机制（源码实证）                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LLM 执行、会话树与多模型目录 | 极窄自研 `AgentRuntimeProtocol`（~400L）+ 精简 Pi 1.9.0 Driver（~5.5k，保隔离安全护栏）                            | `providers/core`（8.1k）、`execution/provider`（5.5k）、`providers/pi` 9–10.5k V2 胶水、`IdAllocator`、`TextGeneration` 叠层                              |
| 会话绑定、执行核与 0.1.0 DB  | Exodus 原生执行核（~4–6k）+ 单一投影流 + Clean 0.1.0 DB（~89 表，保 `EX01` 守卫）                                  | `execution/engine`（77.6k）、`client-runtime/engine`（15.5k）、`legacy-ade`（7.2k，方案 A）、22 张 T3 投影表 + 5 张退役 `scheduled_tasks*` + 11 触发器    |
| MCP 与 Effect 原生基础设施   | 未打补丁 Effect 4.1.5 `effect/ai` + 标准 HTTP SSE 里程碑 + 1-Worker SQLite + 作用域调度                            | `patches/effect@4.1.5.patch`（**4,086L** SEP-3415）、`mcp/orchestrator`（5k）、6 常驻 SQLite Worker、`NonBlockingSpawner` 手写信号量、`DueHint` 全局态    |
| 非核心内置应用与桌面壳层     | 静态 `BuiltInAppDescriptor` + Effect `LayerMap`/`RcMap` 按需激活与空闲回收 + 事件驱动                              | `serverDependencies`/`runtimeLayer` 急切全量装配、15+ 空载 1s–60s 轮询、Electron 急切加载 Clerk/`Passkeys`/`SnapShot`                                     |
| 远端连接、契约与共享基础设施 | 极窄 `RelayTransportPort` 细腰（~400L）+ 本地/LAN/SSH/Tailscale 直连 + 压平契约/共享                               | 死 T3 Cloud/Clerk/`cloudflared` 栈（~20k + 7 个 `@clerk/*`）、3.3k 契约手写 barrel、`codexMarkdownDirectives`、`shared/usage` 多订阅爬虫                  |
| Git / Forge / 工作区内置应用 | 单一 `GitService`（含薄 Git 检查点 ~300–500L）+ 单一 `ForgeReadCache` + 统一 Preview 协议 + 经实验选定的轻外围引擎 | `jj` 叠层、3 层 Git/PR 缓存、128.9k `.graphql`、1.9k Emoji 表、死 3D Device Viewer（+`three`）、双栈 Preview、95 MB `@betteroffice`、`fff-node` 651L 补丁 |
| 前端 5 层、UX 与生成式 UI    | `Shell→Space→Container→View→Component` + 5 态有界 Lifecycle + 执行/视觉分离 + 紧凑原语 UI                          | `Space→Shell` 反向导入、7.4k Room-only Tiptap、`web/src/state`（3.5k）、22.2k 手写 `settings`、无限 KeepAlive、`TreeWalker`、`exodus_ui` 2× 回显          |

---

## 2. 双基线与 12 域严格互斥减码账本（零重复计算）

```sh
node scripts/exodus/measure-p1-p2-maintenance.mjs 3174bbe82c887de01088250964e9aa6d0250da82 <candidate>
node scripts/exodus/measure-p1-p2-maintenance.mjs 70bb395b7f4393312c78cca5522237f9e1643e55 <candidate>
```

- **原始挑战基线**：`3174bbe82`（PR #43 合入 `main`，桌面生产 `3,303` 文件 / **`876,011` 行**）；-50% 挑战始终以此为分母（目标 `≤ 438,000` 行）。
- **最新全绿实验基线**：`70bb395b7`（PR #46 18/18 CI 全绿，含 `d393659f0` 0.1.0 DB 初次压平与 `541f72bfe` 富内容收敛；桌面生产 `3,304` 文件 / **`875,662` 行**，相对 `3174bbe82` `-349` 行；测试 `2,454 / 865,197`、构建脚本 `227 / 39,333`、Mobile/Connect 桶 `1,239 / 381,938`、补丁 `34 / 11,112`）。另有未计入桌面桶的 `140.5k` `.graphql` 转储、`18.3k` `infra/relay`、`9.7k` `libghostty-vt` 头文件与 `95 MB` `@betteroffice` dist 体积。

| 互斥域   | 覆盖路径与核心内容                                                          | `70bb395b7`（文件 / 行） |     占比 | 归属卡（互斥） |                 务实净减（零砍功能） | 延展上限（含实验通过） |      目标剩余行数 |
| -------- | --------------------------------------------------------------------------- | -----------------------: | -------: | -------------- | -----------------------------------: | ---------------------: | ----------------: |
| `D1`     | Runtime Protocol 与 Pi Driver（`providers/*`、`server/execution/provider`） |             132 / 30,393 |     3.5% | `T01`          |                        `-22k ~ -24k` |                 `-25k` |     `5.4k ~ 8.4k` |
| `D2`     | `execution/engine` + `legacy-ade` + `transport/mcp` + 引擎契约/共享         |            457 / 130,103 |    14.9% | `T02`、`T03`   |                       `-98k ~ -108k` |                `-112k` |   `18.1k ~ 32.1k` |
| `D3`     | 宿主平台、SQLite、Composition、WS/HTTP/CLI 传输与 Perception                |             260 / 63,511 |     7.3% | `T03`、`T04`   |                        `-15k ~ -22k` |                 `-26k` |   `37.5k ~ 48.5k` |
| `D4`     | Exodus 核心后端域（Bot/Conv/Work/Obs/Auto/Workflow/Access/Source/连接器）   |             289 / 86,174 |     9.8% | `T02`（清理）  |                        `-10k ~ -16k` |                 `-20k` |   `66.2k ~ 76.2k` |
| `D5`     | Connection / 死 T3 Cloud-Clerk-Relay / Peer / SSH / Tailscale               |             173 / 45,835 |     5.2% | `T05`          |                        `-22k ~ -28k` |                 `-31k` |   `14.8k ~ 23.8k` |
| `D6`     | 内置应用：Git / Multi-Forge PR / Issue / Linear                             |            338 / 112,300 |    12.8% | `T06`          |                        `-45k ~ -58k` |                 `-72k` |   `40.3k ~ 67.3k` |
| `D7`     | 内置应用：Preview / Device / SnapShot / Terminal                            |             194 / 64,935 |     7.4% | `T07`          |                        `-25k ~ -34k` |                 `-42k` |   `22.9k ~ 39.9k` |
| `D8`     | 内置应用：Files / Office 预览 / Editor / Conversion / Voice / Projects      |             247 / 54,750 |     6.3% | `T07`          |                        `-20k ~ -28k` |                 `-33k` |   `21.8k ~ 34.8k` |
| `D9`     | 生成式 UI / Rich Content / Artifacts / Attachments                          |              73 / 22,440 |     2.6% | `T10`          |                         `-8k ~ -12k` |                 `-14k` |    `8.4k ~ 14.4k` |
| `D10`    | 前端 5 层核心（Conv/Interaction/Space/Shell/UI/Settings/Work/State/Routes） |            664 / 161,417 |    18.4% | `T08`、`T09`   |                        `-42k ~ -58k` |                 `-72k` |  `89.4k ~ 119.4k` |
| `D11`    | Desktop Electron 壳层 / Backend / WSL / Updates / IPC                       |             114 / 28,354 |     3.2% | `T04`          |                         `-8k ~ -12k` |                 `-15k` |   `13.4k ~ 20.4k` |
| `D12`    | 剩余 Contracts / Shared / Client-Runtime / Server 根文件                    |             363 / 75,450 |     8.6% | `T05`、`T08`   |                        `-28k ~ -38k` |                 `-45k` |   `30.5k ~ 47.5k` |
| **合计** | **全量桌面生产源码（严格互斥，0 重复计算）**                                |      **3,304 / 875,662** | **100%** | **`T00–T10`**  | **`-343k ~ -438k`（-39.2%~-50.0%）** |  **`-507k`（-57.9%）** | **`369k ~ 533k`** |

- **坦诚校验**：稳妥清理下限为 `-343k`（-39.2%）；真正达成 **-50%（`-438k`）**依赖三类机制级改造全部落地：① `T01+T02` 拆除 `execution/engine` + `providers/core` + `legacy-ade`（~125k–140k）；② `T06+T07` 通过实验验证的 SDK / 轻量引擎替换手写多 Forge、双栈 Preview、`@betteroffice` 与 Ghostty 胶水（~90k–120k）；③ `T05+T08+T09+T10` 清除死 Cloud/Clerk 栈、Room-only Tiptap、平行 `state/`、巨型 `settings/` 与跨层样板（~128k–178k）。

---

## 3. 9 项性能/内存/Token 基准（`B1–B9`）与 Buy vs. Build 5 关标准

每完成一张任务卡必须当轮跑通并落盘所涉维度前后实测，禁止拖到最后统一验收：

| 编号 | 基准维度            | 固定场景与测量口径                                                   | 验收目标（相对 `70bb395b7`）                                                                                                                                                                                                                                                                                   | 关联卡                  |
| ---- | ------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `B1` | **冷启动耗时**      | 隔离 Server 至 `/health` 就绪；Electron 主进程至首窗可交互           | **2x 提速**（耗时减半）                                                                                                                                                                                                                                                                                        | `T00`/`T02`/`T04`/`T05` |
| `B2` | **首屏加载与包体**  | `apps/web/dist` 首屏传输体积、总 dist 体积、首次渲染至可输入耗时     | 首屏可交互 **2x**；`dist` 体积明显压降（目标 `-85 MB`）                                                                                                                                                                                                                                                        | `T07`/`T08`/`T10`       |
| `B3` | **会话/Space 切换** | `architectureBaseline.browser.test.tsx` 4 富会话 + 2 Space 24 次切换 | p95 **减半**、0 长任务、消除 `TreeWalker` 扫描                                                                                                                                                                                                                                                                 | `T08`/`T09`             |
| `B4` | **长历史重连投影**  | `1k / 10k / 100k` 消息重连快照、增量投影 p95 与 `test:perf:v2-wire`  | 10k/100k 重连与投影 p95 **减半**                                                                                                                                                                                                                                                                               | `T02`/`T09`             |
| `B5` | **流式渲染流畅度**  | 长流式 Markdown（代码块/带冒号标题/表格）帧率与已完块重解析次数      | 已完块 **0 重解析/0 重走 HAST**、60fps 无抖动与跳动                                                                                                                                                                                                                                                            | `T09`                   |
| `B6` | **生成式 UI Token** | `tools/list` 字节、生成输出 Token、工具回执回显、动作回传总成本      | 立即消零 2× 回显；延迟原语提示 `≤2.5k tok`；输出 ≥-50%                                                                                                                                                                                                                                                         | `T10`                   |
| `B7` | **SQLite 读写放大** | 单轮发送/流式/落盘写事务数、触发器写行数与 `EXPLAIN QUERY PLAN`      | 消双写与 11 触发器，单轮写放大 **≥2x 下降**                                                                                                                                                                                                                                                                    | `T02`/`T03`             |
| `B8` | **空闲常驻内存**    | 空载 60s 与访问 4 会话+2 终端后关回空载的 Server + Desktop 总 RSS    | **空闲总 RSS 降低 ≥50%**（典型 450–650 MB 减 205–390 MB）：① 6→1 SQLite Worker `-80~160 MB`（`T03`）；② 按需激活+去 15+ 轮询 `-50~90 MB`（`T04`）；③ Electron 瘦身 `-35~60 MB`（`T04`/`T05`）；④ 有界 KeepAlive + 1–2 MB 终端缓冲 + 降 Diff Worker `-40~80 MB`（`T07`–`T09`，开 Office 峰值另省 `150–300 MB`） | `T03`/`T04`/`T07`–`T09` |
| `B9` | **并发观察与回收**  | `1/5/20` 文件观察者 RSS/尾延迟；双格式转换并发取消进程与槽位回收     | 尾延迟减半、取消即退出子进程释放槽位、零孤儿进程                                                                                                                                                                                                                                                               | `T04`/`T07`             |

- **Buy vs. Build 5 关标准**（不预设任何库必引）：① 长期净维护成本下降且新依赖 **0 patch**；② 单模块极薄防腐层（ACL ≤ 替换代码 15%，领域/`space`/`shell` 零外部类型泄漏）；③ 跨四端零原生构建脆性，缺外部工具诚实报 `UNSUPPORTED_IN_ENV`；④ 非首屏强制懒加载、空闲零常驻内存；⑤ 真实边界与安全/拒绝/撤权等价测试全绿。

---

## 4. 全仓依赖/机制 4 档审计与 34 补丁处置

1. **必须牢牢掌握的核心自研**：Exodus Agent Core（Bot/Persona/Main/Room/Fork/Worker、SQLite + `EffectOutbox`、四道安全闸门、WorkspaceFileSystem CAS、`FormalSourceCatalog` + `UnifiedSourceReader`）、极窄 `AgentRuntimeProtocol` + Pi 2.4k OS/ESM 护栏、以及轻量受控特例（`connectors/mail` 1.2k、系统 `git` CLI 薄封装、`KeyedLock` 86L、`StaleWhileRevalidate` 81L）。
2. **直接复用 Effect 4.1.5 / Pi 1.9.0 原生能力**：Pi 原生 JSONL 会话树/压缩/工具循环/重试/`ModelRuntime`/`AuthStorage`/`registerMcpServer`（`T01`/`T02`）；未打补丁 Effect `effect/ai` MCP、`Semaphore`/`KeyedLock`/`RcMap`/`LayerMap`/`Effect.retry`/`Schedule.exponential`、1-Worker SQLite + `wal_autocheckpoint`、Node 原生 `readline` 取代 `stream-json`（`T03`/`T04`）。
3. **按 5 关实验评估复用的外围开源方案**：生成式 UI（`@openuidev/lang-core` 限 12–16 原语 vs 自研紧凑 DSL，`T10`）；Multi-Forge/Linear（`@octokit/core`+`@gitbeaker/rest`+`@linear/sdk` vs 共享薄 Effect `HttpClient`，`T06`）；Office 离线预览（`mammoth`/虚拟表/`pdfjs-dist` + `content/conversion` vs 精简 `@betteroffice`，`T07`）；检索（`rg`+`git ls-files` vs `fff-node`，`T07`）；终端（`@xterm/xterm`+WebGL vs 精简 Ghostty，`T07`）；流式 Markdown（修复现有 vs 替代 `wordsHast`，`T09`）；统一单 ZIP（`fflate`）/单 XML/单实体/轻模糊与 QR 包（`T05`/`T07`）。
4. **确认直删的历史死代码/冗余实现**：3D Device Viewer（2.5k + `three`，0 调用者）、`apps/desktop` 零引用 `playwright-core`、重复 `heic-to` chunk、7.4k Room-only Tiptap 编辑器、桌面死 T3 Cloud/Clerk/`cloudflared` 栈（~20k + 7 `@clerk/*`）、5 张退役 `scheduled_tasks*` 表、22 张 T3 投影表 + 77.6k `execution/engine` + 7.2k `legacy-ade`、`codexMarkdownDirectives` + `shared/usage` 多订阅爬虫、投机 `jj` 多 VCS 层、`exodus_ui` 2× 回显。
5. **34 个上游补丁（`11,112` 行）处置**：
   - **桌面高收益可消除（8 个 / `5,505` 行 / 49.5%）**：**`effect@4.1.5.patch`（4,086L，`T03` 必删）**、`@ff-labs__fff-node`（651L，`T07` 评估删）、5 个 `micromark`/`mdast`（722L，`T09` 评估）、`dbus-next`（46L，`T07` 评估）；
   - **桌面必需保留（6 个 / `1,033` 行 / 9.3%）**：`@pierre__diffs`（351L）、`electron-updater`（320L）、`@effect__vitest`（120L）、`@effect__platform-node-shared`（93L）、`node-pty`（86L）、`app-builder-lib`（63L）；
   - **Mobile 与 Relay 专属（20 个 / `4,574` 行 / 41.2%）**：18 个 RN/Expo 补丁（4,546L）+ 2 个 `alchemy` 补丁（28L），随独立后置专项处理，桌面零依赖。

---

## 5. 实施任务卡索引（详见 [tasks.md](tasks.md)）与并行/Review 规则

| 卡号  | 任务主题（点击跳转 [tasks.md](tasks.md)）                                                                                                                                | 性质（已定架构 vs 实验选型）                   | 前置依赖              | 对应互斥域（减码区间）                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | --------------------- | ------------------------------------------------------------- |
| `T00` | [9 项量化基准套件固化与 Wave 1 启航准备](tasks.md#t00--9-项量化基准套件固化与-wave-1-启航准备)                                                                           | **已定架构**                                   | 无（PR #46 已绿）     | —（建 `B1–B9` 标尺并落盘 `70bb395b7` 实测真值）               |
| `T01` | [自研极窄 Agent Runtime Protocol 与精简 Pi 1.9.0 Driver](tasks.md#t01--自研极窄-agent-runtime-protocol-与精简-pi-190-driver)                                             | **已定架构**（保隔离安全护栏）                 | `T00`                 | `D1`（`-22k ~ -24k`）                                         |
| `T02` | [拆除 `execution/engine` + `legacy-ade`、0.1.0 洁净库与检查点迁出](tasks.md#t02--拆除-executionengine--legacy-ade010-洁净库与检查点迁出)                                 | **已定架构**（方案 A + 保留改造 Git 检查点）   | `T01`                 | `D2` 核心 + `D4`（`-103k ~ -118k`）                           |
| `T03` | [移除 `effect@4.1.5.patch`、回归 Effect 原生原语与单 Worker SQLite](tasks.md#t03--移除-effect415patch回归-effect-原生原语与单-worker-sqlite)                             | **已定架构**                                   | `T00` / `T02`         | `D2` MCP + `D3` Platform（`-12k ~ -17k` + **-4,086L patch**） |
| `T04` | [静态内置应用按需激活、事件驱动与 Electron 瘦身](tasks.md#t04--静态内置应用按需激活事件驱动与-electron-瘦身)                                                             | **已定架构**（无 Cordis/热插拔）               | `T02`、`T03`          | `D3` Comp + `D11`（`-16k ~ -23k`）                            |
| `T05` | [清除死 T3 Cloud/Clerk 栈、留 `RelayTransportPort` 与契约/共享压平](tasks.md#t05--清除死-t3-cloudclerk-栈留-relaytransportport-与契约共享压平)                           | **已定架构**（保 Connect+Mobile 细腰）         | `T00`                 | `D5` + `D12` 契约/共享（`-42k ~ -54k`）                       |
| `T06` | [Git（含薄检查点）/ Multi-Forge / Issue / Linear 收敛与 SDK 评估](tasks.md#t06--git含薄检查点-multi-forge--issue--linear-收敛与-sdk-评估)                                | **架构已定 + Forge SDK 待实验**                | `T00`                 | `D6`（`-45k ~ -58k`，延展 `-72k`）                            |
| `T07` | [内置工作区应用整理（Preview/Device/Office/Search/Terminal/SnapShot/Voice）](tasks.md#t07--内置工作区应用整理preview--device--office--search--terminal--snapshot--voice) | **死代码已定 + Office/Search/Terminal 待实验** | `T00`                 | `D7` + `D8`（`-45k ~ -62k`，延展 `-75k`）                     |
| `T08` | [前端 5 层归位、删 Room Tiptap 与 Settings/`ui`/`client-runtime` 瘦身](tasks.md#t08--前端-5-层归位删-room-tiptap-与-settingsuiclient-runtime-瘦身)                       | **已定架构**                                   | `T00`（收口接 `T02`） | `D10` 结构 + `D12` `client-runtime`（`-38k ~ -54k`）          |
| `T09` | [Conversational UX 管线与 5 态有界 View Lifecycle](tasks.md#t09--conversational-ux-管线与-5-态有界-view-lifecycle)                                                       | **架构已定 + Markdown 解析器待实验**           | `T00`（单流接 `T02`） | `D10` 对话/Space（`-12k ~ -16k`）                             |
| `T10` | [生成式 UI Runtime（OpenUI 实验门禁）与 Token 瘦身](tasks.md#t10--生成式-ui-runtimeopenui-实验门禁与-token-瘦身)                                                         | **止血与 L1 统一已定 + OpenUI Lang 待 A/B**    | `T00`                 | `D9`（`-8k ~ -12k`）                                          |

- **波次与并行**：PR #46 合并 `main` 后，开新 PR 按 **Wave 0（`T00` 固化 `B1–B9`）→ Wave 1（主干 `T01→T02→T03` ∥ 独立域 `T05`/`T06`/`T07`/`T10` Spike）→ Wave 2（`T04` ∥ `T08`/`T09`/`T10` 落地）**推进。
- **已确定架构决策 vs 待实验选型**：
  - **已定**：7 层 DAG 与静态 `BuiltInAppDescriptor`、极窄 `AgentRuntimeProtocol` + 隔离 Pi Driver、拆 `execution/engine` + `legacy-ade`（方案 A）+ Clean 0.1.0 DB、**保留并改造每轮 Git 检查点进 `GitService`（~300–500L）**、产品全能力保留零砍功能、删 4,086L `effect@4.1.5.patch` 与死 Cloud/Clerk 栈、SQLite 6→1 Worker、删死 3D Device Viewer/Room-only Tiptap/`exodus_ui` 2× 回显、前端 5 层 + 5 态生命周期 + 执行/视觉分离；
  - **先 Spike 后锁定**：`T10`（OpenUI Lang vs 自研原语 DSL）、`T06`（Forge SDK vs 共享薄 `HttpClient`）、`T07`（Office 轻预览 / `rg` 检索 / xterm.js vs Ghostty）、`T09`（流式 Markdown 解析器）。
- **持续深度 Review 归口**：允许实施与独立深度 Review 并行，Review 发现一律直接纳入对应 `T00–T10` 责任卡随卡消化，严禁裂变零散修补卡；共享单写者（`Migrations.ts`、`contracts` 导出、`runtimeLayer.ts`、`exodusViewManifests.ts`、`repository-structure-policy.json`、`package.json`）错峰单写；WSL2（~11 GB）重构建/测试串行并严守本地隔离红线。

---

## 6. 发版前 `NOT_VERIFIED` 实机验收（R1–R7）与两项独立后置专项边界

### 6.1 桌面 `0.1.0` 发版前必验真机/外网/双机项（关闭时回填 [acceptance.md](acceptance.md)）

| 编号 | 项目                                            | 仍标 `NOT_VERIFIED` 的边界与发版前验收标准                                                                                                       |
| ---- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1   | **Windows 双后端安装包实机**（S56/S57）         | 真实 Windows 安装 `0.1.0` 双后端包，分别实测 Auto / WSL2 / Windows 原生首启、首聊、退出重开与续聊。                                              |
| R2   | **Windows 原生项目隔离与重工具**（S38/S51）     | 守住项目准入与路径隔离，实测受管 Terminal、隔离 Worker、Git/worktree、Preview 启停与撤权拒绝，不静默切后端。                                     |
| R3   | **macOS 原生实机与发行**（S50/S52/S56）         | 目标架构原生安装/首聊/窗口/托盘/快捷键/Apple Speech/签名公证与更新通道实机留证。                                                                 |
| R4   | **远端 Worker 真双 Host 闭环**（S41–S42）       | 两台独立 Host（独立库 + 独立 Pi）实配对派发与回传审批/产物/用量，验断线幂等对账不双跑、撤权即停、`completionWake: "never"` 与进程退出。          |
| R5   | **真账号、硬件语音、跨机备份与更新**（S43–S56） | 正式 Google 登录与 Gmail/Calendar 分权授权；真 CalDAV/IMAP 增量与撤权；真麦克风/扬声器打断；离线 `verify` + 跨机路径重映射 `restore`；签名更新。 |
| R6   | **Linux 原生窗口与视觉/交互尾项**（S48–S51）    | 真实 Linux 窗口管理器核对主窗/弹出窗/悬浮窗圆角与系统按钮、窄窗/右栏/毛玻璃/Solar 图标与设置可达性。                                             |
| R7   | **-50% 减码与 `B1–B9` 基准终审**（`T00–T10`）   | 单候选 SHA 跑齐 9 项基准达标（-50% 代码、2x 速度、-50% 空闲内存），零功能退化且结构守卫 0 errors。                                               |

### 6.2 独立后置专项（暂不启动，本轮锁死极窄稳定细腰）

1. **Exodus Connect + Mobile（`CM-1`–`CM-6`）**：待桌面端重构稳定后启动。基于自研 Ed25519 + P-256 DPoP + 「LAN → Tailscale → 自有轻量 Relay」取代 Clerk/`T3ChatAccounts`；彻底替换 `apps/mobile` 旧 ADE 路由与状态，**保留 12 个原生模块（`exodus-*`）、13 个 Expo config plugins、WAL `expo-sqlite`、推送与 Share Extension** 并重塑移动 UX。本轮仅保留 `RelayTransportPort` 细腰、`PeerLinks`/SSH/Tailscale 与 `apps/mobile` 原生底座（零运行时污染桌面内核）。
2. **Alaya 多模态关联记忆（`A1`–`A6`）**：待核心记忆算法成熟后启动。本轮完整锁死 `exodus_source_refs`（O(1) `change_seq` + 墓碑）、`UnifiedSourceReader`（全 6 类 locator + 二进制媒体读口）、`ObservationChangeFeed("alaya")` 与关闭态 `DisabledExperiencePort`（零进程/零工具/零空面板），不预建平行 `MemoryStore`。
3. **已退役与远期按需研究（不排入本轮）**：已彻底退役 `apps/marketing`、`triage`、PostHog、`feedback`、企业 MDM、`LegacyV1ThreadImporter`、`acpRegistry`、上游内部源控、`mcpApps`、`guest`、旧 `AgentSessionScanner/Importer`、原生 `scheduled_tasks` 写入器与 PR babysitting；远期按需研究含第二 Runtime（如 DSH）、新 OS 沙盒、跨 Bot 全局检索、去 `managed scratch`、独立官网与多 Bot CRDT 协同编辑。

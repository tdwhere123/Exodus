# 后续实施计划与编排总表

一期已完成工作见 Git `9a9eb764` 与 [acceptance.md](acceptance.md)（`S01–S37`）；不重开已封板的 `B0–B17`、`F0–F2`、Pi 1.7.0 或 Bot History。未排入本轮的方向与启动条件见 [backlog.md](backlog.md)。

本表采用 **一卡一独立可验收切片（1 Card = 1 独立交付任务/PR）**：每张卡只承载单一内聚目标、明确 `in scope`、互斥写入范围与独立门禁，禁止把多项不相关改造混塞进同一张卡。后端与前端两条轨道可独立推进（其中 `BE-07` 为 `FE-09` 模型登录提供服务端认证支撑；`BE-01`–`BE-06` 暂不纳入本轮并行编排与调度范围）。

## 1. 前端卡片（`FE-01`–`FE-18`）

前端必须**先把底层架构逻辑与状态边界彻底理顺、再把北极星样板本身与 `ui/` 底座重塑打磨到位并实现真组件同源**，避免在混乱连接层或未达标的旧样板上反复返工。严格按四个阶段推进：

1. **Stage 1 · 底层架构重构与历史债务清退（`FE-01`–`FE-05`）**：清除 `state/` 残留 `legacy-ade` 双轨状态 → 统一 `appInit` 外观启动权威与顶层 `components/` 宿主边界 → 合并顶层分裂内核（`markdown`/`terminal`/`speech`/`browser`/`git/core`）并清退 `lib/` `hooks/` 杂物间 → 拆薄 `shell/` 业务耦合与 `Connected*` 双层壳三明治 → 实测干净架构下的性能基线与热点收敛。
2. **Stage 2 · 北极星样板重塑升级与 `ui/` 设计底座同源化（`FE-06`–`FE-08`）**：诊断现有北极星样板与真页面（含体验极差的模型提供商登录/配置区）的审美与交互短板，在 `/_gallery` 完成高标准重塑探索并经用户拍板 → 按拍板标准升级 `ui/` 光学 Token 与原语 → 清除 `gallery/specimen/*` 手写假组件与私造 CSS，改由真实共享展示组件驱动新北极星定标。
3. **Stage 3 · 核心缺失交互与资源功能闭环（`FE-09`–`FE-12`）**：在干净架构与升级后的 `ui/` 原语上，最高优先打通 `FE-09` 模型提供商登录/API Key/自定义端点配置闭环，并补齐 Web `Secret` 请求卡、`Link` 配对卡与 `PullRequestResourceView` 只读资源闭环。
4. **Stage 4 · 全站能力表面与整页旅程对标收口（`FE-13`–`FE-18`）**：以真组件化的新北极星为 1:1 标尺，按互斥领域写范围逐卡完成端到端真实连接与交互收口。

| 卡                                                                      | 阶段    | 独立交付目标                                                                | 依赖                                                           | 主要写入范围                                                                                                                           |
| ----------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [FE-01](frontend/01-state-authority-and-legacy-ade-purge.md)            | Stage 1 | 客户端状态去 `legacy-ade` 化与唯一投影权威收敛                              | —                                                              | `apps/web/src/state/**`、14 个状态消费点、`repository-structure-policy.json`                                                           |
| [FE-02](frontend/02-bootstrap-appearance-and-platform-boundaries.md)    | Stage 1 | 启动管线、单一外观权威与宿主/连接/`components/` 边界归拢                    | `FE-01`                                                        | `appInit.tsx`、`routes/**`、`ui/theme.ts`、`{appearance,components,connection,environments,host,cloud}/`                               |
| [FE-03](frontend/03-domain-kernel-consolidation-and-grabbag-cleanup.md) | Stage 1 | 顶层分裂内核合并、`git/core` 去重与 `lib/` `hooks/` 杂物间清退              | `FE-01`、`FE-02`                                               | `{markdown,terminal,speech,browser,lib,hooks}/`、`domains/{conversation,environment,interaction,git,files}/`                           |
| [FE-04](frontend/04-shell-and-connected-layer-simplification.md)        | Stage 1 | `Shell / Space / Domains` 组合解耦与 `Connected*` 三明治层瘦身              | `FE-01`、`FE-03`                                               | `shell/**`、`domains/{conversation,interaction,work,settings,relations}/` 的 `connected/` 接线层                                       |
| [FE-05](frontend/05-architecture-performance-baseline.md)               | Stage 1 | 新架构下冷启动、输入/IME、1000+ 长列表与保活性能基线实测收敛                | `FE-01`–`FE-04`                                                | `apps/web/test/` 压测夹具、实证订阅/容器热点文件、预算基线记录                                                                         |
| [FE-06](frontend/06-north-star-diagnosis-and-redesign.md)               | Stage 2 | 北极星样板与全站设计（含模型配置 UX）缺陷诊断及高标准重塑探索               | `FE-04`                                                        | `apps/web/src/gallery/` 候选对照、`.do-it/ui-ux/{DESIGN,space-architecture}.md`                                                        |
| [FE-07](frontend/07-ui-foundation-and-primitives-upgrade.md)            | Stage 2 | `ui/` 设计底座、光学 Token 与浮层原语按新北极星升级                         | `FE-02`、`FE-05`、`FE-06`                                      | `apps/web/src/ui/**`、`gallery/{UiCrate*,FoundationExhibits.tsx}`                                                                      |
| [FE-08](frontend/08-north-star-real-component-unification.md)           | Stage 2 | 北极星样板「真组件同源化」重构（清退假组件/假 CSS）与视觉定标               | `FE-04`、`FE-06`、`FE-07`                                      | `apps/web/src/gallery/**` 及同步精雕的各域公开纯展示组件                                                                               |
| [FE-09](frontend/09-model-provider-auth-and-config.md)                  | Stage 3 | 模型提供商 OAuth 登录、API Key 与自定义兼容端点配置闭环（含首次引导）       | `BE-07`、`FE-02`、`FE-04`、`FE-07`、`FE-08`                    | `domains/settings/providers/**`、`domains/settings/connected/*`、`domains/relations/onboarding/`                                       |
| [FE-10](frontend/10-secret-request-card.md)                             | Stage 3 | Web 主会话 `Secret` 请求卡与短生命周期安全输入闭环                          | `FE-01`、`FE-04`、`FE-07`                                      | `domains/conversation/timeline/`、`state/auth.ts`、`domains/work/attention/`                                                           |
| [FE-11](frontend/11-link-request-card.md)                               | Stage 3 | Web 主会话 `Link` 跨环境配对与显式权限选择闭环                              | `FE-01`、`FE-04`、`FE-07`（与 `FE-10` 顺序接入 `TimelineRow`） | `domains/conversation/timeline/`、peer-link Web 命令薄封装、`domains/work/attention/`                                                  |
| [FE-12](frontend/12-pull-request-resource-view.md)                      | Stage 3 | `PullRequestResourceView` 最小真实只读、Diff 联动与会话引用闭环             | `FE-01`、`FE-04`、`FE-07`（可与 `FE-09`–`FE-11` 并行）         | `domains/environment/secondary/PullRequestResourceView.tsx`、`space/exodusViewManifests.ts`                                            |
| [FE-13](frontend/13-shell-relations-and-companion.md)                   | Stage 4 | 壳层顶栏、分组通讯录、伴侣浮卡与首次进入旅程对标收口                        | `FE-05`、`FE-08`、`FE-09`                                      | `shell/*`（除会话体）、`domains/relations/{contacts,companion,onboarding,avatar}/`                                                     |
| [FE-14](frontend/14-main-timeline-and-composer.md)                      | Stage 4 | Main 时间线、智能分支轨道、富内容/请求卡与液态 Composer 旅程收口            | `FE-05`、`FE-08`、`FE-10`、`FE-11`                             | `domains/conversation/{header,timeline,trace,handoff,branch-rail,history,markdown,rich-content,html-frame}/`、`domains/interaction/**` |
| [FE-15](frontend/15-room-fork-and-worker-views.md)                      | Stage 4 | Room 协作、Fork 临时层与 Worker 只读视图旅程收口                            | `FE-05`、`FE-08`                                               | `domains/conversation/{room,fork}/`、`domains/work/worker/`、`ConversationTimelineContent.tsx`（搜索滚动）                             |
| [FE-16](frontend/16-inbox-activity-and-automation.md)                   | Stage 4 | 收件匣（待处理/动态）、后台工作与自动化管理旅程收口                         | `FE-05`、`FE-08`、`FE-10`、`FE-11`                             | `domains/work/{inbox,attention,activity,background,automation}/`                                                                       |
| [FE-17](frontend/17-workbench-and-resources.md)                         | Stage 4 | 专业工作台（凹弧页签、Git 工作副本、Diff、文件/写作帷幕、终端/预览/PR）收口 | `FE-05`、`FE-08`、`FE-12`                                      | `space/{connected-panel,dock,layout}/`、`domains/{git,files,editing,environment}/`                                                     |
| [FE-18](frontend/18-settings-and-bot-config.md)                         | Stage 4 | 设置覆盖层、个人中心与专属 `BotConfigModal` 旅程收口                        | `FE-02`、`FE-05`、`FE-08`、`FE-09`                             | `domains/settings/**`、`domains/relations/bot-config/`                                                                                 |

## 2. 后端卡片（`BE-01`–`BE-07`）

`BE-07` 为解决当前图形界面无法登录配置模型的最高优可用性切片，纳入本轮并行编排（直接支撑 `FE-09`）；**`BE-01`–`BE-06`** 均为独立的「核查证实 → 按需最小修复/测量/研究」单切片，**暂不纳入本轮并行编排与调度范围**（仅保留清单，不在本轮并发波次中排期）。

| 卡                                                    | 独立交付目标                                                      | 依赖 | 主要写入范围                                                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------- |
| [BE-07](backend/07-pi-provider-auth-and-models.md)    | Pi 模型提供商登录、API Key 与自定义端点认证接入（支撑 `FE-09`）   | —    | `packages/providers/pi/src/**`、`apps/server/src/execution/provider/credentials/ProviderAuthService.ts` |
| [BE-01](backend/01-eventsink-backpressure.md)         | `EventSink` 慢消费者核查与背压/断连重同步策略收敛                 | —    | `apps/server/src/execution/engine/commit/EventSink.ts` 及真实订阅方                                     |
| [BE-02](backend/02-retired-schedule-cleanup.md)       | 退役 Native Schedule（`scheduled_tasks`）残余核查与清理           | —    | `apps/server/src/automation/delivery/observationRecovery.ts`、必要迁移（单写者）                        |
| [BE-03](backend/03-host-exit-lifecycle.md)            | 宿主 Relay `SIGINT/SIGTERM` 退出职责与子进程排空竞态核查          | —    | `apps/server/src/host/connection/relay/ManagedEndpointRuntime.ts`                                       |
| [BE-04](backend/04-idle-compaction-clock.md)          | `IdleCompactionService` 系统时钟跃迁核查与单调等待预算收敛        | —    | `apps/server/src/execution/engine/{reactions,policy}/IdleCompaction*`                                   |
| [BE-05](backend/05-resource-admission-measurement.md) | 宿主物理资源准入真实压力测量与单点瓶颈优化                        | —    | `apps/server/test/host/admission/`、证实瓶颈时 `apps/server/src/host/admission/`                        |
| [BE-06](backend/06-room-communication-study.md)       | 多 Bot `Room` 数据流精简分析与 `herdrdev/herdr` 固定 SHA 对照研究 | —    | 研究报告与规范/后续独立实施卡建议（本卡零生产协议改动）                                                 |

## 3. 编排、共享文件与资源纪律

- **本轮并行编排范围与排除项**：本轮多子 worker 并行波次仅覆盖 **`FE-*`（`FE-01`–`FE-18`）** 与阻塞 `FE-09` 模型登录的 **`BE-07`**；**`BE-01`–`BE-06` 明确排除在本轮并行编排与调度范围之外**，不得在本轮并发调度。
- **独立 Worktree 隔离、保守并发上限与生命周期纪律**：
  - **独立 git worktree 隔离**：每个并行子 worker 必须在**独立 git worktree** 中隔离运行（例如通过 T3 `delegate_task` 的 `isolation: "worktree"` 从 `main` `HEAD` 自动派生独立工作树与临时分支）；当主工作区已有先发在途任务（如 `FE-01`）时，新启动的并行子 worker 严禁复用或写入共享主工作区。
  - **保守并发上限（2–3 个）**：受本机 WSL2（~11 GB RAM）与单一串行重检查槽约束，同时运行的并行子 worker 严格控制在 **2–3 个**上限内；同波次任务的写入范围必须互斥，并对跨卡单写者共享文件严格错峰。
  - **工作树用完合入 `main` 后立即删除**：任一子 worker 所在独立 git worktree 在完成实现、通过独立评审并合入 `main` 后，**必须立即删除该 worktree 及对应临时分支**（`git worktree remove` + `git branch -d/-D`），禁止遗留历史或冗余工作树。
- **执行与评审模型配对策略**：调度层面沿用 **`gemini-4-hydrogen`（`xhigh`）负责落地实现、`gemini-4-neon`（`xhigh`）负责独立审查与推进**的配对策略；单个卡片文件本身仍保持模型中立（见 [../README.md](../README.md)「中立卡片与授权边界」）。
- **独立自绿铁律**：每张卡在自身分支/worktree 内必须独立通过受影响包的 `vp run typecheck`、局部 lint、定向测试与 `pnpm check:changed`；纯搬迁/目录归拢提交与语义修改分开保持可审阅性，严禁出现依赖未合并兄弟分支才能编译通过的半成品提交。
- **跨卡单写者共享文件（严格串行写入与合流）**：同一时刻只能由一张活动卡写入（或在合入 `main` 时由单写者顺序修改）以下共享入口：
  - 后端/跨层：SQLite `Migrations.ts`、`packages/contracts` 域子路径导出与联合体、`apps/server/src/composition/runtime/`、`transport/ws/` 路由总表、`scripts/ci/repository-structure-policy.json`、`docs/handbook/fork-baseline.md`；
  - 前端：`apps/web/src/ui/tokens.css`、`apps/web/src/ui/crate.css`、`apps/web/src/ui/icons.tsx`、`apps/web/src/space/exodusViewManifests.ts`、`apps/web/src/routes/routeTree.gen.ts`、`apps/web/src/shell/ConnectedConversationWorkspace.tsx`、`apps/web/src/domains/conversation/timeline/TimelineRow.tsx`、`apps/web/src/domains/conversation/timeline/ConversationTimelineContent.tsx`、`.do-it/ui-ux/{DESIGN,space-architecture}.md`、各包 `package.json` / `pnpm-lock.yaml`。
- **WSL2（~11 GB RAM）跨项目共享内核锁（`/tmp/wsl-heavy-job.lock`）与主 `main` 唯一执行 `pnpm` 铁律**：
  - **子 worker 纯写码/纯静态审查，严禁跑 `pnpm` / `vp` 重命令**：所有被派发的实现或审查子 worker 只做源码读写与 `rg`/`git diff` 轻量检查，**严禁在子 worker 内执行 `pnpm`、`vp`、`tsc`/`effect-tsgo`、`vitest`、`knip`、`cargo` 或 `check-repository-structure`**。
  - **主协调者（`main`）单槽持锁分批执行**：所有 `pnpm` / `vp`（安装、typecheck、lint、structure、knip、测试、构建，口径见 [../../docs/handbook/README.md](../../docs/handbook/README.md)）一律在合流或收口阶段由**主 `main` 会话唯一串行执行**，且必须包裹跨项目共享文件锁 `flock /tmp/wsl-heavy-job.lock env NODE_OPTIONS="--max-old-space-size=2048" ...`（执行前确认 `free -h` 可用内存 ≥ 2.5 GiB，测试加 `--maxWorkers 1`，单次持锁控制在 ≤ 55–60s 小批次内），与同机并行项目会话在 Linux 内核级自动互斥错峰，杜绝并发 OOM。
  - **本机严格隔离**：全过程保持本地可编程模型端点、零付费模型调用、零触碰 `~/.t3` / `~/.pi` / `~/.codex` / `~/.claude` 与 `.env`、禁止 `pkill -f`。
- **当前并行准入与后续解锁波次**：
  - **当前立即准入**：`BE-07` 与主工作区在途 `FE-01` 写入范围完全互斥（`packages/providers/pi/src/**`、`ProviderAuthService.ts` vs `apps/web/**`、`scripts/ci/repository-structure-policy.json`、`packages/contracts/src/workspace/`），因此 **`BE-07` 可立即在独立 git worktree 与 `FE-01` 并行启动**；若 `BE-07` 后续确认需扩展 `packages/contracts/src/{execution,host}/` 导出，则该共享导出写入须等待 `FE-01` 释放 `packages/contracts` 单写者锁后再顺序合入。
  - **`FE-02` 解锁前提**：`FE-02` 须待 `FE-01` 完成实现、通过独立评审并合入 `main` 后再解锁（二者均需单写者修改 `scripts/ci/repository-structure-policy.json`，且 `FE-01` 涉及 `state/**` / `hooks/` / `components/` 消费点）。
  - **后续解锁波次**（受 2–3 并发上限与共享文件单写者约束）：
    1. `FE-01` 合入 `main` → 解锁 **`FE-02`**（若 `BE-07` 仍在途可与之并行）；
    2. `FE-02` 合入 `main` → 解锁 **`FE-03`**（若 `BE-07` 仍在途可继续并行）；
    3. `FE-03` 合入 `main` → 解锁 **`FE-04`**；
    4. `FE-04` 合入 `main` → 并行解锁 **`FE-05`** + **`FE-06`**（写范围互斥，可与 `BE-07` 组成 2–3 并发）；
    5. `FE-02` + `FE-05` + `FE-06` 合入 `main` → 解锁 **`FE-07`**；
    6. `FE-04` + `FE-06` + `FE-07` 合入 `main` → 解锁 **`FE-08`**；`FE-07` 合入同时解锁 Stage 3 **`FE-10`**、**`FE-11`**（二者在 `TimelineRow.tsx` 上严格串行接入）及 **`FE-12`**（与 `FE-08` 同波次时注意 `apps/web/src/gallery/` 写入错峰）；
    7. `BE-07` + `FE-08`（及 `FE-02`、`FE-04`、`FE-07`）合入 `main` → 最高优解锁 **`FE-09`**，并与 `FE-05` + `FE-08` 共同解锁 Stage 4（**`FE-13`–`FE-18`** 按每波 2–3 张写范围互斥卡并行推进，其中 **`FE-14` 与 `FE-15` 在 `ConversationTimelineContent.tsx` 上保持串行合入**）。
- **证据与收口**：静态检查、视觉截图、真实交互、运行时/性能数据分开留证；旧提交的历史 `PASS` 不代表当前 `HEAD` 结果，未实测平台或边界必须如实标注 `NOT_VERIFIED`。卡片验收通过并回写长期规范后，删除该卡与本表对应行，并立即清理对应独立 worktree 与临时分支。

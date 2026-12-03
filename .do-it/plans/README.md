# 后续实施计划与编排总表

一期已完成工作见 Git `9a9eb764` 与 [acceptance.md](acceptance.md)（`S01–S37`）；不重开已封板的 `B0–B17`、`F0–F2`、Pi 1.7.0 或 Bot History。未排入本轮的方向与启动条件见 [backlog.md](backlog.md)。

本表采用 **一卡一独立可验收切片（1 Card = 1 独立交付任务/PR）**：每张卡只承载单一内聚目标、明确 `in scope`、互斥写入范围与独立门禁，禁止把多项不相关改造混塞进同一张卡。后端与前端两条轨道可独立推进（其中 `BE-07` 为 `FE-09` 模型登录提供服务端认证支撑；`BE-01`–`BE-06` 暂不纳入本轮并行编排与调度范围）。

## 1. 前端卡片（`FE-01`–`FE-18` · 已全部完成）

四阶段前端重构与产品化对标（`FE-01`–`FE-18`）已全部完成验收并清理卡片：

1. **Stage 1 · 底层架构重构与历史债务清退（`FE-01`–`FE-05`）**：清除 `state/` 残留 `legacy-ade` 双轨状态 → 统一 `appInit` 外观启动权威与顶层 `components/` 宿主边界 → 合并顶层分裂内核（`markdown`/`terminal`/`speech`/`browser`/`git/core`）并清退 `lib/` `hooks/` 杂物间 → 拆薄 `shell/` 业务耦合与 `Connected*` 双层壳三明治 → 收敛渲染基线与热点。
2. **Stage 2 · 北极星样板重塑升级与 `ui/` 设计底座同源化（`FE-06`–`FE-08`）**：完成北极星样板审美重塑并获用户确认 → 升级 `ui/` 光学 Token、四角圆角浮层框架、凹弧工作台页签与原语 → 清退 `gallery/specimen/*` 手写假组件与私造 CSS，改由真实生产展示组件统一驱动。
3. **Stage 3 · 核心缺失交互与资源功能闭环（`FE-09`–`FE-12`）**：打通模型提供商 OAuth / Device Code / API Key / 自定义 OpenAI 兼容端点配置与首次引导恢复闭环（实机隔离联调已验证服务端 `models.json` 持久化与 WS 实时推回）；补齐 Web `Secret` 请求卡、`Link` 跨环境配对卡（默认 `Supervised`、即时清密与无障碍修复）及 `PullRequestResourceView` 只读视图、D30 草稿引用与 7 状态展板。
4. **Stage 4 · 全站能力表面与整页旅程对标收口（`FE-13`–`FE-18`）**：完成壳层顶栏、通讯录与伴侣浮卡、Main 时间线与液态 Composer（含 React 19 `<Suspense>` 下 Tiptap 未挂载视图守卫）、Room/Fork/Worker 视图、收件匣/活动/自动化、专业工作台以及全屏设置覆盖层、个人中心与 `BotConfigModal` 收口。

当前无剩余活动前端实施卡。明确保留的 `NOT_VERIFIED` 边界：`apps/mobile` 侧历史过期 i18n 条目与原生 iOS/Android/桌面打包构建、真实远程多机 peer link 跨宿配对、真实外部 GitHub/GitLab 宿主远端 PR 拉取。

## 2. 后端卡片（`BE-01`–`BE-07` · 已全部完成）

支撑 `FE-09` 模型登录的 `BE-07`（Pi 模型提供商登录、API Key 与自定义端点认证接入）已完成验收合入 `main`。`BE-01` EventSink 背压、`BE-04` 空闲压缩时钟、`BE-06` 多 Bot Room 对照研究已收口；`BE-02` 保留兼容表与恢复门闩（`storageCleanup` 是 SELECT 不是 DELETE）；`BE-03` 生产 `prependListener` 保留，native waitpid 窗口 **NOT_VERIFIED**；`BE-05` 不改生产，测量须带 SHA 与复现命令。当前无剩余活动后端实施卡，结论见 [research.md §3](../research.md#3-后端检查结果) 与 [§6](../research.md#6-be-06-room-通信研究收口)。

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

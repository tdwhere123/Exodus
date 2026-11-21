# Exodus v1 并行开发与全栈收口总计划（Phase 2 执行索引）

本目录是 **Exodus v1** 的精简执行总索引与任务交付/验收卡，不重复维护产品架构或界面交互正文——**单一权威来源（Single Source of Truth）**见下表。长期工程纪律归 [`AGENTS.md`](../../AGENTS.md)；已完成基线卡片归档于 [`done/`](done/README.md)；执行流水记录归唯一工作日志 [`exodus-v1.md`](../worklog/exodus-v1.md)。

- **Phase 1 已归档基线：** 后端底座 `E00`–`E03`、前端壳层 `E05`–`E08` 与首轮静态版式精修 `UI Craft Waves 1–3` 已全部落盘归档至 [`done/`](done/README.md)（`91` 文件 / `510` 测试全绿）。
- **Phase 2 当前激活主线（2026-11-21 重新规划确认）：** 双主线并行攻坚——
  1. **前后端全链路真接线（[`E09`](E09-live-session-streaming-workspace-and-ide-wiring.md) ∥ [`E04`](E04-alaya-integration-acl-and-import-pipeline.md)）**：彻底消除 `#mode=live` 下根路径入口、实时流式/工具过程投影、右侧五页签 IDE、Composer `@file`、`skillFilterPolicy`、外部历史脱敏导入与 `Do-SOUL-Alaya` 记忆/ACL/撤权的未接线断层；
  2. **前沿主流对标与全量有机动效编排（[`E10`](E10-organic-motion-choreography-and-spatial-craft.md)）**：对标 Linear / Apple / Dots / Cursor / T3 Code / Heptabase / Kokonut，落地共享元素 FLIP 飞行、长文高斯波浪刻度条、同槽三态形变、滑动页签与左栏流体提示、双向退场与微光骨架；
  3. **最终汇合总验收（[`E11`](E11-end-to-end-zero-mock-closeout-and-ux-signoff.md)）**：生产入口零 Mock 总检、端到端实机闭环与全量隔离门禁签收。
- **按需阅读约定：** `>30 KB` 文件禁止整读；先 `rg -n '^#{1,4} ' <path>` 定位标题，再分段读取。前端与动效开发优先阅读对应 `.do-it/ui-ux/zones/01..06.md`（每份 `<22 KiB`）+ [`visual-spec.md`](../ui-ux/visual-spec.md)。

---

## 1. 权威规范与 UI 分区单一来源索引

| 规范类别 | 权威文档 | 唯一负责边界 |
| --- | --- | --- |
| 总纲与底座 | [`specs/overview.md`](../specs/overview.md) | 产品定位、三层底座关系、并行线与后置项 |
| 核心架构 | [`specs/core-architecture.md`](../specs/core-architecture.md) | 领域对象、[`§3.1 分域状态`](../specs/core-architecture.md#31-分域状态合同)、[`§3.2 跨存储投递`](../specs/core-architecture.md#32-跨存储投递合同)、[`§3.3 整 Turn 配置`](../specs/core-architecture.md#33-整-turn-配置合同)、[`§6.1 Context 证据`](../specs/core-architecture.md#61-请求上下文接口与证据)、恢复与权限 |
| Alaya 合同 | [`specs/alaya-memory-and-source-contract.md`](../specs/alaya-memory-and-source-contract.md) | 来源/共享记忆/私人认知归属、主体受众交集、受限委派、撤权防重放、导入与生命周期清理 |
| UI 视觉与动效总纲 | [`ui-ux/visual-spec.md`](../ui-ux/visual-spec.md) | Mint Mist 色板、微缩天象油画光球、OFL 字体、6 级整数字阶、[`§7 动效系统`](../ui-ux/visual-spec.md#7-动效系统)与状态外观 |
| UI 分区作战规范 | [`Zone 01`](../ui-ux/zones/01-shell-and-left-rail.md) · [`02`](../ui-ux/zones/02-center-chat-and-identity.md) · [`03`](../ui-ux/zones/03-right-panel-and-work-tracks.md) · [`04`](../ui-ux/zones/04-composer-and-queue.md) · [`05`](../ui-ux/zones/05-room-collaboration.md) · [`06`](../ui-ux/zones/06-profile-memory-and-settings.md) | 六大界面区域的交互合同、参考实现、模块地图与浏览器测试契约 |

---

## 2. 已归档完成基线（`done/`）

| 归档项 | 落盘证据 | 已收口边界 |
| --- | --- | --- |
| [`E00`](done/E00-baseline-and-shared-contracts.md) + [`复审`](done/native-baseline-review.md) | `e7e702a` | DSH `39163dd` 精确源码产物锁版（148 项）、Cordis→Session→Gateway→Client 纵向验证与隔离守卫 |
| [`E01`](done/E01-host-bot-session-and-queue.md) | `9f07950` | Host 插件、持久 Bot/主 Bot、四类 `SessionBinding`、整 Turn 冻结、队列/Steer/`Stop (keepInbox)` 与私有清理 |
| [`E02`](done/E02-background-work-worker-fork-and-recovery.md) | `4271d19` | `WorkItem`/`Attempt`、互锁工作区写租约、公共无 Alaya `Worker`、同身份 `Fork`、`ActionRequired` 与崩溃恢复 |
| [`E03`](done/E03-room-collaboration-and-context-sync.md) | `3061d4e` / `3061b4e` | Room 成员与 `Coordinator` 原子交接、1-to-K `Delivery`、正式流 `seq` 流式投影、版本化已读与失败关闭 `ContextAuthorizationPort` |
| [`E05`](done/E05-visual-tokens-shell-nav-and-onboarding.md)–[`E08`](done/E08-personal-center-memory-graph-and-lifecycle-closeout.md)（含 [`交接快照`](done/E08-frontend-closeout-handover.md)） | `1402e02`..`9f20b8e` | Mint Mist Token、三栏壳层、会话控制带、受控 `exodus_ui` 11 类富组件与防越权数据集、个人中心只读账单/目录/生命周期 UI 与一跳图谱壳层 |
| [`UI Craft Waves 1–3`](done/UI-craft-waves-1-to-3-baseline.md) | `488daa8` / `070141f` / `90288d7` | 静态版式与信息层级基线：前台主干与并行后台虚线轨、单栏画布预览、`LiquidPeerStage` 阶梯液态光球、6 级整数排版、静态路由全画布与个人中心/设置/导入版式精修 |

> **上游基线摘要：** `DSH` 锁定 `39163dd30f703a79079e2d2446545cff3c453738`（MIT，148 项精确源码产物，含原生 `@deepseek-ai/dsh-credentials-local` 本机凭据库与 `@deepseek-ai/dsh-llm` 适配器接口）；本地同级 `Do-SOUL-Alaya` 锁定提交 `15a435d17c88aad38b681d22e695a3ae09c137e7`（daemon `0.3.11` / protocol **`44.0.0`**，AGPL-3.0-only 进程隔离边界）。
> **核心产品渐进原则：** **「未配记忆先完整可用，配好记忆再无缝增强」**——不依赖 Alaya 时，模型/API Key/自定义网关配置、私聊流式、工具过程、五页签 IDE、Worker/Fork、Room 协作、用量与生命周期必须 100% 完整丝滑且零报错噪音；在「个人中心 → 记忆」开启 Alaya 后无缝激活长期记忆、ACL 隔离、导入提炼与一跳图谱。

---

## 3. Phase 2 活动任务卡索引（Active Cards）

| 并行轨道 | 卡片 | 核心交付目标 | 独立远程命名空间 / 模块边界 | 当前状态 |
| --- | --- | --- | --- | --- |
| **Track 1A · 模型配置、实时会话与工作台真接线** | [`E09`](E09-live-session-streaming-workspace-and-ide-wiring.md) | `/` 自动进工作台 + `pnpm dev`；**`exodus-models/*` 模型服务商/API Key（`ctx.credentials` 只写不回传）/自定义网关与实时 `ConfigurableLlmAdapter` 热加载**；`exodusTranscript` 实时流式增量、`TurnProcessRow` 与 `ConnectorDock`；`exodus-workspace/*` 五页签 IDE 与 `@file`；`skillFilterPolicy` 运行时生效 | `exodus-models/*` + `exodus-workspace/*` + `transcript-projection.ts` + `bot-skills.ts` | **进行中（`W1-A`、`W1-B`、`W1-E` 并行执行）** |
| **Track 1B · 渐进式记忆开关、Alaya ACL 与脱敏导入** | [`E04`](E04-alaya-integration-acl-and-import-pipeline.md) | **未启用记忆时的静默完整可用态 + 个人中心 Alaya 引擎配置面板**；`Codex CLI` / `Claude Code` 只读增量脱敏导入；Alaya `e4e458fee` (`44.0.0`) 进程隔离桥接、多作者归属、`(Bot 可读 ∩ Room 可交付)` ACL、撤权防重放、`ContextDeliveryView`、一跳图谱与 `correct`+`retire` 治理 | `exodus-import/*` + `exodus-memory/*` + `alaya/` | **进行中（`W1-C` 导入先行，`W1-R` 协议已核，Wave 2 接通引擎）** |
| **Track 2 · 前沿交互与有机动效系统** | [`E10`](E10-organic-motion-choreography-and-spatial-craft.md) | 伴侣栏开合 WAAPI FLIP 共享身份飞行 + 定宽 `名称 ⇅ 记忆`；长对话右侧 Kokonut 高斯波浪刻度条；Composer 同槽三态形变 + 队列弹簧抽屉/翻滚计数 + `TurnProcessRow` 弹簧折叠；滑动页签指示块 + `64px` 左栏流体提示胶囊 + Room 聚焦聚簇 + `usePresence` 双向退场与微光骨架 | `native-client/src/client/{shell,rail,theme,profile}/` 独立动效与交互层 | **进行中（Wave 1 并行启动）** |
| **Convergence · 全链路零 Mock 总收口** | [`E11`](E11-end-to-end-zero-mock-closeout-and-ux-signoff.md) | `client/index.tsx` 四大端口全真挂载、`UNWIRED_LIFECYCLE_CONSUMERS` 清空、`#mode=live` 全旅程实机闭环、Opus 5.5 交互/动效签收与 Grok 4.6 xHigh 全量门禁 | 全仓联调与发行核验 | 待 `E09` + `E04` + `E10` 汇合 |

---

## 4. 模型编排与并行协作规则（2026-11-21 更新）

| 角色层级 | 模型与 Provider 配置 | 职责与边界 |
| --- | --- | --- |
| **主协调、产品与视觉总监** | 当前主线程（Gemini 4 Carbon High） | 全局规划、契约拆解、严苛产品/视觉/交互把关、隔离 worktree 调度、分支集成与用户同步 |
| **复杂安全/ACL 架构与独立审查** | `codex` → `gpt-6.2-sol` (`reasoningEffort: high`) | 复杂跨层状态机、Alaya 多主体/受众交集 ACL、撤权防重放与 `ContextAuthorizationPort` 核心内核及写审分离复审 |
| **宿主接线、进程桥与协议工程** | `antigravity_2` → `gemini-4-hydrogen` (`thought_level: high`) | 宿主远程服务（`exodus-memory/*`）、Alaya 进程隔离 `mcp stdio` 桥、`Codec v2` 解码、导入汇流与生命周期收口 |
| **前端界面、渐进式体验与有机动效** | `antigravity` / `antigravity_2` → `gemini-4-neon` (`thought_level: high`) | 前端全站视觉精修、无记忆完整可用渐进式 UI、Alaya 配置面板、图谱/治理交互与 `E10` 有机动效编排 |
| **沙箱边界核验与全量测试门禁** | `pi` → `xai/grok-4.6` (`thinking: xhigh`) | 独立受限沙箱验证、AGPL 零渗透包体积核查与 `pnpm build && TMPDIR=/tmp pnpm check` 全量门禁 |
| **独立全量隔离门禁** | `pi` → `xai/grok-4.6` (`thinking: xhigh`) | 集成后只读执行全量 `pnpm build && TMPDIR=/tmp pnpm check` 与行数/色值/规范核查 |

- **隔离与体量纪律：** 并行写任务统一使用 `delegate_task` (`isolation: "worktree"`)，单文件严格 `<500` 行，`tokens.css` 外零硬编码色值，产品源码零卡号（`E00`–`E11`）与零 `.do-it/` 引用；独立 `TypertRemoteService` 按域分拆（`exodus` / `exodus-workspace` / `exodus-import` / `exodus-memory`），防止 `plugin.ts` 越过 500 行。
- **门禁与工作日志纪律：** 每轮波次合并后经真实浏览器核验与独立全量门禁绿灯再合入本地 `main`，仅在 [`.do-it/worklog/exodus-v1.md`](../worklog/exodus-v1.md) 维护单行事实记录；未经用户明确授权绝不 `git push`。

# Exodus v1 启动与并行开发总计划（执行索引）

本目录是 **Exodus v1** 的精简执行总索引与任务交付/验收卡，不重复维护产品架构或界面交互正文——**单一权威来源（Single Source of Truth）**见下表。长期工程纪律归 [`AGENTS.md`](../../AGENTS.md)；已完成卡片归档于 [`done/`](done/README.md)；既有 [`exodus-v1.md`](../worklog/exodus-v1.md) 仅作历史记录。

- **当前执行顺序（2026-11-20 已确认）：** `E00` → `E01` → `E02` → `E03`（后端主干已全部验收落 `main`） → **前端 `E05` → `E06` → `E07` → `E08`** → **最后 `E04`（Alaya 真实接入 + E03 3.4 联合验收 + 4.6 全产品去 Mock 总验收）**。卡号与文件名不变，编号不代表执行先后。
- **按需阅读约定：** `>30 KB` 文件禁止整读；先 `rg -n '^#{1,4} ' <path>` 定位标题，再分段读取。前端开发与审查优先单次通读对应 `.do-it/ui-ux/zones/01..06.md`（每份 `<18 KiB`）+ [`visual-spec.md`](../ui-ux/visual-spec.md)。

---

## 1. 权威规范与 UI 分区单一来源索引

| 规范类别 | 权威文档 | 唯一负责边界 |
| --- | --- | --- |
| 总纲与底座 | [`specs/overview.md`](../specs/overview.md) | 产品定位、三层底座关系、并行线与后置项 |
| 核心架构 | [`specs/core-architecture.md`](../specs/core-architecture.md) | 领域对象、[`§3.1 分域状态`](../specs/core-architecture.md#31-分域状态合同)、[`§3.2 跨存储投递`](../specs/core-architecture.md#32-跨存储投递合同)、[`§3.3 整 Turn 配置`](../specs/core-architecture.md#33-整-turn-配置合同)、[`§6.1 Context 证据`](../specs/core-architecture.md#61-请求上下文接口与证据)、恢复与权限 |
| Alaya 合同 | [`specs/alaya-memory-and-source-contract.md`](../specs/alaya-memory-and-source-contract.md) | 来源/共享记忆/私人认知归属、主体受众交集、受限委派、撤权防重放、导入与生命周期清理 |
| UI 视觉总纲 | [`ui-ux/visual-spec.md`](../ui-ux/visual-spec.md) | Mint Mist 色板、锁定油画微缩天象光球（`e2932fa`）、OFL 字体、尺寸圆角、Lucide 图标、动效与状态外观 |
| UI 分区作战规范 | [`ui-ux/zones/01`](../ui-ux/zones/01-shell-and-left-rail.md) · [`02`](../ui-ux/zones/02-center-chat-and-identity.md) · [`03`](../ui-ux/zones/03-right-panel-and-work-tracks.md) · [`04`](../ui-ux/zones/04-composer-and-queue.md) · [`05`](../ui-ux/zones/05-room-collaboration.md) · [`06`](../ui-ux/zones/06-profile-memory-and-settings.md) | 六大界面区域的自包含交互合同、MIT 参考源码、仓库模块地图与 Playwright 契约（原文归档见 [`ui-ux/README.md`](../ui-ux/README.md)） |

---

## 2. 已归档完成基线（`done/`）

| 卡片 | 状态与落盘证据 | 负责边界 |
| --- | --- | --- |
| [`E00`](done/E00-baseline-and-shared-contracts.md) | 已验收落 `main`（审查修复 `e7e702a`，见 [`native-baseline-review.md`](done/native-baseline-review.md)） | DSH `39163dd` 精确源码产物锁版、Cordis→Session→Gateway→Client 纵向验证、最小共享契约与 Provider-free 守卫 |
| [`E01`](done/E01-host-bot-session-and-queue.md) | 已验收落 `main`（审查修复 `9f07950`） | Host 插件、Bot/主 Bot、四类 `SessionBinding`、整 Turn 冻结、跨存储投递对账、队列/Steer/`Stop (keepInbox)` 与生命周期协调 |
| [`E02`](done/E02-background-work-worker-fork-and-recovery.md) | 已验收落 `main`（2026-11-20，148 精确产物、35 文件 / 305 测试全过） | `WorkItem`/`Attempt`、唯一执行租约与重启对账（最多 3 次不叠乘重试）、公共无 Alaya `Worker`、同身份 `Fork` 与「待处理」投影 |
| [`E03`](done/E03-room-collaboration-and-context-sync.md) | 当前阶段验收落 `main`（2026-11-20，41 文件 / 362 测试全过；3.4 留至晚期 `E04`） | Room 成员与 `Coordinator` 原子交接、无 `@`/多 `@` 逐收件 `Delivery`、正式流 `seq` 原位流式、按 `(messageId, version)` 已读与追加更正 |
| [`E05`](done/E05-visual-tokens-shell-nav-and-onboarding.md) | 前端阶段验收落 `main`（2026-11-21；Alaya 导入/记忆替真留至晚期 `E04`） | 薄荷雾 Token、离线 OFL 字体与 GFS Didot 艺术字、锁定油画微缩天象光球、三栏壳层与左栏重做、中央流/隐藏分支细轨/液态毛玻璃 Composer、伴侣卡连接器+`440px` IDE 工作台、个人中心 4 Tab 壳层与创建/导入向导 UI |

> **上游基线摘要：** `DSH` 锁定提交 `39163dd30f703a79079e2d2446545cff3c453738`（MIT，精确本地源码构建产物见 `pins.json` / `NOTICE`）；`Alaya` 仅作只读源码候选记录（`469e1908d1a9c6e8df101765d457c1a0dcc3a549`，AGPL-3.0-only，未安装/运行，待晚期 `E04` 重新锁定）；历史一次浏览器 401 根因仍记为 `NOT_VERIFIED`。

---

## 3. 活动任务卡索引（Active Cards）

| 顺位 | 卡片 | 轨道 | 权威架构与 UI 分区映射 | 前置依赖 | 当前状态与下一步 |
| --- | --- | --- | --- | --- | --- |
| 1 | [`E06`](E06-chat-composer-right-panel-and-work-lanes.md) | 前端 UI | [`Zone 02`](../ui-ux/zones/02-center-chat-and-identity.md) · [`Zone 03`](../ui-ux/zones/03-right-panel-and-work-tracks.md) · [`Zone 04`](../ui-ux/zones/04-composer-and-queue.md) · [`Zone 05`](../ui-ux/zones/05-room-collaboration.md) · [`架构 §3.1–3.3`](../specs/core-architecture.md#31-分域状态合同) | `E00`–`E03`, `E05` | 中央四视图与过程折叠、共享迁移身份块、Composer/队列/IME、右栏伴侣卡与工作台、Room 协作逐条接真 `E01`–`E03` |
| 2 | [`E07`](E07-controlled-rich-ui-and-context-memory-surfaces.md) | 前端 + Host | [`Zone 02 §2–3`](../ui-ux/zones/02-center-chat-and-identity.md#2-身份块迁移与-记忆-浮层) · [`Zone 04 §1`](../ui-ux/zones/04-composer-and-queue.md#1-context-用量环与真实快照明细) · [`架构 §6.1`](../specs/core-architecture.md#61-请求上下文接口与证据) · [`Alaya §2–3`](../specs/alaya-memory-and-source-contract.md#2-botroom-与委派的访问边界) | `E00`–`E03`, `E05`, `E06` | 受控白名单富组件（`Native`+`PTC`、`Preparing` 门禁、`{{ui:key}}`、原作者提交与划词引用）、记忆浮层与 Context 环（Alaya 明细先走 `mock_unwired`） |
| 3 | [`E08`](E08-personal-center-memory-graph-and-lifecycle-closeout.md) | 前端管理与阶段收口 | [`Zone 06 §2–5`](../ui-ux/zones/06-profile-memory-and-settings.md#2-个人中心用量分析与模型连接) · [`架构 §9`](../specs/core-architecture.md#9-权限归档与数据安全) · [`Alaya §5`](../specs/alaya-memory-and-source-contract.md#5-归档永久删除与恢复) | `E05`–`E07`, `E01`–`E03` | 个人中心四 Tab（总览/用量/记忆图谱/模型连接）接真、全局与 Bot Skill 设置、归档交接与永久删除墓碑 UI、前端阶段组合回归 |
| 4（最后） | [`E04`](E04-alaya-integration-acl-and-import-pipeline.md) | 记忆与导入 + 总验收 | [`Alaya 合同全文`](../specs/alaya-memory-and-source-contract.md) · [`架构 §6.1`](../specs/core-architecture.md#61-请求上下文接口与证据) · [`Zone 02`](../ui-ux/zones/02-center-chat-and-identity.md) · [`Zone 04`](../ui-ux/zones/04-composer-and-queue.md) · [`Zone 05`](../ui-ux/zones/05-room-collaboration.md) · [`Zone 06`](../ui-ux/zones/06-profile-memory-and-settings.md) | `E01`–`E03` + `E05`–`E08` 全完 | 排在全部前端阶段完成后：重新锁版 Alaya、真实封装工具与撤权防重放、增量脱敏导入、E03 3.4 联合验收与 [`4.6 / §5 全产品去 Mock 总验收`](E04-alaya-integration-acl-and-import-pipeline.md#5-全产品最终关闭门禁原-e08-总验收46-执行) |

---

## 4. 模型编排与并行协作规则（2026-11-20 更新）

| 角色层级 | 模型与 Provider 配置 | 职责与边界 |
| --- | --- | --- |
| **主协调与集成** | 当前主线程（Gemini 4 Neon High） | 任务拆解、契约护栏、隔离 worktree 调度、分支集成、主检出门禁与用户同步 |
| **前端主力实施** | `antigravity` → `gemini-4-neon` (`thought_level: high`) | `E05`–`E08` 主线前端组件、DSH Slot 适配、Token/光球/工作台/富组件与个人中心落地 |
| **前端设计共创与 UI 精修** | `cursor` → `claude-opus-5-5` (`effort: high`) | 开工前对齐前端设计方案；主体完工后负责视觉层级、动效、状态反馈与微交互精修 |
| **全量验证与常规后端** | `pi` → `xai/grok-4.6` (`thinking: xhigh`)；`antigravity_2` → `gemini-4-hydrogen` (`thought_level: high`) | 同步执行全量 `pnpm build && TMPDIR=/tmp pnpm check` 验证、规范/源码长上下文核查与常规切片 |
| **核心并发与独立 Review** | `codex` → `gpt-6.2-sol` / `gpt-6.2-astra` (`reasoningEffort: high`) | 复杂并发/一致性核心修复与独立代码/协议审查（严守写审分离、防过度防御性编程） |

- **严格守约：** 仅使用上述授权 Provider/模型组合，不可用时如实报告，不擅自切换。
- **隔离工作区：** 并行写代码使用 `delegate_task` 的 `isolation: "worktree"`（或 `.worktrees/<task>`），新 worktree 先跑 `codegraph init -i` 绝不跨树借用索引；**严禁**在 `.do-it/tmp/` 下放仓库副本。
- **单卡单提交收口（Single-Commit Closeout）：** 每张卡完成定向测试、独立审查与全量验证（`pnpm build && TMPDIR=/tmp pnpm check`）后，归档至 `done/` 并作为**单个干净 commit** 合入 `main`，清理临时 worktree 与分支；**未经用户明确授权绝不 `git push`、建 PR 或发起付费模型调用**。
- **命名红线：** 源码、文件、类型与测试按领域职责命名，严禁把 `E00`–`E08` 编号或 `.do-it/` 路径写入产品源码（由 `node scripts/check-structure.mjs` 强制守卫）。

---

## 5. 范围门禁、核心红线与状态区分

- **四类规范状态：** 严格区分 **Confirmed（已确认）**、**Engineering Default（工程默认）**、**Candidate（候选）** 与 **`NOT_VERIFIED`（待核）**；分域状态契约以 [`core-architecture.md §3.1`](../specs/core-architecture.md#31-分域状态合同) 为唯一权威，严禁将 `model_unavailable`、`zero_memory_formed` 或 `mock_unwired` 塞进全局 `TurnState`。
- **首版范围门禁：**
  - **必交闭环：** 持久 Bot `Main`、多人 `Room`（无 `@`/多 `@` 与按需去重同步）、公共只读无 Alaya `Worker`、同身份 `Fork`、受控富组件核心集、个人中心四 Tab、`Codex CLI`/`Claude Code` 脱敏增量导入、Alaya 真实 ACL/撤权防重放/纠错、恢复/停止/归档/永久删除。
  - **成本评估项（`E04` 锁版后拍板，未接通不画假按钮）：** ① 手动记住（`user_seed`）、② 软移除记忆（`retire`）、③ 来源授权管理界面（`grants`）。**服务端私密隔离与撤权属于系统不变量，不可后置。**
  - **明确后置（零代码、零假按钮）：** 完整 `Rewind`、同位置 `1/n` 多版本、通用重新生成与文件 rollback、费用预算/阈值墙、CPA 多账号调度/自动故障切换、右栏文件树拖拽进聊天、独立开机 Dashboard、常驻第四列、深色模式、浏览器自动化、外部渠道、跨设备与 Windows/WSL。
- **七条不可越界红线：**
  1. **三层权威不越界：** 复用 `DSH` Agent Loop/Session/Inbox/Client UI Slot 与 `Alaya` 记忆引擎；若看似需大改 `DSH` 核心引擎，立即停下报告缺口与扩展替代方案。
  2. **前后端同端口并行，Mock 显式标明：** 未接线适配器持续展示 `mock_unwired`，组件零硬编码假业务状态；前端阶段完成不等于首版完成，正式首版承诺路径零残留 Mock。
  3. **可信 Host 鉴权与撤权防重放：** `sessionId`/`author_ref`/Prompt/同伴转述不是凭据；`Room` 强制 `(Bot 可读) ∩ (Room 可交付)`，撤权须同步拦截旧 `Session` 历史重放；发送接受冻结整 Turn 配置（`§3.3`），`claim` 与发布前重验实时权限。
  4. **对象边界不混淆：** `Room` 绝不做成单 Lead 会话、不用 `max(readSeq)` 判已读、不原位编辑已提交消息；公共 `Worker` 只读无 Alaya；删 Bot 不删用户导入源，Room 历史保留为「已删除」墓碑。
  5. **富表达安全：** `Preparing` 半截工具参数零副作用；禁止模型任意 HTML/JS/递归树与前端越权读盘。
  6. **许可红线：** `Leibox` 无代码/素材/GSAP 分发授权，严禁复制；所有采用的开源包与 OFL 字体须登记于 `NOTICE`（若实质复用 T3 Code 须保留 `Copyright (c) 2026 T3 Tools Inc.` 与 MIT 文本）。
  7. **测试隔离：** 仓库自动化测试默认 100% **Provider-free & User-data-free**（零真实计费请求，零读取真实 `~/.codex`、`~/.claude` 或 `.env`）。

---

## 6. 验证门禁与首版完成判据（Done Means）

- **每切片/每卡必跑门禁：** `git diff --check`、`node scripts/check-structure.mjs`、受影响定向测试（含真实 SQLite / Cordis / Loopback / 临时目录夹具的成功 + 拒绝/撤权/恢复双路径）；集成前由验证子代理运行全量 **`pnpm build && TMPDIR=/tmp pnpm check`**；UI 变动须经真实浏览器验证空态/加载/未就绪/拒权/停止保队列/合法 0 记忆/窄窗覆盖/键盘 Esc 焦点回收/中文 IME 防误发与 `prefers-reduced-motion`。
- **前端阶段完成（`E05`–`E08`）：** 各卡前端判据与已就绪 `DSH`/`Host` 真路径全过；Alaya 与 `§6.1` 未接线缺口仅走同端口 `mock_unwired` 适配器，生产未接线动作不可用。
- **首版总验收（`E04 4.6` 关闭，当前未满足）：** 在单一集成版本上零残留 Mock 跑通全部核心闭环、ACL/撤权防重放、并发/停止/崩溃租约恢复、Mint Mist 视觉/无障碍/`NOTICE` 许可核验、3 项治理成本评估落定，以及干净主检出全量工程门禁绿灯（细则见 [`E04 §5`](E04-alaya-integration-acl-and-import-pipeline.md#5-全产品最终关闭门禁原-e08-总验收46-执行)）。

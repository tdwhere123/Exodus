# 本轮研究依据与边界（历史研究快照）

> **时效提示**：本文件记录的是 `2026-12-01`（基线 `f222ee157`）与 `2026-12-04`（基线 `b4e41ff0a`）两轮阶段调研快照，其中 `§7` 盘点的桌面端主干缺口大多已随 PR #43（`3174bbe82`）合入 `main`。当前最新源码分布、架构整理/减码/提速计划与剩余未验项请以 [plans/README.md](plans/README.md)、[plans/p1-p2-baseline.md](plans/p1-p2-baseline.md) 和 [plans/legacy-issues.md](plans/legacy-issues.md) 为准。

日期：2026-12-01。Exodus 代码基线：[`f222ee157e34681ba16c87c51320aac2b3f4c09d`](https://github.com/tdwhere123/Exodus/tree/f222ee157e34681ba16c87c51320aac2b3f4c09d)（当时 `main` 生产源码快照）。do-it 对照基线为 `412d6a49f78cb35ab0e4f6320da633487c736e6e`（0.19.2），继续负责通用工作流程；前端 skill 只补 Exodus 的前端工程、组件设计和页面执行约束。

本文件汇总静态源码核查事实、外部参考与未验证边界。规划期尚未执行应用测试/构建、运行 Pi、打开真实页面或进行性能采样；`源码确认`、`待验证候选`、`历史实测` 严格分开标注，静态研究结论不替代各切片执行时的运行验收。

## 1. 已完成的工作

原 `plans/README.md:7–9` 确认一期前后端 38 张卡（B0–B17 与 F0/F0R/F1/F2）封板，原卡归档在 Git `9a9eb764`；其后人格/随机认知种子/系统提示词调整已完成。`plans/acceptance.md:20–56` 的 S01–S37 有通过或已关闭记录；S37 覆盖 Pi 1.7.0 和 Bot 主动历史查阅的后端只读 MCP、前端搜索/分页/上下文/跳转。

后续任务不能再命名为“实现一期架构”“升级 Pi 1.7”“引入历史搜索”“接入 Compiler”“建立 KeepAlive/Overlay/虚拟列表”。旧 B13 review 的行数、模块结构、消费者数和未验证状态均需对照后续 B13R1/B13R2/B17/F1/F2/S37，不应批量变成新问题。

历史验收按原提交归属：例如 B13 S33 为 `1d8bf10d`，S37 引用升级 `de7793fe`、后端 `b7919a19`、前端 `4da63ae2` 与 `94328a0e` / `264b9e80` 修复。它们不能冒充本次或安装后 HEAD 的新 PASS。

## 2. 前端检查结果

| 发现                                       | 证据（当前源码基线）                                                                                                                                                                                                                                                           | 结论与去向                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Web 状态层仍残留 `legacy-ade` 与双轨投影   | `state/orchestration.ts:1`、`state/threads.ts:13–14` 仍导入 `@exodus/client-runtime/legacy-ade/{thread-shell,thread-controls}`（`no-target-imports-legacy` 漏加 `apps/web/src/**`），`state/` 共 36 个混合文件被 14 处视图消费                                                 | 源码确认的底层架构债，由 FE-01 优先清零并锁入结构守卫棘轮                                                                        |
| 启动外观三管并跑与顶层 `components/` 残留  | `appInit.tsx:6–58` 同时跑旧 `startClientAppearance`、`useTheme` 并反向从 `domains/settings` 导入外观恢复；顶层 `components/` 仍有 32 文件 / 4,876 行挂在 `__root.tsx` 与认证路由                                                                                               | 源码确认的底层边界混乱，由 FE-02 收口单一外观权威并归拢宿主/连接/认证边界                                                        |
| 顶层分裂内核、`git/core` 重影与杂物桶目录  | `markdown`（2,395 行）、`terminal`（4,951 行）、`speech`（745 行）、`browser`（552 行）与 `domains/*` 分裂；`domains/git/core`（18 文件）与 `diff-surface` 重叠；`lib/`（3,369 行 / 63 引用）与 `hooks/`（2,287 行 / 27 引用）充当兜底杂物间                                   | 源码确认的架构碎片化，由 FE-03 合并同域内核、清理冗余分支并收紧目录守卫                                                          |
| Shell 混写业务与 `Connected*` 三明治双层壳 | `shell/ConnectedConversationWorkspace.tsx:94–97,192–331,394–462,512–639` 混写多项领域动作；`domains/{room,fork,automation,worker,settings}/connected/*-connected.css`（约 940 行）在纯组件外二次套顶栏/状态条/边框                                                             | FE-04 抽薄 `shell/` 与 `Connected*` 接线层，消除双层壳并确立请求/资源槽位                                                        |
| 长会话与多保活视图成本                     | `ConnectedConversationTimeline.tsx:70–84`、`useTimelineWindow.ts:40–55` 按全部 binding 派生 detail；`KeepAliveViewHost.tsx:214–229` 扫描后代收集滚动位置                                                                                                                       | FE-05 在底层重构完成后实测冷启动、可输入、1000+历史、流式+多视图性能基线并收敛实证热点                                           |
| 北极星样板自身精致度不足且与真组件脱节     | `gallery/specimen/*`（47 文件 / 10,736 行）既存在审美/留白/比例仍待拔高的问题，又包含 `SpecimenComposer`、`SpecimenFilesExplorer` 等私造 mock 控件与重复 CSS，导致样板与生产双轨漂移                                                                                           | Stage 2 先做 FE-06 北极星诊断与高标准重塑拍板、FE-07 升级 `ui/` 底座，再由 FE-08 完成北极星「真组件同源化」定标                  |
| 模型配置无法登录且 UI 简陋失真             | `PiDriver.create`（`packages/providers/pi/src/server/driver.ts:220–254`）未实现 `auth` 控制器，`ProviderAuthService.ts:82` 抛遗留 `"does not support sign-in in T3 Code"`；Web 端 `ProviderModelsAccordion.tsx` 将整个 Pi 压成单行，弹窗仅剩无用 `Enable provider` 开关        | 实锤阻塞级缺口：后端由 BE-07 接入 Pi 1.7.0 `pi auth` 与受管 `models.json`，前端由 FE-06/08 重塑 UX 并由 FE-09 完成登录与配置闭环 |
| Web Secret/Link 缺少操作入口               | `packages/contracts/src/execution/engine/v2/v2TurnItems.ts:136–201,399–405` 有两类；`apps/web/src/domains/conversation/timeline/TimelineRow.tsx:336–362`、`TimelineRuntimeRequestCard.tsx:413–437` 仅 approval/user_input 专门操作；现有 client-runtime 有独立 secret/link API | 源码确认的接线缺口，在架构与 `ui/` 升级后由 FE-10（Secret）与 FE-11（Link）一次性闭环                                            |
| secondary 视图未形成完整产品闭环           | `space/exodusViewManifests.ts:185–235` 默认关闭；`domains/environment/secondary/{PullRequestResourceView,IssueResourceView,WorkflowResourceView}.tsx` 主要是 metadata/引用；`DeviceResourceView.tsx:13–61` 是空控制 callback 与 metadata adapter                               | PR 只读闭环由 FE-12 落地；Issue/Workflow/Device 保留具体后置条件。默认关闭不等于已启用功能故障，Gallery 样例不等于生产接线       |
| reduced-motion 的命令式滚动                | `ConversationTimelineContent.tsx:323–329` 使用 animated:true；Gallery MotionConfig 不能证明该滚动自动服从偏好                                                                                                                                                                  | FE-15 在真实浏览器下验证 Room 搜索滚动，有复现即修                                                                               |

已存在的保护不能删：Compiler（`vite.config.ts:390`）、Base UI portal（menu/popover/dialog）、KeepAlive 的 DOM 身份/scroll/inert/禁用不加载（`KeepAliveViewHost.tsx:238–384`）、LegendList（`ConversationTimelineContent.tsx:523–599`）、流式文本 selector（`client-runtime/.../threadDetail.ts:320–343,393–416`）、visible refresh gate（`useTimelineWindow.ts:203–227`）、共享 runtime stream（`protocol/projection/subscriptions.ts:144–154`）、发送快照与 unknown/same-requestId 恢复（`composerSubmission.ts:173–320`）。

已读测试仅确认测试意图，未执行：`apps/web/test/shell/ConnectedConversationWorkspace.test.tsx`、`test/space/SpaceWorkspace.browser.test.tsx`、`test/domains/conversation/timeline/TimelineRuntimeRequestCard.test.tsx`、`test/reactCompilerCoverage.test.ts`。后续按改动选取已有测试，不把源码存在写成运行通过。

源码入口：[Web 请求分发](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/apps/web/src/domains/conversation/timeline/TimelineRow.tsx#L336-L362)、[shell 行为](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/apps/web/src/shell/ConnectedConversationWorkspace.tsx#L192-L331)、[PR view](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/apps/web/src/domains/environment/secondary/PullRequestResourceView.tsx#L17-L81)。

## 3. 后端检查结果

| 发现                             | 当前证据                                                                                                                                                                                                                                                                                                                                                                | 去向与限制                                                                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EventSink 共享扇出仍 unbounded   | `EventSink.ts` 的 `liveEvents` / `liveEventsByType` 仍是 `PubSub.unbounded`（发布不阻塞提交）。RPC `streamStoredEventsFrom` 默认 `bounded: true` 溢出失败；默认 `stream` / `streamDomainEvents` / reactions 与 `ProviderContinuationService`（`bounded: false`）溢出后按已投递序号 durable resync。实测见 `EventSink.backpressure.test.ts`。                            | **BE-01 已收口**：禁止把共享 PubSub 改成阻塞队列；禁止静默丢事件。WS overflow-fail 仍走 `bounded: true`。                                                                         |
| native schedule 退场仍有源码残余 | 生产 `src/` 无 `INSERT INTO scheduled_tasks`。残留读者：`observationRecovery.ts` 存量 `["scheduled-task",…]` 订阅、`observationStore.independentScheduleMatches`、`botLifecycleParticipants` **DELETE**、`storageCleanup` **SELECT** 启用行决定 scratch 保留（不是 DELETE）、webhook FK。基线 DDL 仍在 `001_EngineBaselineV2.ts:516–598`。                              | **BE-02 兼容表保留**：不 DROP、不 squash `001`。恢复路径对缺失/禁用 leftover 行 `denied_auth`。**不要把整卡标通过**：真实用户升级库存量行仍 **NOT_VERIFIED**。                    |
| 宿主信号由 relay runtime 注册    | `ManagedEndpointRuntime` `prependListener` SIGINT/SIGTERM 钉 `shutdownSignalReceived`，Scope finalizer 在 `applyConfig(null)` 前同样置位。隔离进程假 spawner 覆盖 JS 监听顺序；Linux `real-group-exit` 是同进程组 smoke（PGID 必须为正整数且等于 detached fixture PID，才发 group SIGTERM）。`prependListener` **不能**关闭 native waitpid-before-parent-SIGTERM 窗口。 | **BE-03 生产修复保留**。native waitpid 窗口仍 **NOT_VERIFIED**。Windows 真 IPC/服务 launcher 仍 **NOT_VERIFIED**。                                                                |
| IdleCompaction 进程内时钟        | Service 把等待钉在单调时钟（`idleCompactionNowMs`）；`IdleCompactionSession.compact` 用同一 `nowMs` 对照 `cacheExpiresAtMs`，不再读 `DateTime.now`。墙钟只用于首次观察与重启对账。                                                                                                                                                                                      | **BE-04 已收口**。Pi 压缩算法未改。                                                                                                                                               |
| 资源准入已有完整机制             | 测量记录必须带 SHA 与复现命令。`resourceAdmission.measurement.test.ts` 用 live 时钟量 light/FIFO/排队中 light 与样本恢复墙钟，禁止 `return 1000` 锁死 1003ms。生产准入代码未改。RSS 报 start/end 与 checkpoint high-water（抽点，不是峰值 profiler）。SHA `71e2c34f253069c41f5dc8d3d41f6823e18f120a`：start/end RSS 215.6→256.4 MB，样本恢复 1007ms。                   | **BE-05 不改生产**。复现 `vp test run apps/server/test/host/admission/resourceAdmission.measurement.test.ts`。GPU/磁盘/API 仍后置。Windows/macOS/cgroup 硬强制 **NOT_VERIFIED**。 |
| Room 路由与可靠性分层已存在      | `apps/server/src/conversation/room/routing/roomRouting.ts:13–32` 很薄；`admission/roomAdmission.ts:169–282,360–481` 冻结与原子接纳；`recovery/roomDeliveryReconciler.ts:71–147` 区分 accepted/rejected/absent/unknown                                                                                                                                                   | **BE-06 已收口（保留现状）**：见 [§6](#6-be-06-room-通信研究收口)。herdr 不是同语义 Room 协议；不替换、不局部借入、不开实施卡                                                     |

Pi 当前 `packages/providers/pi/src/server/session/runtime/sessionEventPump.ts:418–450,518–584` 已处理自动重试、压缩、settlement、stale connection 与串行 permit；`turnSettlement.ts:160–186` 区分中断/失败/完成。后端质量优化不能再叠一层重试，也不能因为本地适配收尾而让远端同时重写这条链路。

Workflow 文档检查发现：通用 DSL 接受的能力不等于 Exodus 正式 Worker adapter 支持。`WorkflowAgentThreads.ts:149–158` 拒绝 launch/outputSchema，220–235 要求负责 Bot 并拒绝 input.thread，163–177 使用独立无父会话 Worker；旧 skill 的 returns/thread 示例不成立。本包修正文档与样例；未来结构化结果/线程复用/独立 worktree 若确需支持，要另做正式 adapter 能力与回归任务，不能靠恢复示例宣称支持。

源码入口：[EventSink](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/apps/server/src/execution/engine/commit/EventSink.ts#L1051-L1093)、[schedule 残余](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/apps/server/src/automation/delivery/observationRecovery.ts#L416-L435)、[Room 对账](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/apps/server/src/conversation/room/recovery/roomDeliveryReconciler.ts#L71-L146)。

## 4. 外部前端 skill 与设计参考

本包采用原创整理与来源链接，没有整套复制外部 skill、风格口号或运行框架。

| 来源与固定提交                                                                                                                                             | 采用的方法                                                                             | 适配边界                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Emil skills](https://github.com/emilkowalski/skills/tree/cdc447ac47ade70daa931b5134a56f9ba0b26e95)，MIT                                                   | 按明确差异轴比较方案、独立原型选定后收敛、用压力数据破坏界面、动效按目的/频率/中断选择 | 不强制每次多案；不另建偏好库；现有 motion/身份/状态合同优先                                                    |
| [Impeccable](https://github.com/pbakaus/impeccable/tree/d0a9235405a0e7878f6dc674679806d580fd5d8e)，4.12.1，Apache-2.0                                      | 按界面用途和信息密度做设计判断，检查真实渲染与状态                                     | 不安装其 CLI/多宿主生成目录，不建立第二份 PRODUCT/DESIGN                                                       |
| [Vercel agent-skills](https://github.com/vercel-labs/agent-skills/tree/5a37a6329fbad3666c3207392a6a7c0110e92efb)                                           | 组件组合、避免无意义状态/boolean 组合、基于实际瓶颈做性能处理                          | composition-patterns frontmatter 标 MIT，但仓库根许可未确认；本包不按整仓 MIT 复制。Compiler 已启用，不堆 memo |
| [Anthropic frontend-design / skill-creator](https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba)，所读两目录各有 Apache-2.0 | 明确设计意图、文案和少量可辨识重点；用对照任务评估 skill 是否改善结果                  | 不照搬营销页表现，也不将某目录许可外推整仓                                                                     |

真实产品参考用于观察局部机制：[Linear](https://linear.app/)、[Things](https://culturedcode.com/things/)、[Raycast](https://www.raycast.com/)、[Rauno](https://rauno.me/)。比较重点是信息层级、密度、键盘/焦点、快捷操作和动效反馈，不要求 Exodus 长成这些产品，也不由观感推断其源码架构。

UI SDK、Open Vetta、Paseo、Theia、Dockview 等仍是按具体问题再研究的候选；本轮没有证明需要迁移现有组件体系。多 Bot 通信候选 `https://github.com/herdrdev/herdr` 已由 BE-06 固定 SHA 实读并收口：它是终端复用器，不是 Exodus Room 协议；**保留现状，无后续实施卡**（[§6](#6-be-06-room-通信研究收口)）。

## 5. 旧 reviews 的承接

原 `B13-architecture-decisions.md` 的活跃边界已经进入现行 product/architecture：共享事实与 Automation 分离、后台零 Main、真实授权与三权分立、持久回执/outbox、源读取/装配/发表三处重验、物理准入生命周期、单 binding Stop。保持正式规范为权威，不复制一套 reviews 规范。

旧架构评审执行边界矩阵中的 Workflow 特例也已显式迁入 architecture 与 workflow skill/doc：TS 模块在宿主服务进程中求值，Bot grant 仅覆盖注册且版本绑定的受限 capability，不能授权任意模块写入/导入/求值。它与正式 Worker 接纳是不同层的边界，不能因保留 loader 就默认有任意脚本沙盒。

原 `B13-deep-audit.md` 的 W0–W8、Q-R01–17 与历史 review 修复已完成，留 acceptance 与 Git。旧 C/L/H 轨道只把当前核查仍有依据的项带进 BE-01–BE-04，其余保留 backlog 待按真实需求核查，不重新标为欠债。

W4 DDL 是历史关闭决定。当前 `composition/startup/migrations/Migrations.ts:16–35` 注册 baseline 001–003 与 015–020；57–93 的历史冲突守卫、102–110 的外键检查仍是有效约束。不能依据旧“3 份基线”文字再次 squash 当前库。native schedules/PR babysitting 的完整退场已由 F1i/B17 完成，残余调查与重开整个退场是两回事。

旧历史的 NOT_VERIFIED 也要去重：B13 的 Rust/cargo 未运行已被 B13R1/R2 后续 20/20 覆盖；旧 F1a/F1b/F1f 不在当时后端验证范围，不能推导到今天仍未完成。Windows/macOS、移动真机、Electron/SEA、strace、live forge OAuth 等无新证据项仍未验证；S37 明列商业付费端点、Copilot 实际缓存保温、MCP stateless、交互终端 resume、强制 bash 临时文件失败未验证。

原材料固定历史：[架构决定](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/.do-it/reviews/B13-architecture-decisions.md)、[审计与后续候选](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/.do-it/reviews/B13-deep-audit.md)。删除工作树 reviews 不删除历史证据，也不保留旧计划作为第二份现行规范。

## 6. BE-06 Room 通信研究收口

日期：2026-12-01。对照基线 `f222ee157e34681ba16c87c51320aac2b3f4c09d`，随后 `main` HEAD `224d6599eba3f8a317aadcfae49c1a809b743d5e`。`apps/server/src/conversation/room/`、`packages/contracts/src/conversation/room/`、`packages/client-runtime/src/conversation/room/` 在两提交间 diff 为空；下列行号对两者均成立。产品合同见 [product.md D15–D17、D22、D27](specs/product.md)、[conversations.md §7](specs/conversations.md#7-room)、[architecture.md §§5/10/11](specs/architecture.md)。用户已确认：**保留现状，不新开实施卡**。

本环境未执行 Room 测试、构建或并发负载。下列为源码确认；运行结果另标。

### 6.1 权威数据流与状态消费者

未写目录的 Room 源文件均在 `apps/server/src/conversation/room/`。

```
用户发送
  → routing/roomRouting.ts:13–32（纯函数：无 Bot @ → Coordinator；@A @B → 仅被点名成员）
  → admission/roomAdmission.ts:451–481 admitRoomMessage
       112–128 同 requestId 回放；载荷哈希不同 → request_conflict
       138–154 loadRouting；462–470 按收件人准备 binding
  → CommandAdmission 单事务 commitRoomMessage:416–449
       307–357 一条 exodus_room_messages + 一条 exodus_source_refs
       360–414 每收件人一条 RecipientDelivery、冻结快照、一条 native.dispatch effect
  → 各成员 (roomId, botId, scopeProjectId) 线程 queue_after_active（admission/roomAdmission.ts:258）
  → recovery/roomDeliveryReconciler.ts:71–147 四态对账；unknown 不换新键盲派
  → OrchestrationEventStore 投影；timeline/roomHistoryQuery.ts 历史读取；packages/client-runtime/src/conversation/room/ 只跟服务端权威
```

| 状态                                                    | 所有者                                                              | 真实消费者                   | 是否可删                 |
| ------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------- | ------------------------ |
| `exodus_room_messages` + `exodus_source_refs`           | 接纳事务                                                            | 时间线、上下文装配、披露重验 | 否：单正式消息           |
| `exodus_recipient_deliveries`                           | 接纳 / 对账 / 重试                                                  | 派发、Stop/Cancel、投影      | 否：多收件人             |
| `orchestration_command_receipts`                        | `CommandAdmission`                                                  | 同键幂等、冲突               | 否                       |
| `orchestration_v2_effect_outbox`                        | 接纳 + reconciler                                                   | 原生派发与恢复               | 否；`unknown` 必须先对账 |
| `exodus_execution_bindings` / `exodus_current_bindings` | `apps/server/src/conversation/room/admission/roomMemberBindings.ts` | 每成员队列、Stop、项目 scope | 否：一人一 binding       |
| `exodus_execution_snapshots`                            | 接纳冻结                                                            | 派发、权限天花板             | 否                       |
| 流式 delta                                              | 发表路径                                                            | 仅 UI                        | 已不是其他成员正式上下文 |
| 未绑定 scratch 目录                                     | `discardUnboundRoomScratch`                                         | 接纳失败回滚                 | 已有清理，不是重复权威   |

路由层已经极薄。接纳与对账的复杂度服务于幂等、撤权与 `unknown` 恢复，不是无消费者间接层。

### 6.2 十个边界场景（源码确认）

| 场景                     | 结论                                                                                            | 证据                                                                                                                                                                                                                                                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 无 `@`                   | 只投活跃 Coordinator                                                                            | `apps/server/src/conversation/room/routing/roomRouting.ts:20–27`；`apps/server/test/conversation/room/routing/roomRouting.test.ts`「unmentioned message only to the coordinator」                                                                                                                                           |
| `@A @B`                  | 只投 A、B，不额外唤醒 Coordinator                                                               | `apps/server/src/conversation/room/routing/roomRouting.ts:29–32`；同上测试「distinct mentioned Bots」                                                                                                                                                                                                                       |
| A 忙、B 闲仍可入队并启动 | **规范与结构支持**（每成员独立 thread / effect / `queue_after_active`）；**本环境未做并发实测** | `.do-it/specs/conversations.md` §7「一人忙不锁整个 Room」；`apps/server/src/conversation/room/admission/roomAdmission.ts:258,360–414,436–447`。**NOT_VERIFIED**（见 6.5）                                                                                                                                                   |
| 单接收者失败             | 他人不受牵连                                                                                    | `apps/server/test/conversation/room/delivery/roomDelivery.test.ts`「acceptance and rejection independently」；`apps/server/test/conversation/room/admission/roomAdmission.test.ts`「retries only the rejected recipient」                                                                                                   |
| Coordinator 失效         | 无 `@` 失败；点名有效成员照常                                                                   | `apps/server/src/conversation/room/routing/roomRouting.ts:20–27,31–32`；`apps/server/test/conversation/room/routing/roomRouting.test.ts`「requires an active coordinator only when there are no Bot mentions」；`apps/server/test/conversation/room/admission/roomAdmission.test.ts`「rejects an inactive coordinator」     |
| 接纳后移除成员           | 停其活跃 Run、取消未完成 Delivery、标中断、阻断复用                                             | `apps/server/test/conversation/room/timeline/roomTimeline.test.ts`「interrupts removed member replies…」；`apps/server/src/conversation/room/recovery/roomDeliveryReconciler.ts:97–116` 成员不再活跃 → `cancelled`                                                                                                          |
| 原生回执丢失             | 标 `unknown`，不对账成功不重派                                                                  | `apps/server/test/conversation/room/delivery/roomDelivery.test.ts`「without a duplicate dispatch」；`apps/server/test/conversation/room/recovery/roomRecovery.test.ts`「unknown without resubmitting」；`apps/server/src/conversation/room/delivery/roomDeliveryCommands.ts:99–128` `unknown` 先对账                        |
| 重启恢复                 | 先对账 Delivery/effect，不把缺回执当可安全重发                                                  | `.do-it/specs/architecture.md` §11；`apps/server/test/conversation/room/recovery/roomCrashRecovery.integration.test.ts`；reconciler `processLost`                                                                                                                                                                           |
| 单 binding Stop          | 按 `roomId + botId + runId` 中断该成员 Run；点名他人 Run 拒绝                                   | `apps/server/src/conversation/room/delivery/roomDeliveryCommands.ts:389–424`；`apps/server/test/conversation/room/delivery/roomDelivery.test.ts`「rejects a stop request naming another member's active run」；D22                                                                                                          |
| 讨论项目 ≠ 执行准入      | 可无 grant 挂载；执行 scope 仅对有活 grant 的成员落入该项目                                     | D16；`apps/server/src/conversation/room/admission/roomMemberBindings.ts:67–70,109`；`apps/server/test/conversation/room/admission/roomAdmission.test.ts`「uses the Room project only for the recipient with a live grant」；`apps/server/test/conversation/room/crud/roomCrud.test.ts`「mounts … without BotProjectGrants」 |

同键幂等：`apps/server/src/conversation/room/admission/roomAdmission.ts:112–128,451–455` 与 `apps/server/test/conversation/room/admission/roomAdmission.test.ts` 同一 `requestId` 回放原回执、改载荷 `request_conflict`。一条用户消息对应单一 `sourceId`、多名 `RecipientDelivery`（同上测试「one official source, both delivery snapshots」）。

### 6.3 herdr 固定 SHA 对照

| 项       | 记录                                                                                                                                                                                                                          |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 仓库     | `https://github.com/herdrdev/herdr`                                                                                                                                                                                           |
| 固定提交 | [`e8d7d9705a7a2c89cef4dd42079379f05685af87`](https://github.com/herdrdev/herdr/commit/e8d7d9705a7a2c89cef4dd42079379f05685af87)（2026-11-19，`fix: retry interrupted handoff reads; reap pane shells in 500+ pane sessions`） |
| 许可证   | Apache-2.0（该 SHA 的 `LICENSE`）                                                                                                                                                                                             |
| 产品定位 | 「Terminal based agent runtime for coding agents」；README / `AGENTS.md`：PTY pane、detach/reattach、布局恢复；进程在机器重启后**不**存活                                                                                     |

herdr 提供终端复用、pane/PTY、agent 检测与 socket/CLI 驱动 pane（`src/pane.rs`、`src/pty/backend.rs`、`src/server/handoff.rs`）。在 Exodus Room 语义下：

| Exodus 场景                            | herdr 该 SHA                             | 结论                       |
| -------------------------------------- | ---------------------------------------- | -------------------------- |
| 身份与受众隔离、Coordinator / `@` 路由 | 未提供                                   | 终端 pane，不是 Bot 成员图 |
| 单正式消息 + 多 `RecipientDelivery`    | 未提供                                   | 无该领域对象               |
| SQLite 同键幂等与命令回执              | 未提供                                   |                            |
| `unknown` 对账且禁止盲重派             | 未提供                                   |                            |
| 乱序完成 / 部分失败按收件人            | 未提供                                   |                            |
| 单 binding Stop                        | 未提供                                   | pane 生命周期 ≠ D22        |
| 接纳后移出成员                         | 未提供                                   |                            |
| Room 讨论项目 ≠ `BotProjectGrant`      | 未提供                                   |                            |
| 成员忙闲与背压                         | pane busy/idle 展示，不是每 Bot 原生队列 | 不可替换 D15 执行模型      |
| 断线后恢复                             | 恢复布局/会话；原进程不存活              | 不是 outbox + 回执对账     |

不是同语义多收件人 Room 协议。

### 6.4 决策

**保留现状。** 不整体替换，不把 herdr 机制局部借入 Room 协议，不开「内部瘦身」实施卡。当前分层（薄路由 + 接纳冻结 + 四态对账）已覆盖 D15–D17、D22、D27；可删减项没有独立权威消费者。FE-15 仍只做前端旅程，不改后端 Room 协议。

### 6.5 NOT_VERIFIED

- 本环境未运行 `apps/server/test/conversation/room/**` 或任何 Room 集成/浏览器测试；上表测试路径只证明测试意图与源码分支，不证明本次 HEAD 实测 PASS。
- 「A 忙时，闲着的 B 仍可入队并启动」**没有并发测试**；仅有每成员独立 binding/effect 的结构证据。
- 未在本机克隆 herdr 或运行其测试；对照依据该固定 SHA 的 GitHub 源码与许可证。
- GitHub Actions 自 2026-11-08 常排队/取消；旧绿跑不能当作本 HEAD 证据。

## 7. 2026-12-04 源码全量核查、生产接线矩阵与架构盘点（基线 `b4e41ff0a`）

日期：2026-12-04。核查基线：`b4e41ff0a`（含 `FE-01–FE-18`、`BE-01–BE-07`、Pi 1.8.0 与 [Fix Phase 1 Production Wiring] 合入的全部 `R01–R15` 修复与补强提交 `334719573` / `b4e41ff0a`）。除下文标明由 `BE-08`（`54519d4f`）改写的单元格外，本节结论来自只读源码追踪；未运行构建、浏览器或真机测试。真实 Forge / Linear / 商业模型端点与真机仍为 **`NOT_VERIFIED`**。

### 7.1 Review v2（`R01–R15`）合入现状与剩余尾项

| 项        | 源码合入状态                                                                                                                                                                                                                                                                                                                                                                          | 剩余尾项与 `NOT_VERIFIED` 边界                                                                                                                                                                                                                                                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `R01–R11` | **已合入**（`ea7d2a7f3`、`78118d223`、`334719573`、`b4e41ff0a`）：统一 `frozenToolAdmission.ts`、共享 `managedBwrap.ts`、删 `roomWorkerDisclosure.ts` 并贯通 Worker 作者与负责 Bot、`workCompletion.ts` 结算与原 brief 保留、Fork 上下文、Timeline 附件与 Room 富内容/Secret/Link 卡、Composer Skills 同源去 `/side`、Room Automation 授权与迁移 `023` 持久事实水位、认证读错显式暴露 | `task_status` 已收敛为仅唤醒通道（`systemWakeSnapshot.ts` 是唯一写入方；开放工具上限时 `toolExposurePolicy.ts` 禁止，且不进入 `frozenToolAdmission.ts`）；`WorkCancel` 首次 stop 失败由 `workReconciler.ts` 重试到 attempt 终态（`workCancelConvergence.test.ts`）；真机 bwrap/Room 队列/浏览器 E2E 为 `NOT_VERIFIED`                                                                              |
| `R12–R15` | **已合入**（`6dd91de60`、`95f7235c5`、`fbaeb2e78`）：PR 审阅与写操作、Issue 14 项 RPC 与 Tracker 设置、Workflow 9 项运行/定义 RPC 与 Attention 待答问题、Device 11 项控制 RPC 与流交互均已落地                                                                                                                                                                                        | PR 缺 `generateReviewGuide`/`changeBreakdown`/`listStats`/`filterOptions` 且外层仍挂误导名 `PullRequestReadOnlyView.tsx`；Workflow 与 Device 在 `exodusViewManifests.ts:220,232` 仍 `defaultEnabled: false`，`workflows.start` 已有人类可信 WS RPC 与 `client-runtime` `startWorkflow`；Web 仍缺启动入口、空目录新建定义与回答可选 `reason`；真实 forge/Linear/iOS/Android 硬件均为 `NOT_VERIFIED` |

### 7.2 既有后端能力全量生产接线矩阵（255 WS RPC / 80 领域命令 / 95 MCP 工具）

| 能力域                                                    | 状态                    | 已接线（`CONNECTED`）                                                                                                        | 生产接线缺口（`WIRE_REQUIRED`）                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 内部/退役（`RETIRED_INTERNAL`）                                                                                                                                          | 归属卡           |
| --------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| **Voice / STT**                                           | `WIRE_REQUIRED`（重大） | 听写捕获与 4 个基础 `/api/voice/*` 端点（status/transcribe/cloud/prepare + `/api/voice/stream`）                             | 12/16 `/api/voice/*` 端点无 Web 调用（本地 22 款 `transcribe-cpp` GGUF 模型目录/下载/取消/删除/链接、GPU 加速、自动卸载超时、Cloud STT OpenAI/xAI/OpenRouter 密钥与模型、LLM 后处理）；`VoiceInputSetup.tsx`（342 行）未挂载；`createAppleSpeechVoiceInputPlatform` 0 调用                                                                                                                                                                                                            | —                                                                                                                                                                        | `FE-20`          |
| **Usage / 归因**                                          | `WIRE_REQUIRED`（重大） | `server.getUsageSummary` 渲染 7/30/90 天汇总与按模型/供应商统计                                                              | `exodus.usage.query`（`UsageAttribution.ts` 已实现按 Bot/Run/Attempt 归因）0 Web 调用，`ConnectedSettingsOverlay.tsx:431-436` 未传入 `byBot` 导致 UI 永远显示不可用；`server.refreshUsageRates` 0 调用                                                                                                                                                                                                                                                                                | `provider.consumeResetCredit`（仅 mobile）                                                                                                                               | `FE-21`          |
| **Git / Worktree / Forge / Clone**                        | `WIRE_REQUIRED`         | VCS 状态/分支/拉取/合并/樱桃摘/暂存/回退、提交图、Diff、Clone cancel/retry                                                   | `vcs.init`、`vcs.createWorktree`、`vcs.refreshBranch`、`review.getDiffFileContents`、`projectClone.start`（有 Toast 取消重试却无发起入口）、`sourceControl.{lookupRepository,publishRepository,signInStart/Wait/Cancel,appAccess,starred,star}` 均 0 Web 调用；`useGitWorkbench.ts:80-152` 硬编码 8 个工作副本槽位                                                                                                                                                                    | `git.resolvePullRequest`、`preparePullRequestThread`、`worktreeSetup.*`（mobile）                                                                                        | `FE-19`          |
| **Files / Projects / Space**                              | `WIRE_REQUIRED`         | 文件树、名搜索、读写增删、目录浏览、Diff、附件上传与受控资产读取                                                             | `projects.searchContents`、`projects.listIgnoredFiles`、`filesystem.getMetadata`、`workspace.{listFolders,scanFolders,addTaskFolderRepository}` 的 `client-runtime` 封装已在（`projectCommands.ts` 的 `searchContents` / `listIgnoredFiles`，`filesystem.ts` 的 `getMetadata` / `listFolders` / `scanFolders` / `addTaskFolderRepository`）；Web 仍未调用。`FileExplorerPreviewStage.tsx:279-332` 漏接 `video` 预览；`exodusViewManifests.ts` 缺 `artifact` 与 `observation` manifest | `projects.createFromThread`（`ScratchThreadPromotion`，仅 mobile Phase 2 删除）、`ensureScratch`/`createNew`                                                             | `FE-19`          |
| **Peer / SSH 环境**                                       | `WIRE_REQUIRED`         | `TimelineLinkRequestCard`、`TimelineSecretRequestCard`、`SshPasswordPromptDialog`、`client-runtime` 完整多环境/SSH/Peer 引擎 | `discoverSshHosts`、`connectSshEnvironment`、`peerLinks.{link,unlink,names,subscribeThread,threadHistoryPage,threadItem,pairLink}` 均 0 Web UI 调用；Settings 无 `linkedEnvironmentsEnabled` 开关；Web 壳层固定 `usePrimaryEnvironmentId()` 单宿主                                                                                                                                                                                                                                    | `POST /api/peer-link/client-pairing`、`linkThreadHttp.ts`（服务端间传输）                                                                                                | `BE-12`、`FE-22` |
| **HostResources / Diagnostics / Settings**                | `WIRE_REQUIRED`         | 实时资源快照、`physicalResource.subscribe`、存储清理、DB 空间回收、Google 本地 Profile、Provider 认证                        | `server.{getResourceTelemetryHistory,getProcessDiagnostics,getProcessResourceHistory,retryResourceTelemetry,signalProcess,getTraceDiagnostics,checkSecretSource,upsertKeybinding,removeKeybinding,updateServer,updateServerWithProgress,getNpmRelease}` 0 Web 调用；快捷键页为硬编码只读；`/api/auth/clients/revoke-others`、`/api/auth/connect-devices/revoke` 0 调用                                                                                                                | `server.{probe,getConfig,getSettings,reportClientActivity,commitDesktopUpdate}`                                                                                          | `FE-19`、`FE-21` |
| **Preview / PR / Issue / Workflow / Device**              | 局部 `WIRE_REQUIRED`    | R12–R15 与 Preview/Terminal 主链路已接                                                                                       | Preview 缺 `stopLocalServer`、`clearProfile`；PR 缺 `generateReviewGuide`、`changeBreakdown`、`listStats`/`filterOptions`；`workflows.start` 已有人类可信 WS RPC 与 `client-runtime` `startWorkflow`；Web 仍无启动入口、空目录新建与回答 `reason`；`workflow`/`device` manifest 默认关                                                                                                                                                                                                | `preview.reportStatus`、`pullRequests.{routing*,linkedThreads}`、`exodus_workflow` CLI-only                                                                              | `FE-19`          |
| **Bot / Room / Fork / Worker / Observation / Automation** | 基本 `CONNECTED`        | 76/80 Exodus 命令、投影、人格、历史、Room 富内容与请求卡、Automation CRUD/审批/报告                                          | `room.cancelDelivery`、`bot.setMain`、`exodus.observation.history`（`client-runtime` 已有 `createExodusObservationHistoryCommand`）、`exodus.richContent.replay` 0 Web 调用                                                                                                                                                                                                                                                                                                           | `scheduledTasks.*`（8 项退役存根，仅 mobile Phase 2）；`automation.setPaused`（已由 rule.pause/resume 取代）；16 项旧 `orchestration.*` 线程列表/Shell RPC（0 Web 消费） | `FE-19`、`FE-23` |

### 7.3 SSH、Peer/Linked Environments、跨主机本地假设与 Orca/Dots 对照

- **已有底座**：`@exodus/ssh`（`config.ts` OpenSSH 配置发现、`auth.ts` `SSH_ASKPASS`、`command.ts` ControlMaster、`tunnel.ts` 2,283 行远端拉起与 `-L` 隧道）、`@exodus/tailscale`（完整状态/Serve/HTTPS 探针）、`apps/server/src/host/connection/peer/`（`PeerLinks` SQLite + OAuth PKCE、`PeerMcpClient`、`PeerForwarding`、`PeerThreadRelay` SSE、`PeerClientPairing`、`RemoteDelegation`）。
- **现存阻断与本地假设**：
  1. `@exodus/ssh` 仅被 Electron Desktop 与服务端移动设备宿主消费，服务端普通执行链未接入；`tunnel.ts` 仍残留 `t3-<ver>` / `$T3_RUNTIME_DIR/t3` / `$HOME/.t3` 命名且 `CLI_RELEASE_DEFAULT_BASE_URL` 为空。
  2. `linkedEnvironmentsEnabled` 默认 `false`；`PeerForwarding.assertForwardable`（`PeerForwarding.ts:102-111`）明拒受保护 Exodus 执行；`toolExposurePolicy.ts:278-282` 禁用 `delegate_task`；旧 `RemoteDelegation` 明拒 `completionWake: "never"` 与 `isolation: "worktree"`。
  3. 核心域全部单机本地假设：`ExecutionBinding`、`ExecutionSnapshot`/`WorkspaceIdentity`（`RuntimePolicy.ts:68-82` 本地 `realPath`/`stat`）、`BotProjectGrant`（仅 `(bot_id, project_id)`）、`SourceAuthorization`、`WorkItem`/`WorkAttempt`（强制本地 `bindingId`/`childThreadId`）、`PiDriver`（本地进程/cgroup/bwrap）。
  4. Peer 链路目前无远端 `HostResources` 摘要、无远端文件/终端/Git 代理、无 Bot 自主选机目录工具。
- **外部参考取舍（Orca & Dots）**：
  - **Orca（`stablyai/orca`）**：借鉴其 SSH 首次自动引导远端守护进程（控制面本地、执行面常驻远端、笔记本休眠不断任务）、远端 Git worktree 隔离与自动端口转发预览隧道，以及移动端通过 Relay 分离控制面与帧拼接的思路；**不采用**其多侧聊（D08）与重复本地 CLI 总线。
  - **Dots / 多机 Agent 工作区模式**：借鉴其「主控节点持有人格/长期状态 → 经 Tailscale/SSH Mesh 调度专长工作节点 → 最小权限授权 + 写操作人工审批门 + 集中日志/产物回传」拓扑，收敛为 Exodus 的单协议 `PeerLinks` + `BotHostGrant` + 跨主机 `WorkItem`（绝不另建平行远端协议或容器编排器）。

### 7.4 环境感知、文件监听、外部认证与 Alaya 前置底座缺口

- **观察核心扩展缺口**：`packages/observation-core` 细腰完整，但服务端存在 4 处硬编码断点——`observationCollectors.ts:77-79,216-249`（硬编码 `polledKinds` 与 `switch`）、`observationLedgerCodec.ts:23-29`（仅 3 种标 `host_local`，新本机源会被误标 `external_untrusted`）、`observationRecovery.ts:64-67`（硬编码 `[pullRequest, issue]` 轮询重启策略）、`automationRuleActivation.ts:167,190`（原始字符串比较而非 canonical kind）；另 `exodus_observation_correlations` 表从未被 `ObservationFactSinkLive` 写入，`AutomationEditorTriggerFields.tsx` 与 `grantAndSubscriptionCommands.ts` 硬编码 6 种源且写死 `"default"` `credentialScopeKey`/`filterDigest`。
- **文件变化**：仓库已含原生 Rust 递归监听 `@ff-labs/fff-node`（`0.11.0`，当前私用于 `WorkspaceSearchIndex.ts:1070-1092`，15m 闲置回收）及 `IgnorePatterns.ts`；缺少订阅级持久监听、去抖合桶、离线基线对账、自写归因与 `WorkspaceFileSystem.writeFile` 原子 CAS。
- **外部认证与 HTTP/XML**：可复用 `ServerSecretStore`、`SettingsSecretValue`（含 1Password）、`SecretRequests`、`GoogleProfileAuth`（PKCE loopback，但当前仅 `openid email profile` 且不落盘 token）、`CliTokenManager`（`refresh_token` 轮换）、`outboundHttp.ts` 与生产依赖 `saxes`（RSS/Atom/CalDAV XML）。缺少共享 SSRF/私网拦截、多账号 OAuth2 Token Manager、外部账号连接注册表与轻量短连接 IMAP 能力。
- **Alaya 前置合同实测级缺口（须在 `BE-10` 一次锁死）**：
  1. `exodus_source_refs` 无 `updated_at` 与单调 `change_seq`，`FormalSourceCatalog` 游标把全量 `sourceId` Map 塞入 SQLite `json_each` 呈 O(N) 膨胀，且目录项缺失 `digest`/`publicationStatus`/`author`/`locator`/`metadata`；
  2. Main 助手回复（`main-reply:*`）提交时不落 `exodus_source_refs`（仅压缩/交接/Fork 懒回填），且 Main 用户消息在项目段仍写死 `bot_private`；
  3. 多模态附件（`managed_attachment`）零生产写入方，`SourceResourceMetadata` 缺 `filename`/`sha256`/`parentSourceId`/媒体维度；
  4. 墓碑仅覆盖 Bot 删除（`tombstoneFormalSource` 零调用），缺 Project/Room/线程/观察/附件删除传播；
  5. 正文读取分散在 3 处且零 `work_artifact` 读取器、零二进制/媒体读取口；`ExperiencePort` 失败当前会直接拒绝整轮对话（`experienceContext.ts:100`）。

### 7.5 Space、人机协作、桌面壳层与外围能力现状

- **Space 与协作**：已有 `SpaceLayout` v2（最多 2 栏资源格）、液体吸附 7 区拖拽、`KeepAliveViewHost`、服务端浏览器 `SessionControl.ts`（`owner`/`epoch`/抢占完整）；缺递归分屏树、窗内浮窗、`SpaceLayout` 服务端持久化、悬浮 Composer、划词浮动操作条、每文件服务端写者租约与 `WorkspaceFileSystem` 原子 CAS（当前为项目级猜测 + 客户端竞态 preflight）、Electron 多窗口/独立弹窗/系统托盘/全局快捷键（当前 `ElectronWindow.ts` 为单 `mainWindowRef`）。
- **外围能力**：
  - **Voice**：STT 后端极完整（22 款本地 `transcribe-cpp` + Cloud + Apple Speech + LLM 后处理），Web 接线严重不全；TTS / Bot 声线 / 语音对讲全栈缺失。
  - **Resources & Usage**：原生 `t3-resource-monitor`、`HostResources`、`resourceAdmission`（硬编码 2 GiB 水位 / 1 槽位；disk/gpu 为 `"unknown"`）、`UsageAttribution` 均已存在；`observationClaim.ts:258` 当前拒绝所有非空 `maxCostUnitsPerWindow`；前端缺 Bot 归因接线、预算台与资源历史/进程面板。
  - **通用编辑与转换**：只读预览极强（`@pierre/diffs`、Markdown、Mermaid、CSV、图片+HEIC/TIFF、PDF、`@betteroffice/{docx,xlsx,pptx}`、ODF/RTF/EPUB/ipynb、SQLite、Zip），但编辑仅限裸 `<textarea>`（无语法高亮/富文/表格编辑），缺 `video` 预览分派，无用户态格式转换。
  - **数据备份恢复**：全栈空白（`exodus doctor` 仅做清理/VACUUM）；状态分散于 `statev2.sqlite`、`persona/`、`attachments/`、`avatars/`、`workflows/`、`settings/keybindings/themes`、`secrets/*.bin`、OS keyring、`pi/agent/` 与浏览器 `localStorage`（Space/草稿）。
  - **多平台发行**：`build-desktop-artifact.ts`、Node SEA、npm launcher、安装脚本与 6 目标 CI 矩阵俱在，但 `EXODUS_DISABLE_AUTO_UPDATE` 默认 `true`、`publish = null`、安装/更新脚本无默认镜像、CI 依赖私有 `blacksmith-*` runner 与 Clerk/Relay 配置，且残留 `t3`/`t3.exe`/`t3-resource-monitor`/`$HOME/.t3` 命名。

### 7.6 工程质量、常驻服务、内存热点与独立专项底座盘点

- **常驻服务与内存**：启动时共拉起 **21 个周期轮询/维护循环 + 20+ 事件订阅 Fiber + 5 个常驻 `fs.watch` + 1 个原生遥测子进程**。关键热点：① `HeapAttribution.ts:41-105` 在**每个 Span 起止**同步调 `v8.getHeapStatistics()` 并跑 1s 循环；② 6 个独立 1h/6h 清理循环未合并；③ 无云配置时仍启动 `AgentAwarenessRelay`（1s/5s）与 `ConnectReachability`（5m）以及空载旧 ADE 1m 扫盘 Reactor；④ `TerminalHistory` 默认 `8 MB × 128 = 1 GB` 理论非活跃内存上限，及 20 处 `PubSub.unbounded` / 10 处 `Queue.unbounded`（含 `liveBuffer`、`workspaceRescans`、`commandQueue`）。
- **结构守卫与 `legacy-ade`**：`disallowedImports`（27 条）、`directoryRanks`（11 级 DAG）与核心包 `cycles` 均保持 **0 例外**；剩余 `legacy-ade`（服务端 `ScratchThreadPromotion.ts`、契约 `scheduledTask.ts`、`client-runtime` 5 子路径 29 文件 + 8 个 `scheduledTask*` atoms）在 `apps/web` 与 `apps/desktop` 均为 **0 消费**，唯一活消费者为待重构的 `apps/mobile`（63 处引用）。
- **独立专项 1 底座（`infra/relay/` + `apps/mobile/`）**：`infra/relay/` 为 Cloudflare Workers + PlanetScale Postgres + Hyperdrive + Tunnels + Queues + Durable Objects (`HookInboxObject`) + Axiom 控制面，硬耦合 `@clerk/backend` 与 `T3CodeRelay`/`T3ChatAccounts`；`apps/mobile/` 含 **12 个高价值原生模块**（WebSocket、P-256 DPoP、富文本 Composer、本地/系统语音、Android 通知、Preview 隧道、终端、语法高亮、Diff、源码文本、Widget）、QR 配对、APNs/FCM、Live Activity 与平板折叠屏适配，但产品层为 **0 Exodus 域导入**的 60+ 路由旧 T3 ADE 壳及 `pingdotgg`/`T3 Code`/Clerk 耦合。

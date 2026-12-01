# 本轮研究依据与边界

日期：2026-12-01。Exodus 固定源码：[`f222ee157e34681ba16c87c51320aac2b3f4c09d`](https://github.com/tdwhere123/Exodus/tree/f222ee157e34681ba16c87c51320aac2b3f4c09d)。所有下述行号指该提交；本地安装时须与收尾后的实际 HEAD 对照。do-it 对照基线为 `412d6a49f78cb35ab0e4f6320da633487c736e6e`（0.19.2），继续负责通用工作流程；前端 skill 只补 Exodus 的前端工程、组件设计和页面执行约束。

本轮读取了文档、源码树、若干核心实现与测试意图，覆盖范围足以确定计划起点。没有安装项目依赖、执行应用测试/构建、运行 Pi、打开真实页面或进行性能采样。`源码确认`、`待验证候选`、`历史实测` 分开标注，安装包本身不是新的运行验收。

## 1. 已完成的工作

原 `plans/README.md:7–9` 确认一期前后端 38 张卡（B0–B17 与 F0/F0R/F1/F2）封板，原卡归档在 Git `9a9eb764`；其后人格/随机认知种子/系统提示词调整已完成。`plans/acceptance.md:20–56` 的 S01–S37 有通过或已关闭记录；S37 覆盖 Pi 1.7.0 和 Bot 主动历史查阅的后端只读 MCP、前端搜索/分页/上下文/跳转。

后续任务不能再命名为“实现一期架构”“升级 Pi 1.7”“引入历史搜索”“接入 Compiler”“建立 KeepAlive/Overlay/虚拟列表”。旧 B13 review 的行数、模块结构、消费者数和未验证状态均需对照后续 B13R1/B13R2/B17/F1/F2/S37，不应批量变成新问题。

历史验收按原提交归属：例如 B13 S33 为 `1d8bf10d`，S37 引用升级 `de7793fe`、后端 `b7919a19`、前端 `4da63ae2` 与 `94328a0e` / `264b9e80` 修复。它们不能冒充本次或安装后 HEAD 的新 PASS。

## 2. 前端检查结果

| 发现                             | 证据（固定 SHA）                                                                                                                                                                                                                                                               | 结论与去向                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Web Secret/Link 缺少操作入口     | `packages/contracts/src/execution/engine/v2/v2TurnItems.ts:136–201,399–405` 有两类；`apps/web/src/domains/conversation/timeline/TimelineRow.tsx:336–362`、`TimelineRuntimeRequestCard.tsx:413–437` 仅 approval/user_input 专门操作；现有 client-runtime 有独立 secret/link API | 源码确认的接线缺口，FE-02。不是新的统一 runtime-request 协议；敏感输入不入普通 draft                                |
| secondary 视图未形成完整产品闭环 | `space/exodusViewManifests.ts:185–235` 默认关闭；`domains/environment/secondary/{PullRequestResourceView,IssueResourceView,WorkflowResourceView}.tsx` 主要是 metadata/引用；`DeviceResourceView.tsx:13–61` 是空控制 callback 与 metadata adapter                               | PR 先做 FE-03；Issue/Workflow/Device 保留具体后置条件。默认关闭不等于已启用功能全面故障，Gallery 样例不等于生产接线 |
| Conversation shell 混合能力行为  | `shell/ConnectedConversationWorkspace.tsx:192–331,394–462,512–639` 同时承担 Fork、请求、Room recipient、chapter 操作                                                                                                                                                           | FE-01 按能力边界提取；保留已有焦点与幂等保护，不按行数拆文件                                                        |
| 长会话与多保活视图成本           | `ConnectedConversationTimeline.tsx:70–84`、`useTimelineWindow.ts:40–55` 按全部 binding 派生 detail；`KeepAliveViewHost.tsx:214–229` 扫描后代收集滚动位置                                                                                                                       | 待验证性能候选，FE-01 明确承担冷启动、可输入、1000+历史、流式+多视图测量；没有数据不宣称卡顿/泄漏                   |
| reduced-motion 的命令式滚动      | `ConversationTimelineContent.tsx:323–329` 使用 animated:true；Gallery MotionConfig 不能证明该滚动自动服从偏好                                                                                                                                                                  | FE-06 真实浏览器确认，有复现才修                                                                                    |

已存在的保护不能删：Compiler（`vite.config.ts:390`）、Base UI portal（menu/popover/dialog）、KeepAlive 的 DOM 身份/scroll/inert/禁用不加载（`KeepAliveViewHost.tsx:238–384`）、LegendList（`ConversationTimelineContent.tsx:523–599`）、流式文本 selector（`client-runtime/.../threadDetail.ts:320–343,393–416`）、visible refresh gate（`useTimelineWindow.ts:203–227`）、共享 runtime stream（`protocol/projection/subscriptions.ts:144–154`）、发送快照与 unknown/same-requestId 恢复（`composerSubmission.ts:173–320`）。

已读测试仅确认测试意图，未执行：`apps/web/test/shell/ConnectedConversationWorkspace.test.tsx`、`test/space/SpaceWorkspace.browser.test.tsx`、`test/domains/conversation/timeline/TimelineRuntimeRequestCard.test.tsx`、`test/reactCompilerCoverage.test.ts`。后续按改动选取已有测试，不把源码存在写成运行通过。

源码入口：[Web 请求分发](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/apps/web/src/domains/conversation/timeline/TimelineRow.tsx#L336-L362)、[shell 行为](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/apps/web/src/shell/ConnectedConversationWorkspace.tsx#L192-L331)、[PR view](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/apps/web/src/domains/environment/secondary/PullRequestResourceView.tsx#L17-L81)。

## 3. 后端检查结果

| 发现                                 | 当前证据                                                                                                                                                                         | 去向与限制                                                                                                    |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| EventSink 仍使用 unbounded           | `apps/server/src/execution/engine/commit/EventSink.ts:301,1071`；1076–1092 bounded 是显式选项；1016–1048 已有持久 replay；323–336 保护提交/发表顺序                              | BE-01 核查消费者与慢消费者压力。存在 unbounded 不是已证实泄漏；直接改阻塞队列也可能损害发布链                 |
| native schedule 退场仍有源码残余     | `automation/delivery/observationRecovery.ts:416–435` 查 scheduled_tasks；`composition/startup/migrations/001_EngineBaselineV2.ts:516–598` 建相关表/索引；B17 已退役原生服务/tool | BE-01 查可达性、存量数据和现行消费者后再定删留；不能仅凭旧名认定死代码                                        |
| 宿主信号由 relay runtime 注册        | `host/connection/relay/ManagedEndpointRuntime.ts:246–261` 自行监听 SIGINT/SIGTERM，且有同进程组解释                                                                              | BE-01 核查 owner/退出竞态，不能只因监听器存在判错；PSM 已是小组合服务，旧拆分目标过时                         |
| IdleCompaction 窗口仍读取 civil time | `execution/engine/reactions/IdleCompactionService.ts:147–153`；旧 B13 记录 WSL 时间跃迁影响短 TTL                                                                                | BE-01 沿 policy 复现前后跳/重启，先分外部时间和相对预算再决定改动                                             |
| Room 路由与可靠性分层已存在          | `conversation/room/routing/roomRouting.ts:13–32` 很薄；admission:169–228/360–448 冻结与原子接纳；reconciler:71–146/156–186 区分 accepted/rejected/absent/unknown                 | BE-02 在相同语义下比较；用户已确认候选为 `https://github.com/herdrdev/herdr`（尚未核查 SHA/源码），不预设替换 |
| 资源准入已有完整机制                 | `host/admission/resourceAdmission.ts:300–333,375–403,472–508,554–598,685–691` 有 guard、预约、cleanup_unknown、样本/epoch、限时刷新、队列与循环                                  | BE-03 测现有机制，不重新实现；GPU/磁盘/API 是独立后置需求                                                     |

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

UI SDK、Open Vetta、Paseo、Theia、Dockview 等仍是按具体问题再研究的候选；本轮没有证明需要迁移现有组件体系。多 Bot 通信候选已由用户确认为 `https://github.com/herdrdev/herdr`，待 BE-02 固定提交 SHA 与源码实读后再给结论，不预设替换。

## 5. 旧 reviews 的承接

原 `B13-architecture-decisions.md` 的活跃边界已经进入现行 product/architecture：共享事实与 Automation 分离、后台零 Main、真实授权与三权分立、持久回执/outbox、源读取/装配/发表三处重验、物理准入生命周期、单 binding Stop。保持正式规范为权威，不复制一套 reviews 规范。

旧架构评审执行边界矩阵中的 Workflow 特例也已显式迁入 architecture 与 workflow skill/doc：TS 模块在宿主服务进程中求值，Bot grant 仅覆盖注册且版本绑定的受限 capability，不能授权任意模块写入/导入/求值。它与正式 Worker 接纳是不同层的边界，不能因保留 loader 就默认有任意脚本沙盒。

原 `B13-deep-audit.md` 的 W0–W8、Q-R01–17 与历史 review 修复已完成，留 acceptance 与 Git。旧 C/L/H 轨道只把当前核查仍有依据的项带进 BE-01，其余保留 backlog 待按真实需求核查，不重新标为欠债。

W4 DDL 是历史关闭决定。当前 `composition/startup/migrations/Migrations.ts:16–35` 注册 baseline 001–003 与 015–020；57–93 的历史冲突守卫、102–110 的外键检查仍是有效约束。不能依据旧“3 份基线”文字再次 squash 当前库。native schedules/PR babysitting 的完整退场已由 F1i/B17 完成，残余调查与重开整个退场是两回事。

旧历史的 NOT_VERIFIED 也要去重：B13 的 Rust/cargo 未运行已被 B13R1/R2 后续 20/20 覆盖；旧 F1a/F1b/F1f 不在当时后端验证范围，不能推导到今天仍未完成。Windows/macOS、移动真机、Electron/SEA、strace、live forge OAuth 等无新证据项仍未验证；S37 明列商业付费端点、Copilot 实际缓存保温、MCP stateless、交互终端 resume、强制 bash 临时文件失败未验证。

原材料固定历史：[架构决定](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/.do-it/reviews/B13-architecture-decisions.md)、[审计与后续候选](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/.do-it/reviews/B13-deep-audit.md)。删除工作树 reviews 不删除历史证据，也不保留旧计划作为第二份现行规范。

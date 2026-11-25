# Exodus 一期之后的事项

这里登记已确认方向、但不在一期关键路径上的工作。进入实施前先拆成卡片并写进 [README.md](README.md) 总表。无价值上游包袱已在 [D24](../specs/product.md#4-已确认的产品决定) 列入 [B4R1](backend/B4R1-dead-module-and-legacy-purge.md) 直接删除，不再进入本表。

## 1. 继承与外围模块分级登记表

按 [product §4 D24–D28](../specs/product.md#4-已确认的产品决定)，保留能力按**资源（Resource）、操作（Operation）、展示（Presentation）、对话形态**四维正交及**通用环境观察六分离（订阅 / 同步 / 事件 / 关联 / 交付 / 唤醒）**演进。一期后端由 [B4R1](backend/B4R1-dead-module-and-legacy-purge.md) / [B4R2](backend/B4R2-core-decomposition-and-layout.md) 理顺边界，由 [B12](backend/B12-inherited-features-bot-ownership.md) 落地环境观察与执行解耦、受控授权与工具渐进披露。

### 1.1 核心保留并演进的能力域

| 能力域                                | 主要位置                                                                                                                                                 | 一期边界                                                                                      | 后续演进方向                                                                                                                  | 优先级 |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------ |
| 实时通信、跨设备连接、配对与移动端    | `apps/mobile/`、`apps/server/src/peer/`、`apps/server/src/cloud/`（协议与配对层）、`packages/ssh/`、`packages/tailscale/`、`apps/server/src/milestones/` | 协议完整保留，关闭官方云默认地址；B12 核实单人类主体映射与通知深链重验权限及零唤醒            | **Exodus Connect**：自有 Relay 部署、端到端身份与配对、移动端随身实时对话/环境态势查看与审批、跨设备派指定 Bot 去远端环境执行 | P1     |
| 定时观察与外部 Webhook 事件           | `apps/server/src/scheduledTasks/`、`webhookRoute.ts`                                                                                                     | B12 拆开无 Bot 环境订阅（三态游标恢复、默认 `user_private`）与显式 Bot 执行规则/配额熔断      | 丰富“静默采集聚合 → 关联条件命中或用户垂询时才汇报”的低成本个人情报流与日常自动化                                             | P1     |
| Pull Requests、Issues 与研发工作流    | `apps/server/src/pullRequest/`、`apps/server/src/issue/`、`apps/server/src/workflows/`、`PullRequest*Reactor.ts`                                         | B12 实现同授权域共享观察、超页 `history_gap` 记账、watch 状态与唤醒解耦、Agent/外部写收口授权 | PR/Issue 作为一等环境资源参与多消费者协同与记忆关联；Workflows 演进为结合环境触发与多 Bot/Worker 分工的可复用剧本             | P1     |
| 浏览器工作台与网页自动化              | `apps/server/src/preview/`、`apps/web/src/components/preview/`                                                                                           | 按需容器入口，B12 纳入场景权限与延迟工具披露                                                  | 用户与多 Bot 协同的通用网页工作台（遵循单控制者/多观察者与用户即时接管），不局限于本地调试                                    | P1     |
| 用量与 Token 经济性治理               | `apps/server/src/usage/`                                                                                                                                 | B12 按 Bot / Run / WorkAttempt / Pi 实例归因（未知不为 0，纯环境采集零虚构 Bot 用量）         | 按 Bot、Room、环境执行规则与唤醒来源展示成本分布、合并节省率与缓存命中率                                                      | P1     |
| 语音与音频交互                        | `apps/server/src/speech/`                                                                                                                                | 保留现有语音输入能力                                                                          | 结合持久 Bot 声线输出、移动端语音随时沟通，并与二期多模态记忆打通                                                             | P2     |
| 终端、Git/VCS、Worktree 与 Checkpoint | `apps/server/src/terminal/`、`apps/server/src/vcs/`、`apps/server/src/git/`、`apps/server/src/checkpointing/`                                            | 仅在进入项目上下文时按需启用；无项目会话零隐式探测开销                                        | 持续强化 ADE 级专业研发执行可靠性，并与外部文件变化观察及冲突检测联动                                                         | P2     |
| 设备控制与宿主资源观测                | `apps/server/src/device/`、`apps/server/src/resourceTelemetry/`、`native/resource-monitor/`                                                              | 按需外设能力与本地进程资源监控保留                                                            | 扩展为受控外部设备状态订阅与带安全屏障的操作通道                                                                              | P3     |

### 1.2 原“冻结参考”边缘模块（已定在 `B4R4` 彻底删除，保留在 Git 历史）

| 模块               | 原位置                                                                      | 处置结论                                                                         | 历史参考方式                                                            |
| ------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 外部会话扫描与导入 | `apps/server/src/project/AgentSessionScanner.ts`、`AgentSessionImporter.ts` | `B4R4` 彻底从活仓库删除（含 WS 扫描/导入挂点），不占日常编译与维护心智           | 二期 Alaya 若需外部历史导入解析思路，直接查阅 Git 历史或 `dsh-v1-final` |
| 只读对话分享       | `apps/server/src/guest/`                                                    | `B4R4` 彻底从活仓库删除                                                          | 后续若设计 Bot/Room 片段导出，按 Exodus 来源权限重新设计                |
| MCP 内嵌微应用     | `apps/server/src/mcpApps/`、`McpAppFrame.tsx`                               | `B4R4` 彻底从活仓库删除（含 `packages/shared/src/mcpApp.ts` 与 WS/环境描述挂点） | 一期结构化与自由富内容统一由 `exodus_ui` + `html_render` 承接           |

## 2. Alaya 二期：经验记忆、环境双向关联与多模态演进

前提：一期稳定 `SourceRef`（含 `user_private` 受众、`environment_event` 定位及有界媒体/资源元数据）、`SourceAuthorization` 与 `ContextAssembler` 已就位（见 [architecture §12](../specs/architecture.md#12-alaya-二期合同)）。主动性由“记忆召回 + 环境感知 + 受权执行能力”共同涌现，不用静态用户画像替代真实记忆。

| 阶段       | 内容                                                                                                                            | 依赖     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- | -------- |
| A1         | 锁定实测 Alaya 版本与 transport；对齐多作者、多受众（含 `user_private`）与环境事件 `SourceRef` 契约                             | 一期完成 |
| A2         | Adapter、独立捕获水位（与环境采集游标及可裁剪投影日志分离）、幂等回补、删除墓碑传播与未知结果对账（低成本异步，零前台阻塞唤醒） | A1       |
| A3         | 双向环境-记忆检索：用户输入、工作变化与环境事件均可触发候选关联（非授权）与按预算召回，`SourceReader` 按页重验受众权限          | A2       |
| A4         | `user_private`、Room、Project、Fork 的严格受众隔离、显式分享披露记录、撤权与恢复联调                                            | A2、A3   |
| A5         | 外部历史导入、记忆治理、关联图谱与可解释召回面板（先做前端交互设计）                                                            | A4       |
| A6（远期） | **多模态统一记忆**：图片、音频、视频、文档摘录与环境/对话事件纳入同一跨模态关联与按需披露体系                                   | A5       |

## 3. 通用环境观察扩展：文件变化与外部连接器（后续设计方向）

沿用 `B12` 验证成熟的 `Subscription → Sync（full_catchup / latest_snapshot / history_gap） → Event → Correlation → Delivery → Wake` 模型，按真实消费场景逐步接入：

- **工作区与受管文件观察**：按项目或受管目录订阅文件增删改与 Git 状态跃迁，区分连续监控增量与离线重扫快照/缺口，供打开的编辑器/Diff 视图、冲突提示与按需规则共享消费，不因保存文件盲目唤醒模型。
- **外部数字与设备连接器**：日历、邮件、知识库、IM 桥接、传感器与硬件状态统一接入独立环境订阅（默认 `user_private`，外部载荷携带不可信出处标记），默认静默同步并参与记忆关联，仅在命中显式受权规则时交由对应 Bot 或确定性 Workflow 处理。

## 4. 共享灵活工作空间与单写者人机协作（后续设计方向）

在 `F0 → F0R → F1 → F2` 建立的组件独立契约、容器槽位与语义 Token 基座上持续演进（吸收 Open Vetta、Paseo、Theia、Dockview 的成熟机制，不照搬重型插件负担）：

- **自由布局与多形态对话**：支持资源面板、预览、终端、富内容卡片与对话视图按需分屏、拖拽停靠或浮动窗口化；对话可在主时间线、上下文侧栏、悬浮 Composer 与资源内联批注间无缝切换，关闭全部视图不影响后台订阅与执行。
- **单写者、副本隔离与人类即时接管（双轨协同）**：多个 Bot 可同时观察讨论，但编辑采取分层隔离：① **宿主受管结构化资源**（画布、配置、表格、`exodus_ui` 状态视图）兼备“轻量草案副本提案（Bot 写分支草案 → 用户审阅合入）”与“原位 `(resourceRevision, writerLeaseEpoch)` 栅栏（用户接管时先废旧写权再发中断）”；② **项目代码与文件资源**评估复用 T3 成熟双机制——重度后台/多 Bot 并行编码走 `TaskFolders` / `git worktree` 独立副本隔离（审阅 Diff 合入后自动清理副本回收磁盘与索引内存，非 Git 目录后续可评估轻量暂存副本），主工作区交互微调走 `GIT_INDEX_FILE` 临时索引快照 + 外部基线冲突提示（严守共享目录禁整目录覆盖回滚）。
- **跨副本索引共享与内存可观测面板（后续增强）**：在一期已落地的空闲 Pi 进程上限、低水位回收与 `WorkflowEngine` 空载休眠（`B11`/`B12`）基础上，进一步探索同仓库多 `worktree` 共享底层文件索引与可视化资源预算面板。

## 5. 其他工程演进项

- **ui-craft（F2）**：油画质感天象光球、打包 OFL 中文字体评估、液态毛玻璃 Composer 与克制微动效。
- **多 Runtime 连续性验证（如 DSH）**：验证替换或并存 Runtime 时 Bot 身份、人格、历史来源与未来记忆零丢失延续。
- **无项目底层彻底脱离 `managed scratch`（按需）**、**一致备份与跨机恢复**、**跨会话检索**、**桌面多平台安装包**与**新 OS 沙盒/容器隔离**。

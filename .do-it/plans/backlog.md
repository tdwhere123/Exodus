# 后置方向与进入条件

这里保留原 backlog 的全部有效方向及本轮核查发现的后置能力，不代表已经排定实施。选定真实用户场景、补齐必要研究与验收后，才生成 `backend/` 或 `frontend/` 中的短计划；跨端工作按主要写范围归类，另一端写依赖，不增第三类。

一期 B0–B17、F0–F2、人格调整、Pi 1.7.0 与现有 Bot History 已完成；证据见 [acceptance](acceptance.md) 与 [research](../research.md)。已退役模块不作为待办复活。原 backlog 的路径已经按 `f222ee157e34681ba16c87c51320aac2b3f4c09d` 的领域结构更新。

## 1. 继承与外围模块分级登记表

遵循 [product D24–D28](../specs/product.md#4-已确认的产品决定)：资源、操作、展示与对话正交；环境观察 → 共享事实 → 受控 Automation 独立；后台事件不启动 Main。native schedules 与 PR babysitting 已在 F1i/B17 退役；BE-02 已收口：保留 `scheduled_tasks` 兼容表与 leftover 恢复门闩，不重新实施整个退场。

| 保留能力                                         | 当前主位置                                                                                                          | 后续内容与进入条件                                                                                                                                                                                                                                                                        | 归类                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Connect、跨设备身份/配对/Relay、移动端、远端 Bot | `host/connection/{peer,relay}`、`apps/mobile`、`packages/{ssh,tailscale}`                                           | 明确自有部署、身份/配对与远程执行协议后，选择跨设备对话/态势/审批的首个闭环；实际平台与身份撤权实测                                                                                                                                                                                       | backend 协议/部署，frontend 移动体验        |
| 定时/Webhook/个人情报流与 Automation             | `observation/*`、`automation/*`、`transport/http/routes/webhookRoute.ts`、`packages/connectors/*`                   | 一次一个真实场景，复用独立游标/三态覆盖、持续授权、幂等接纳；需要报告时只送达、不唤醒 Main                                                                                                                                                                                                | backend；已有能力 UI 接线归 frontend        |
| PR/Issue 与研发资源                              | `workspace/source-control/{pull-request,issue}`、`packages/client-runtime/src/workspace/source-control`             | PR 只读闭环当前由 FE-12 推进；Issue 后置要先确认 public API/身份范围，再做详情、状态、关系与会话引用。多消费者与记忆关联按既有来源授权推进                                                                                                                                                | frontend 真实入口；backend 仅补实证能力缺口 |
| Workflow                                         | `workflow/{definition,run,step,observation}`                                                                        | 先区分通用 DSL 与产品 Worker adapter 支持面；定义/运行/步骤、失败恢复、审批和结果可查。当前正式 agent 执行要求负责 Bot/合法 source，独立 Worker，不复活 target:main，也不使用 adapter 明确拒绝的 returns/outputSchema、launch、thread。前端从现有 workflow/run ref 接入真实状态后才称完整 | backend 能力/可靠性；frontend 单独资源闭环  |
| 宿主资源与预算                                   | `host/{perception,admission}`、`native/resource-monitor`、`workspace/files/leases`                                  | BE-05 已收口：Cloud VM 实测 finish/cancel 提升为亚毫秒，1s 环仅服务样本恢复，未改生产。GPU、磁盘 I/O、模型限流、API 预算各自先定可观测/可强制边界，再做面板，不建万能调度器                                                                                                                                                                         | backend 测量/合同，frontend 面板            |
| 通用浏览器工作台                                 | `workspace/preview/{browser,session}`、`domains/environment/preview`                                                | 确定单控制者、多观察者、人类接管场景后扩展；现有 preview 保留，不因关闭 view 终止服务                                                                                                                                                                                                     | backend 控制协议，frontend 工作台           |
| 用量与 Token 经济性                              | `execution/usage`                                                                                                   | 以真实 Bot/Room/Automation/Run/WorkAttempt/Pi 实例归因支持成本、缓存/合并节省；先有测量出处，未知不显示为 0                                                                                                                                                                               | backend 归因，frontend 展示                 |
| 语音/音频                                        | `content/media/speech`、现行客户端 speech 能力                                                                      | Bot 声线输出、移动语音与多模态来源链；实际输入/播放与权限、设备切换先验证                                                                                                                                                                                                                 | 两线按端拆切片；记忆依赖 Alaya              |
| 终端/Git/Worktree/Checkpoint                     | `workspace/terminal`、`workspace/source-control/git`、`workspace/project/worktrees`、`execution/engine/checkpoints` | 真实执行可靠性、外部文件变化与冲突；无项目零隐式探针；PTY 只能诚实标为可观测                                                                                                                                                                                                              | backend；实际资源交互归 frontend            |
| Device                                           | `workspace/device/{control,hosts,service}`、`domains/environment/secondary/DeviceResourceView.tsx`                  | 现有 view 为 metadata adapter；先选设备和真实授权 control/state API，接状态与受支持操作，明示未支持操作、失败/离线和接管；不能以空 callback/Gallery 冒充接线                                                                                                                              | frontend 单能力卡；backend 新设备能力后置   |

Issue、Workflow、Device 三个前端入口都在 manifest 中默认关闭，当前不是完整生产资源面板。各自就绪条件是明确的资源身份/权限、可用 public API、真实状态及错误恢复、生产入口接线和本地验证；一次完成一个，均不自动阻塞 FE-13–FE-18。Workflow skill 文档与生产 `WorkflowAgentThreads` 边界已对齐，不再以此理由重开整套 Workflow。

### 已退役，只保留历史参考

| 原模块                   | 状态与未来边界                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------ |
| 外部 Agent 会话扫描/导入 | B4R4 已删除；若 Alaya A5 确实需要外部历史解析，再参考 Git/`dsh-v1-final` 重新设计    |
| 旧 guest 只读分享        | B4R4 已删除；未来 Bot/Room 片段导出须按现行 SourceAuthorization、作者/受众与撤权设计 |
| MCP 内嵌微应用           | B4R4 已删除；现有 exodus_ui + html_render 承接，不作为待实施功能                     |

## 2. Alaya 二期：经验记忆、环境双向关联与多模态

当前 `DisabledExperiencePort` 保持关闭。Persona、Context、History、Alaya 四层分离；已实现 History 在接入 Alaya 后继续保留。正式前提见 [architecture §12](../specs/architecture.md#12-alaya-二期合同)。

| 阶段 | 结果与验收重点                                                                                            | 依赖/归类                                 |
| ---- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| A1   | 固定实测 Alaya 版本/transport，核对多作者、多受众（含 user_private）、environment_event 与 SourceRef 契约 | 真实接口研究；backend                     |
| A2   | Adapter、独立捕获水位、幂等回补、墓碑传播、unknown 对账；与采集 cursor/可裁剪日志分离，零前台阻塞唤醒     | A1；backend                               |
| A3   | 输入、工作变化与环境事件的候选关联及预算召回；候选不赋权，SourceReader 按页重验                           | A2；backend                               |
| A4   | user_private/Room/Project/Fork 隔离、显式披露、撤权与恢复联调                                             | A2/A3；backend 合同 + 必要前端交互        |
| A5   | 外部导入、记忆治理、关联图谱、可解释召回                                                                  | A4；frontend 先交互设计，backend 再接能力 |
| A6   | 图片/音频/视频/文档与环境/会话事件的统一多模态记忆                                                        | A5；远期，按真实类型逐个接入              |

不预建平行 MemoryStore、向量索引、强制反思或后台模型循环来占位。跨模态读取仍带出处、版本、受众和撤权检查。

## 3. 文件变化与外部连接器

工作区/受管目录观察包括文件增删改与 Git 状态跃迁，显式区分连续增量、离线快照和缺口，供编辑器/Diff/冲突提示/Automation 共享消费；保存文件不盲目调用模型。先选择真实消费者，再实现相应 collector 与恢复验证。

新闻、日历、邮件、知识库、IM、传感器/硬件等一次接一个连接器：默认 user_private、保留外部不可信出处、静默事实同步；采集、读取/披露、执行权分开。只有命中显式披露及持续授权时才交独立 Worker 或确定性步骤。各阶段需重复事件、离线覆盖、撤权、配额、重启与来源泄漏边界实测。

## 4. 灵活空间与单写者协作

在已有 F0–F2 基础上按实际场景演进，而非重新规划已完成架构。保留以下方向：

- 分屏、停靠、浮窗、侧栏/悬浮 Composer/资源内联交流。先确认用户任务与空间成本，再做局部方案；关闭所有 view 也不停止后台观察/执行。
- 结构化受管资源的轻量草案提案、`resourceRevision/writerLeaseEpoch`、人类接管。多个 Bot 可观察讨论，但写权限有明确 fencing，不能把“协作”当任意并发覆盖。
- 代码/文件的 TaskFolders 或 git worktree 隔离；主工作区用临时 Git index、外部基线和冲突提示，禁止整目录覆盖用户修改。非 Git 临时副本只有真实需要时评估。
- 同仓库多 worktree 索引共享、清理后磁盘/内存回收，以及 GPU/磁盘预算面板。先测成本，保持不同资源语义。

Open Vetta、Paseo、Theia、Dockview 仅为旧规划的候选来源，本轮未核查其最新版本；若选择借鉴，先固定仓库/版本、查真实机制与许可证，不直接引入重型插件体系。

## 5. 其他工程与研究候选

| 方向                                                            | 当前去向与进入条件                                                                                                                                                                        |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [herdrdev/herdr](https://github.com/herdrdev/herdr) 多 Bot 通信 | **BE-06 已收口**：固定 SHA `e8d7d9705a7a2c89cef4dd42079379f05685af87`（Apache-2.0）是终端复用器，不是同语义多收件人 Room 协议。保留现状；不整体替换、不局部借入 Room 协议、不开内部瘦身卡。见 [research.md §6](../research.md#6-be-06-room-通信研究收口) |
| 视觉/字体/玻璃/动效                                             | F2 已完成。FE-06–FE-08 先重塑升级北极星样板与 `ui/` 底座并实现真组件同源，FE-13–FE-18 对标收口全站页面；旧“天象光球”不自动恢复，额外字体/效果需真实收益与性能证据                         |
| 多 Runtime 连续性（如 DSH）                                     | 远期 backend 研究；当前 Pi-only 不变，比较时必须保住 botId、人格、历史与未来记忆                                                                                                          |
| 去除 managed scratch                                            | 按需 backend 研究，先证明实际成本/问题，不作为无项目会话正常工作的前置                                                                                                                    |
| 一致备份与跨机恢复                                              | backend 后置，先定义一致性/凭证/来源与恢复范围，必须实际 restore 验证；frontend 只做必要入口                                                                                              |
| 更广跨会话/全局检索                                             | S37 已有合法 Bot History；仅新范围（跨 Bot/全局等）保留，先定义权限、来源、分页和索引成本，不重建现有只读检索                                                                             |
| 桌面多平台安装/SEA                                              | backend 发行与 Windows/macOS/真机验证；平台相关 frontend 行为据实验证，不用 Linux mock 宣称通过                                                                                           |
| 新 OS 沙盒/容器隔离                                             | 独立 backend 设计，区分现有受管 cgroup 资源控制与真正隔离；选择威胁/能力边界后再实施                                                                                                      |
| 旧 B13 未逐项核完的 C/L/H 候选                                  | BE-01–BE-04 仅带入当前有源码证据的项；GitManager/PR service/Pi 测试等大文件按真实变更需要核查，不能按旧行数/文件数或旧严重度立整改                                                        |
| 外部验证边界                                                    | Windows/macOS、移动真机、Electron/SEA、strace、真实 forge OAuth、商业模型/Copilot 缓存保温、MCP stateless、交互 resume 等没有新实测证据的项保留 NOT_VERIFIED；只有对应产品/发行需求时安排 |

旧 reviews 已被更新后的正式规范、活动卡和本 backlog 承接；原始历史材料仍可在固定提交 [B13 架构决定](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/.do-it/reviews/B13-architecture-decisions.md) 与 [B13 审计](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/.do-it/reviews/B13-deep-audit.md) 查看。历史计划不是今日待办，历史 PASS 不等于本次执行结果。

# 电脑状态观察与多 Bot 资源保护

返回[规划入口](README.md)或查看[宿主职责](environment-observation.md#23-电脑状态与多-bot-保护)。验证命令见[实施卡 §5](environment-observation-delivery.md#5-验证矩阵)的 V4、V2。

## 当前结论

- **H1 受管任务。** [WSL2 受限进程实测](#双-bot第三路聊天与受限进程触顶)覆盖两个 Bot 的受管操作、第三路聊天、1 GiB 子组触顶、清理和再执行。限额来自隔离夹具。默认预算保持不变，其他系统和代表性大项目仍需单独验证。
- **H2 个人关注。** 可用内存持续越界与恢复沿用共享采样，详情跟随投影更新，过期读数显示未知。已验证到持久投递记录，原生通知仍待实机验证。见[分批记录](environment-observation-history.md#2026-12-29-分批记录)与[采样复核](environment-observation-history.md#重建结束与采样生效)。
- **准入退出。** [架构复核](environment-observation-history.md#后端架构复核)修复作用域退出后仍持续采样的问题。停止采样不证明子进程已退出。工作区预约关联受管进程组，同进程重建准入服务后，须确认排空才能解除对检查点恢复的阻塞。更多指标和额度调整按[扩展条件](environment-observation.md#212-扩展边界)评估。

## 实施前基线与采样范围

下文至[受管进程实测](#h1-受管进程实测)前保留原始问题、设计及验收条件。表内的 CPU、磁盘等候选条件未排期。

[HostResources](../../apps/server/src/host/perception/telemetry/HostResources.ts) 启动采一次，之后仅在重任务或有采样需求时持续采，历史最多 120 份，变化流只保留最近样本。[PhysicalResourceProjection](../../apps/server/src/host/admission/PhysicalResourceProjection.ts) 读取最新值和准入提示。collectHost 目前约每 5 秒检查投影，首轮写基线并筛未见 noticeId。[hostTransitionCollector](../../apps/server/src/host/perception/hostTransitionCollector.ts) 配置为空、过滤为留空值，通用命令要求非空摘要。声明支持 push_stream 不代表已经持续监听任意阈值。读取 latest 或被动订阅 changes 本身不会维持采样。

| 类别     | 直接复用                                                                                                                       | 原方案与边界                                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 硬件资源 | HostResources 的 CPU、可见内存和 cgroup 余量、状态目录所在卷空间，ResourceTelemetry 与 ResourceTelemetryHistory 的受管进程指标 | 先支持可用内存、持续 CPU 压力和有明确卷范围的磁盘余量。携带宿主、测量范围、采样时间与新鲜度。WSL 只声明可见范围。进程 RSS 不等于整机占用。GPU、温度、电量等按能力核验后再开放。 |
| 系统运行 | 现有受管进程生命周期、桌面电源信号、准入与清理提示                                                                             | 首先记录排队、恢复、内存不足、清理未知。受管进程退出以后端句柄或 PID 加启动身份确认。休眠、断连、服务恢复需可靠来源，丢样不推断宕机。暂不遍历全部进程或建立网络探测服务。       |
| 工作环境 | 项目、文件监听、Git、PR、Issue、Worker 和终端现有生产者                                                                        | 保留原身份、权限及专业操作。仅做引用关联，避免把同一工作事件复制为主机事实。                                                                                                    |

## H1 多 Bot 重任务的真实内存边界

主验 V4。先用 resourceAdmission.measurement、physicalResourceAdmission.scenarios 和真实受管 Bash 验证默认准入与强制额度。追踪 reserve 到子进程退出，分别记录主机余量、各内存域、memory.max 回读、峰值、OOM 原因、等待和聊天延迟。以两个项目分属不同 Bot 的受管 pnpm build、pnpm test 为主线，增加第三个轻量读取。用隔离小项目和受限子树，禁止制造整机耗尽。

先拆成两个可独立合并的结果。第一步在 resourceAdmission.ts 收敛 handle、updateWaiters 的重复判定和中间发布。即刻准入时等待与恢复均为零，真实竞争时各一次，等待取消不能报恢复。把 physicalResourceAdmission.scenarios 的 270 次保留测试改成真实争用，断言保留最近的真实事件和淘汰最旧事件，仅断言数量上限可能让零事件通过。

第二步只有证实单任务触顶才调整预算。预约、写 memory.max、verifyOperationMember 三处使用同一额度。重启对账旧作用域以实际限额为准，无法核验时隔离，不能套用新的默认值。覆盖队满、旧样本、保护不可用、后代滞留、租约到期和 cleanup_unknown。验证不超售、不提前释放、轻量对话可用。分别报告 Linux、WSL、其他平台能力。暂不增加 CPU 限速或自动杀任务。

**资源保护。** [默认策略](../../packages/contracts/src/host/admission/admissionPolicy.ts) 是同时 1 项重任务、最多排队 32 项、保留 2 GiB。[decideReservation](../../apps/server/src/host/admission/resourceAdmission.ts) 检查同代新鲜样本、可约束范围、各层余量、已预约量和并发槽。只有明确受限且最多 64 KiB 的读取属于轻操作。禁止按 pnpm 这个名字猜成本。当前重任务固定申请 1 GiB，updateWaiters 又将同一个 requestedBytes 交给 [capOperationScope](../../apps/server/src/platform/process/scope/linuxOperationScope.ts) 设置并核验 memory.max。排队可减少竞争，单个构建仍可能触顶，尚无实测证明。CPU 目前不参与该准入判定。

1. [受管 Bash](../../packages/providers/pi/src/server/protocol/managedBashExtensionSource.ts) 经 ExecutionPermitHttp 以 shell 身份进入同一准入。GitVcsExec 的重命令和 ProjectSetupScriptRunner 共用 [prepareManagedLaunch](../../apps/server/src/workspace/source-control/git/admission/gitResourceAdmission.ts)。如需调整，把其通用启动与验证部分移到现有 [resourceReservation](../../apps/server/src/host/admission/resourceReservation.ts) 旁，两个调用点直接引用，Git 留命令分类与仓库锁，不保留转发。Pi 保留跨进程协议。格式转换 heavySlot 只证实预约和续租，未见该路径执行 launch/confirm，不能承诺进程硬隔离。局部串行锁在证明不再需要前保留。
2. 先测一个真实构建和两个跨项目 Bot 的峰值、子进程及 OOM 原因。若确证 1 GiB 不足，在准入策略处选一个受宿主能力约束的任务预算，预约与实际强制额度保持一致，排队后重新计算。避免仅提高硬上限造成超额承诺。CPU 持续饱和确实影响交互时才考虑延迟下一项，需独立恢复条件和最大等待反馈，不暂停已运行程序。
3. 运行结束或取消后等子树排空，cleanup_unknown 保持占用并对账，重启不盲目重放。只有确认释放后才放行下一项。资源保护独立于用户阈值、视图和自动工作，不能保证外部软件或整台物理机永不 OOM。

**先消除虚假等待。** handle 初次 reserve 先调用 updateWaiters，再预判，随后无条件发 wait_entry 并 publish，接着再次 updateWaiters，立即获准也可发 wait_recovered。让同一临界区先安置老等待者，再按同一策略快照处理新人。即时预约成功直接发布 reserved，真正因资源受阻才记进入等待，只有曾阻塞且本次获准才记恢复。阶段变化、队列位置与对用户的通知分开。保留配额核验失败、取消、OOM、工作区冲突和清理未知等真实结果。统一 recordOperationalNotices 与 mapOperationalNoticeKind 的有效事件判定，避免两份原因表漂移。

**复用样本，保留不同决策。** 准入必须检查 guest 和目标 cgroup 祖先，不能用展示的 availableMemoryBytes 替代。空闲 Pi 回收已有 [候选与复核](../../apps/server/src/execution/sessions/runtime/providerSessionReclamation.ts)，不再从观察触发淘汰。现有 readHostMemory 只取快照，idleSessionPool 分类只读内存数值，过期风险需要实测。在有可回收对象时才按需获取新鲜证据，缺证据不加大回收，回收后没有更新样本则停止连续的压力淘汰。保留普通空闲超时和池上限。用户改告警阈值不会改动以上任何策略。

## H2 持久关注电脑状态

主验 V4、V2。先原地缩短 collectHost 的读路径，再增加内存条件。沿用主机轮询，单轮按需共享原始提示与 HostResources 样本，保留逐订阅版本核对、去重和 CAS。复用 history 与 hostTransitionCollector，明确条件、非空过滤和测量范围。原有运行提示订阅不升级成阈值。后续才扩展 CPU、卷余量。保留只读投影空闲测试。

**采样决策。** 取消另管一套订阅计数和切换推送驱动的设想。沿用当前主机轮询和 HostResources 的同一采样函数。只有运行提示的订阅不用维持连续采样。有阈值关注的采集轮次按宿主惰性读一次，重任务期间复用已有新样本，空闲且距上次采样达到目标间隔才刷新。刷新在现有 sampling 锁内二次核对时间和 revision，避免多个消费者排队后依次重采。不能等到 6 秒过期才判断是否补样，否则在 5 秒轮次中会隔轮漏采。重任务仍由 setHeavyActivity 独立驱动。投影订阅继续被动，不因为打开设备页而持续采样，符合 [现有空闲测试](../../apps/server/test/host/perception/telemetry/HostResources.idle.test.ts)。确认无生产消费者后，可删除 HostResources 未使用的 retainSubscriber 计数支路，保留独立的进程诊断需求。

**判定决策。** 先用现成 history 的连续样本做纯判断。例如可用内存低于 2 GiB 持续 60 秒，回升到 3 GiB 持续 30 秒才解除。数值只是观察示例。窗口不得早于订阅生效、恢复、配置变更或上次反向跃迁。只认同一采样代次和测量范围，按时间差判断，重复样本不累计，缺测、过长间隔、时钟倒退和休眠中断连续性。只支持能由实际历史证明的窗口，120 份不等于固定 120 秒。首轮显示风险但不回放订阅前的变化。用既有实体快照记录已确认状态，在状态切换时同事务写事实与游标。无变化不写样本、不为每项启动计时器。采集健康由最新样本和检查证据回答，不能拿上次告警时间冒充上次检查时间。

**运行提示不绕展示投影。** 目前每条订阅的 collectHost 读取 PhysicalResourceProjection.readSnapshot，查询最多 48 小时且最多 256 条运维记录、关联 Attempt/Run、合并内存提示，再按订阅查已见 ID。toTransitionFact 最终不用 executionRef。将现有提示解码、按 epoch 与 sequence 识别、合并和截断逻辑留在 host 域一处。投影在此基础上补任务归属，采集只取同轮共享的必要字段。先复用一份轮次内快照，再移除采集对任务联查的依赖。无额外日志、队列或常驻缓存。保留原 [DomainEvents](../../apps/server/src/platform/sqlite/DomainEvents.ts) 的有界运维记录，未订阅时也能诊断。它不保证完整回放，保留窗口外的未知区间要显式报告。不能用全局 sequence 的数值跳跃证明丢失了主机事件。

**运行提示与用户阈值分开。** 当前投影的 pressure_threshold 来自准入因内存不足而等待，不等于用户阈值越界。进入动态的主机运行提示来自 admission.notices，[原始事实回退](../../apps/web/src/domains/work/activity/activityObservationFacts.ts) 仅接文件和新闻。新增用户阈值事件时要补上观察消费和个人提醒的实际入口，避免同一 noticeId 再展示一次。主机原游标 token 为空，不能直接套用 connectorNotifications 的外部首轮判断。沿用真实新事实回执和本人通知偏好，无需启动 Automation。

以 0、1、10 个关注验证。十个关注同轮至多引起一次刷新，采集不查任务归属，纯提示无需持续采样。重复唤醒、压力采样变频、缺测、重启及休眠均不能虚增持续时间。首轮与稳定期不刷事件，异常和恢复各一次，通知只按本人偏好发送，关图后继续，删除最后一项后无额外采样。用户阈值始终不改变准入或回收策略。

## H1 受管进程实测

2026-12-29 在 WSL2 6.18.58.1、Node 26.13.1、pnpm 12.14.0 上验证。临时夹具使用 `systemd-run --user --quiet --wait --pipe --collect --unit=exodus-measure-$$ --property=Delegate=yes --property=DelegateSubgroup=runner --property=MemoryMax=5G` 创建独立服务。在该服务内启用父组 `+memory`，用临时 HOME 运行 `pnpm exec vp test run apps/server/test/host/admission/resourceAdmission.delegated.test.ts --maxWorkers 1`。夹具已移出工作树，不属于常规测试。

夹具将工作负载根目录限定在该服务的独立子树，用独占夹具替代全机锁。它加载真实 Pi 受管 Bash 脚本和受保护主目录处理逻辑，以两个不同的会话、运行身份接入准入服务，替代 Pi 工具注册和 HTTP 传输。实际执行了主机采样、项目租约、子进程握手、内核成员及限额核验、bwrap、子树排空和目录删除。在 A 确认成员后放行 B 请求，等 B 报等待再启动 A 负载。两份隔离小项目分别编译一份 TypeScript 源文件和运行一项 Node 测试。

| 最终轮          | 准入过程                               | memory.max 字节 | memory.peak 字节 | 退出实证              |
| --------------- | -------------------------------------- | --------------: | ---------------: | --------------------- |
| A，`pnpm build` | 直接预约，启动、确认和释放均为 200     |      1073741824 |        103165952 | 产物存在，populated 0 |
| B，`pnpm test`  | 先 202，A 释放后 200，进入与恢复各一次 |      1073741824 |         41988096 | 1 项通过，populated 0 |

同轮 guest 可用 3973644288 字节，5 GiB 服务余量 3509329920 字节，目标组及其余四层祖先均为 `max`。两组 `memory.events` 的 max、oom、oom_kill 都为 0，清理后预约归零。另一次启动提交组外 PID，返回 409 `membership_unverified`，目录和预约均释放。争用中第三请求用 1 KiB 上限读取项目清单，准入 204，连文件读取共 1.28 ms。一次复测遇到 A 自身也因压力等待，按全局总数断言失败。改为逐运行检查等待原因与恢复，保留 B 必须发生竞争的断言。

单文件回归使用 `pnpm exec vp test run <文件> --maxWorkers 1`。受控文件系统下 [measurement](../../apps/server/test/host/admission/resourceAdmission.measurement.test.ts) 1 项和 [scenarios](../../apps/server/test/host/admission/physicalResourceAdmission.scenarios.test.ts) 7 项通过，覆盖按旧组实际额度记账、未知额度隔离和排空恢复。[HostResources](../../apps/server/test/host/perception/telemetry/HostResources.test.ts) 10 项和[空闲采样](../../apps/server/test/host/perception/telemetry/HostResources.idle.test.ts) 2 项通过。[会话管理](../../apps/server/test/execution/sessions/ProviderSessionManager.test.ts) 67 项和[池策略](../../apps/server/test/execution/sessions/idleSessionPool.test.ts) 13 项通过。故障复现中过期样本曾一次误退两个会话，修复后同一份新鲜样本最多触发一次压力回收。

### 双 Bot、第三路聊天与受限进程触顶

同日在 WSL2 复用 [Pi 会话夹具](../../apps/server/test/testkit/pi/piGuardedSession.testkit.ts)。隔离 SQLite 中为两个 Main Bot 分别绑定项目并授予工作权，第三个 Bot 只读。三路均经固定版本 Pi、真实执行许可 HTTP 与本地可编程模型端点。模型脚本指定工具调用，未测试自然语言选工具。继续隔离工作负载根目录并替代全机锁。首轮夹具未向请求上下文提供准入服务，资源请求返回 HTTP 500。修正服务注入后，生产处理器直接调用真实准入服务。

在上文独立单元中改用 `MemoryMax=6G`、`MemorySwapMax=0`、`OOMPolicy=continue`，用外层 bwrap 隔离网络、PID、临时 HOME 和文件挂载，只开放本次单元的可写 cgroup。运行 `pnpm --dir apps/server exec vp test run test/host/admission/resourceAdmission.delegated.test.ts --maxWorkers 1`，最终一项通过。触顶试验仅在临时夹具中运行，未加入常规套件。

| 末轮操作                      | memory.peak 字节 | 实测结果                                                              |
| ----------------------------- | ---------------: | --------------------------------------------------------------------- |
| A 编译 300 个 TypeScript 模块 |        247549952 | `pnpm build` 产物存在，正常释放                                       |
| B 运行 Node 测试              |         41418752 | `pnpm test` 通过，从首次 202 到获准 1015 ms，等待与恢复各一条         |
| B 单独触发操作限额            |       1073741824 | 子组 oom 和 oom_kill 各 1，命令退出 137，宿主记录一次 `confirmed_oom` |
| B 再次执行受管命令            |         11853824 | 写入成功，所有子组排空并删除，剩余预约 0                              |

编译期间 guest 可用 7254499328 字节，独立单元余量 5160939520 字节。第三路 1 KiB 有界准入和文件读取共 0.22 ms，已打开的第三个 Pi 会话从发起到回合完成 61.29 ms。完成时 A 仍在运行，B 因重任务槽位等待。上一轮分别为 0.32 ms 和 83.15 ms，样本仅两次，不推断延迟分布或界面响应。

故障注入前复核启动 PID、目录、内核成员、1 GiB 单操作限额和父级禁用交换，guest 可用 7312699392 字节，独立单元余量 5282312192 字节。仅在 B 的单独子组内分块触碰内存，申请总量封顶 1088 MiB，父组 `memory.events.local` 中 max、oom、oom_kill 都为 0。正常构建和测试均未触顶，保留 1 GiB 默认额度。大型真实项目、生产目录与全机锁、原生 Linux 和其他平台仍为 `NOT_VERIFIED`。

### 工作区租约与进程组复验

同一进程重建准入服务，用原受控文件系统模拟旧组先未排空、后确认排空。修前确认后恢复仍被阻塞。修后按进程组目录在现有工作区预约集合中释放对应项。此测试覆盖服务重建，未验证生产中是否会触发该重建。运行 `pnpm exec vp test run apps/server/test/host/admission/{physicalResourceAdmission.scenarios,resourceAdmission.measurement,resourceAdmission.idle}.test.ts --maxWorkers 1` 通过 10 项。

临时受管进程夹具只更新预约接口。首次单元名称未通过隔离检查，修正名称后复用上文命令。5 GiB 父组中两个任务完成，额外出现一次压力提示，原断言失败。6 GiB 对照保持原断言通过，构建与测试峰值 101,543,936 和 39,419,904 字节，等待与恢复各一次，外组 PID 被拒，预约归零。未改变产品水位、队列或单任务额度。

5 GiB 加采样日志复跑通过。首任务结束时可用 3,435,216,896 字节，构建和测试峰值分别为 98,705,408 和 41,463,808 字节，仅出现一次等待和一次恢复，外组 PID 被拒，预约归零。前次额外压力提示没有同期采样，原因未确认。

**取消时序。** 上述实机验证后，使用受控文件系统和测试时钟复现两处中断。等待循环删除空组后、排空结果返回前关闭服务，原先再次读取已删除的目录，会让检查点恢复永久等待。现只在拿到许可后保护本轮准入更新，确保接收排空结果、释放预约、结算状态连续完成。未证实排空仍阻塞恢复。首次接管旧组时取消构建，原先未撤回采样就释放主机锁。现先登记退出清理，再接管，最后启动等待循环。

`pnpm exec vp test run apps/server/test/host/admission/physicalResourceAdmission.scenarios.test.ts --maxWorkers 1 -t 'shutdown interrupts|startup is cancelled'` 在撤去上述两处修复时两项均失败。恢复修复并将过滤条件扩展至 `shutdown interrupts|startup is cancelled|rebuilt admission`，三项通过。未在真实内核上注入该中断时序。

调整接管和退出顺序后重跑 5 GiB 实机夹具通过，构建与测试峰值 130,674,688 和 40,243,200 字节，等待与恢复各一次，拒绝外组 PID，预约归零。临时夹具已移出工作树。

# 环境观察与宿主资源管理

返回[规划入口](README.md)。以 [产品 D26、D27、§6](../specs/product.md#6-环境观察自动工作资源协调与权限准则) 和 [架构 §4](../specs/architecture.md#4-状态域环境观察与宿主物理资源准入) 为准。前端仅约定必要操作和状态。

## 1. 决策摘要

**已确认的方向。** 环境管理设备、账号和关注，动态供回看，自动工作按需开启。没有模型也能完整使用关注。日常优先告诉 Bot，保留手动入口和 Git、PR、文件等专业视图。电脑观察覆盖硬件资源、系统运行和工作环境。多个 Bot 共用执行宿主的保护，无需先订阅。

**授权分开判断。** 用户可预先授权指定 Bot 添加低风险公开来源。私人账号、扩大读取范围、披露和持续执行分别核验。关注在 Bot 离线或页面关闭后仍能运行。主机准入始终独立于关注。

## 2. 现有架构与演进原则

### 2.1 三条实际链路

生产装配见 [runtimeLayer](../../apps/server/src/composition/runtime/runtimeLayer.ts) 和 [observationCollectors](../../apps/server/src/composition/connectors/observationCollectors.ts)。来源定义描述可接受的配置，装配决定有哪些驱动能运行。目录里有字段不能证明驱动可用。

| 链路       | 现有职责与交接点                                                                                                                                                                                                                                                                                                                                                  | 需要保持的结果                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 配置与写入 | 手动入口和网页提案由本人核对。公开直链另走 [Main 委托](../../apps/server/src/automation/rule/delegatedFeed.ts)。[新闻](../../apps/server/src/observation/subscription/newsSource.ts)和 [Forge](../../apps/server/src/observation/subscription/forgeSource.ts) 各自校验来源，复用 [订阅事务](../../apps/server/src/observation/subscription/subscriptionCrud.ts)。 | 预览无副作用。重试命中原回执。相同意图复用有管理权的订阅，不暗中恢复已暂停项。       |
| 采集与消费 | 轮询、监听和宿主事件按各自寿命采集。[事实提交](../../apps/server/src/observation/fact-sink/ObservationFactSinkLive.ts)协调游标与事实。[动态读取](../../apps/server/src/observation/feed/ObservationFeedLive.ts)、提醒和 Automation 共享事实引用。                                                                                                                 | 失败保留上次成功和缺口。新增、修订、通知投递和任务完成各有证据。关闭提醒不影响采集。 |
| 宿主资源   | [HostResources](../../apps/server/src/host/perception/telemetry/HostResources.ts) 提供样本。重任务准入、回收和个人提醒独立判断。操作系统执行进程限额。                                                                                                                                                                                                            | 无关注也受保护。取消关注只释放自身需求，过期样本不能证明已经恢复。                   |

### 2.1.1 后端审查顺序

[首轮架构复核](environment-observation-history.md#后端架构复核)已按下列场景执行。后续只有复现行为分歧、确认同一规则有多处维护，或测得实际开销时才改代码。每段记录调用方、反例和验证结果，未发现问题就保留现状。

1. **相同配置由几处解释？** 从公开直链、静态列表和区域的创建走到编辑回填、保存和下一轮读取。对照可信发布清单夹具的非默认过滤与升级。检查 Web、命令和驱动是否各自计算同一身份。重复的规范化归来源定义，通用声明配置沿用[共享编码](../../packages/shared/src/observation/registryConfig.ts)。本人确认、Main 委托和项目绑定分别验权。用同目标不同过滤、并发创建、旧版本和撤权重放检验。
2. **增加或退出一个来源会牵动哪些模块？** 比较内置 [collectConnectorBatch](../../apps/server/src/composition/connectors/collectConnectorBatch.ts) 与可信驱动直接提交的路径。跟踪一次新增、一次修订及一次暂停中的在途结果。检查版本、游标、缺口、退避和通知是否有两套判定。若同一事实触发重复工作，先定位在采集、提交还是消费阶段产生。保留提交前的代次检查、事实事务的游标比较和领取时的授权复核。用[扩展验收](environment-observation-delivery.md#扩展验收)验证退出后仍可按权回看。
3. **共享样本是否引入了共享决策？** 分别取消提醒、关闭详情、结束受管任务。检查采样需求是否按实际消费者释放，旧样本有没有重复计时，预约是否等到真实退出才释放。用[主机实测](environment-observation-host.md#双-bot第三路聊天与受限进程触顶)限定结论，调整默认额度还需代表性负载。

修复时沿现有调用链替换全部受影响的消费者，删除旧分支和仅验证旧算法的测试。保留行为回归。两次调用同一个纯函数不构成两套规则，跨时间点的复核也不能仅为减少调用次数而删除。

**项目删除后的采集。** [订阅存储](../../apps/server/src/observation/truth/observationStore.ts) 统一判断项目与 Bot 是否仍有效。时钟扫描、下次唤醒和到期推进均排除失效订阅，Webhook 在限流前排除失效目标。写入事实时在事务内复核。工作流空轮询也要检查项目，启动前再次核对订阅版本与归属。保留已记录的历史。

**准入约束。** [CommandAdmission](../../apps/server/src/execution/binding/CommandAdmission.ts) 禁止嵌套。admit 和 admitInternal 复用 transact 的事务外 prepare，重放跳过联网。委托在取数前先检查授权，提交和回执重放在事务内执行 authorize，禁止在其中联网。两者共用 createSubscription 与提交后提示，各自封装回执。[BotHostGrant](../../packages/contracts/src/host/connection/executionHost.ts) 的远端 read、dispatch 和 Automation grant 均不授予个人订阅管理权。

### 2.1.2 扩展边界

声明式文本来源由 [defineRegistrySource](../../packages/observation-core/src/source.ts) 统一开启 `reuseByConfig`，新闻与 Forge 在各自定义中声明。仅复用作用域一致、没有独立调度的相同配置。没有调度时不能单独指定到期时间。外部账号仍先验权。直接提交事实的扩展缺少账号代次、项目绑定复核及通知事务，装配时拒绝携带私有账号策略的来源或接管内置新闻、邮件、日历及 Forge 采集，轮询和推送适用同一限制。

下表用于判断新需求是否能在原处完成。先用已有配置表达，只有新增权限、执行能力或恢复语义才调整对应契约。

| 新需求       | 最小改动                                                           | 保持不变                         |
| ------------ | ------------------------------------------------------------------ | -------------------------------- |
| 新网站或协议 | 已有 Feed 只加配置。独立协议才加来源定义、记录编解码、驱动和装配。 | 调度、事实库、规则、Worker       |
| 新硬件指标   | 已采到的值只加条件和测试。缺数据才补平台采样与出处。               | 主机订阅类型、计时方式、准入策略 |
| 新重任务     | 接真实启动器，复用预约、作用域核验与释放。                         | 宿主队列、其他启动器、观察服务   |
| 新响应方式   | 复用 Automation 的授权、预算和投递，新增具体动作。                 | 来源驱动、游标和事实格式         |

**后续建议的触发条件**

- **动态页面和任意框选。** 先收集静态列表或[唯一文本块](environment-observation-delivery.md#网页范围与提案)无法覆盖的真实样例。需要执行脚本时再评估独立浏览器上下文，逐请求限制出站和重定向，隔离凭据与下载，限制时间、内存、并发并按次销毁。登录态另行授权。
- **第三方采集器。** 只有声明式配置和可信内置驱动反复无法表达某类来源，才评估第三方包的权限、隔离、升级、撤销和清理。[文档扩展](../../docs/document-extensions.md)的[试跑和审批](../../apps/server/src/observation/extensionRequests.ts)不授予联网、凭据或安装权。
- **Bot 自动修复。** 当前按需提供建议，由本人预览保存。先用实际改版样例衡量误报、漏报和人工修复成本，再判断是否值得主动建议。后台轮询保持无模型，改变目标或扩大读取范围必须重新核验。
- **更多指标和预算调整。** 有具体告警需求且能证明样本新鲜度时再开放对应指标。只有代表性项目复现排队、误拒或资源不足，才调整默认额度或并发。沿用现有采样和准入。

### 2.2 后端的权威边界

- **配置归来源。** [EnvironmentSourceDefinition](../../packages/observation-core/src/source.ts) 已有 schema、规范化、描述、可选 admitSubscription 与账号策略。[驱动注册](../../apps/server/src/observation/collectorDriverRegistry.ts) 决定如何运行。sourceCatalogFields 由 schema 描述字段，目录也有内置回退，不能据此宣称可采集。禁止统一用 normalizeTarget 作持久记录。文件有展示摘要与完整路径配置之别，Gmail、IMAP 共用 mail 种类但配置不同，Forge 的摘要不总可反解。按来源复用已有纯函数，不加空接口或全局配置语言。
- **预览是有界查询。** 新闻识别与已授权配置回读沿用现有 observation RPC、client-runtime 和来源装配。只返回可展示字段和供命令原样回传的规范值。用户改范围、账号、过滤或目标后废弃旧结果。预览不存草稿、不推进游标、不发事件。保存重新校验当前身份、版本、来源与账号代次。目标已变或权限已失效则拒绝，样例自然更新无需重复确认。
- **写入归现有命令。** [ObservationCrud](../../apps/server/src/automation/rule/observationCrudService.ts) 经 CommandAdmission 调 [subscriptionCrud](../../apps/server/src/observation/subscription/subscriptionCrud.ts)，实际写入后在提交时登记调度唤醒。保留命令指纹、回执与乐观版本。不能将 observationStore.findSharedSubscriptionsInTx 的四字段匹配直接暴露。先授权后查，事务内按宿主、所有者、项目、专属 Bot、来源、目标、凭据身份和过滤精确复核，另验当前授权代次。只返回可管理的相同项，已暂停的不自动恢复。不同过滤允许另建。相同身份重新授权保留订阅，切换身份另建。并发重试同一命令先查回执，跨命令同意图也需在写事务内复用。保留宿主专用订阅与显式 ID 的约束。
- **事实归原事务。** [collectConnectorBatch](../../apps/server/src/composition/connectors/collectConnectorBatch.ts) 在事务外获取结果，提交时重查 active、版本、归属及适用的账号代次。[ObservationFactSinkLive](../../apps/server/src/observation/fact-sink/ObservationFactSinkLive.ts) 保持游标 CAS、采集代次内去重、实体修订、SourceRef、覆盖区间与缺口。关联检查点、通知记录与需要的 outbox 同事务，提交后唤醒。并发输家丢弃过时结果。失败保留最后成功状态，区分空结果、过期、缺口与凭据失效。externalCollectionAuthority 的私有账号健康不能套给公开新闻。
- **消费各自负责。** [ObservationFeedLive](../../apps/server/src/observation/feed/ObservationFeedLive.ts) 提供 readAfter/subscribe。动态、历史、收件箱按当前权限读取。事项只关联引用。归档、已读、解除关联、关闭页面均不删事实或停采。沿用通知偏好，新建默认安静，主动告知须有支持的渠道，不假设写通知记录等于已送达。仅需用户决策才占待处理。删除走现有引用失效与规则解绑，归档 Bot 不停止共享关注。
- **持续工作只归 Automation。** [消费进度](../../apps/server/src/automation/delivery/automationFeedConsumer.ts) 持久推进。observationClaim 复核披露、项目、工具、持续权、频率及预算。模型动作只给 ThinObservationWakeHeader，按需读有权来源，按 deliveryId 幂等启动独立 Worker。确定性动作沿用 Workflow 等既有执行。提交前、领取时、启动前和报告投递前分别复核，撤权后扣留不可投递结果。observationRecovery 先对账，未知不当作未执行。无规则不调用模型，不要求停掉内部消费循环。Main Stop、取消工作、停规则、暂停关注、撤披露互不替代。
- **对话配置。** [订阅](../../packages/contracts/src/observation/subscription/commands.ts) 与 [规则](../../packages/contracts/src/automation/rule/commands.ts) 的公开命令要求人类主体。普通消息中的网址可以带入草稿。网页提案由本人选择、预览和保存。网页、模型文本和局部工具参数不能授权。
- **公开 Feed 委托。** 默认关闭，由本人在宿主上按 Bot 开启或撤销。只接受本人 Main 中明确选定的公开 HTTPS 直链，绑定消息、目标和授权版本，保留真实 Bot 身份。授权不含列举个人关注、修改、恢复、删除、使用私人凭据或创建规则。撤销阻止未提交和后续的委托写入，已保存的关注由本人继续管理。Worker 不继承委托。

### 2.3 电脑状态与多 Bot 保护

共用 HostResources 的实际采样，分别处理重任务许可、用户关注和空闲会话回收。保护始终独立于订阅和页面。详见[主机实现与 H1、H2 验收](environment-observation-host.md)。

### 2.4 现有实现与依赖取舍

| 范围                | 既有选择与重新评估条件                                                                                                                                                                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新闻与 HTML         | [来源定义](../../packages/connectors/news/src/definition.ts)负责新闻配置，Web 不再手工计算身份。[发现](../../packages/connectors/news/src/discovery.ts)与[静态页面](../../packages/connectors/news/src/staticPage.ts)沿用受控读取，直接依赖 parse5 8.0.1。保留 RSS、Atom 与 JSON 解析，无常驻浏览器。 |
| Forge 与 Workflow   | 复用 ForgeReadCache、PullRequestSharedObservation 和已有 Tracker 读取。PullRequestReadCache 别名仍有消费者，待静态引用、公开导出与扩展契约全迁移后删除。workflowWaitCollector 和 pullRequestFeedWait 的轮询步骤仍有业务状态，保留各自身份和完成条件。只迁走重复请求。                                 |
| 文件、Webhook、时钟 | 沿用原生监听、挂载回执，Webhook 入口验证与去重，schedule 用 ScheduleDueHint。文件路径准入不授写权，不改变 Bot 工作目录。保留既有事件驱动方式。                                                                                                                                                        |
| 日历                | 保留[现有解析](../../packages/connectors/calendar/src/facts.ts)。ical.js 仅有 IANA 名称时的夏令时结果有差异，且接受未知区。等时区、提醒与历史检查点等价后再考虑替换。                                                                                                                                 |
| IMAP                | 保留[现有会话](../../packages/connectors/mail/src/imapSession.ts)。ImapFlow 对照未满足累计响应上限，额外命令的授权等价性也未验证。与日历的[实测数据](environment-observation-delivery.md#62-邮件与日历对照)一并保留。                                                                                 |
| 运行时              | 复用 Effect、原 HTTP、SQLite、EffectOutbox、原生文件事件、Pi 与 Scope。无第二个运行时、配置服务、审批系统、凭据库、调度器、事件总线或自动工作总开关。不引入整套 Google SDK、RSS 框架、常驻浏览器或云推送前提。                                                                                        |

**迁移纪律。** 来源内部的重复算法和只验证该算法的测试随调用方一起移除，保留用户行为回归。先检查旧行、版本、历史引用、公开 API 和安装数据夹具。无法无损辨认的旧记录提示修复，不强推默认值或静默重绑。必须迁移时只走既有迁移链，提供一次性转换、失败回滚和旧读删除条件，禁止长期双写。

## 3. 用户流程与最小交互约束

以下描述产品目标。当前对话能直接办理的范围以[公开 Feed 委托](#22-后端的权威边界)为限，网页提案仍由本人保存。逐项落地情况见[分批记录](environment-observation-history.md#2026-12-29-分批记录)。

普通用户在原对话说“关注这个博客”。授权内且目标唯一时直接办完并告知范围。首次未授权可仅确认这一次，也可主动开启以后免确认。无 Bot 或高级用户可从已有环境监听入口粘贴网址、直填 Feed 或在授权目录和 PR 旁发起。保留 [设置导航](../../apps/web/src/domains/settings/navigation/settingsNavigation.ts)、[专业视图](../../apps/web/src/space/exodusViewManifests.ts)、[移动监听入口](../../apps/web/src/mobile/screens/MobileSettingsMonitoringScreen.tsx)。现有列表经过 AutomationRules，移动端已有开关入口，不能推断所有配置已可用。首期桌面和窄屏只要求能核对范围、查看结果、暂停及修复，不建独立配置页，不重排导航或移除现有视图。

| 用户意图     | 确认、成功和恢复                                                                                                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 关注博客     | 粘贴首页、栏目、文章或源 → 宿主验证来源和范围，可查看最多三条样例 → 授权内单一明确来源直接保存，多源区分全站、栏目和评论 → 默认私有、每 15 分钟、最近 20 条，保留高级过滤 → 先显示已保存，再回读首轮结果。无源、登录、暂时不可达、解析失败、有效空源与过滤为空分开。修复目标须重新核对范围，暂停后恢复先建立基线。 |
| 关注 Gmail   | 选“仅连接”或“连接并私下关注收件箱”。后者明示 INBOX、通知方式与 Bot 不可见。已有账号可直接选，标签按名称选。授权成功但订阅失败仅重试订阅。已连接、快照完成和收到首封新信分开。暂停保留授权，撤销连接标明影响。                                                                                                      |
| 关注 GitHub  | 粘贴仓库或 PR 地址，宿主解析 host、仓库、编号，核对项目和凭据，列出实际支持的 PR、单个 PR checks 或 Issue 范围。先展示真实对象，后回读同步。仓库级 Actions 和 Release 暂不承诺。凭据轮换先重验，错误地址允许改正。                                                                                                 |
| 关注目录     | 当前授权目录 → 预览匹配与排除 → 保存 → 确认当前版本已挂载。项目切换、目录失效、权限撤销、监听中断分别提示。重选、重挂载后显示缺口，暂停前列出关联工作。                                                                                                                                                            |
| 关注电脑     | “这台机器内存持续紧张时提醒我” → 核对执行机器、指标范围、持续时间和恢复条件 → 显示当前采样与上次跃迁。取消关注不关闭保护。                                                                                                                                                                                         |
| 有变化就做事 | 只提醒沿用本人通知偏好，处理一次走单次披露。持续总结时才选执行者、范围、预算、报告受众。订阅已成功而规则失败只重试规则，拒绝授权仍可回看。定时工作可单独创建。                                                                                                                                                     |

详情从原观察查询读出最近成功时间、当前版本的采集或挂载证据、覆盖与缺口、可读主体、关联规则和暂停影响。分开呈现等待首采、正常无变化、过期、部分缺失、授权失效、故障及暂停。没有证据显示未知。内部键仅用于诊断。见[实施卡与验收](environment-observation-delivery.md)。

# 环境观察与宿主资源管理

从[开工索引](README.md)选择任务。以 [产品 D26、D27、§6](../specs/product.md#6-环境观察自动工作资源协调与权限准则) 和 [架构 §4](../specs/architecture.md#4-状态域环境观察与宿主物理资源准入) 为准。前端仅约定必要操作和状态。

## 1. 决策摘要

**已确认的方向。** 环境管理设备、账号和关注，动态供回看，自动工作按需开启。没有模型也能完整使用关注。日常优先告诉 Bot，保留手动入口和 Git、PR、文件等专业视图。电脑观察覆盖硬件资源、系统运行和工作环境。多个 Bot 共用执行宿主的保护，无需先订阅。

**已确认的配置原则。** 用户可预先授权 Bot 添加低风险公开来源，范围明确且授权有效时直接完成。私人账号、扩大读取范围和持续执行分别按对应权限核验，缺少授权时由本人确认。以下实施顺序和首期授权范围均为建议。本次确认只确定产品设计，不授予实际操作权限。

1. **先让一次关注确实生效。** 普通网址到首轮同步打通后，手动、对象入口和对话共用宿主解析、预览、写入和回读。删掉 Web 的新闻身份计算。同期单独修复 Forge 已确认的配置错位。
2. **让电脑状态可持续关注。** 既有采样器按实际需求工作，原始数据留在有界历史，持续越界、恢复、任务受阻等变化才进入事实层。采集、提醒和自动处理独立。
3. **验证多 Bot 重任务能安全跑完。** 先测受管构建的硬上限、等待和清理，再决定是否调整。操作系统管调度和强制限制，Exodus 管自己的准入和回收。拒绝第二套队列、全机进程托管、模型调度和无证据的资源预测。

静态审查基线和排除项见[开工索引](README.md)。运行、成本和发行环境均为 `NOT_VERIFIED`。

## 2. 现状、目标和处置

### 2.1 三条实际链路

生产装配见 [runtimeLayer](../../apps/server/src/composition/runtime/runtimeLayer.ts) 和 [observationCollectors](../../apps/server/src/composition/connectors/observationCollectors.ts) 的 layerObservationSources、layerObservationCollectors、registerAutomation。下文相对源码名以 apps/server/src 为默认根，连接器指 packages/connectors，各测试见 §5。

| 场景          | 现状调用、所有权与失败点                                                                                                                                                                                                                                                             | 目标变化                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| 网页或 Feed   | Web 的 buildNewsIdentity → 订阅命令 → ObservationCrud.dispatchCommand → createSubscription → newsCollectionConfig → makeNewsCollectorDriver → collectConnectorBatch。Feed 已注册。URL 合法不等于能解析，普通 HTML 缺发现，坏摘要可能得不到轮询间隔。Web 回填还会丢非预设间隔或条数。 | 宿主发现并验证，写入前复核。首批可回看，下一次真实新增才按意图告知。直接 Feed 和网页只维护一条采集路径。       |
| Gmail         | ExternalAccountsPanel → useExternalAccountsHost → gmailDesktopAuthorization → oauthTokenManager，授权后另建 external.mail → gmailObservationExchange → makeGmailSync → 正式提交。授权成功不产生 INBOX 订阅。profile 锚点、首批快照和 History 增量有实现，历史过期需重建。            | 明确只连接或连接并关注。一次用户选择可串起两步，失败只重试缺失步。重启后分清积压和新信。                       |
| 文件到 Worker | WorkspaceWatchEditor → workspaceWatchModel → 订阅回执 → supervisePush → workspaceFileWatch.startSession/commitChanges → FactSink → Feed → automationFeedConsumer → observationClaim → observationExecution → WorkService。挂载失败、授权不足、预算不足各自处理。                     | 以当前版本的真实挂载回执为准。无规则只记事实。停规则阻止后续，已启动工作用 WorkCancelCommand，报告前复查受众。 |

当前依赖与拟调整处如下。箭头表达数据流，跨域装配仍由 composition 负责。

```
现状  多个编辑器拼身份 → 人类命令 → SQLite 订阅 → 已注册驱动 → 事实与游标 → 动态 / 通知 / Automation
      主机采样 → 资源准入与投影 → 定期读取运行提示 → 主机事实

目标  手动 / 专业对象 / 对话意图 → 来源校验与预览 → 本人确认或核验既有委托 → 同一订阅写入
      到期拉取 / 文件事件 / 已验证推送 / 主机跃迁 → 原 FactSink 与 SQLite → 原 Feed
      授权查询 → 动态与历史     已提交变化 → 按偏好提醒     经授权的规则 → Worker 或确定性工作
      HostResources 样本 → 重任务准入 / 空闲会话回收 / 用户关注条件
      准入的真实跃迁 → 有界运维日志 → 设备投影；有订阅时再按原事件 ID 写观察事实
```

### 2.1.1 后端整合顺序

保留写入、采集、消费三条路径，主机准入独立运行。随用户场景消除重复。

| 现有实现                                                                                                                     | 整合方式                                                                                                                                                                                                                                        | 保留的差异                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 不同入口各自编码目标、过滤、凭据并拼订阅                                                                                     | 来源定义负责记录的规范化与往返校验。本人提交和委托提交各自完成授权，直接调用 subscriptionCrud 同一创建事务，返回真实结果。去掉 Web 手工构造的新闻身份和订阅。                                                                                   | 账号选择、目录选择和来源发现仍由各自入口完成。原公开命令仍限人类。                                                             |
| observationCrudService 写规则和写订阅成功后都会使轮询提示失效                                                                | 保留既有分派点。只在确实改变采集资格或到期时间后使对应提示失效。普通规则编辑仍通知执行消费。                                                                                                                                                    | [ruleLifecycle](../../apps/server/src/automation/rule/ruleLifecycle.ts) 在 Bot 归档时直接暂停所属订阅。不能只监听订阅命令。    |
| observationCollectors 的 intervalMs 和 collect 对 PR、Issue、新闻、邮件、日历分别解码两次。轮询循环还复制了推送用的 readLive | 先直接复用 readLive。用新闻一项试验把本轮解码结果与到期执行放在同一局部作用域，沿用原驱动和 collectConnectorBatch。若必须改变公开驱动接口或引入跨轮缓存才能省一次纯解码，就保留两次调用同一函数。无效配置在写入时拒绝，存量错误由状态查询解释。 | 保留注册时的来源定义与运行时驱动装配两个时点。邮件要选择协议，日历有检查点，文件有挂载寿命。不能把“无到期时间”一概解释成故障。 |
| collectConnectorBatch 和 collectHost 在写入前查状态，FactSink 再核对目标                                                     | 来源重验采集开始时的版本与权限，FactSink 管当前目标、游标 CAS、事实与修订。文件监听保留逐页 isCurrent 和最后一页才提交完整清单的顺序。                                                                                                          | 当前版本无法证明异步结果属于这版配置。相同查询可复用，不同时间点的校验要保留。                                                 |
| 将一次变化分别当作动态、提醒、自动任务的发生依据                                                                             | 原事实 ID 与修订是共同引用。动态按权限读取，提醒只针对新提交的适用变化，持续规则只从 Feed 消费。沿用各自回执。                                                                                                                                  | 原始事实、用户已读、报告送达、任务完成分别有证据。保留 Workflow 等待自身的检查点。                                             |

**准入约束。** [CommandAdmission](../../apps/server/src/execution/binding/CommandAdmission.ts) 禁止嵌套。admit 有事务外 prepare，admitInternal 只有事务内 authorize。两者共用 createSubscription 的已解码参数与提交后提示，各自封装回执。重放免取网可沿用 transact 的 prepare 时点，authorize 内禁止联网。[BotHostGrant](../../packages/contracts/src/host/connection/executionHost.ts) 的远端 read、dispatch 和 Automation grant 均不授予个人订阅管理权。

### 2.1.2 扩展边界

[一期范围](../specs/product.md#5-阶段范围与演进路线)已含 Bot 按需创作。优先由 Bot 根据样例拟定网页观察配置，宿主验证并持续采集。只有缺少提取能力时才考虑创作扩展。[已有草稿试跑与送审](../../apps/server/src/observation/extensionRequests.ts)面向文档包，[文本扩展](../../docs/document-extensions.md)不能自行联网。公开 Feed 预授权不覆盖安装扩展或执行脚本。

| 新需求       | 最小改动                                                           | 保持不变                         |
| ------------ | ------------------------------------------------------------------ | -------------------------------- |
| 新网站或协议 | 已有 Feed 只加配置。独立协议才加来源定义、记录编解码、驱动和装配。 | 调度、事实库、规则、Worker       |
| 新硬件指标   | 已采到的值只加条件和测试。缺数据才补平台采样与出处。               | 主机订阅类型、计时方式、准入策略 |
| 新重任务     | 接真实启动器，复用预约、作用域核验与释放。                         | 宿主队列、其他启动器、观察服务   |
| 新响应方式   | 复用 Automation 的授权、预算和投递，新增具体动作。                 | 来源驱动、游标和事实格式         |

新增读取权限、执行能力或不同恢复语义时才扩对应契约。现有授权不自动扩大。用[接入与退出验收](environment-observation-delivery.md#扩展验收)检验边界。

### 2.2 后端的权威边界

- **配置归来源。** [EnvironmentSourceDefinition](../../packages/observation-core/src/source.ts) 已有 schema、规范化、描述、可选 admitSubscription 与账号策略。[驱动注册](../../apps/server/src/observation/collectorDriverRegistry.ts) 决定如何运行。sourceCatalogFields 由 schema 描述字段，目录也有内置回退，不能据此宣称可采集。禁止统一用 normalizeTarget 作持久记录。文件有展示摘要与完整路径配置之别，Gmail、IMAP 共用 mail 种类但配置不同，Forge 的摘要不总可反解。按来源复用已有纯函数，不加空接口或全局配置语言。
- **预览是有界查询。** 新增实际缺失的新闻识别与已授权配置回读，沿用现有 observation RPC、client-runtime 和来源装配。只返回可展示字段和供命令原样回传的规范值。用户改范围、账号、过滤或目标后废弃旧结果。预览不存草稿、不推进游标、不发事件。保存重新校验当前身份、版本、来源与账号代次。目标已变或权限已失效则拒绝，样例自然更新无需重复确认。
- **写入归现有命令。** [ObservationCrud](../../apps/server/src/automation/rule/observationCrudService.ts) 经 CommandAdmission 调 [subscriptionCrud](../../apps/server/src/observation/subscription/subscriptionCrud.ts)，成功后使既有到期提示失效并唤醒调度。保留命令指纹、回执与乐观版本。当前重复复用主要限私有外部账号，不能将 observationStore.findSharedSubscriptionsInTx 的四字段匹配直接暴露。先授权后查，事务内按宿主、所有者、项目、专属 Bot、来源、目标、凭据身份和过滤精确复核，另验当前授权代次。只返回可管理的相同项，已暂停的不自动恢复。不同过滤允许另建。相同身份重新授权保留订阅，切换身份另建。并发重试同一命令先查回执，跨命令同意图也需在写事务内复用。保留宿主专用订阅与显式 ID 的约束。
- **事实归原事务。** [collectConnectorBatch](../../apps/server/src/composition/connectors/collectConnectorBatch.ts) 在事务外获取结果，提交时重查 active、版本、归属及适用的账号代次。[ObservationFactSinkLive](../../apps/server/src/observation/fact-sink/ObservationFactSinkLive.ts) 保持游标 CAS、采集代次内去重、实体修订、SourceRef、覆盖区间与缺口。关联检查点、通知记录与需要的 outbox 同事务，提交后唤醒。并发输家丢弃过时结果。失败保留最后成功状态，区分空结果、过期、缺口与凭据失效。externalCollectionAuthority 的私有账号健康不能套给公开新闻。
- **消费各自负责。** [ObservationFeedLive](../../apps/server/src/observation/feed/ObservationFeedLive.ts) 提供 readAfter/subscribe。动态、历史、收件箱按当前权限读取。事项只关联引用。归档、已读、解除关联、关闭页面均不删事实或停采。沿用通知偏好，新建默认安静，主动告知须有支持的渠道，不假设写通知记录等于已送达。仅需用户决策才占待处理。删除走现有引用失效与规则解绑，归档 Bot 不停止共享关注。
- **持续工作只归 Automation。** [消费进度](../../apps/server/src/automation/delivery/automationFeedConsumer.ts) 持久推进。observationClaim 复核披露、项目、工具、持续权、频率及预算。模型动作只给 ThinObservationWakeHeader，按需读有权来源，按 deliveryId 幂等启动独立 Worker。确定性动作沿用 Workflow 等既有执行。提交前、领取时、启动前和报告投递前分别复核，撤权后扣留不可投递结果。observationRecovery 先对账，未知不当作未执行。无规则不调用模型，不要求停掉内部消费循环。Main Stop、取消工作、停规则、暂停关注、撤披露互不替代。
- **对话配置。** [环境工具](../../apps/server/src/transport/mcp/toolkits/environment/environment/tools.ts) 目前读环境、改偏好。[订阅](../../packages/contracts/src/observation/subscription/commands.ts) 与 [规则](../../packages/contracts/src/automation/rule/commands.ts) 的公开命令要求人类主体。保留这一限制。用户单次确认走现有命令。预授权路径保留真实 Bot 身份，由宿主在内部准入时核验本人授予的范围，两条路径复用同一个订阅事务、回执和调度唤醒。网页、模型文本和局部工具参数不能授权。
- **首期委托建议。** 默认关闭，由本人为指定宿主和 Bot 明确开启，可随时撤销。只允许该 Bot 在本人 Main 对话中按请求添加无需凭据、范围明确的公开 Feed，归用户私有。目标有歧义先问范围。委托不含列举或读取个人关注、修改、恢复、删除、对外发送或创建规则。只向 Bot 回传该次操作的必要结果，私有样例、账号和既有订阅状态仅向本人显示。撤销阻止尚未提交及未来的委托写入，已保存的关注由用户继续管理。D27 的持续执行授权与此分开，Worker 不继承。

### 2.3 电脑状态与多 Bot 保护

共用 HostResources 的实际采样，分别处理重任务许可、用户关注和空闲会话回收。保护始终独立于订阅和页面。详见[主机实现与 H1、H2 验收](environment-observation-host.md)。

### 2.4 现有实现与依赖取舍

| 范围                | 原地处置、替代范围与退出条件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新闻                | [definition.ts](../../packages/connectors/news/src/definition.ts) 保留 URL、默认值、摘要与旧记录格式。把 [newsCollectionConfig](../../apps/server/src/composition/connectors/newsObservationCollector.ts) 的纯解码和往返校验收回来源定义，驱动、回读、写入共用。迁移 [subscriptionSourceConfig](../../apps/web/src/domains/work/automation/sources/subscriptionSourceConfig.ts) 的新闻分支后删除 buildNewsIdentity、新闻默认值、重复摘要与手工反解。subscriptionRegistryWire 仍服务日历，按调用点清理。保留 RSS、Atom 的 saxes 与 JSON 解析。 |
| HTML 发现           | 首选在 news 包直接声明锁内 parse5 8.0.1 → entities 8.1.0，现有 7.3.0 → entities 6.0.1 仍由其他链使用。新增一个直接运行依赖，不借用 jsdom 开发依赖。替代手写 HTML 解析的需求，无现成 HTML 实现可删。以 apps/server/vite.config.ts 和 scripts/lib/cli-external-packages.ts 实际产物核验闭包、体积与无浏览器启动。若无法发布则保留仅直填 Feed 的诚实边界，重新评估同锁版本。                                                                                                                                                                     |
| Forge 与 Workflow   | 复用 ForgeReadCache、PullRequestSharedObservation 和已有 Tracker 读取。PullRequestReadCache 别名仍有消费者，待静态引用、公开导出与扩展契约全迁移后删除。workflowWaitCollector 和 pullRequestFeedWait 的轮询步骤仍有业务状态，保留各自身份和完成条件。只迁走重复请求。                                                                                                                                                                                                                                                                         |
| 文件、Webhook、时钟 | 沿用原生监听、挂载回执，Webhook 入口验证与去重，schedule 用 ScheduleDueHint。文件路径准入不授写权，不改变 Bot 工作目录。保留既有事件驱动方式。                                                                                                                                                                                                                                                                                                                                                                                                |
| 日历                | [facts.ts](../../packages/connectors/calendar/src/facts.ts) 仍能解旧游标且有编码回退，先保留。用跨时区、夏令时、全天、例外、取消、提醒和历史检查点对照 [ical.js 的时区要求](https://github.com/kewisch/ical.js#timezones)。仅在能完整替代 ICS 解析与对应重复计算、时区数据及包成本可接受时换库，保留授权、同步、提醒。当前净增 0，若换库至少增加一个直接依赖。历史格式先单次迁移验证，停旧写再删旧读。                                                                                                                                        |
| IMAP                | [imapSession](../../packages/connectors/mail/src/imapSession.ts) 保留 TLS、EXAMINE、BODY.PEEK 和有界预览。以 [ImapFlow](https://imapflow.com/docs/api/imapflow-client/) 对照只读协议、UIDVALIDITY、出站限制、登出、断线补偿、IDLE 连接数与打包影响。当前净增 0，只有完整替换自研协议会话后才引入一个直接依赖并重算传递依赖。保留账号身份、游标与事实语义。不能等价就不换，不并行维护两套。                                                                                                                                                    |
| 运行时              | 复用 Effect、原 HTTP、SQLite、EffectOutbox、原生文件事件、Pi 与 Scope。无第二个运行时、配置服务、审批系统、凭据库、调度器、事件总线或自动工作总开关。不引入整套 Google SDK、RSS 框架、常驻浏览器或云推送前提。                                                                                                                                                                                                                                                                                                                                |

**迁移纪律。** 来源内部的重复算法和只验证该算法的测试随调用方一起移除，保留用户行为回归。先检查旧行、版本、历史引用、公开 API 和安装数据夹具。无法无损辨认的旧记录提示修复，不强推默认值或静默重绑。必须迁移时只走既有迁移链，提供一次性转换、失败回滚和旧读删除条件，禁止长期双写。

## 3. 用户流程与最小交互约束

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

# 环境观察后端实施卡与验收

返回[规划入口](README.md)或查看[现有架构](environment-observation.md)。§4 保留首轮目标与验收条件，§5 是按变更选用的检查，§6、§7 记录实测。各卡的目标不能直接当作交付结论。路径简写以 apps/server/src 为根，Web 指 apps/web/src/domains/work/automation，连接器指 packages/connectors。

## 4. 分批实施卡

[主机侧 H1、H2](environment-observation-host.md)独立验收。下一轮按[后端审查顺序](environment-observation.md#211-后端审查顺序)选择相关卡复验。

### A 公开网址关注与首次更新

独立起步。只做公开 RSS、Atom、JSON Feed 和静态 HTML 声明发现，保留直填。暂不做登录网页、浏览器、通用爬取或模型。主验 V1、V2、V6。

1. **先写失败用例。** 在 [newsFeed](../../apps/server/test/observation/news/newsFeed.test.ts)、[采集装配测试](../../apps/server/test/composition/connectors/observationCollectors.test.ts) 和 Web 的 subscriptionSourceConfig.test.ts 锁定当前直填、非预设间隔、maxItems、错误摘要、普通 HTML、首次无日期与第二次新增。用受控本地交换实现，生产不打开回环例外。
2. **收回配置。** 在 news/src/definition.ts 复用 NewsSubscriptionConfig、canonicalNewsFeedUrl、normalizeNewsFilterDigest，接回 newsCollectionConfig 的严格往返解码。定义接入 admitSubscription，检查规范目标、完整过滤和适用的 user:news 范围。保留 news:v1 和现有 URL 规范，不改历史去重键。先审计旧范围值，不能借此拒绝暂停或删除坏记录。编辑从已授权记录回读，值域 900–86400 秒、1–40 条，默认 900 秒、20 条。空过滤与字段缺省正确往返。
3. **只补一项来源查询。** 在 packages/contracts/src/observation/sourceCatalog.ts 旁定义新闻请求与响应的 Effect Schema，沿用 protocol/command/rpcMethods.ts、protocol/rpc/exodusRpc.ts 和 access/session/clientRpcPermissions.ts。接入 transport/ws/handlers 的现有观察查询装配和 [catalogQueries](../../packages/client-runtime/src/observation/catalogQueries.ts) 的 createEnvironmentRpcCommand。输入为网址及可选过滤，或有权编辑的订阅 ID 与版本。输出为候选的名称、范围、样例、规范回填值、原样提交字段和失败原因。只有当前用户能查个人配置。查询回读无需网络。调用者不自行解摘要，不用 URL 或字段名授予权限。
4. **复用交换和解析。** 在 composition/connectors/newsObservationCollector.ts 复用 makeNewsFeedExchange，补齐 news/src/collector.ts 的 NewsFeedExchange 成功结果对 finalUrl 的声明。受控传输逐跳验证和固定解析地址，限 HTTP(S)，拒绝用户信息、内网目标与 HTTPS 降级，无 cookie、OAuth 或环境凭据。取消传递到每个请求。候选建议最多 4 个、并发 2、整体 10 秒、每响应 2 MiB、累计 6 MiB、每次最多 5 跳，含原站和跳转。遇限返回不完整，不能推断唯一。
5. 已知仓库、PR 等专用地址优先给相应范围。直接源先走 parseNewsDocument，防止仅带 items 的任意 JSON 被推荐成 Feed，对既有宽松输入用夹具判断影响。静态 HTML 用 parse5 按最终 URL 和首个有效文档基址解析 link rel 含 alternate 的候选，去重后逐个按同一出站限制实读。跨站候选显示实际宿主。不得将文章页推定为全站订阅。复用 matchesFilter 和 selectLatestSnapshot，展示最多三条已净化样例。无源、无匹配、有效空源、权限受限、超时和语法失败分开。提取代码放 news 包，从既有 collector 子路径提供，不新增通用解析包。
6. **保存和恢复。** 沿用 observation.subscription.create/update，预览结果不受信任。新建及换目标时，先验证调用者、范围和版本，再在 [CommandAdmission](../../apps/server/src/execution/binding/CommandAdmission.ts) 的 prepare 阶段对选定源做一次事务外有界读取，禁止持 SQL 事务请求网络。仅改过滤不再发现网站。事务内重验作用域、版本、规范记录及重复项，回执重放不重复取网。错误目标不保存，超时保留输入，旧配置继续有效。当前端丢回执先用同一命令恢复。保存仅证明已记录，后台首采走原正式提交，失败保留上次成功和重试信息。
7. **首次和后续。** 保留 ETag、Last-Modified、304、429/Retry-After、预算和游标。日常只读选定源。首轮不推送，不唤醒工作。订阅真正同步、第二轮新增只投一次、关闭页面后继续采集作为合入条件。Web 仅在 SubscriptionSourceFields、subscriptionSourceConfig 和提交处接新查询，删除新闻身份构造与反解分支。V1 对比保存、编辑、正式采集三者规范内容，V2 验证真实 SQLite 与通知，V6 验证无 Bot 路径。

**反例校正。** [新闻采集](../../packages/connectors/news/src/collector.ts) 使用进程代次与订阅版本判断连续性，无日期用 observedAt，首次或早于上次同步的条目附 offlineBatch。[通知](../../apps/server/src/composition/connectors/connectorNotifications.ts) 在没有旧 cursorToken 时排除新闻，后续还检查创建时间与实际 recordedFacts。Automation 另行抑制离线工作。因此“第一批无日期必然误报”未成立。分别断言事实、活动投影、通知记录、实际报告和 Worker 数量。特别测试持有旧 token 的重启、跨暂停后的 304 再 200、无日期旧条目重新出现、时间回拨。不得以隐藏全部历史或仅比较发布时间作修复。

### B Forge 配置与采集

独立修复已静态确认的错位，主验 V3。Web 的 AutomationEditorTriggerFields.tsx 有 repo:org/app 示例，grantAndSubscriptionCommands.ts 会补两个 default。[pullRequestCollectionConfig 与 issueCollectionConfig](../../apps/server/src/composition/connectors/forgeObservationCollectors.ts) 要求正确的主机、仓库与规范过滤。示例可把 org 误作主机，默认过滤不能通过解析。无有效配置时驱动可能无到期时间。这个矛盾不代表专业 PR 关注路径也失效。

由服务端按项目绑定生成规范记录和 pullRequestReadScopeKey，复用 pull-request、issue 的 definition.ts。采用驱动能读回的完整配置，覆盖长过滤被摘要化和 Issue 哈希不可逆的情形。移除该入口默认占位、错误示例与手工拼接。原有合法短键仍能读，坏行需明确重选。绑定或凭据在读取期间轮换时丢弃旧结果。验证输入、编辑、首次真实驱动读取、PR checks、错误主机、项目撤权、共享读取与 Workflow 等待，避免扩展到仓库 Actions 或 Release。

### C 对话配置与可选自动工作

依赖 A，主验 V1、V2、V6。已确认允许对低风险公开来源预授权。首期建议按以下范围交付。

1. **本人选择。** 复用可信操作入口提供“仅这次”和“允许这个 Bot 以后直接关注公开 Feed”，默认仅这次。由本人显式授予或撤销。先核对现有授权记录能否表达宿主、本人、Bot、动作、来源范围与撤销版本，缺字段只在现有授权域补足。禁止从外网访问权、Automation 执行权或对话文字推断委托。
2. **核验与写入。** 参照 transport/mcp/toolkits/environment/extensions/tools.ts 的 readToolExecutionCaller 验证本人 Main 绑定及当前运行。未预授权由用户在对话中确认并走原公开命令。预授权只允许按明确请求添加公开 Feed，宿主核验最终地址、凭据需求和范围。候选不唯一先澄清，含敏感参数、需要登录或目标越界时不自动保存。自动路径使用 CommandAdmission.admitInternal 的 authorize 检查和真实 Bot 身份。网络验证在事务外，提交和回执重放复核身份与委托版本。与本人路径共用 subscriptionCrud 的写入、幂等结果和提交后唤醒，不放宽 requiresHumanPrincipal。
3. **撤销与验收。** 覆盖授权内直接成功、仅本次不记为长期授权、过期绑定、其他 Bot、Room、Worker、外部内容诱导、预览后撤销、重复调用及撤销后重放。撤销先提交则在途创建被拒，创建先提交则保留用户的关注并阻止后续委托。私人账号、披露和自动工作仍逐项核验。本人可查看实际范围、操作主体和回执，Bot 不能由复用结果探知已有私有订阅或恢复已暂停项。

subscriptionCrud 在事务内按 §2.2 复用。Web 的 [submitConnectedAutomationEditor](../../apps/web/src/domains/work/automation/connected/automationEditorSubmit.ts) 删掉合成订阅，参照 workspaceWatchModel 校验真实回执，已有关注直接选用。创建规则走 automationRuleCrud 和 automationRuleActivation。部分成功显示“已关注，自动工作未创建”，待批准与已生效分开。回执未知先对账，只重试失败步。并发同目标、不同过滤、已暂停、授权收窄、二次点击和规则被拒均不产生越权复用，不回滚其他人正在用的观察。

### D Gmail 授权与关注

沿用 A 的保存边界与 C 的复用语义，可先做账号链路验证，主验 V5、V2、V6。ExternalAccountsPanel 和 useExternalAccountsHost 目前负责连接，等待授权才短轮询。把“同时关注 INBOX”作为本人明确选择，宿主完成授权后由原可信入口用同一操作标识恢复并提交私有订阅。回调仅完成授权，不能代替用户命令。客户端中断后先查账号及订阅状态，再提示完成缺少的步骤。复用 OAuth 单次尝试、PKCE、身份绑定与代次。标签按需走现有受控 Gmail 交换，使用 [labels.list](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels/list) 取名称，保存稳定 ID。不开额外读取权。

- [desktopGoogleClients](../../apps/desktop/src/backend/desktopGoogleClients.ts) 与 [发行配置](../../.github/workflows/release.yml) 支持三个独立可选公开客户端 ID，开发可显式配置，非法覆盖不静默回退。个人登录、邮件、日历分开。没有发行密钥配置或实包验证证据时不可宣称开箱可用。缺客户端说明原因并保留手动配置。
- 原生 Windows 和普通本机 Host 由本机回环临时端口接收，Windows 连接 WSL 仅在 DesktopBackendLaunch 与 DesktopGoogleCallbacks 的桥接条件成立时走桌面回传。浏览器连接远端 Host 时，浏览器本机回环不等于远端 Host，不能假设弹窗就能完成回调。只提供已支持的手动路径或明确不可用。各自验证取消、超时、重复回调与错误身份。
- gmail.readonly 属于 [Google 受限范围](https://developers.google.com/workspace/gmail/api/auth/scopes)，发行方需按实际发布方式核验 [验证与数据处理要求](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)。配置 ID、发行资格与个人同意分开验收。
- [makeGmailSync](../../packages/connectors/mail/src/gmailSync.ts) 先取 profile 锚点再快照，当前 mail/src/collector.ts 每批上限为 2。保留 History 分页、部分进度、404 缺口重建、发件人与标签过滤。重启后新拉的旧邮件可能带新生产代次，需测试跨页离线标记，必要时沿原检查点保存追赶边界，不能只看生产代次。切账号、撤权时在途旧批次不得写入或报告。
- 保留现有正文与过大消息元数据回退。先比较元数据优先对过滤、预览、离线正文、请求数及下载字节的影响。只有正文按需授权和可用性等价才切换，随后删除被替代的读取方式。不依赖云 Pub/Sub。

### E 文件监听恢复

独立，主验 V7。复用 workspaceWatchModel、WorkspaceWatchEditor 和 workspace/files/observation/workspaceFileWatch.ts 的预览、项目校验和挂载回执。supervisePush 目前同版本同驱动会跳过启动，必须实测监听死亡后是否存在失效信号。证实缺口时从原 session 结束路径清除对应实例、记录缺口并唤醒现有调度，旧回调不能移除新挂载。取代仅靠版本推断存活的分支。授权变化停止旧路径，恢复时重验根目录，保留高级过滤。验证目录消失、重建、跨项目、撤权及多个消费者，不隐式变更执行位置。

### F 同步状态与恢复语义

接 A，分别接入已完成来源，主验 V1、V2、V5、V7。沿 observation/awareness/observationQuery.ts、client-runtime 的 truth/selectors、activityObservationFacts 与 activityProjection 投影。替换仅以创建成功或有历史推断正常的判断。公开来源若仅有退避而无失败证据，沿当前订阅版本记录最近尝试、失败分类与最后成功，优先复用已有记录。无从区分则显示未知。明确动态的原始事件回退与主动告知的差异，不能仅靠客户端隐藏误发。

- news/src/parse.ts 的 finishItem 将身份和内容合成 dedupeKey，改标题可能成为新事实。保留现有去重键，在原事实实体上以源内稳定 GUID 或可靠链接的摘要作 entityKey，分开修订与新增。缺稳定身份或旧行无法恢复 GUID 时只确认当前快照，不承诺是新增。对上一版本窗口做静默基线，原引用不变。防置顶、去置顶、改标题和旧文章滚入重复告知。
- 先将首批、暂停恢复、离线差异、历史缺口、在线新增分别做成夹具。检查 [写入](../../apps/server/src/observation/fact-sink/ObservationFactSinkLive.ts)、connectorNotifications、automationFeedConsumer 与 observationRecovery，按已有时间和来源证据修正误分类。普通补采允许回看，默认不补做，不能把 offlineBatch 当成跨来源的唯一判据。显式允许补做也须事件有效、实时有权、有预算且能证明未执行。
- 沿原关联与授权查询提供影响范围，无权不返回存在性。单次披露不外推。用真实撤权夹具覆盖取数中、提交前、领取后、报告前四个时点。新旧账号、Room 与项目之间不串结果。

### G 空闲开销与读取复用

依赖 §6 基线。先检查 A、C 对重复订阅的处理，再评估共享读取。主验 V2、V3、V7。按测量结果分别决定以下改动。

1. [collectSubscriptions](../../apps/server/src/composition/connectors/observationCollectors.ts) 先执行 supervisePush，查活跃和暂停项，活跃项逐一回读，再看 ObservationPollDueHint。轮询到期后扫描活跃项，逐项查当前记录、游标与退避，attempted 仅是进程内节奏记录，并发上限 4。不是每秒全扫。对已验证的热点，用现有提交信号携带受影响 ID 或版本，使原实例失效。启动、断线、信号丢失、过载、定期校准仍重建。仅在可靠失效覆盖创建、修改、暂停、删除、Bot 归档、撤权、挂载失败后才移除常规全扫。保留 DueHint 版本防丢唤醒，Webhook 与时钟各走原入口。
2. 先复用同一合法订阅。仍有重复才在新闻交换处合并同时在途的相同读取，或直接用已有 Forge 缓存。宿主、账号、授权代次、查询范围、游标和条件头、可见性、时效全部兼容才共享；各自过滤、CAS、投递和退避。取消一个只释放自己的等待，最后一个离开才中断底层请求。无跨批长期缓存。保持限额、抖动与 Retry-After。失败和取消不阻塞下一轮。若请求没减少或延迟变差，保留原独立读取。

### I 临时等候

与持久关注独立，主验 V8。先从 WorkItem 和 Workflow 查现有结果，复用 workflow/observation/observationFeedWait.ts。pullRequestFeedWait 当前调用 pollObservationFeedStep，有持久检查点的等待保持原恢复逻辑。临时等候先读取既有进度，再订阅并按游标补齐竞态窗口。已有终端走 workspace/terminal/Manager.observeStream，新进程必须走真实执行授权与 platform/process/processRunner.ts。输出块按编码和换行重组，限制未完成行、速率、并发和期限。完成、取消、超时、撤权释放本 Scope 资源，不停共享订阅或他人的进程。不存在实际缺口就不增工具，禁止默认持久化生成脚本。对照重复模型查询次数、取消后句柄和最后一条结果。

### J 无 Feed 网页的创建与修复

主验 V1、V8。静态列表通过两条样例关注新增，静态区域按下文的文本块选择。创建或修复时可以请 Bot 提议，宿主用正式解析逻辑预览，本人确认后走原订阅。关闭模型复测新增与修订，忽略重排、置顶、广告和时间戳。空页或结构漂移时保留上次结果并标记缺口，修复后静默建基线。动态网页和脚本扩展的评估条件见[扩展边界](environment-observation.md#212-扩展边界)。

### 网页范围与提案

无 Feed 时，原新闻预览返回最终地址、示例链接及最多 24 个可单独定位的静态文本块。本人用键盘或指针选择整块，划选块内文字也按整块预览。单块最长 256 字符，不截短后监控。定位依据是页面地址与元素结构，重复结构不猜序号，缺失或失去唯一性时暂停差分。原配置只保存区域键。内容摘要用于比较，游标步次区分回到旧值的两次变化，普通文章修订仍只进历史。

本人可把选中的公开 HTTPS 地址、同源双样例和标题，或短文本发给指定 Bot。发送前展示完整内容。Main 消息不附直链委托。完整回复可建议标题过滤或唯一片段，用户主动打开待核对草稿，选择新建或同地址的个人订阅，再预览、选定和保存。已有订阅沿用原版本约束。消息文本不提供订阅身份、选区键或授权。

纯脚本空壳回归未加载子资源。现有 [浏览器上下文](../../apps/server/src/workspace/preview/browser/ServerBrowserContexts.ts) 未接通逐请求出站和独立资源上限，动态网页仍不支持。[扩展审批](../../apps/server/src/observation/extensionRequests.ts) 面向文档包，未用它给第三方采集器授予热装或联网权。未执行或持久化生成脚本。

### 扩展验收

**已有证据。** 可信进程内的 external.releases 测试夹具覆盖目录、创建、非默认过滤回读、修改、静默首采、新版本、升级、退出、重装和有权历史。夹具由注册驱动直接提交，内置连接器的批次入口另验。未增加生产来源或第三方热装能力。

**架构回归。** 用同一夹具复验配置版本与订阅版本、暂停后恢复、驱动替换和撤权。旧的在途结果不得提交，旧配置无法解码时提示修复，重装不重放旧工作。核对查询、管理、披露与执行各自的授权。若接入一种来源需要改动调度或规则核心，先定位具体缺失的契约。

**条件性验收。** 以下用例在对应能力进入实施范围时启用。

1. **新增显存关注。** HostResources 已缓存显存读数一分钟，gpuProbe.at 没有随读数进入 ResourceSample。若开放此条件，先保留真实探测时间。缓存复用不能累计为多次独立采样。无硬件或探测失败显示未知，不能推断已恢复。不得另开进程轮询或改变内存准入。
2. **新增受管构建。** 以不同工具链与 pnpm 并发竞争同一槽位。V4 证明取消、后代退出、真实限额和重启回收。仅接入预约的任务不得标为硬隔离。
3. **新响应。** 同一变化先静默回看，再经独立授权启用确定性动作。采集实例和游标不变，无模型调用。撤销动作后仍持续采集。若新增以上能力都需修改调度器或规则核心，先复查职责划分。

## 5. 验证矩阵

执行情况见[分批记录](environment-observation-history.md#2026-12-29-分批记录)。命令从仓库根目录运行，使用仓库固定 Node 和 pnpm，以下花括号为 Bash 展开。遵循 [测试约定](../../docs/testing.md)，优先扩展既有用例。实际改动跨 SQLite、权限、Pi 或 outbox 时要在隔离环境做成功和拒绝、撤权或恢复的真实边界验证，不能只测纯函数。

```bash
# V1 网址、配置与披露
pnpm exec vp test run packages/connectors/news/test/snapshot.test.ts apps/server/test/observation/news/{newsFeed,newsDisclosure}.test.ts apps/web/test/domains/work/automation/connected/subscriptionSourceConfig.test.ts packages/connectors/news/test/staticList.test.ts --maxWorkers 2
# V2 正式事务、恢复与授权
pnpm exec vp test run apps/server/test/composition/connectors/observationCollectors.test.ts apps/server/test/observation/{subscription/observationCrud,awareness/observationQuery,fact-sink/ObservationFactSinkLive,feed/ObservationFeedLive}.test.ts --maxWorkers 2
pnpm exec vp test run apps/server/test/automation/delivery/{automationFeedConsumer,observationRecovery,automationReportDelivery}.test.ts apps/server/test/integration/automationAndDisclosure.e2e.test.ts --maxWorkers 2
pnpm exec vp test run apps/server/test/composition/startup/migrations/{Migrations,ReleaseBaseline}.test.ts --maxWorkers 2
# Main 委托、运行权限和队列
pnpm exec vp test run apps/server/test/{access/tool-policy/toolExposurePolicy,transport/mcp/toolkits/environment/environment/handlers,conversation/main/main,execution/context/frozenToolAdmission,execution/provider/host/AgentContextBudget,conversation/main/mainControl}.test.ts packages/client-runtime/test/conversation/main/envelopes.test.ts packages/providers/pi/test/server/protocol/mcpInjection.test.ts --maxWorkers 2
pnpm exec vp test run apps/server/test/execution/{binding/executionDispatch.manualContinuation,commands/dispatch/SteerReceipts.integration,commands/dispatch/SteeringCompletion.integration,kernel/bindingQueueLifecycle}.test.ts --maxWorkers 2
pnpm exec vp test run apps/server/test/testkit/access/progressiveToolExposure.integration.test.ts --maxWorkers 1 -t "discovers the authorized feed"
# V3 Forge
pnpm exec vp test run apps/server/test/composition/{connectors/forgeObservationCollectors,runtime/workflowWaitCollector}.test.ts --maxWorkers 2
# V4 电脑状态、空闲与准入
pnpm exec vp test run apps/server/test/host/perception/{hostTransitionCollector,telemetry/HostResources,telemetry/HostResources.idle,telemetry/ResourceTelemetry}.test.ts --maxWorkers 2
pnpm exec vp test run apps/server/test/host/admission/{physicalResourceAdmission.scenarios,resourceReservation,resourceAdmission,resourceAdmission.idle,resourceAdmission.measurement,PhysicalResourceProjection}.test.ts --maxWorkers 2
pnpm exec vp test run apps/server/test/{platform/process/scope/agentScope,transport/http/auth/ExecutionPermitHttp,workspace/source-control/git/admission/gitResourceAdmission,workspace/source-control/git/driver/core/GitVcsExec,workspace/project/worktrees/ProjectSetupScriptRunner,content/conversion/formatConversion,execution/sessions/idleSessionPool}.test.ts --maxWorkers 2
# V5 账号、回调与邮件
pnpm exec vp test run packages/connectors/mail/test/{gmail,gmailCollector,gmailSync}.test.ts apps/server/test/observation/mail/{gmailObservationExchange,gmailObservationLedger}.test.ts apps/server/test/{access/secrets/externalAccount,platform/http/desktopGoogleCallbacks,composition/connectors/imapObservation}.test.ts --maxWorkers 2
# V6 实际接入前端的卡才运行
pnpm exec vp test run apps/web/test/domains/work/automation/connected/{AutomationConnected,ExternalAccounts,NewsSubscriptionFields}.browser.test.tsx apps/web/test/domains/work/automation/monitoring/WorkspaceWatchActions.browser.test.tsx apps/web/test/domains/work/automation/connected/{AutomationResourceView.test.tsx,automationProjection.test.ts} apps/web/test/domains/work/activity/activityProjection.test.ts apps/web/test/domains/environment/observation/ObservationResourceView.browser.test.tsx apps/web/test/domains/conversation/history/{SelectedMessageActions,narrowFork}.browser.test.tsx --maxWorkers 2
# V7 文件和非轮询来源
pnpm exec vp test run apps/server/test/workspace/files/observation/{workspaceFileWatch,workspaceFileAutomation.integration,workspaceFileCrossBotAutomation.integration}.test.ts apps/server/test/transport/http/routes/webhookRoute.test.ts apps/server/test/observation/subscription/scheduleClock.idle.test.ts --maxWorkers 2
# V8 临时等待、浏览器边界与日历
pnpm exec vp test run apps/server/test/{workflow/observation/observationFeedWait,platform/process/processRunner,workspace/terminal/Manager,workspace/preview/browser/ServerBrowserContexts,observation/calendar/calendarProtocol,composition/connectors/calendarRecovery}.test.ts --maxWorkers 2
```

| 夹具或人工检查                                                                    | 合入证据                                                                                                                 |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 本地可控出站响应、重定向、相对基址、多栏目、空源、无日期、超限、无效 JSON、改版   | 预览零正式写入，首批零主动告知和零执行，第二次新增只投一次，修订不冒充新增，改版可恢复。                                 |
| 真实临时 SQLite、命令回执丢失、重复提交、CAS 竞争、断网休眠、重启、撤权、过期授权 | 无重复订阅或副作用，旧结果不跨身份，补采不补做，未授权 Bot 看不到样例和事实，部分失败可单独恢复。                        |
| 两个项目与 Bot、受限子进程、一个轻量请求、外部负载夹具、用户取消和断开            | 无超额预约，无提前释放，运行中限制可回读，持续异常和恢复各一次，关图不影响保护和订阅，最后一个展示需求释放后不空转。     |
| 无模型、无 Bot、关闭 Alaya、本地可编程端点、桌面与窄屏                            | 手动添加、编辑、暂停、回看和确定性提醒均零模型调用。真实交互记录与截图另附。对话配置单计发起回合，禁止后台唤醒 Main。    |
| OAuth 模拟服务、隔离账号、原生与 WSL 桥接、远端浏览器、实际发行包                 | 模拟和实机分列，缺客户端、回调超时、重复回调、切账号、首信、分页、过期重建均有结果。未经另行授权不接个人邮箱或外部模型。 |

每批按改动运行 `pnpm check:changed`、`pnpm typecheck`、`pnpm lint`、`pnpm check:structure`、`pnpm run knip:check:files && pnpm run knip:check:exports`。清单、导出或发布入口变化加 `pnpm build` 与发行包离线启动验证。重型任务遵守仓库卸载与本地串行规则。记录实际命令、结果及未验范围。

## 6. 成本基线

2026-12-29 在 V2 的 observationCollectors.test.ts 用 TestClock 驱动原调度，记录 SQL 与受控 HTTP 响应体。零订阅模拟一小时有 7 次回调、6 次轮询扫描、7 次推送扫描、0 请求。同一订阅两名消费者一小时 4 请求（3 次 304、139 B），退避读取从 8 降到 4。同址两种过滤 8 请求（6 次 304、278 B），退避读取从 16 降到 8，峰值并发 2。宿主 5 秒与新闻 15 分钟混合的首分钟有 14 次回调、12 次轮询扫描、14 次推送扫描，退避读取从 12 降到 1，新闻仍为 1 请求。未取得合并请求的延迟与取消隔离证据，保留独立读取。模拟时间和响应体字节不代表实机耗时或线路流量。

后续用同一版本夹具、相同采集频率与时钟，区分冷启动、稳定一小时、突发、离线恢复和取消。记录每小时调用与唤醒、网络请求及字节、SQL 查询与读行、活跃驱动和底层连接、采样次数、CPU、RSS 峰值、句柄、重复投递、模型请求与完整输入输出 token、事件至可见及任务排队的 p50/p95。发布产物对照压缩与解压大小、运行依赖闭包和启动内存。不要用事件头大小代表模型总成本。

| 场景                    | 对照与决策门槛                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 零订阅、零规则、无图表  | 记录启动采样、Scheduler 校准、Feed 等待与提交唤醒。无观察外网读取、无模型、无持续高频采样。                                     |
| 单订阅                  | 区分首次发现、保存验证、正式首采和日常直读。304 计一次请求。空结果可证实成功，退避期间无忙等。                                  |
| 多个同条件消费者        | 区分一份订阅多个读者、相同读取不同过滤。先证实单次逻辑采集，再比较底层读取数、释放、失败隔离和延迟。                            |
| 权限、游标或时效不同    | 即使 URL 相同也分别计费、采集和提交。跨权限复用次数必须为零。无授权泄漏比命中率优先。                                           |
| 两个 Bot 和多条主机关注 | 对比单任务、并发请求、宿主压力、取消后的峰值、排队、轻量响应和采样器数量。用实际完成率和 OOM 证据决定任务预算，不预定提速比例。 |

### 6.1 新闻在途复用对照

在相同的 V2 调度夹具下复测。每个宿主的轮询层用 Effect RcMap 持有当前在途读取。只有个人公开新闻、相同可见范围、凭据范围、运行代次、版本、游标内容、地址、请求头和字节上限才可能命中。手动预览、写前复核与委托不走该表。各订阅分开过滤、提交、退避和投递。

同址两种过滤一小时从 8 次到 4 次、304 从 6 次到 3 次、响应体从 278 B 到 139 B、峰值并发从 2 到 1，两个游标各推进四次。退避读取仍为 8。零订阅、单份订阅两读者、主机混合三组的请求数仍为 0、4、1。V1 newsFeed 的 10 ms 模拟响应同时覆盖共享与不共享对照，5 ms 时取消一名读者，其余均在 10 ms 完成，未增加等待窗口。取消全部时底层退出，下一次重新发起。V2 另验限流、中断与重试。未测真实公网延迟。

### 6.2 邮件与日历对照

2026-12-29，Node 26.13.1。保留 Gmail 全文读取和超限元数据回退，保留现有 IMAP 会话与日历解析。候选库仅在仓外临时目录试用，未改清单和锁文件。

**Gmail**　在 mail 包用 `node --input-type=module` 调用 makeGmailSync。一次 History 返回两封各 4096 B 纯文本邮件，固定 INBOX，改变发件人匹配数。元数据方案直接提供原回退字段，补读按命中数另计全文。下表为模拟响应次数和未压缩 JSON 字节，包含 History，未计 HTTP 开销及超限中断成本。

| 命中数 | 全文           | 仅元数据     | 元数据后补读   |
| ------ | -------------- | ------------ | -------------- |
| 0      | 3 次 / 11516 B | 3 次 / 482 B | 3 次 / 482 B   |
| 1      | 3 次 / 11516 B | 3 次 / 482 B | 4 次 / 6186 B  |
| 2      | 3 次 / 11516 B | 3 次 / 482 B | 5 次 / 11890 B |

三组过滤相同。全文每封命中保留 1000 字，元数据为零。断网或授权变化后无法保证补读。另复现标签和头字段在第 100 项截断导致已知邮件误报移除。改为读取完整受限响应后判定标签、发件人及附件，仅保存前 100 个标签。远端连接禁用自动回环，保留自备客户端与重定向 URI 的手动入口。

**IMAP**　ImapFlow 2.15.2 在本地 TLS 夹具固定地址、校验主机名、关闭自动 IDLE。成功与断线各建一条连接，成功返回 UIDVALIDITY 44，使用 EXAMINE、BODY.PEEK[2]<0.4096> 与 LOGOUT。断在 UID FETCH 时抛出 Connection not available。内部另发 CAPABILITY、LIST 和 LSUB，未验证逐命令授权等价。在 32 KiB 字面量和 64 KiB 单响应限制下，插入 130 条共 1065870 B 的合法短响应后仍返回预览，现有会话超过 1 MiB 即拒绝并关闭。孤立安装含 24 个传递依赖约 8072 KiB。

**日历**　ical.js 2.2.1 在 TZ=UTC 下用现有纽约每周会议夹具。携带 VTIMEZONE 时跨夏令时和单次改期的 UTC 小时为 13、16、14。仅给 IANA 名称时得到 09、11、09，未知 Mars/Olympus 也被接受。全天 EXDATE 正确，取消实例仍需按状态过滤。现有解析器在有无内嵌区时结果一致，拒绝未知区。候选安装 1364 KiB，无传递依赖。未接入提醒和历史检查点，沿用原路径的恢复测试。

**核验**　逐文件运行 `pnpm exec vp test run <文件> --maxWorkers 1`。V5 的 gmailCollector、gmailSync、desktopGoogleCallbacks 分别通过 6、4、4 项。V6 的 ExternalAccounts.browser 通过 16 项。另测 `apps/desktop/src/backend/desktopGoogleClients.test.ts` 3 项、`packages/connectors/mail/test/imapRead.test.ts` 5 项、`packages/connectors/calendar/test/calendar.test.ts` 40 项，均通过。浏览器模拟连接目标，桌面桥接使用内存管道和真实回环。真实 Google 账号、远端与 Windows/WSL 实机、发行资格、打包和启动成本均未验证。

## 7. 补验与发行检查

### 区域和游标

2026-12-29，先在 Colab 运行 `pnpm exec vp test run packages/connectors/issue/test/ packages/connectors/news/test/ apps/server/test/composition/connectors/forgeObservationCollectors.test.ts apps/server/test/composition/connectors/observationCollectors.test.ts --maxWorkers 2`，8 文件 117 项通过。首次联合审查仍发现以下问题。

- **Astra xhigh**　256 个字符后追加空格和状态，原实现截断后去尾空格，未发现超长。区域现在拒绝超出原始处理上限或清洗后超长的整块，已选区域返回漂移。查询参数换序曾误报变化，改为定位和摘要共用规范地址。
- **Neon high**　金额前的保护字符使明文片段匹配失败，反复清洗还会重复插入。只在比较时忽略保护字符，选定后直接复用原安全摘要。另修复带 CRLF 的完整 JSON 围栏。工单截断但无续页时保留缺口和旧实体，释放本轮重建边界。

上述两组采集反例分别先红后绿。本机 `pnpm exec vp test run packages/connectors/news/test/snapshot.test.ts packages/connectors/issue/test/collector.test.ts --maxWorkers 1` 共 32 项通过。两人各自复核通过。Astra 另用内存探针验证换序后变价、恢复各产生一次变化。真实服务商、模型选择质量和动态脚本页面不在该证据内。

### 分环境实测

- WSL2 用临时 HOME、断外网的独立网络命名空间、Xvfb 与本轮 Colab 构建产物运行 `node scripts/distribution/smoke-desktop-app.ts --executable "$electron" --app apps/desktop --artifacts-dir /tmp/profile/desktop-launch-check`，成功打开预置 Bot 历史对话。验证的是未打包 Electron。首次原生输入单测在只读挂载上因准备阶段 chmod 失败，改用临时可写的 Electron 副本。桌面目录下 `vp test run src/preview/guest/NativeInput.integration.test.ts --maxWorkers 1` 通过。
- Colab 隔离 HOME 和 XDG 后用 `node apps/server/dist/bin.mjs --version` 及 `serve --host 127.0.0.1 --port 34913 --no-browser` 启动。启动时五次拒绝连接、一次请求超时，重试获取 11,270 字节首页。已停止自启进程。
- WSL2 离线发行检查发现 `node apps/server/scripts/cli.ts build-exe --verbose` 因 `quickjs-wasi`、`@napi-rs/keyring` 的文件依赖不能直接从单文件 CLI 导入而失败。改用现有 `createRequire` 方式定位运行包和 WASM，钥匙串仍按需加载。逐文件 `pnpm --dir apps/server exec vp test run <文件> --maxWorkers 1`，isolatedText 11、documentWorker 6、ServerSecretStore 29 项通过。使用模拟钥匙串，未访问真实凭据。单文件 CLI 原有的文档 Worker 不可用状态保持不变。
- 重建单文件 CLI 通过。用临时目录下的 patchelf、已有本机资源监视器与本轮 Web 产物运行 `node scripts/distribution/build-cli-archive.ts --platform linux --arch x64 --version 0.1.0 --resource-monitor-dir /tmp/work/resource-monitor --output-dir /tmp/work/output`。装配时获取生产依赖，核对 Pi 1.12.0 的 5 个输入。切换到只有回环的隔离网络后运行 `node scripts/distribution/smoke-cli-archive.ts --archive /tmp/work/output/exodus-0.1.0-linux-x64.tar.gz --expect-version 0.1.0`，解压、版本、服务启动器、HTTP 端口 47700 均通过。窄屏调整后已用最终构建产物重验 Electron 和 CLI。尝试完全断网装配时，临时缓存缺 ignore@7.0.8，返回 ERR_PNPM_NO_OFFLINE_TARBALL。恢复联网装配后归档 207,815,143 字节，再次断网运行通过。验证的是离线启动，未签名或发布。
- Chromium 用 AutomationConnected 的临时夹具在真实 ConnectedAutomationEditorModal 上模拟 Host 返回列表与区域。1120×940 和 360×800 均无横向溢出，预览、选定时未写入，窄屏点击创建后仅提交选定区域的摘要。首轮发现提示像是同时要求两种选择，隐私解释重复，窄屏可见范围被挤成单词列。精简提示后由原 Visibility 行按范围说明，复用 FormRow 的容器排版。复测 `pnpm --dir apps/web exec vp test run --project browser test/domains/work/automation/connected/RegionSelectionCapture.browser.test.tsx -t "explicit confirmation for Create" --maxWorkers 1` 通过，窄屏验证范围控件在标签下方。临时夹具已移除，英文截图另附。此项只验证浏览器交互，订阅持久化另由 SQLite 检查。
- Neon high 与 Astra xhigh 独立复核两个加载点、打包依赖、窄屏截图和翻译，均通过。两次复核只读，实跑证据来自整合检查。

### 全仓与变更验证

Colab 使用固定 Node 26.13.1、pnpm 12.14.0。各套件分镜像、分阶段运行，未把不同阶段的通过数相加。以 root 运行的测试命令前置 `setpriv --bounding-set=-dac_override,-dac_read_search`，保留普通用户的文件权限行为。初次整仓镜像早于完工，后续按变更复验。镜像排除环境文件，比本地多计一份被排除的模板。

- `pnpm exec vp run --filter @exodus/scripts test --no-file-parallelism --maxWorkers 1` 通过 468 项，跳过 1 项。包并行首轮发现 RPC 枚举遗漏公开 Feed 授权，补足清单及权限断言后 contracts 56 文件 329 项通过。
- `VITEST_MAX_WORKERS=2 pnpm -r --workspace-concurrency 2 --no-bail --filter "!@exodus/contracts" --filter "!@exodus/monorepo" --filter "!@exodus/web" --filter "!@exodus/server" --filter "!@exodus/scripts" run test` 首跑 8,093 通过、5 跳过、2 失败。Issue 跨轮循环测试在旧实现失败，修复后采集器 13 项通过。Electron NativeInput 由本机复跑通过，未用 Colab 的桌面结果作原生验收。
- `pnpm --dir apps/web exec vp test run --project unit --maxWorkers 3` 279 文件 3,460 项通过。
- `pnpm --dir apps/server exec vp test run --maxWorkers 4` 首跑 8,045 通过、29 跳过、2 失败，GitVcsPatch 的 UTF-16 合并用例达到 120 秒，workspaceFileCrossBotAutomation 内部等候达到 10 秒。后者在 Colab 复跑通过。两文件在本机用 `pnpm --dir apps/server exec vp test run <文件> --maxWorkers 1` 分别为 35 通过、2 跳过和 1 通过。首轮命令的本地连接退出 143，远端进程正常跑至报告生成，以上为完整报告计数。
- `pnpm --dir apps/web exec vp test run --project browser --maxWorkers 2` 首跑 1,351 通过、1 跳过、5 失败。architectureBaseline 四视图切换超过 30 秒、PortraitPicker 两项等待超时、DomainCratesExhibit 冷启 HTTP 200 后未挂载、appearanceFonts 列表缩进 21px 未超过 24px。本机用 `pnpm --dir apps/web exec vp test run --project browser <文件> --maxWorkers 1` 逐文件通过 4、7、7、3 项。Colab 原 monospace 命中文泉驿，临时 XDG_DATA_HOME 补入 DejaVu Sans 和 Mono，再以同一命令一次传四文件，20 通过，四视图仍超时。
- 整理规划前，本地 192 文件，Colab 镜像 193 文件。`pnpm i18n:check` 通过，`pnpm typecheck` 35/35，`pnpm lint` 16 警告、0 错误，`pnpm build` 6/6。以上验证基于提交前的工作树，未做发行。
- `VITEST_MAX_WORKERS=2 setpriv --bounding-set=-dac_override,-dac_read_search pnpm check:changed HEAD --concurrency 1` 在补验前通过 86 文件 828 项。最后增量与全量测试并跑时，低优先级进程中 observationClaim 等待第 2 次本地 MCP 请求超过 10 秒，838 通过、1 失败。全量结束后不降优先级，原命令复跑 87 文件 839 项全部通过，含 observationClaim 8 项。React 编译命中 23 项全部通过，另有 1,091 项未选。两组 Knip、格式、未用补丁、类型和结构检查通过，结构 0 错误、0 失效例外、1,166 提示。未调整测试超时或断言。
- **剩余一项环境差异。** 其他套件退出后，Colab 单跑 architectureBaseline 4 项通过。用 `pnpm --dir apps/server exec vp test run test/workspace/source-control/git/driver/core/GitVcsPatch.test.ts -t "conflict: true, utf16le" --maxWorkers 1` 比较最终代码与 `git archive 808614bc` 基线，均为第一例通过、第二例超时。当前为 445 / 120,144 ms，基线为 494 / 120,111 ms。基线同样复现，未改动 Git 模块和原 120 秒限制。全仓首跑未全绿。三份临时镜像已清理，`colab-build down` 后活动分配为 0。
- **未验范围。** 未接个人邮箱、真实外部模型或生产网站，未实测 Windows 与 WSL 桌面回调、原生通知、移动设备、AppArmor、桌面安装与签名发布。其他平台发行物、系统钥匙串和代表性大项目的默认资源额度仍须在对应环境验证。

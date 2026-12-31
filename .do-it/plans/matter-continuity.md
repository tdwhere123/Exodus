# 事项与自主推进

**2026-12-30 · 前五批已有验证记录，第六批先归并入口，再接入自主接续。** 沿用《Exodus 事项与自主推进统一规划》v0.2。按 `2ad75c83b` 源码复盘，将单次工作归属前移到第 2 批，规则、预算和自动派发留在第 4 批。采集、恢复、来源管理与宿主保护沿用[环境后端复核](environment-observation-history.md#后端架构复核)和[原计划](README.md)。

第 1、2 批沿用现行[产品决定](../specs/product.md)、[对话约定](../specs/conversations.md#31-接续与工作位置)和[架构约定](../specs/architecture.md)。第 3、5 批将 v0.2 指定的约定修订、契约变更和回归测试纳入本批工作。相关能力在对应检查通过后开放，旧授权保持原范围。

## 用一件事检验整条路线

用户在日常对话中对 Mira 说「把刚才的证明整理起来，先找最小反例，别动主稿。Lean 有结果就继续，有反例才告知」。一张确认卡分别列出整理、分享、执行的已有授权和缺项，复用有效授权。只准整理就保存事项 A，显示「尚未开始后台工作」。用户可再收进一条动态，分享必要材料，核准动作、预算、停止条件和报告对象。

用户切到同目录的 B 继续聊天。A 的验证稍后完成，报告不抢焦点。用户又在 A 禁止新运行，即使原执行已经派发，迟到结果也只能留下待核对证据。释放 Pi 进程再回到 A，Mira 能说清当前目标、最新限制、据何得出结论、尚未确认的结果和停止原因。用户可直接纠正、继续或结束。

**首个合并点**取其中一个独立动作。本人把同一条 Feed 新变化关联到 A、B，能从两边回看，只解除 A。B 保留，采集、投递、派发和模型调用没有增加。详见[第 1 批任务卡](matter-evidence.md)。

## 实施顺序与验收条件

| 批次                                                          | 交付的最小行为                                       | 启动条件与结束条件                                              |
| ------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| 1 · [关联证据](matter-evidence.md)                            | 动态与已有事项双向回看，按条解除                     | 先复现同一主体的读写差异。本人权限、旧版写入和撤权均通过才开放  |
| 2 · [共同维护](#共同维护)                                     | 共同维护一个下一步，明确单次工作归属并核对结果       | 依赖 1。不靠事项选段或规则，崩溃后仍能找回 A 的结果             |
| 3 · [显式接续](#显式接续)                                     | 同目录或都无目录时 A → B → A，释放进程后仍可恢复     | 依赖 2。先修订 D09、D10，核对 D12。以 Pi 实际输入和资源实测验收 |
| 4 · [自动工作的归属](#自动工作的归属)                         | 规则沿用单次工作归属，能独立暂停、恢复、报告         | 依赖 2，可与 3 并行。从报告进入对应工作段依赖 3                 |
| 5 · [依据结果继续](#依据结果继续)                             | 无新外部事件时也能根据已核验结果推进或停下           | 依赖 4。固定流程先验收。开放判断需证明缺口并先修订 D18、D27     |
| 6 · [自主上下文管理与工作连续性](#自主上下文管理与工作连续性) | 查阅不改焦点，接续后追问直达，原消息与最终答复各一次 | 依赖 3 和真实 Pi 收束证据。无额外授权开关，异常时保留手动接续   |

先在原实现上跑样例，已满足要求的路径保留回归证据，缺口在原模块修复。第 3、4 批合验时，A 的规则在后台运行，用户在 B 看 A 的报告，追问仍到 B。明确「继续 A」后下一条直达 A。第 5 批开放判断和第 6 批自动交接各自凭证据开放，互不阻塞。两者都关闭时也要通过这条路径。最后重跑 Mira 场景。

**仅当 v0.2 未覆盖、现有约定也无法解决，且选择会实质改变用户权限、数据保留或外部行为时，才提请决定。** 届时说明具体场景、影响和可选方案，保留现有权限，继续不受影响的工作。性能、兼容性和是否需要新增结构按下文用例实测。

## 前五批复盘

按[产品决策 D09、D10](../specs/product.md)区分工作目标、资源权限和动作是否已经发生。以下是对既有路径的复盘与回归要求，保留各批原始验证记录。自动接续见[第六批验证与整批审查](#第-6-批自动接续与切回)。

| 批次                              | 可以直接做                                                                        | 仍需用户决定或系统阻止                                                                 |
| --------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [关联证据](matter-evidence.md)    | 查看、定位和按用户指定关联或解除一条可用证据，不再问一次。解除 A 不影响 B         | 不把关联解释成新增订阅、公开分享或恢复已撤销的读取权                                   |
| [共同维护](#共同维护)             | 读取已分享片段，在授权字段内更新，核对结果不改私稿                                | 从快照升级到持续参与、扩大受众或采纳会覆盖私稿的建议，保留相应决定。不得把接续当成委派 |
| [显式接续](#显式接续)             | 保留手动选项，同一 Bot 可按语义直接回到已准入位置或未归档对话。只比较时保留原焦点 | 目标不唯一只问差异。不得绕过位置锁、一次性材料限制和目标版本检查                       |
| [自动工作的归属](#自动工作的归属) | 查报告、找原文和回看工作不唤醒 Main。已批准规则按原范围运行                       | 回到事项不恢复暂停的规则，不新增采集、持续工作或对外发送权限                           |
| [依据结果继续](#依据结果继续)     | 已有委派按原条件、预算和结果继续，不因无关修改再次询问                            | 关键依据变化、撤权或暂停阻止旧动作。执行结果未知先对账，不能靠切回再跑一次             |

**对照现有入口。** [关联动态](../../apps/web/src/domains/work/matter/MatterTimeline.tsx)已经改成选中目标即关联，支持就地解除。[整理消息](../../apps/web/src/domains/work/matter/MatterTimeline.tsx)会改写正文，保留一次保存。[下一条消息](../../apps/web/src/domains/interaction/target/MainMatterMenu.tsx)重新指定目标用于消除草稿冲突，正常追问不应经过这一步。[规则提案](../../apps/web/src/domains/work/automation/AutomationRow.tsx)的审批与[流程恢复](../../apps/server/src/workflow/run/WorkflowEngine.ts)的状态核对分别保留，已有规则执行不重复审批。动态关联实测见[验证记录](matter-evidence.md#验证记录)。

回归用同一条路径。用户在 B 问 A 的结果、引用 A 的文档改 B、再说「回到 A 接着做」。前两次焦点留在 B，最后一次转到 A，追问直达 A。全程不新增授权卡、不复制私稿、不重启 A 的后台工作。另测同名、锁定、撤权和在途写入。

## 职责与约束

**现在聊哪件事**看 Main 当前指针。**这次工作为谁执行**看接纳时冻结的依据。**结果是否改变下一步**由用户或获准 Bot 确认。三者不能互相推断。

| 谁保存事实                 | 继续由它决定                                                 | 事项如何使用                                                               |
| -------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| 用户拥有的事项             | 目标、限制、决定、进展、疑问、待核对结果、下一步和采用的证据 | 一份可编辑内容。用户可直接修改、纠正、接受或拒绝建议                       |
| 待办、文档与产物           | 待办描述待解决的问题，文档和产物承载原文及成果               | 待办可由人完成或关联多次尝试。复用已有文档和版本，目录从可见字段及历史生成 |
| 来源与环境                 | 订阅、采集代次、事件、修订、当前可见性、消费位置             | 保存选中的引用，按当前权限取回。没有每事项一套监听或采集游标               |
| Main 与执行段              | 当前工作位置、接纳目标、绑定、原生历史与可恢复性             | 指明正在推进的事项和阶段。浏览、比较或打开报告不切换                       |
| Automation、Workflow、Work | 持续授权、触发、步骤、工作与尝试、回执、报告和恢复           | 区分「引用了结果」与「为此事项运行」。结果到达和用户认可分别记录           |
| Pi 与宿主                  | 推理、会话池、资源准入、进程与租约回收                       | 登记事项不创建常驻实例。前台与后台不得并发改写同一个 Pi 会话               |

明确区分整理、分享与持续执行。自然语言中的目标、工具输出、历史摘要和事项 ID 均不授予权限。单条变化只存来源引用，长期关注沿用订阅或专属规则。仅当用户需要无规则地长期跟踪整个订阅、现有关系又无法表达时，才补订阅范围引用。任何新实体须先给出原有记录无法表达的生命周期、一致性或授权案例，并说明替换掉哪段实现。

## 共同维护

沿用[事项命令](../../apps/server/src/work/matter/matters.ts)和[共享入口](../../apps/server/src/work/matter/sharedMatters.ts)。本人可以单次分享快照，也可以单独授予持续协作权限。Bot 只持有快照时可以提出建议。接受建议会改变私稿和审核键，不会同步最新全文。

1. **整理和分享。** 普通闲聊不登记。当前 Main 识别出确需持续推进的目标时，可自行建立并维护自己的事项，优先复用已存在的工作；私有管理不要求用户先分享，也不改变当前运行的焦点或取得进一步权限。人工明确选中消息时，仍可整理目标、限制、单个 `next` 和获准的原文引用。用「按刚刚第二种方案做」保留所指方案和采用的约束。第 3 批首段只取另行获准的片段，要能解释「第二种」，看不到夹在中间的私聊。本人可独立编辑、纠正、撤销，撤销核对版本及影响。
2. **共同维护。** 一次分享保持冻结。另行指定 Bot、字段、读写范围和撤销方式后，才允许持续同步。Bot 带依据建议，本人接受或拒绝。获准 Bot 可增量写进展，改整体计划须有对应权限。显示修改者、采用修订、待核对项和纠正入口。沿用进行中、暂缓、已完成和长期关注，长期闲置只影响排序。
3. **单次工作归属。** 先做一次明确指定 A 的受控委派。[工作来源](../../packages/contracts/src/work/item/work.ts)标识派发方，无法普遍还原事项。在[工作接纳事务](../../apps/server/src/work/attempt/workAdmission.ts)冻结唯一主事项及生效依据的最少引用。沿不可变记录还原当时的决定、限制、授权、来源及文档版本，不能用现正文替代。存量工作可无归属，不从焦点、位置或结果猜测。A、B 可同引成果，只有原归属可进入后续自动推进判断。
4. **判断能否继续。** 稳定 ID 识别事项，`expectedVersion` 防写冲突，审核键核对建议。复用原记录比对动作所依赖的限制、授权代次和证据。无关建议递增版本不应中止工作，用户私下收紧限制即使不可披露也须阻止旧动作。禁止项、预算和外部权限由用户决定。「只分析，不运行」须接到实际暂停或动作控制，显示生效范围和在途工作。含义未明确时先停相关新动作并澄清。文本不能授权或单独证明禁令生效。

**核对与恢复。** 从[已提交的尝试和结果](../../apps/server/src/work/item/workStore.ts)扣除已核对集合，按尝试 ID 和结果修订匹配，失败无正文也列出。仅补现有决定无法还原的核对信息。展示、投递和父运行已观察均不证明采纳。用户或获准 Bot 在正常回合只确认实际看过的集合，进展写入不唤醒自身，无需逐轮总结。

已核对 R7，R8 提交后、更新事项前崩溃。用户改看 B，收紧 A 的限制并换稿。无自动规则时恢复，先执行新限制，再列 A 的 R8 和文档差异。即使尝试仍最新，也不得自动采纳或归 B。另测旧尝试归档、R9 先到或核对中到达、重复回执、并行尝试。不得用时间水位吞掉未核对项。未知先查回执与产物。跨 Bot、Room、Fork 不泄露私聊、位置、未分享标题或数量。

仅在多个待办必须分别等待、独立完成和恢复时结构化任务。先用稳定 ID、描述和状态，按需关联完成条件、等待对象和结果证据。旧 `next` 原文保留，在明确编辑时一次转换。转换后从任务推导下一步，避免两份可编辑计划。任务描述不承担调度。

### 单次工作归属基线

`bcefbf3f8` 的[无归属回归](../../apps/server/test/work/result/workSettlementAndRetry.test.ts)建立两个目标相同的私有事项，使用 WorkService 启动工作，提交一份声称属于 A 的报告。SQLite 中的来源可还原工作和尝试。展示、送达、用户查看、父运行观察后，A、B 仍无新增关联，私稿未变。Bot 用事项 ID 冒充分享键被拒。Colab 原有 23 项、新增后 24 项均通过。

```bash
pnpm --dir apps/server exec vp test run test/work/item/workStore.test.ts test/work/result/workSettlementAndRetry.test.ts test/access/project-grants/projectGrantRequest.test.ts --maxWorkers 2
```

### 第 2 批首段验证

- **整理。** 从 `b60fa84bb` 起，选第 3、1 条消息，按选择顺序核对原文和修订，卡片留在首选消息。中间私聊不进入草稿，也不触发分享。临时失败保留预览，未改动的未知写入沿用原请求号。确认来源失效后重新选择。
- **委派。** 从 `450b81a5c` 起，本人选定可用的 A、Bot 并手写 Main 消息。请求不把私稿交给 Bot，也不保证 Bot 一定启动工作。[首次接纳](../../apps/server/src/work/attempt/workAdmission.ts)或[等待项目授权](../../apps/server/src/work/item/workPendingGrant.ts)时，只有原消息对应的首个本地 WorkItem 能领取归属。[有效依据](../../apps/server/src/work/matter/matterWork.ts)由目标、决定、下一步和来源修订组成，项目审批恢复和重试时复核。仅进展变化可继续，收紧决定会阻止旧请求。暂停或完成后再打开不会恢复旧委派。
- **恢复。** `899d123e3`、`a5a5a19f2` 的[文件数据库回归](../../apps/server/test/work/matter/matterWorkResults.test.ts)在 R8 提交后关闭连接。重开后先查看同目标的 B，再收紧 A 的决定，只有 A 列出 R8。再次重开后重放核对回执，私稿保持新限制。按事项、尝试和结果修订扣除已核对项，R9 和迟到旧尝试分别保留。核对不改变私稿或授权。无正文失败可确认，未知、原文消失或摘要不符均不能确认。
- **独立复审与修复。** 服务端复核到 `f756dab34`。修复重开误用旧请求、删除 Bot 时的归属处理和事务拒绝后预建目录残留。报告翻页在 8192 边界拆开字符的用例先失败，修复后逐页可读、拼接与原文一致。前端修复失效选择、晚到回调、同步期间丢失预览和临时刷新失败后无法原样重试。换会话后旧列表可见的失败用例在 `774e38e4b` 修复，同时覆盖两次切换后的迟到正文。

前端复核到 `4a664accc`。明确失权清空私稿和未知委派，临时失败保留输入。核对失败或回执未知时保留原尝试和修订，刷新后列表缺项也不推断成功。浏览器回归更新至 `51fdc7db5`。

Colab 分组运行，以下各组有重叠。服务端接纳和关联回归 102 项、报告与共用来源读取 56 项、客户端 10 项、Chromium 31 项、跨域集成 10 项通过。合并检查到 `2d0f07e03`，格式、变更文件 lint、两组 Knip、结构、34 个包的类型检查、29 个文件的 227 项测试和 15 项 React 编译检查均通过。镜像排除了环境文件和另一条工作线的计划修改。

```bash
pnpm --dir apps/server exec vp test run test/work/attempt/workerWorkspacePreparation.test.ts test/work/item/workService.test.ts test/work/result/workSettlementAndRetry.test.ts test/access/project-grants/projectGrantRequest.test.ts test/work/matter/matterWork.test.ts test/composition/startup/migrations/ReleaseBaseline.test.ts test/conversation/fork/fork.test.ts test/work/matter/matters.test.ts test/work/matter/matterEvidence.test.ts test/work/document/workbenchDocuments.test.ts --maxWorkers 2
pnpm --dir apps/server exec vp test run test/work/matter/matterWork.test.ts test/work/matter/matterWorkResults.test.ts test/source/reader/UnifiedSourceReader.test.ts test/source/reader/SourceReader.test.ts test/conversation/fork/fork.test.ts --maxWorkers 2
pnpm --dir packages/client-runtime exec vp test run test/work/item/matterQueries.test.ts test/conversation/main/envelopes.test.ts --maxWorkers 2
pnpm --dir apps/web exec vp test run --project browser MatterWork.browser.test.tsx Matter.browser.test.tsx --maxWorkers 2 --testTimeout 12000
pnpm --dir apps/server exec vp test run test/integration/workerAndRichContent.e2e.test.ts test/integration/frozenToolAdmission.e2e.test.ts test/integration/automationAndDisclosure.e2e.test.ts test/testkit/pi/piSharedMatters.integration.test.ts --maxWorkers 1
pnpm check:changed fa1ae9e4c --concurrency 2
```

**首段边界。** 当时暂不允许含文档事项委派。下列联调在原入口补上文档、持续协作与执行控制。原有一次分享、委派和建议仍是三种独立操作。

### 第 2 批共同维护联调

- **采用文档。** 本人在事项编辑页选取有权读取的文档。[版本准备](../../apps/server/src/work/document/workbenchVersions.ts)在写事务外读取正文，在事务内复核受众和文件身份。采用内容沿用文档版本库。宿主按文档 ID、正文摘要和位置摘要核对委派，位置摘要不出宿主。文件换稿、移动或失权时不能用旧委派新开工作。核对已交付结果时，按当前读权展示委派时的版本和现在的正文。失效引用只允许本人按当前事项版本和原下标清理。真实文件与 SQLite 回归首轮 13 项失败，夹具改用生产目录解析后 15 项通过。
- **持续协作。** 迁移 15 保留原分享为冻结快照，不为存量分享自动授权。本人为每个 Bot 单独选择可读字段，可再允许追加进展或替换下一步。修改权限会更换授权 ID。暂停、完成和删除屏障撤掉持续授权，重开不会重新授权。通过[同一事项工具](../../apps/server/src/work/matter/sharedMatters.ts)受理，当前 Main 身份、字段权限、依据版本和实际写入在同一事务核对。相同输入重放只追加一次，换内容须按最新版本提交。本人可核对作者和修订，沿原编辑入口纠正。
- **在途工作。** [工作控制](../../apps/server/src/work/matter/matterWorkControl.ts)沿用原归属和工作记录。仅本人操作视图展示未终结的工作、受阻状态及已有取消命令。暂停、完成或收紧生效依据后拒绝下一次受控操作。已派发动作仍需查回执，迟到的结果保留。输入「只分析」本身不触发取消，需确认暂停或修改实际约束。

在 Colab 的 Linux 宿主运行。[随包 Pi 协作](../../apps/server/test/testkit/pi/piMatterCollaboration.integration.test.ts)已验证按字段读取、授权写入、相同请求重放、冲突、撤销及快照隔离。数据库迁移、文件、执行权限和结果回归一组共 55 项通过。浏览器与客户端分别检查交互及刷新。各组有重叠，整批结果单独记录。

```bash
pnpm --dir apps/server exec vp test run test/work/matter/matterWorkDocuments.test.ts test/work/matter/matterWork.test.ts test/work/matter/matterWorkResults.test.ts test/work/document/workbenchDocuments.test.ts test/access/project-grants/projectGrantRequest.test.ts test/work/attempt/workerWorkspacePreparation.test.ts test/work/item/workService.test.ts --maxWorkers 2
pnpm --dir apps/server exec vp test run test/work/matter/matterWorkControl.test.ts test/composition/startup/migrations/ReleaseBaseline.test.ts test/work/matter/matterWork.test.ts test/work/matter/matterWorkDocuments.test.ts test/work/matter/matterWorkResults.test.ts --maxWorkers 2
pnpm --dir apps/server exec vp test run test/work/matter/matterCollaboration.test.ts test/testkit/pi/piMatterCollaboration.integration.test.ts --maxWorkers 2
pnpm --dir packages/client-runtime exec vp test run test/work/item/matterQueries.test.ts --maxWorkers 1
pnpm --dir apps/web exec vp test run --project browser MatterWork.browser.test.tsx Matter.browser.test.tsx --maxWorkers 2 --testTimeout 12000
```

### 第 2 批整批复审与修复

在 `4cc701f9c` 一次审查整批。服务端有两处遗漏，Bot 答复可能恢复已暂停的 Worker，文档改名恢复后旧委派仍可生效。将检查放到[共同答复入口](../../apps/server/src/execution/commands/thread/runtimeRequests.ts)，先识别相同答复重放，再核对工作依据。取消和拒绝仍可执行。文档采用时固定所属位置，补入回收站改名恢复用例。

前端复审发现五处操作断点。已接入文档关联和版本对照，刷新时保留协作草稿及报告页码，按工作和版本分别保留未知停止回执，并展示协作修改前后的原文。明确失权后清除不可见内容。[浏览器回归](../../apps/web/test/domains/work/matter/MatterWork.browser.test.tsx)与另一组事项用例共 40 项通过，客户端查询 6 项通过。

[随包 Pi 委派](../../apps/server/test/testkit/pi/piMatterWorker.integration.test.ts)通过两项回归。本人发出带事项的 Main 消息，模型调用 `exodus_start_worker`，真实接纳并提交结果。等 Main 处理完回报，用户仍能从 A 的待核对列表找到它。目标相同的 B 不能读取或核对。只读客户端能查 A，拒绝写入后结果仍在。本人确认并重放，结果只移除一次。另一次在接纳前暂停 A，未生成工作或尝试。

查询、核对和暂停走真实回环 WebSocket、生产 RPC 授权和事项处理器。首轮测试共用 HTTP 监听服务，Pi 启动失败。分离监听后发现客户端连接过早释放，已将连接保留到核对结束。`390ab4e3c` 等待完成回合再检查待核对结果。模型使用本地可编程端点，登录会话由测试夹具提供。完整登录握手、强杀进程恢复、真实多设备与桌面交互仍为 `NOT_VERIFIED`。

新增协作标识与版本参数后，MCP 工具目录 JSON 从 72,219 增至 72,471 字节。已按实测更新[预算](../../apps/server/src/execution/provider/host/agentContextBudget.json)。后续提交 PR 时，[CI](../../.github/workflows/agent-context-budget.yml)要求维护者使用 `agent-context-increase` 标签接受增长。

## 显式接续

**第 3 批显式入口。** 保留 D08 的每 Bot 一条 Main。`e8a586500` 更新 D09、D10、D12 和对话约定。[执行段选择](../../apps/server/src/conversation/main/mainStore.ts)按 Bot、Main、事项、主机和位置找最近一段，重放不安全时不回退到旧段。迁移 16 保留旧段为日常聊天，既有委派不会给段补归属。简短的切换记录与用户命名的章节分开，标题不另调模型。保留 D13，缓存过期不触发换段，切换不另做摘要。

### 发送前选定目标

基线 `fa8e220fe` 在有项目和无项目两种情况下均复现按位置只能回到最新段。[接续用例](../../apps/server/test/conversation/main/mainMatterContinuity.test.ts)现已改为 A → B → A，另测返回日常、授权撤回、目录锁、旧审批、旧版本、失效段和首次进入。普通目录授权不能改变 Main 焦点。带切换的发送和单独选段共用写指针时的旧审批取消逻辑。

```bash
pnpm --dir apps/server exec vp test run --maxWorkers 2 test/testkit/pi/piMainMatter.integration.test.ts test/conversation/main/mainMatterContinuity.test.ts test/conversation/main/main.test.ts
```

**先区分两个版本。** `matterId` 省略表示保持焦点，`null` 表示显式返回日常。已有指针时，显式选段和事项内追问均要求用户看到的指针版本。内部问题和富内容回复凭冻结的原绑定、代次与线程接续，并在提交时再核对准备阶段的指针。`matterWork.expectedVersion` 只核对委派所依据的事项版本。一次委派不会自动切换事项。

登记事项不建 Session。开始工作、连续追问、切回和进程退出后先找同范围最近一段，安全才恢复。研究转实现时，目标明确时 Bot 可在回合边界直接换阶段。用户可要求干净重想。宿主阻止不安全重放。焦点切换不能走 [replaceBinding](../../apps/server/src/conversation/main/ExodusRuntimeAdapter.ts) 使有效的 A 段失效。

- 在原段保存可空事项归属，旧段只匹配日常。沿用[段命令](../../apps/server/src/conversation/segment/segmentCommands.ts)、[发送信封](../../packages/client-runtime/src/conversation/main/envelopes.ts)、[预检](../../apps/server/src/conversation/main/mainSendPreflight.ts)和[队列](../../apps/server/src/execution/commands/queue/queueMutations.ts)。核对 Bot、Main、事项、主机、位置、绑定代次及当前准入。显式绑定也要核对。最新段失效时停止不安全重放，禁止悄悄选更旧的段。
- 每条 Main 沿用一个当前指针。切换须校验预期版本，不能依赖可空默认值。带发送的接续在同一事务核准目标、更新指针和接纳。电脑切 B 后，手机 A 草稿、旧问题回答和工作位置批准须保留原目标或明确冲突，保留输入。已入队消息不改投，跨段插话拒绝或重新接纳。
- Main 显示当前事项、位置和返回日常入口。只查看、一次性比较、单次回复和打开报告均保留焦点。用户从归属唯一的报告明确要求接续时，重验目标后直接进入该段。同名或指代不清时只展示获准候选。单独选事项保留目录。第六批同时接续工作位置时沿用原准入并检查锁定。显式发送和连续追问专用路由调用为零。
- 逐一覆盖 `publicFeedRequest`、`editorDisclosure`、`documentDraft`。编辑、插话、手动续办、复制和换段不能搬运权限，事项归属不授权。单次询问 A 时检查 Pi 输入、后续 Resume 和压缩记录，仅本次获准的材料不能留在 B 的历史。做不到时只提供独立查看或显式切换。

### 进程释放后还能工作

| 条件                         | 处理与反例                                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 原生历史兼容且当前仍有权重放 | 优先 Resume，补本次输入、变更与待核对结果。窗口紧张时沿用原生压缩                                                    |
| 换阶段或用户要求独立重想     | 换阶段按需带入必要材料。要求独立重想时不带旧推导。两者均遵守现行约束                                                 |
| 撤权、历史损坏、位置不兼容   | 冷建并检查实际模型输入，旧历史、摘要、工具结果都不能泄露撤回的材料。缺必要依据时阻止依赖它的动作                     |
| S05 想找 S02 漏记的用户纠正  | 先读有权限的历史目录，再按段、范围或原文检索并分页回看。无查询线索时记录漏检。测到瓶颈才加可重建索引，Alaya 保持禁用 |

**验收实际输入。** 热恢复、冷恢复和大窗口均核对[装配记录](../../apps/server/src/execution/context/contextEvidence.ts)中的修订、排除原因及 Pi 实际发给模型的内容。

- [交接查询](../../apps/server/src/conversation/handoff/handoffService.ts)传入 `after` 时检查近期交流和压缩记录两路。先限定允许的段，再排序、限量和取来源。即使 A、B 都获准，B 独有消息及仅在 B 摘要出现的标记均不得进入 A。干净重想同时排除近期交流和旧摘要（`compactionId: null`）。
- [动态装配](../../apps/server/src/execution/context/dynamicContext.ts)在裁剪前按 `sourceId` 去重。旧交接带 r1、用户点名 r2 时先验证修订核验能否让两者同时到达。若能，先锁定必要修订，再去重和分配剩余预算。先保留生效约束、本次要求和必要证据，再放当前工作及变化，最后选摘要、近期交流和目录。超限取指定修订的相关片段，无法核实则停下。另验明确比较两版时能否合法呈现差异。

### 找回历史并控制读取成本

1. Bot 复用 [BotHistoryService](../../apps/server/src/conversation/history/BotHistoryService.ts) 的 `search / read / context`。现有 [current](../../apps/server/src/conversation/history/historyScope.ts) 只限定会话。普通事项恢复由服务端将获准阶段映射到绑定，在计数、分页和截窗前收窄，不能靠模型填写 `bindingId`。用 A、B、A 交错验证搜索、翻页、按消息或来源展开及旧游标重放均不带出 B。明确跨事项比较另按本次授权取材，保留通用历史功能。
2. 用户复用[时间线检索](../../apps/server/src/conversation/timeline/earlyHistorySearch.ts)与[锚点窗口](../../packages/client-runtime/src/conversation/timeline/envelopes.ts)。先筛可见段、内容类型及来源，再算标题、命中数与片段。不得直接暴露推理、系统提示或命令输入输出。正文走 [UnifiedSourceReader](../../apps/server/src/source/reader/UnifiedSourceReader.ts)。Room、旧分支、其他 Bot 的材料不能凭命中带入。目录取阶段意图、任务名或首条输入，浏览不启动 Pi。
3. S05 沿同版文档或任务找到 S02 的「不能假设外部观察者掌握完整信息」，展开原文，确认后固化为带出处的限制。再移除共享线索，标题仅「讨论证明」，输入不含「观察者」。分记是否发现缺口、检索、找到和采用。原句命中不能证明隐含关联有效，漏检时关键假设标待验证。

**分层测量。** 固定短页长逐步增加历史，对照 [Bot 历史加载](../../apps/server/src/conversation/history/historyEntries.ts)和用户搜索，分别测窄范围搜索、单锚点展开的扫描字节与峰值。先限段和窗口，分批读取、计数并释放，再按实测决定是否加索引。对 [Pi 历史](../../packages/providers/pi/src/server/session/runtimeOperations.ts)测冷读、增量、游标失效全量回退及单条超大结果。大日志、图片、单行 JSONL 分测工具入 Pi 前、原生历史、传输、SQLite 和详情。超限从工具返回处限量，保留必要片段及原产物引用，展示裁剪不能证明上游有界。

**资源验收。** 复用[空闲池](../../apps/server/src/execution/sessions/idleSessionPool.ts)和[宿主治理](environment-observation-host.md)。A 切到 B 不主动释放 A，验证子任务待交付时不会误回收，旧采样不重复触发回收，租约等实际退出再释放。冷读分别限制单条大小、累计字节、条数与并发，热读覆盖游标失效后的全量回退。核对截断标记、产物版本与过期状态，临时文件不能承担永久证据。关闭切换能力后仍按段的归属隔离读取。

### 第 3 批验证记录

在 Colab Linux x64 从 `e514a228a` 开始集成。下面各组定向检查有重叠，不能相加作为整批结果。

- [迁移与重启](../../apps/server/test/composition/startup/migrations/mainSegmentMatter.test.ts)两项通过。选段与目录授权初次执行发现两处拒绝被回执编码为内部故障。补齐 `permission_denied` 后，三文件 25 项通过。
- [真实 Pi 冷恢复](../../apps/server/test/testkit/pi/piMainMatter.integration.test.ts)用本地模型端点核对三次输入。B 不含 A 标记，切 B 后 A 仍存活。主动关闭 A 的 Pi 会话再切回，恢复 A 的问题和回答，未出现 B 标记及事项私有笔记。三次用户发送对应三次模型请求。这里只验证会话关闭，未模拟宿主崩溃。
- 在同一用例先创建 100 个闲置事项。登记期间新增 Pi 会话进程和模型请求均为零，后续三次模型输入均无闲置事项标题。此样本未测常驻内存或并发峰值。
- [队列](../../apps/server/test/conversation/main/mainControl.test.ts)、[手动续办](../../apps/server/test/execution/binding/executionDispatch.manualContinuation.test.ts)和[装配](../../apps/server/test/execution/context/ContextAssembler.sources.test.ts)共 18 项通过。旧 r1 在进入去重前即被拒绝，明确指定的 r2 可读。同一来源的两个修订不能同时作为当前引用。跨版本比较仍需各自可核对的版本依据。
- [Bot 历史](../../apps/server/test/conversation/history/botHistory.test.ts)七项、[用户事项检索](../../apps/server/test/conversation/timeline/matterTimeline.test.ts)四项通过。Bot 按运行时原绑定隔离自己的 Main，用户按指定事项查已获准消息。用户侧保留通用历史，事项窗口只提供预览，全文重新核对来源。
- 用同一份跨段历史做两组对照。有文档名或任务名线索时，搜索只返回本事项的一条消息，展开相邻原文可核对用户纠正及来源。去掉本事项线索，另一事项保留同词，两次搜索均零命中。原文仍可凭来源读取。这只验证已知线索的检索能力，不代表模型能自行发现缺口。
- [Pi 运行时](../../packages/providers/pi/test/server/piRuntime.test.ts)和[游标](../../packages/providers/pi/test/server/session/sessionTree.test.ts)共 19 项通过。执行状态观察不再发全量 `get_entries`。未读条目与已读空列表分开。会话池和资源准入定向五项通过，覆盖等待交付、每份新采样只回收一次、忙碌与压缩保护、后代退出前保留租约。使用受控夹具，未验证真实硬隔离。
- 浏览器与单元定向五文件 60 项通过，含桌面、移动、报告接续和事项搜索。真实双设备冲突、隐含关联发现率、超大条目与长历史的峰值、完整成本对照仍为 `NOT_VERIFIED`。整批检查和审查单独记录。

在 `14fb58b8c` 上运行 `pnpm check:changed e514a228a --concurrency 2`。54 文件 357 项测试和 43 项 React Compiler 检查通过。lint 拒绝循环注册测试，类型检查发现远端工具授权测试缺少本机身份依赖。仅修改两个测试文件后，在 `0f196defc` 上运行 `pnpm check:changed 14fb58b8c --concurrency 2`，格式、lint、两项 Knip、结构、34 个包的类型检查及三文件 12 项测试全部通过。两轮有重叠，后一次仅复验增量。Colab 同步排除 `.env*`，检查器另列出未同步的示例文件。本批仍待完成资源测量和统一复审。

## 自动工作的归属

**第 4 批已完成统一审查和 Linux 增量回归。** 用户可为规则选择一个活跃或持续中的主事项，默认独立执行。直链代订阅仍只允许订阅。用户直接保存自动工作时，可在同一表单选择事项，订阅成功后规则失败只重试规则。事项归属不赋予读取私稿的权限。

在 Colab 运行 `pnpm check:changed 083d74f33 --concurrency 2`，增量 2 文件 12 项通过。新增用例让 Webhook 规则和私人事项使用相同的目标文字，沿领取记录追到 Worker 执行与报告投递，确认 Main 没有新增回合，私人事项也不能读取或确认这份报告。

**改动前的基线。** 在 Colab 运行[原生 Worker 归因用例](../../apps/server/test/automation/delivery/observationEndToEnd.integration.test.ts)，Webhook 触发观察规则后，按领取记录的 `execution_ref` 找到尝试和运行。[恢复逻辑](../../apps/server/src/automation/delivery/observationRecovery.ts)可用 `origin_delivery_id` 找回工作。当时规则动作没有事项字段，不能按相同的目标文字推断归属。另有 5 文件 30 项回归通过，包含授权撤回、已完成报告停止投递、报告不唤醒 Main 和暂停期间不补派。

```bash
pnpm --dir apps/server exec vp test run test/automation/delivery/observationEndToEnd.integration.test.ts --maxWorkers 1 -t "admits an authorized Worker with frozen execution"
pnpm --dir apps/server exec vp test run --maxWorkers 2 test/automation/delivery/automationFeedConsumer.test.ts test/automation/delivery/automationReportDelivery.test.ts test/automation/delivery/observationClaim.integration.test.ts test/automation/delivery/observationRecovery.test.ts test/automation/delivery/observationExecution.integration.test.ts
```

[规则动作](../../packages/contracts/src/automation/rule/rules.ts)携带可选主事项，纳入动作核准摘要和领取快照。Worker 按领取记录、子流程按[根运行](../../apps/server/src/execution/binding/continuation/workflowAuthority.ts)找回选择，在[工作接纳时](../../apps/server/src/work/attempt/workAdmission.ts)沿用单次工作的归属和核对机制。归属不放在提示词、观察事实或消费游标中。旧规则和 Worker 保持独立。

1. **一张卡，四次检查。** 分别核准采集和查看范围、向谁披露、允许执行的动作与费用、报告去向。静默关注只进动态，主动告知只投递，持续推进才需明确负责人、权限、频率和停止条件。复用现有表单、直链委托与保存回执。订阅已保存但规则失败、事项关联失败或回执丢失时先对账，仅补缺失步骤。
2. **原路径逐步核准。** [消费](../../apps/server/src/automation/delivery/automationFeedConsumer.ts)、[领取](../../apps/server/src/automation/delivery/observationClaim.ts)、[派发](../../apps/server/src/automation/delivery/observationExecution.ts)、[恢复](../../apps/server/src/automation/delivery/observationRecovery.ts)、[尝试对账](../../apps/server/src/work/attempt/workRecovery.ts)及[报告](../../apps/server/src/automation/delivery/automationReportDelivery.ts)各保留已有检查。在接纳及续步检查事项状态，投递重验当前受众和来源权限。报告不启动或切换 Main，不自动成为其他 Worker 的材料。
3. **三处改动分别验收。** 准备后领取前 A 改 B，`claimInTx` 重读并比对冻结动作摘要，拒绝旧准备。领取后改规则再重启，仍按原动作还原 A，新动作重验权限。完成后撤回报告权限，[投递前复核](../../apps/server/src/automation/delivery/automationReportDisclosure.ts)阻止披露，工作仍可核对。
4. **搜索、阅读与完成依据。** `exodus_events_search` 按标题关键词、来源、类型和时间筛选，留空可分页遍历。`exodus_events_read` 按事件和修订读取正文。Main 只查获准范围，Room 限本房间，Fork 不超过继承权限，自动 Worker 只查本次领取时冻结的成员。每页重验，搜索不泄露失权成员的标题或数量。64 只限制唤醒引用数。默认按需检索，状态型按目标修订重查，逐条型记录本次尝试的完整阅读进度，并要求 Worker 明确报告处理结果。搜索命中不能充当完成回执。让第 65 条反转前 64 条结论，核对 Worker 实收材料和处理进度。只等 R8 则精确核对该尝试。
5. **验收离线和暂停。** 区分 `full_catchup`、`latest_snapshot` 与 `history_gap`，显示覆盖范围，补采不自动补做外部动作。共用订阅的 A、B 各有规则，暂停 A 不影响 B 或共享采集。覆盖迟到结果、暂停后重启、驱动换代和重复乱序投递。采集、通知、执行、核对、用户确认分别可追溯。

### 第 4 批验证记录

在 Colab Linux 上对 `a8c8704c7` 运行 `pnpm check:changed 28ffc0b2b --concurrency 2`。首轮发现原生提示、目录和文件超限、React Compiler 无法处理 JSX 默认参数。调整组件组织和默认值后复跑，格式、lint、两项 Knip、结构、34 个包的类型检查、12 文件 128 项测试及选中的 14 项 React Compiler 检查通过。未触发远端 CI。

- [公开 Feed 领取](../../apps/server/test/automation/delivery/publicFeedMatter.integration.test.ts)单独在 Colab 运行 `pnpm --dir apps/server exec vp test run test/automation/delivery/publicFeedMatter.integration.test.ts --maxWorkers 1`，1 项通过。规则因事项无效而保存失败后，重放订阅回执没有再次请求 RSS。首次采集静默，新增条目的领取记录只包含该条目，并冻结主事项和披露授权。暂停事项后拒绝领取，恢复事项再撤销披露也拒绝领取。用例使用本地 RSS 服务、生产采集器和 SQLite 领取事务，Worker 启动由测试替身接管，未覆盖公开站点或该路径下的 Pi 执行。
- [规则核准](../../apps/server/test/automation/delivery/observationClaim.integration.test.ts)走现有命令入口。没有本人操作权限时，提交和确认都被拒绝。改选事项要确认新提案，确认前仍沿用旧选择，替换提案中的事项会导致摘要校验失败。同一授权下暂停 B 后可以启用 A，复制 B 的规则或不选事项仍受暂停限制。
- [Webhook 与 Pi](../../apps/server/test/automation/delivery/observationEndToEnd.integration.test.ts)使用本地可编程模型端点。Main 停在 B，规则明确选择 A，只有 A 能核对这次结果，私稿没有发给 Worker。另一用例暂停 A，B 仍收到共用订阅的新事件并独立执行。
- 在原结果待核对时将后续工作改派 B 并确认，再用新 SQLite 连接打开数据库副本。规则指向 B，原尝试仍只列在 A 下。已覆盖数据库重开，未模拟宿主进程被强杀。
- [领取](../../apps/server/test/automation/delivery/observationExecution.test.ts)在准备后将 A 改成 B，即使两者都允许接纳工作，旧请求也按授权变化拒绝。暂停 A 同样阻止接纳。[子流程](../../apps/server/test/work/item/workService.test.ts)在规则改选 B 后仍沿父运行找回 A，暂停 A 后不能再开始新步骤。
- [MCP 目录](../../apps/server/test/execution/provider/host/AgentContextBudget.test.ts)按真实工具注册检查协作字段、版本和调用权限。共享事项仍需在 Main 中搜索加载。目录字节预算保持精确比较。
- 离线定时用例区分完整补采、仅最新快照和历史缺口，核对成员数和时间窗口。后两者都只有一个成员，覆盖标记不同。
- [65 条合并事件](../../apps/server/test/automation/delivery/observationEndToEnd.integration.test.ts)使用生产 Pi 和本地可编程端点。唤醒只带前 64 条引用。自动 Worker 用空条件翻页，拿到第 65 条后才读取正文。同一订阅里未领取的事件和另一订阅的事件都不可见。另用相反结论的末条验证摘要和完整领取顺序。
- [事件查找](../../apps/server/src/observation/awareness/eventLookup.ts)按标题子串、来源种类、订阅、类型和发生时间筛选。Main、Room、Fork 依实时来源权限，自动 Worker 还要满足[当前尝试的领取范围](../../apps/server/src/access/disclosure/automationEventScope.ts)。原有规则按需查找，手动 Worker 不获得此能力。正文按修订读取并校验摘要。撤回项目授权使依赖该项目的整个绑定失效。
- [逐条核对与最新状态](../../apps/server/src/work/result/workerEventEvidence.ts)在同一尝试内保存连续阅读进度。搜索结果中没有 `resumeCursor` 表示未记录阅读，字符串可续读，`null` 表示整条读完。最新状态只核对最后一个冻结目标。有实体时检查同一实体的后续事实及已有状态快照，无实体时核对本地订阅最新事件。没有实时重访外站。
- Colab Linux 在 `4bddbd8ff` 运行 `pnpm check:changed 88fbb22b2 --concurrency 2`，格式、lint、两项 Knip、结构、20 文件 222 项测试与 7 项 React Compiler 检查通过。正文分页测试存在类型推断错误。补齐契约标注后，`3e33e248e` 的 `pnpm check:changed 4bddbd8ff --concurrency 2` 通过，含 34 个包的类型检查及 2 文件 7 项测试，`pnpm build` 六项通过。MCP 工具目录由 72,471 增至 73,710 字节，保留精确比较。原生受保护桥接清单已核对，尚未实机运行。

### 第 4 批统一审查

统一审查覆盖 `28ffc0b2b..56b79829c`。按三处可复现问题修复。

1. 同一实体的替换基线会生成新的来源。[真实落库测试](../../apps/server/test/work/result/workerEventEvidence.test.ts)核对内容相同但字段顺序改变、另一实体更新、仅基线内容变化、同一实体又有新事实。基线来源 ID 变化本身不影响核对。
2. 启用或暂停的规则可保留旧状态并产生新的待审提案。[审批命令](../../apps/web/src/domains/work/automation/connected/automationCommands.ts)和行内入口按提案身份与当前版本核准或拒绝，保持旧规则的执行状态。
3. [工作流子步骤](../../apps/server/src/work/attempt/workAdmission.ts)的项目授权已撤销时直接返回权限拒绝。仅已准备的尝试在提交时失去授权才按授权变化处理。

修复后在 Colab Linux 对 `03d01a998` 运行 `pnpm check:changed 3e33e248e --concurrency 2`。格式、lint、两项 Knip、结构、34 个包的类型检查、6 文件 52 项测试和 6 文件 React Compiler 检查通过。`pnpm build` 六项通过，仍有 CommonJS 输出的 `import.meta` 警告。

验收按证据分层。搜索命中只说明事件可见。宿主记录同一尝试按修订连续读完的正文，结合明确的结果报告核对逐条处理。若报告声称已执行外部动作，仍须查对应动作回执。真实外站、付费模型、原生 Windows 和 macOS、安装包及完整资源曲线均为 `NOT_VERIFIED`。安装包留到各批完成后统一验收，未推送或触发远端 CI。

## 依据结果继续

### 无订阅起步和固定流程

**首步。** 用户说「继续做」但没有可监听来源时，一次授权由对话 Bot 经原委派入口启动，完成回报后停止。持续推进另由 Automation 保存授权，对话可直接接纳首步。若规则要求订阅，先试现有 Workflow 或单次工作，确有缺口才扩展原启动条件。禁止伪造 Feed、定时空跑或默认创建永久流程。

**两路同时触发。** 对话首步与另一合法触发即使请求 ID 不同，也要在原工作或流程接纳点按目的、目标和有效输入识别同一逻辑动作，只执行一次，各留触发回执。逐条任务把事件身份计入输入，不按事项 ID 或相似文本合并。另验同一 `deliveryId` 重放。

**等结果。** 用「PR 检查失败，归档日志并按授权报告」测结果先到、等待先到、两者之间重启。按指定尝试先查已提交事实，用 [Workflow 检查点](../../apps/server/src/workflow/run/WorkflowStore.ts)和[信号邮箱](../../apps/server/src/workflow/signal/workflowMailbox.ts)处理登记时并发到达，唤醒后复核身份。邮箱过期仍能按正式记录恢复一次。环境事实沿用[观察等待](../../apps/server/src/workflow/observation/observationFeedWait.ts)。

**结果与报告分验。** 依据尝试终态或流程完成记录判断等待，不能只看[报告发布](../../apps/server/src/work/result/workResultPublication.ts)。失败、取消、无正文和禁止投递也可核对，只有获准结果才续步。验证结果先到且无报告仍能恢复，报告失败不重做工作。固定流程通过即可独立交付。以下因果、预算和停止检查适用于所有续步路径。

### 按证据决定是否开放后台判断

再跑「最小反例未找到，换假设、补证据还是等用户」。先让原 Worker 或 Workflow 在无新外部事件时连续两步，验证能否合法取得获准决定和历次尝试并改变路线。临时 Worker 无历史工具权限，[事项工具](../../apps/server/src/transport/mcp/toolkits/communication/collaboration/handlers.ts)限 `bot_main`。`responsibleBotId` 不授予 Main 权限。先用有限材料和明确产物，缺什么、谁能提供要逐项记录。能满足就保留原路径，不能开放整条 Main 补缺。只有证实能力缺口才新增判断动作。

- **身份。** 先修订 D18、D27，增加新主体获准和越权被拒的契约测试，再在原 Automation 动作中增加「由 Bot 评估下一步」。用户选择负责人、目标、可读来源、工具、预算、停止条件和报告受众，复用有效授权并集中展示缺项。沿用原 Bot 身份及约定，在独立后台执行范围按次装配并释放。保留普通 Bot 委派回报路径，后台 Worker 仍为 `completionWake: never`。禁止伪造用户消息、启动 Main 或占用前台 Pi 会话。
- **起因。** 需要时在原 Automation 增加有类型的结果入口。沿用[因果约束](../../apps/server/src/execution/binding/workerCausality.ts)，跨工作、流程、规则保持因果根、累计用量和前序结果，继承规则与授权版本并递增深度。内部完成不能走深度归零的外部领取。只装配该事项的触发依据、变化、限制、允许动作和停止条件。无合法目标不调用模型，不扫描所有事项。
- **判断与接纳。** 宿主先排除重复、过期、越权、无变化的输入。Bot 提出下一步，宿主再核验版本、权限和资源。等待变化保存条件和位置，等用户只接受相应决定，等资源记录重评时机。开放目标由用户确认完成。
- **预算与停止。** 沿用[用量账本](../../apps/server/src/execution/usage/usageBudget.ts)，先落实全局、Bot、规则限制。两事项争最后一笔余额时，证明接纳、预留、结算、异常释放各只发生一次才承诺硬限额。单次无硬上界时仅承诺超阈值后停止新接纳。频率、深度、扇出、时长与无进展次数按设置及实测限制。保护前台，验证低频事项不会长期饥饿。
- **验收与关闭。** 无外部新事件仍能连续两步，同一结果重放只推进一次。改成「只分析」时撤掉未接纳的旧续步，下次工具动作前重验，保留在途结果。未知先查回执与产物，无新证据或新方法则停。对等待用户、权限收紧、结果未知、失败循环、暂停分别显示原因与恢复条件。关闭新动作后固定规则仍可工作。

### 第 5 批验证记录

**触发与回执。** 在 `359b012fe` 上，同一动作从直接启动和 Webhook 并发进入会生成两个运行。现由[流程定义](../../apps/server/src/workflow/definition/workflow.ts)显式选择 `deduplicateByInput`。同一流程版本、负责人、项目和完整编码输入共用一个运行，各请求键独立留存，订阅失权不能搭用旧回执。逐条处理必须把事件身份放入输入。不同输入、子流程、项目轮询和已领取的自动投递保留各自的归属，不根据事项或文本猜测动作相同。无订阅的首步仍可用原单次委派。

**等结果。** [首个本地 Worker](../../apps/server/src/workflow/step/workflowWorkerAttemptResult.ts)把工作、尝试、绑定、快照、负责人和步骤写入原流程检查点。先订阅提交再读 SQLite，收到通知后重查，漏通知时限时重查。结果已经有持久记录，无需另投邮箱。测试覆盖先到、后到、重建服务后读检查点、无报告、无正文、撤权、迟到、取消和未知。只接纳当前成功尝试，按原读权取正文。原生回合结束或报告已发都不能替代它。

**两步取证。** [Pi 集成用例](../../apps/server/test/workflow/step/workflowWorkerDecision.integration.test.ts)在本地端点运行。一次文件读取加两次回答共三次请求。未找到最小反例时，按明确给出的决定将前一步摘要交给另一 Worker 补证据，或第一步后停下等用户。两种路径都没有启动 Main。接入实跑还发现本地派发与落库的唤醒策略不一致，现共用原策略。宿主把等待 Worker 的流程标为 `waiting`，允许它完成派发，暂停和挂起仍阻止新派发。

**权限和上限。** [步骤接纳](../../apps/server/src/execution/binding/continuation/workflowStepCausality.ts)继承根、深度与已确认来源，核对扇出、并发、活跃授权和用量。已领取的工作保留原规则版本和事项，换绑授权不能用于旧工作。限额按已有账本阻止后续接纳，未承诺并发支出的硬上界。固定流程可消费用户明确提供的决定和前序产物，尚未证明临时 Worker 需要自主检索 Main 历史。保持 D18、D27，不新增判断主体或隐式授权。

**失败后恢复。** 需要用户输入时不自动启动另一项工作。确认上一次失败并手动恢复后，沿用原工作记录，复核版本再追加尝试。两次尝试都不唤醒 Main。重建服务能按检查点取回已提交的结果，尚未覆盖强杀进程。Colab 在 `1042922f5` 上运行 `pnpm check:changed 359b012fe --concurrency 2`，14 个文件共 128 项测试通过。格式、lint、结构、两项 Knip 与 34 个包的类型检查均通过。

### 第 5 批整批审查

**新建与续接。** 审查发现同线程续接只检查了原工作成功、Bot 和项目权限，没有走新建步骤的完整检查。现在[续接入口](../../apps/server/src/execution/binding/continuation/workflowWorkerContinuation.ts)在接纳和派发时共用步骤授权。续接不另建工作，按快照累计深度和扇出，派发重验时排除本次已预留的名额。完成上一项工作后再续接，测试分别读到深度 2 和 3，流程挂起时接纳和派发都被拒绝。

**前序来源。** 同一流程内，上一项工作可以从外部来源继承更深的因果根。重新扫描前序工作会把排队期间才结束的并行任务误算成前序。现在接纳时将全部因果根和各自深度写入执行快照，派发和失败重试沿用原有来源，重新核验权限、预算和每个根的扇出。[多来源回归](../../apps/server/test/work/item/workflowStepInheritance.test.ts)中第二步及其并行任务均保留外部深度 4 和流程深度 2。失败重试沿用原工作，不增加扇出。后续新步骤仍受深度上限约束。

**暂停恢复。** [恢复入口](../../apps/server/src/workflow/run/WorkflowEngine.ts)先确认引擎已挂起，核对暂停次数、状态和更新时间，再在同一事务内解除人工挂起并记录恢复标记。Worker 被唤醒时已可接纳。恢复失败或在唤醒前中断，原本需要人工确认的流程仍须人工恢复。旧操作的清理不会解除新一次暂停。[重启测试](../../apps/server/test/workflow/run/Workflows.test.ts)在持久化标记后重建服务并触发清扫，未强杀宿主。

**跨版本重放。** [启动入口](../../apps/server/src/workflow/run/workflowEngineStart.ts)在套用新版本的输入格式前查找旧键，直接调用和 Webhook 重放均沿用原运行。相同版本按完整动作摘要识别冲突，旧记录缺少摘要时比对已保存的输入。新键按新版本独立接纳，重放仍要验证触发器和运行权限。

**审查后验证。** 在 Colab 上，`pnpm --dir apps/server exec vp test run test/workflow/step/WorkflowAgentThreads.test.ts test/workflow/step/workflowWorkerAttemptResult.test.ts test/workflow/step/workflowWorkerDecision.integration.test.ts test/automation/delivery/observationEndToEnd.integration.test.ts --maxWorkers 2` 通过 28 项。自动化测试退出期间有一次检查点重试遇到数据库写入进程退出的警告，未将其计作恢复成功的证据。`pnpm --dir apps/server exec vp test run test/work/attempt/workCausalGuards.test.ts --maxWorkers 1` 通过 6 项。`432e144d6` 上的 `pnpm typecheck`、`pnpm run knip:check:files` 和 `pnpm run knip:check:exports` 通过。多来源继承、暂停恢复和跨版本重放在合并修复后运行 `pnpm --dir apps/server exec vp test run test/work/item/workflowStepInheritance.test.ts test/workflow/run/Workflows.test.ts test/workflow/run/WorkflowStore.test.ts --maxWorkers 2`，共 57 项通过。

**合并检查。** 在 `296f56705` 上以第五批起点为基线运行 `pnpm check:changed 359b012fe --concurrency 2`，第五、六批共 24 个文件的 206 项测试通过，包含前述多来源、恢复、重放用例。格式、lint、两项 Knip、结构检查和 34 个包的类型检查通过。结构检查仍报告 1184 条存量警告。Webhook 离线补收用例退出时再次出现 SQLite 写入进程先于后台任务退出的警告。

**测试退出顺序。** [自动化集成夹具](../../apps/server/test/automation/delivery/observationEndToEnd.integration.test.ts)将后台任务的生命周期限定在 Pi 运行环境内，先停任务再关数据库。Colab 重跑 `pnpm --dir apps/server exec vp test run test/automation/delivery/observationEndToEnd.integration.test.ts --maxWorkers 1`，13 项通过，本次未再出现写入进程退出警告。`pnpm --dir apps/server exec effect-tsgo tsrs --noEmit` 通过。

## 自主上下文管理与工作连续性

**已确认的产品行为。** 用户和同一个 Bot 正常交谈。查阅、恢复和转移工作重心是三种不同动作。已有准入可复用，不增加每 Bot 开关或首次确认。实际权限由宿主在使用时重验。跨 Bot 仍沿用原分享范围。

**前置工程。** 先聚合上下文工具的定义、处理与注册，把显式切段和带目标发送的共同选择规则放在 Main。保留现有工具标识和调用权限。领域读取、准入、执行与回执各归原模块。先用原入口验证行为等价，再接入自动接续，禁止在各调用方分别猜目标或追加审批逻辑。

**前置工程验证。** 在 Colab Linux 分别跑工具与 Main 入口，7 个文件 42 项、5 个文件 33 项通过。工具覆盖公开契约、运行权限、Bot 历史、共享事项和 Worker 事件读取。Main 覆盖实际目录、位置锁、项目申请、撤权、旧段恢复与 Pi 冷恢复。这些结果只验证已有入口。自动接续另见下文。

```sh
pnpm --dir apps/server exec vp test run test/access/tool-policy/toolExposurePolicy.test.ts test/testkit/conversation/botHistoryInspection.integration.test.ts test/testkit/pi/piSharedMatters.integration.test.ts test/testkit/pi/piMainTools.integration.test.ts test/transport/mcp/server/advertisedJsonSchema.test.ts test/automation/delivery/observationEndToEnd.integration.test.ts test/integration/frozenToolAdmission.e2e.test.ts --maxWorkers 2
pnpm --dir apps/server exec vp test run test/conversation/main/mainMatterContinuity.test.ts test/conversation/main/main.test.ts test/conversation/segment/segments.test.ts test/conversation/segment/projectAccessRequest.integration.test.ts test/testkit/pi/piMainMatter.integration.test.ts --maxWorkers 2
```

**代码入口。** [Main 目标选择](../../apps/server/src/conversation/main/mainContext.ts)供预检、发送接纳和手动切段复用。[历史](../../apps/server/src/transport/mcp/toolkits/communication/context/history.ts)、[共享事项](../../apps/server/src/transport/mcp/toolkits/communication/context/sharedMatters.ts)和[事件检索](../../apps/server/src/transport/mcp/toolkits/communication/context/eventLookup.ts)按能力就近放置工具与处理器，共用[运行准入](../../apps/server/src/transport/mcp/access/executionToolAccess.ts)。共享事项含写操作，不能一概按纯查阅处理。

1. **查阅。** 沿用历史搜索、消息窗口、事项与材料读取。用户问另一件事或借用其方案时不切段，普通追问不加路由推理。
2. **恢复。** 工作重心明确时默认恢复目标范围最近一段。明确指向更早的对话可用精确锚点，无需先建事项。复用或冷恢复 Pi，失效时按[会话约定](../specs/conversations.md#3-main-连续时间线与执行段)重建。不同主机、目录和工作副本不能靠名字合并。
3. **转移焦点。** 同一 Bot 可直接回到已准入且未锁定的目标位置。目标歧义才澄清，缺少权限才申请。提交后显示一条可切回的路标。切回不代发、不撤销已经发生的操作。

### 跨段答复与恢复验收

先用 [pins.json](../../pins.json) 锁定的 Pi 1.12.0 与本地可编程端点取证。记录正常、重试、压缩续跑、扩展续跑、插话、手动压缩、`handled` 未启动、取消、断连和重启。已启动的自动推理确认真正结束，其他分支不能无限等待。每个逻辑回合只产生一次终态、一次用量结算、一次释放。没有复现就只保留测试。

**第 6 批终态取证。** [真实 Pi 扩展](../../apps/server/test/testkit/pi/piCompatibility.integration.test.ts)在 `agent_before_settle` 追加一次检验。原适配器在 `agent_end` 时已交出中间稿。修复后[事件适配](../../packages/providers/pi/src/server/session/runtimeEvents.ts)等到 `agent_settled`，第一轮收到最终回答，两次请求合计输入 20、输出 10 个测试 token。下一轮独立计为输入 10、输出 5。扩展直接处理的输入发出零次模型请求，下一轮正常响应。Colab 的 `pnpm --dir apps/server exec vp test run test/testkit/pi/piCompatibility.integration.test.ts --maxWorkers 1` 通过 7 项，`pnpm --dir packages/providers/pi exec vp test run test/server/piRuntime.test.ts --maxWorkers 1` 通过 13 项。后者使用事件夹具。该测试只验证终态。

1. 第 3 批能在发送前确定目标时直接发送。自由文本已进入 A 后，可能分别花费 A 判断和 B 作答两次推理，不另设路由模型。严格隔离的材料必须发送前选 B。只对意图清楚、尚未实质回答的普通请求开放。已完成且可核验的纯查阅不阻止接续。已有业务写入、并行工具、待决授权、排队插话或消息专属权限时禁止自动交接。无法证明安全时只给显式接续入口。
2. 受控工具持久化唯一意图、原消息引用、指针版本及目标，再请求受控终止。任意外部工具不能转交。等待原段真正收束，复核无后续动作、目标、位置、受众、当前指针和权限。
3. 事务外准备，由一个外层 [CommandAdmission](../../apps/server/src/execution/binding/CommandAdmission.ts) 配合 `EffectOutbox` 原子提交指针、唯一答复权、目标快照、待派发动作和回执。保留原发送回执，不嵌套准入。[手动续办](../../apps/server/src/execution/binding/executionDispatch.ts)限制原线程，不能直接跨段使用。断线按键对账，已接纳复用原回执，派发未知先核实，冲突保留草稿和意图。仅当无法对账才补原命令状态。
4. **单独验证材料归属。** [交接记录](../../apps/server/src/conversation/handoff/handoffEvidence.ts)的 `priorAdmissions` 可能排除先建快照的目标。B0 已排队，A 转入 B1，B2 抢先运行。优先绑定 B1 的目标运行，或证明事务顺序与领取条件唯一定位 B1。测同毫秒接纳、乱序执行和断线重试，仅 B1 收到材料并获得该消息答复权。不得以「下一个运行」领取，材料回执不能证明 A 已停。
5. 在终止前、终止后、提交后和回答途中分别中断并重放。原消息和最终答复各显示一次，最多交接一次，后续追问直达 B。旧段已有副作用时禁止自动重做。工具不可用时仍可手动切换。

### 第 6 批交接材料验证

**压缩与续跑。** Colab 用真实 Pi 1.12.0 和本地模型端点执行 `pnpm --dir apps/server exec vp test run test/testkit/pi/piCompaction.integration.test.ts test/testkit/pi/piCompatibility.integration.test.ts --maxWorkers 2`，两份套件共 17 项通过。[压缩用例](../../apps/server/test/testkit/pi/piCompaction.integration.test.ts)覆盖溢出后自动续跑、达到阈值、手动压缩成功和拒绝。摘要请求进行中不能启动重叠回合，溢出续跑时也不能。阈值用例合计输入 50,010、输出 10 个测试 token。溢出时首次请求被拒，已知输入 20、输出 10，整轮用量仍为部分已知。手动压缩被拒时没有模型请求，下一轮仍可独立完成。

**压缩通知顺序。** 溢出续跑后，[事件桥接](../../apps/server/src/execution/sessions/bridge/events.ts)会在原压缩记录上补记实际上下文用量，再发出回合终态。加强断言后单跑 `pnpm --dir apps/server exec vp test run test/testkit/pi/piCompaction.integration.test.ts --maxWorkers 1`，核对压缩记录序号、实际用量、终态和下一轮归属，4 项通过。`pnpm --dir apps/server exec effect-tsgo tsrs --noEmit --pretty false --incremental false` 通过。压缩中途取消、进程强杀后恢复仍为 `NOT_VERIFIED`。

**材料交给谁。** [同毫秒乱序测试](../../apps/server/test/conversation/handoff/handoffSummaryDelivery.test.ts)先排入 B0，接纳 B1 后登记交接，再让 B2 抢先领取。旧实现的 B2 读到了 B1 的摘要。现在[交接记录](../../apps/server/src/conversation/handoff/handoffEvidence.ts)可指定接纳快照，读取和领取都按数据库中的绑定、快照和运行核对。B2 即使带着 B1 的快照也读不到材料，使用已组装的材料领取也被拒绝。B1 重新准备并领取仍得到同一份获准材料。手动切换尚无目标快照时继续排除先前接纳。

**重启和撤权。** 迁移 19 将原来附在第一条来源上的计划独立保存，来源为空时也能持久记录先前接纳。已从旧进程内存丢失的空计划无法补回。Main 在旧上下文失效时将替换段交接绑定到本次发送的快照。材料归属不证明原段已停，也不授予跨段答复权。显式切换仍可用。

**Colab 实测。** `pnpm --dir apps/server exec vp test run test/testkit/pi/piProductionDriver.integration.test.ts test/testkit/pi/piOnReturnCompaction.integration.test.ts test/testkit/pi/piIdleCompaction.integration.test.ts --maxWorkers 2` 通过 29 项。`pnpm --dir apps/server exec vp test run test/conversation/handoff test/composition/startup/migrations/mainSegmentMatter.test.ts test/work/item/workflowStepCausality.test.ts --maxWorkers 2` 通过 16 项。

**真实发送与重试。** 在 `15bf6b2ac` 上运行 `pnpm check:changed 359b012fe --concurrency 2`，18 个文件共 139 项测试及各项静态检查通过。[Main 实跑](../../apps/server/test/testkit/conversation/segmentsHandoff.integration.test.ts)删除先前使用的来源后，替换段记录的快照和运行与实际发送一致，旧正文未进入新请求。上述兼容套件在 `c404bc297` 增补 HTTP 429 重试和流中断，两种路径各只交出一次终态，同一进程可完成下一轮，合计 9 项通过。损坏的计划不会作为合法空计划领取。

**原段的停止条件。** 在 `2f0098b00` 上重跑上述 [Pi 兼容套件](../../apps/server/test/testkit/pi/piCompatibility.integration.test.ts)，13 项全部通过。单个工具要求终止、同批两个工具都要求终止，各使用一次模型请求。后者两个工具都已执行。同批另有普通工具，或扩展在收束前追加后续任务，均使用两次请求。四种情况都能独立完成下一轮。

**插话和中断。** 在 Colab 用真实 Pi 和本地端点运行 `pnpm --dir apps/server exec vp test run test/testkit/pi/piModelEvidence.integration.test.ts test/testkit/pi/piSteerReturn.integration.test.ts --maxWorkers 1`，13 项通过。[已读插话](../../apps/server/test/testkit/pi/piModelEvidence.integration.test.ts)使用两次请求，终态携带插话后的回答，输入 27、输出 10 个测试 token，会话恢复就绪。[中断时尚未读取的插话](../../apps/server/test/testkit/pi/piSteerReturn.integration.test.ts)退回 Main 队列。选择恢复或清空后，插话和新消息各对应一个运行，仅恢复时再次提交插话。

### 第 6 批自动接续与切回

**整批审查后的修复。** 2026-12-30 独立审查发现两处可能让用户等不到答复的路径，另有跨事项查阅和多段定位缺口。

- **查阅不换段。** [历史搜索与上下文](../../apps/server/src/conversation/history/historyScope.ts)接受本次用户消息里的原话 `topic`。例如在 A 问「网站用的是什么方案」，宿主找到唯一有权读取的网站对话后，可查命中及前后文。每页、每个窗口都重新核对本次请求、当前指针和读取范围。只凭旧游标、消息标识或绑定不能扩大普通查询。位置锁仍允许查阅。
- **接续选最近一段。** [定位测试](../../apps/server/test/conversation/main/mainContextTopic.test.ts)覆盖同一事项同一工作位置有多个旧段，只有早期对话出现主题时也恢复最新可用段。最新段失效或无法安全重放时不自动退回旧段。不同目录与未归档对话各自区分。查阅可读同一范围的早期命中。
- **失败有反馈。** [发送预检](../../apps/server/src/conversation/main/ExodusRuntimeAdapter.ts)在 A 结束前检查目标队列、工作位置和模型。已知 B 暂停时 A 可继续回答。若 A 收束后 B 才暂停，原消息旁显示未接续提示，可手动切段，不代发。临时预检故障不写永久拒绝，先用同一请求键对账并重试一次。接纳与停止共用同一条待处理记录。
- **恢复与并行。** [真实 Pi 测试](../../apps/server/test/testkit/pi/piContextContinuation.integration.test.ts)关闭目标会话再恢复，延迟启动扫描并注入一次预检故障，核对两次准入尝试使用同一键。接续与普通工具并行时，两种调用顺序都留在原段。[时间线测试](../../apps/web/test/domains/conversation/timeline/ConversationTimelineView.browser.test.tsx)覆盖实时提示、冷加载和手动切段。

**用户只发一次。** 普通 Main 消息在旧段 A 开始后，同一 Bot 可调用[接续工具](../../apps/server/src/transport/mcp/toolkits/communication/context/continueContext.ts)，指定已知绑定，或引用本次用户原话中的主题。常规历史搜索仍限定当前事项。[宿主定位](../../apps/server/src/conversation/main/mainContext.ts)只在本 Bot、本 Main 当前允许使用的本地旧段中匹配已提交且未删除的用户消息。主题只命中一个目标才接续，结果不返回候选或历史正文。没有命中、多个目标、位置锁定、缺权限或段失效时不自动改投。

**何时能回答。** 迁移 20 按原运行保存唯一意图。Pi 只接受自有接续工具的结构化终止信号。宿主在[请求和收束](../../apps/server/src/conversation/main/mainContextEvidence.ts)两处检查用户输入、答复、调用顺序、并发和未决操作。A 完成后，[接续记录](../../apps/server/src/conversation/main/mainContextTransfer.ts)与 B 的指针、快照、回执和待派发动作同事务提交。B 不能再次转发。只有原用户消息进入搜索结果。时间线按目标快照展示路标，切回使用原段绑定和当前指针版本，不再次提交输入。

**真实 Pi 与本地端点。** [接续测试](../../apps/server/test/testkit/pi/piContextContinuation.integration.test.ts)中 A 判断和 B 答复各用一次模型请求，先查历史的路径额外用一次，之后追问只用一次。启动扫描晚于 A 的终态时仍接续，B 回答途中和完成后重放原发送取得相同回执。另测跨 Bot、并行工具与用户在途切段。启动扫描用延迟激活模拟，未强杀桌面进程。外部模型能否稳定判断工作重心与安装包实机表现仍为 `NOT_VERIFIED`。

**集成验证。** 2026-12-30，Colab Linux 上的 `0763362fb` 运行 `pnpm check:changed 047259037 --concurrency 2`。22 个文件 289 项通过，含 34 项时间线 Chromium 测试、4 项真实 Pi 接续测试、39 项 SQLite 收束证据测试。34 个包类型检查、格式、lint、结构、两项 Knip 与 8 个文件的 React Compiler 检查均通过。另跑 `pnpm --dir apps/server exec vp test run test/composition/startup/migrations/ReleaseBaseline.test.ts test/composition/startup/migrations/Migrations.test.ts test/composition/startup/migrations/mainSegmentMatter.test.ts --maxWorkers 2`，15 项通过。以上套件有重叠。

**工具目录成本。** [预算测试](../../apps/server/test/execution/provider/host/AgentContextBudget.test.ts)测得 MCP 全目录从 73,710 增至 74,132 字节。加入按主题查阅并澄清三个历史工具的适用范围后，实测 73,941 字节，比批前多 231 字节。已更新精确预算。目录大小不能推算每轮实际输入。后续若提交 PR，需按[预算工作流](../../.github/workflows/agent-context-budget.yml)由维护者核准增量。

**修复验证。** Colab Linux 上 `f323113c9` 运行 `pnpm check:changed 047259037 --concurrency 2`，24 文件 302 项测试通过，另有 9 文件 React Compiler 检查通过。结构检查报时间线目录文件超限和测试场景命名冲突。将恢复操作归入现有交接目录、改用描述性场景名后，`d1260dfa9` 运行 `pnpm check:changed f323113c9 --concurrency 2` 全部通过，覆盖 34 个包的类型检查、结构、格式、lint、两项 Knip、2 文件 8 项测试和 2 文件 React Compiler 检查。移动后另跑以下命令，61 项通过，其中 38 项使用 Chromium。各次测试有重叠。

```sh
pnpm --dir apps/web exec vp test run test/domains/conversation/timeline/ConversationTimelineView.browser.test.tsx test/domains/conversation/timeline/ConversationTimelineView.test.tsx test/domains/conversation/timeline/timelineState.test.ts --maxWorkers 2
```

## 用户干预与撤回

| 操作               | 影响                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| 停止回复或某次工作 | 分别操作当前推理或指定尝试。只对支持安全取消的运行承诺停止，已派发和未知状态如实显示                         |
| 暂缓或完成事项     | 阻止该事项新的自主接纳和续步，保留在途结果。查看、切回或重新打开已完成事项均不恢复旧执行权                   |
| 暂停规则或观察     | 前者只停止本规则，后者影响该来源后续采集，操作前列明获准查看的受影响对象。其他独立规则和共享订阅不随事项暂停 |
| 解除引用或撤回披露 | 解除只改变当前选择。若另有专属动作，展示影响并要求明确处置。撤权使后续读取、执行依据和报告按各自权限失效     |

普通变化留在动态。需要决定、批准或修复时才进入待处理。事项的「正在做」「等什么」「下一步谁决定」分别取自实际运行、等待条件和已确认计划。环境显示采集与覆盖，自动工作显示最近原因、下一次条件、预算、报告去向和暂停入口。复用原入口，诊断详情按需展开。

回退每一批时先停止新增接纳，保留已接纳动作、回执、引用、待核对结果和授权边界。旧数据不猜归属、不升级分享。无法理解新权限或执行类型的版本拒绝执行。

## 每批审查与测量

先复现，再按语义归属改后端、契约和消费者，最后接界面。每批完成后统一审查整条用户路径，集中修复并核验。批内测试不替代整批审查。每批在本计划相应小节记录基线、实际变更、独立审查与修复、命令和结果、`NOT_VERIFIED` 及下一步。公共文件依[仓库约定](../../AGENTS.md)单写。按[测试分层](../../docs/testing.md)执行变更检查、类型、lint、结构、Knip 和相关集成测试，包清单、导出或发布入口变化加构建。下列为现有回归入口，新增用例随实施补齐。

```bash
pnpm exec vp test run apps/server/test/conversation/main/main.test.ts apps/server/test/execution/binding/executionDispatch.manualContinuation.test.ts apps/server/test/testkit/pi/piSharedMatters.integration.test.ts --maxWorkers 1
pnpm exec vp test run apps/server/test/automation/delivery/automationFeedConsumer.test.ts apps/server/test/automation/delivery/automationReportDelivery.test.ts apps/server/test/workflow/observation/observationFeedWait.test.ts --maxWorkers 1
pnpm exec vp test run apps/server/test/host/perception/telemetry/HostResources.idle.test.ts apps/server/test/execution/sessions/idleSessionPool.test.ts apps/server/test/execution/sessions/ProviderSessionManager.test.ts apps/server/test/host/admission/physicalResourceAdmission.scenarios.test.ts --maxWorkers 1
```

固定输入、版本与主机，对照改前改后空闲、单活跃、100 个闲置事项、多事项并发、长历史冷恢复、重复观察和大工具结果。100 只是压力样本。逐项记录原值、差值和失败样本。

- 保持角色、工具和可复用历史顺序稳定，按需追加变化、待核对结果和必要证据，不逐轮列出全部事项。授权和指令变化优先。用同一任务对照连续追问、A/B 热切、缓存失效和进程冷启，分报输入、缓存读写、路由、推理、工具续跑、压缩、重试、耗时、总费用和未知用量。不承诺跨 Session 缓存命中。确定性采集和浏览为零模型调用。
- 分开测宿主和 Pi 的进程数、常驻及峰值内存、回落、句柄、JSONL、SQLite、临时文件、重复正文和 RPC 字节。闲置事项增加不等量增加常驻 Pi。
- 沿用[环境成本基线](environment-observation-delivery.md#6-成本基线)核对请求、查询、延迟、遗漏和重复报告。保存桌面与窄屏交互、脱敏输入、回执和资源曲线。夹具、真实 Pi、本地端点、外部来源和发行物分别标明验证范围。

**当前进度**见[第 1 批验证记录](matter-evidence.md#验证记录)、[第 2 批首段验证](#第-2-批首段验证)、[整批复审与修复](#第-2-批整批复审与修复)、[第 3 批验证记录](#第-3-批验证记录)、[第 4 批验证记录](#第-4-批验证记录)、[第 5 批验证记录](#第-5-批验证记录)和[第 6 批交接材料验证](#第-6-批交接材料验证)。

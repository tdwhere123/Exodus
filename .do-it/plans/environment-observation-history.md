# 环境观察与宿主资源管理实施记录

返回[当前规划](README.md)。本页按实施时间保留基线、失败、修复和复核过程。各批的工作树、提交状态和未验范围仅代表当时的情况。最终一轮的命令、结果及仍未验证的环境见[补验与发行检查](environment-observation-delivery.md#7-补验与发行检查)。

规划依据为 main 的 `282935766dcca0debe6a90f4a13d8e148945d18f`。当时未采用 #120 Pi、#121 Web 依赖、#122 Tiptap 转发、#123 CI 与项目访问调整。开工以实际主线为准，已经合入的变化重新核对，不回退主线。

## 2026-12-29 分批记录

命令编号对应[验证矩阵](environment-observation-delivery.md#5-验证矩阵)。本地浏览器用单 worker，Colab 使用两个 worker 和过滤掉环境文件的源码镜像。未提交、未推送。

- **A 第一轮**　直填基线 V1 20、V2 第一组 77 通过。新增反例首次 4 失败，覆盖 HTML 未发现、非预设参数丢失、无写入校验、恢复后通知 3 次。新闻定义统一编解码，受控发现与保存复核在事务外，SQLite 事务重验与同范围复用，Web 只提交选择结果。V1 22、V2 78 + 18、V6 34 通过。复审发现首轮已经静默，旧游标的补采仍误发，修正后装配测试仅 1 次。浏览器注入查询响应，真实桌面贯通、窄屏和发行离线启动尚未验证。接续 F 复审旧条目、修订和重启。
- **H1 等待判定**　立即成功曾出现 2 条虚假提示，争用下 256 条留存只剩 85 条。统一锁内排队判定和运维事件筛选。真实争用 270 次取消后检查投影与临时 SQLite 最近 256 条，等待最后一条事务提交。单文件 `pnpm exec vp test run apps/server/test/host/admission/physicalResourceAdmission.scenarios.test.ts --maxWorkers 1` 6 通过。本机缺少 Exodus 受管 cgroup，双 Bot 真实限额、OOM 和释放未验证，不调预算。

- **A 事务复审**　保存前的版本冲突曾绕过命令回执。现在业务拒绝进入原事务记账，成功与拒绝重放均跳过网络。V1 28 通过。V2 第一组覆盖同一条链上的首页预览、选择、复核、命令重放、静默首采、投递回滚重试和重启。外部服务用受控响应，账本与回执用真实 SQLite。
- **B**　定义层统一长短配置，服务端按项目绑定生成、回读和复核，手动入口去掉占位值。V3 17 通过，另测同一项目撤权后编辑、恢复被拒，暂停和回执重放保留。未连接真实 Forge 账号。
- **H2**　共享原采样器与每轮读取，按持续时长、恢复阈值和采样缺口判定个人内存提醒。V4 三组分别 22、25、84 通过，平台条件跳过 2 项。V2 覆盖十份关注共享一次读取。仅验证到持久投递记录，系统通知和实机压力未验。
- **C 手动**　默认只创建本次关注，核对真实回执。规则失败保留关注，未知结果沿用原请求核对，关窗后可选已有关注。V2 第二组 18 通过。编辑冲突不能覆盖已有暂停项。
- **C 委托**　迁移 13 在单用户宿主库按 Bot 保存显式授权及撤销版本。编辑器仅对已确认的默认公开 HTTPS 直链提供发送到 Main 的操作，展示模型费用提示。Main 绑定本人、消息、目标与授权版本，模型只能用空参数。实际运行、绑定代次与授权在联网前、提交及回执重放时复核。沿用订阅写入与提交唤醒，只返回 saved。SQLite 验证一次读取、重复调用、在途撤销、创建后撤销及重新授权后旧请求仍拒绝。队列禁止修改或提升携带单消息权限的消息，允许取消。原生 Windows/macOS 受保护会话仅支持手动创建，保留原有运行时审批。普通聊天文本不产生授权。Main 回执未知仅在当前编辑会话保存请求，关闭后须查阅主对话。对话内直接确认、多候选澄清和委托回执历史仍未完成。
- **D Gmail**　History 在原检查点冻结跨页补采界限。V5 加 `packages/connectors/mail/test/{gmail,gmailCollector}.test.ts` 共 57 通过。首信可通知，旧信只回看，覆盖 404 与在途撤权。默认仅连接，显式勾选并确认账号才关注个人 INBOX，复核发起时授权代次，重开不补做，暂停保持。按需读取标签名称并保存稳定 ID，切换账号清空旧选择。复审修复旧授权回调与已暂停关注的处理。真实 OAuth、远端及桌面桥接、发行资格和正文读量对照未验。
- **E**　目录被替换后旧挂载仍报存活。按实际句柄及根目录身份结束原会话、记录缺口并唤醒原调度，重挂前再验项目。V7 在 Colab 的 root 权限下无法复现拒绝，改用 `setpriv --bounding-set=-dac_override,-dac_read_search` 前缀后 45 通过。另测文件控制 10 通过。未覆盖所有原生平台。
- **F 新闻**　保留去重键，按稳定实体区分修订与新增。首批、离线补采、重现与身份不明条目静默。复审补上过滤外和超窗条目的有限标识索引，覆盖不足保留缺口。测试分开核对一条可见事实及一条仅保留标识和摘要的基线。迁移 12 扩展原退避记录，按版本投影尝试、成功、失败和重试时间，旧数据不推断成功。V2 第一组 87 通过，迁移 12、13 的 `pnpm exec vp test run apps/server/test/composition/startup/migrations/{Migrations,ReleaseBaseline}.test.ts --maxWorkers 2` 13 通过，客户端 observation.test.ts 11 通过。无法仅凭无日期且从未见过的条目证明发布时间。其他来源与四时点撤权矩阵仍需补齐。
- **G**　见[测量记录](environment-observation-delivery.md#6-成本基线)。跳过同版本尚未到期的重复读取，保留定期校准和不同过滤的独立请求。实测重放同一创建回执使轮询提示版本从 1 增到 2，Webhook 注册也造成一次多余唤醒。现由订阅实际写入登记提交后唤醒，手动与委托共用，复用与回执重放直接跳过。规则变更只通知消费端，定时任务走日程提示，Webhook 保持 HTTP 入口，文件监听仍可唤醒重挂。
- **I 核验**　V8 61 通过，另验终端观察 3、输出流 8 项。保留现有等候与进程管理。未证明临时等候存在产品调用缺口，未新增工具。撤权后句柄和模型查询差值未测。
- **J 静态列表**　沿用新闻预览、定义、受控交换和原调度。无声明来源时可选两个同源样例推断共同结构及路径，复核后按原网址刷新。改版、空列表及数量骤变保留上次成功结果并停止差分。暂停再恢复不能绕过修复，修复后静默首采。V1 加 `packages/connectors/news/test/staticList.test.ts` 共 36 通过，V2 覆盖改版、修复及下一轮新增。当批只支持静态列表。

## 集成复审与未验项

- 基于 `808614bcafd9` 的隔离镜像执行 `VITEST_MAX_WORKERS=2 setpriv --bounding-set=-dac_override,-dac_read_search pnpm check:changed HEAD --concurrency 1`。集成覆盖 65 个测试文件、512 项，增加调度回归后 513 项通过，React 编译检查 18 项通过。格式、未用补丁、lint、两组 Knip、结构与受影响包类型均通过。另跑 `pnpm run knip:check:files && pnpm run knip:check:exports` 对应两项和 `pnpm i18n:check`，均通过。
- Webhook 分流后，`pnpm typecheck` 35/35，`pnpm lint` 16 条警告、0 错误，`pnpm check:structure` 0 错误、0 失效例外。V2 第一组加 V7 的 webhookRoute、scheduleClock.idle 两个文件，`--maxWorkers 2` 共 96 项通过，和上述集成用例有重叠。核查 `git diff --check` 及规划链接通过。
- `pnpm build` 6/6，保留 CSS 源映射与 import.meta 警告。在临时 HOME 和 XDG 目录运行 `node apps/server/dist/bin.mjs --version` 与 `node apps/server/dist/bin.mjs serve --host 127.0.0.1 --port 34913 --no-browser`，启动期间连接重试后取得 Exodus (Beta) 首页 11,270 字节。已停止进程并关闭 Colab。全仓测试、发行包离线启动、Electron、AppArmor 及实机通知仍为 NOT_VERIFIED。
- [验证矩阵](environment-observation-delivery.md#5-验证矩阵)已补入本次扩展命令。C 入口、工具和绑定组 49 通过，队列与插话组 76 通过。独立复审发现队列编辑、提升、失败重试可能复用旧授权，现统一检查绑定到单条消息的权限。V6 扩展组 62 通过，覆盖浏览器与投影，使用模拟宿主。
- 真实 Pi 配合本地可编程模型端点、受控 Feed、HTTP MCP 与临时 SQLite，首轮能发现并调用，第二轮无授权不可发现。测试初次发现线程夹具与实际提供者 ID 不同，修正夹具并单独断言工具回复和数据库内容。未调用付费模型，未测自然语言选择准确率。完整 MCP 目录从 71,953 增至 72,219 字节，包含新工具，按实测更新基线。此数不代表单轮输入。若提交 PR，按 [CI 预算规则](../../.github/workflows/agent-context-budget.yml)需维护者确认增长。

## 2026-12-29 续批与复核

以下记录更新前批同项的未验范围。继续使用上述工作树，未提交。下述单文件验证使用 `pnpm exec vp test run <文件> --maxWorkers 1`。

- **F、B**　真实 SQLite 覆盖读取中、驱动返回后提交前、领取后与发报告前撤权。修正移除来源仍可发报告、改目标后旧结果仍可发出、旧失败污染授权健康和新授权继承旧成功时间。automationReportDelivery 15 项，observationCollectors 的 `-t 'Gmail|late mail'` 9 项，gmailObservationLedger 3 项，forgeObservationCollectors 的 `-t 'credential|scope|rotation|project removal'` 3 项通过。Issue 与 PR 复用新闻已有的版本化尝试记录及客户端状态，保留独立的账号健康与文件挂载证据。
- **H1、H2**　过期读数不触发压力淘汰，同一采样不连续回收。重启按原组实际限额对账。6 个单文件共 100 项通过。WSL2 上实际执行两个受管项目，含等待、拒绝外组 PID 和清空预约。方法、峰值和临时夹具的替代边界见[实测](environment-observation-host.md#h1-受管进程实测)。后续受限触顶见末节。
- **C**　原对话所选消息可挑选公开 HTTPS 网址，主宿主编辑器只接收草稿。多地址先选一个，预览、手动保存和开启委托仍是独立操作。本人可在授权处按 Bot 查最近十条已记账委托，显示冻结地址、时间、结果和回执。不会把普通自然语言、外部网页或候选链接当作授权。Main 仅接收本人明确提交的结构化直链，未知请求不自动重发。Main 定向 `-t "binds a public feed"` 1 通过，浏览器 SelectedMessageActions、narrowFork 与 AutomationConnected 合计 21 通过。
- **D、J**　标签截断、邮件头遗漏和附件正文误取已修正，远端不启动本机回环。单文件 78 项通过。见[正文读量与协议替换实测](environment-observation-delivery.md#62-邮件与日历对照)。保留现有 IMAP 与日历实现，无新增协议库。
- **G、I**　[在途复用](environment-observation-delivery.md#61-新闻在途复用对照)对照通过，newsFeed 单文件 6 项，V2 定向 `-t "bounds scheduled scans|honors news retry"` 5 项。等候夹具首次复用了已构建的服务，观察器未装入导致超时。隔离测试层后 observationFeedWait 10 通过。两个真实提交订阅取消一个，另一个收到最后结果，活动句柄 2 → 1 → 0。等待路径未调用模型，无可比的真实模型查询次数，未新建轮询工具。
- **J、扩展**　静态列表验证重排、广告、置顶和时间变化不投递，标题修订只进历史。可信进程内发布清单夹具走目录、非默认过滤、修改、静默首采、新版本、升级、退出、重装及有权历史。宿主使用原事务拒绝暂停后恢复、驱动替换和撤权前启动的旧提交。Web 回填带版本的配置，不匹配时要求修复。未新增生产采集器或热装机制。

- **集成**　修复扩展配置类型、未用变量、文件预算、Effect 内同步解码以及 Forge 测试漏装查询服务后，Colab 变更检查 76 文件 719 项、React 编译检查 21 项通过，类型、构建和隔离启动通过。
- **详情复核**　上述变更检查后，详情页补上所选来源的启用中规则数、未撤销的披露记录数及暂停影响。只有就绪投影显示数量，不从授权记录数推断有效读取权。按同一标准判断新闻与 Forge 的旧失败，不显示其他订阅的焦点标题。`pnpm exec vp test run apps/web/test/domains/environment/observation/ObservationResourceView.browser.test.tsx --maxWorkers 1` 5 通过，`pnpm i18n:check` 通过。
- **联合审查前**　最后一轮详情改动后，`pnpm typecheck` 35/35，`pnpm lint` 16 警告、0 错误，`pnpm check:structure` 0 错误、0 失效例外，`pnpm build` 6/6，`pnpm exec vp test run apps/web/test/reactCompilerCoverage.test.ts -t "ObservationResourceView" --maxWorkers 1` 1 通过。隔离启动通过。当批未重复整套变更检查。
- **边界**　未接入个人账号、付费模型、远端实机或真实系统通知。当批未验桌面、移动端、AppArmor、离线发行包及全仓测试。

## 联合审查修复

基线 `808614bcafd9`，包含未跟踪源码。Astra xhigh 初审 HOLD，6 项 P1、2 项 P2。以下为工作树修复和反例，复审结论单独记录。

- **B**　在采集、创建与修改前固定 Forge 项目及独立工单绑定，提交事务内复核，失效结果不写检查点。来源定义统一规范短键、JSON 和别名对应的目标；复用时返回原记录的真实状态。
- **E**　移除内置监听对受限写入服务的覆盖。每页提交前复核目录授权、版本与会话。真实 SQLite 触发器在第 64 条后删除项目或变更订阅版本，第 65 条被拦截，恢复只补一条。
- **D、F**　Gmail 按已发布授权代次识别同进程重授权，沿用冻结的 History 补采区间。旧信可回看，无主动通知，默认执行记录为 `suppressed_offline`。从连接页关注 INBOX 时，创建和复用都在原事务核对发起时的授权版本与 Gmail 身份。
- **H2**　宿主保留提示以关注生效时间划分，暂停期间和恢复同毫秒的提示保留历史，默认不补做。回归从三条待执行变为两条抑制、一条待执行。
- **A、J**　原有静态列表解析已包含页面地址，跳转后的 304 会跳过解析。预览、复核及采集在处理响应前都校验最终地址，覆盖 200 和 304。新闻换址需另建关注，同地址修改过滤或列表时，事务内撤销订阅级披露，保留单次版本披露和规则。

复核时修正了新闻夹具的定义注入、别名查询的参数类型及监听错误的 Schema 校验。首轮变更检查的测试通过，lint 和类型检查失败。合并夹具服务层并提升校验函数后，`pnpm exec vp test run apps/server/test/composition/connectors/observationCollectors.test.ts --maxWorkers 1 -t "remounts a replaced|stops a paged"` 3 通过，包括实时撤权后在下一轮调度前释放句柄。用同一命令对 `apps/server/test/observation/subscription/observationCrud.test.ts` 运行 `-t "keeps a news address"` 1 通过。

该批类型、lint 与构建通过，隔离启动重试后取得相同首页。

`VITEST_MAX_WORKERS=2 setpriv --bounding-set=-dac_override,-dac_read_search pnpm check:changed HEAD --concurrency 1` 复跑通过，77 文件 735 项、React 编译 21 项。

## 第二轮修复

Neon high 初审 HOLD，2 项 P1、6 项 P2，其中 E 与 Astra 首审重复，Astra xhigh 复审确认该项等 5 项已解决，另 3 项仍有缺口。以下继续在同一工作树修复。

- **H、F**　宿主提示按准入 epoch 区分重启前留存，逐规则核对发生时间与规则生效时间，避免恢复后默认补做。内存详情只在可见且启用时读已有的宿主投影，单列最新有效内存样本，旧样本或测量范围缺失显示未知。稳定期不为各订阅写样本，也不把宿主采样当作该规则已经执行。
- **F、扩展**　验收用的发布清单通过注册驱动直接提交，未经过内置连接器的批次入口。公开轮询复用原事务和退避表，同一版本记录成功、失败与未变化的成功检查。失败保留上次成功时间。其他无尝试记录的游标只标更新时间。声明型配置由共享编码按键排序并决定目标；需要专用规范化的来源沿用专有定义。旧样例中按非规范键序保存的记录需显式修复。
- **A、B、J**　静态列表和普通 Feed 在消费响应前核对最终规范地址，轮询传输在跨目标跳转前停止，不转发条件头。发现仍可展示新地址，原址恢复可继续采集。Issue 以已核验的项目绑定匹配省略主机的旧短键和显式主机，展示名不参加匹配，原配置和暂停状态保留。
- **C、D**　权限读写返回同范围最近回执，受限宿主仍只可撤销。编辑器保留原版本、输入及重试请求，切换来源清空原日程。远端续授权按回调可用性展示配置。Gmail 标签保留 2 MiB 上限，最多 10,000 条，每页 100 条。只整理显示名，同名显示 ID，重复或无效 ID、非完整响应仍拒绝。

定向验证使用 `pnpm exec vp test run <文件> --maxWorkers 1`。主会话委托 1、资源投影 4、宿主采集 8、规则消费 4、注册表 7、新闻快照 16、新闻传输 7、Gmail 交换 10、续授权 2、标签订阅 1、编辑器 2、Issue 及 Forge 4 项通过。Colab 运行采集集成 `-t "retained host notices|loads a public release|host samples"` 3 项通过，初次浏览器启动缺少 libatk，安装 Chromium 依赖后详情视图 8 项通过。以上各组有重叠，不累加。

修正扩展写入服务依赖和夹具的 Effect 诊断后，在 Colab 运行 `pnpm typecheck` 35/35、`pnpm lint` 0 错误 16 警告、`pnpm build` 6/6，`pnpm i18n:check` 通过。按上文相同命令复跑变更检查，79 个文件 763 项测试及 21 项 React 编译检查通过。临时 HOME 启动时两次拒绝连接、一次超时，重试后返回 11,270 字节首页，已停止进程。

## 工单基线和内存详情

Neon high 第二轮 PASS。Astra xhigh 确认原八项均通过，沿消费路径新增 P1 和 P2，结论 HOLD。两项修复如下。

- **B、F**　两条路径均复现将已有工单 #42 报为新增。编辑展示名时，即使旧短键改写为显式主机，已知实体仍沿用原键，新实体按已验证绑定生成。更换过滤条件后，重置游标不能单独证明已经首采。真实 SQLite 经规则消费验证，两条路径的 #42 均无通知或执行投递，随后新增 #43 各一条，未启动实际工作流。PR 重置反例只建基线，无须修改生产路径。`setpriv --bounding-set=-dac_override,-dac_read_search pnpm exec vp test run packages/connectors/issue/test/ packages/connectors/pull-request/test/ apps/server/test/composition/connectors/forgeObservationCollectors.test.ts --maxWorkers 2` 共 9 文件 58 项通过。
- **H2**　一次性宿主查询不能持续刷新。详情改为订阅已有资源投影，复用共享截止时间通知，关闭或隐藏时解除订阅。浏览器测试在同一次挂载内更新样本、越过旧截止时间、停止更新，验证新样本过期后显示未知。`pnpm exec vp test run apps/web/test/domains/environment/observation/ObservationResourceView.browser.test.tsx --maxWorkers 1` 7 项通过，原先分开的两条初始状态测试合并为一条持续挂载回归。

Colab 变更检查 82 文件 783 项、React 编译检查 21 项通过，类型、lint、构建与隔离启动通过。

## 跨页重建与订阅过滤

Astra xhigh 对单批重置和页面更新判定通过，另指出续页误报和客户端订阅层过滤新样本，仍为 HOLD。

- **H2**　生产订阅回归复现同一准入版本只收到首个快照。现在准入版本不变时独立判断采样代次、版本与过期状态，仍拒绝旧准入版本、重复样本及旧读数。沿用原订阅，不增加采样请求。`pnpm exec vp test run packages/client-runtime/test/host/admission/subscription.test.ts --maxWorkers 1` 2 项通过。Colab 同组加宿主投影和详情浏览器测试，3 文件 13 项通过，`pnpm --dir packages/client-runtime exec effect-tsgo tsrs --noEmit` 通过。

- **B、F**　扩大 Issue 过滤范围后，文件 SQLite 关闭重开，第二批 64 条存量曾全部被当作新增。当批读取原重置事务的不可变覆盖边界，续页只有来源创建时间严格晚于重置的工单才可判新增。相同时间或精度不足仅入基线，不拿近期编辑当新建。第二批零误报，第三批仅 #43 触发一条通知和一条规则投递。未重置的初始分页语义不变。
- **H2 时钟**　Neon high 对上批两项 PASS，同时指出跨页语义和浏览器时钟偏移。补用现有宿主时钟校正，拒绝未来读数。模拟客户端快 60 秒，修前有效样本显示未知，修后持续挂载、更新、过期和未来时间回归通过。未做跨机器实测。

本地运行 `pnpm --dir apps/server exec vp test run test/composition/connectors/forgeObservationCollectors.test.ts --maxWorkers 1` 19 项通过，`pnpm exec vp test run packages/connectors/issue/test/collector.test.ts --maxWorkers 1` 9 项通过。单事实预算下旧工单不占新增预算，两个新增分两轮投递，第三轮为空。

该批 183 个变更文件，Colab 变更检查 83 文件 787 项、React 编译检查 21 项通过，类型、lint、构建与隔离启动通过。Astra xhigh 对跨页重建及生产采样订阅给出 PASS。Neon high 确认订阅去重通过，另提以下两项，结论 HOLD。

## 重建结束与采样生效

- **B、F**　单页、跨页重建结束后，新匹配的存量 #46、#99 均曾漏发。删除每轮追溯历史重置的查询。重置游标给出起点，现有 Issue 游标仅在续页或预算延期期间保留它。预算不足重读该页，扫尾后恢复正常发现。单次读取内重复或超长续页不提交。文件 SQLite 重开仍无存量误报，重建后两例均恢复通知和规则投递。
- **H2**　宿主快 60 秒、握手往返 40 毫秒、推送延迟 10 毫秒，时钟追上后仍显示未知。复用共享时钟按采样时间换算本地起点，同时订阅生效和过期时间，同一页面重新校时后也能显示并过期。

**该批联合复审通过。** Neon high 和 Astra xhigh 独立只读复审，均确认上述两项 HOLD 解除。时钟偏移更新随下一条样本生效。实机和产品边界沿用[续批与复核](#2026-12-29-续批与复核)。未提交、未推送。

Colab 复跑 Forge、Issue 和详情浏览器测试，3 文件 36 项通过。首次预构建依赖触发一次页面重载。`pnpm typecheck` 35/35、`pnpm lint` 0 错误 16 警告、`pnpm build` 6/6。隔离启动三次拒绝连接、一次超时，重试后返回 11,270 字节首页并停止进程。

本地 184 个变更文件，镜像排除环境模板多计一份。按上文命令复跑 `pnpm check:changed HEAD --concurrency 1` 通过。84 文件 801 项、React 编译 21 项通过，结构 0 错误、0 失效例外，Knip 两组通过。Colab 已关闭。

## 区域观察与补验

- **J、C**　[网页范围与提案](environment-observation-delivery.md#网页范围与提案)走原预览、订阅与通知。SQLite 验证拒绝无权查询和保存前漂移，首次与重复静默，正常、故障、恢复两次变化各通知和入队一次。生产网络、真实模型选择质量未验。
- **B、F**　跨轮三节点循环曾连续 16 轮未被拦截。现有游标存一个摘要和倍增窗口，稳定循环可能经过多轮才识别。预算重放不推进窗口，扫尾清除。12 项定向测试通过。
- **H1**　[双 Bot 与受限触顶](environment-observation-host.md#双-bot第三路聊天与受限进程触顶)通过，未调整额度。
- **联合复核**　网页、Bot 提案和跨轮游标首轮 HOLD，修复后 Neon high 与 Astra xhigh 均通过。见[补验与发行检查](environment-observation-delivery.md#7-补验与发行检查)。

## 后端架构复核

2026-12-29，基于 `c56742607` 的工作树。沿[三段审查顺序](environment-observation.md#211-后端审查顺序)核对实际入口和退出条件。

1. **配置与写入。** 手动创建、本人确认的提案和 Main 委托分别准入，共用创建事务。SQLite 并发创建同一发布清单原先得到两个 ID。来源声明按配置复用后只建一条，暂停不隐式恢复。不同过滤和独立调度分别创建，显式 ID 冲突及编辑撞到已暂停项均拒绝。未合并存量记录。
2. **采集与消费。** 合成 Gmail 撤权后替换驱动仍把游标推至 1。装配时拒绝私有账号及受管连接器的轮询和推送替换。可信公开发布清单仍可注册、升级、退出并回看。提交前仍复核版本、归属、账号和游标。
3. **宿主资源。** 退出时先停等待循环，排空后撤回采样，未证实排空仍保留租约。准入复用契约和样本过期上限。阈值读取与两次刷新得到三个样本版本，预约与资源组可在其间变化，保留独立刷新。

**本机验证。** Node 26.13.1、pnpm 12.14.0。以下测试有重叠，分别计数。

- `pnpm exec vp test run apps/server/test/observation/subscription/observationCrud.test.ts -t 'reuses a catalog' --maxWorkers 1` 修前复现。修后与独立调度反例一起进入下列整组。
- `pnpm exec vp test run apps/server/test/{execution/binding/CommandAdmission,access/disclosure/SourceAuthorization,conversation/main/main,observation/subscription/observationCrud,testkit/pi/piToolCeiling.integration,testkit/pi/piNodeTransportGuard.integration,testkit/access/executionMcp.integration,testkit/persona/personaMcp.integration,testkit/persona/personaInjection.integration}.test.ts --maxWorkers 1` 通过 9 文件 85 项。
- `pnpm exec vp test run apps/server/test/composition/connectors/observationCollectors.test.ts --maxWorkers 1` 通过 54 项。以同一参数单独运行主机准入的 resourceAdmission.idle、resourceAdmission、physicalResourceAdmission.scenarios，分别通过 1、5、7 项。
- `pnpm exec vp test run apps/server/test/{automation/delivery/{observationClaim.integration,observationRecovery,automationFeedConsumer},observation/news/{newsFeed,newsDisclosure},composition/connectors/forgeObservationCollectors,host/perception/telemetry/HostResources.idle}.test.ts packages/connectors/news/test/{snapshot,staticList}.test.ts apps/web/test/domains/environment/observation/ObservationResourceView.browser.test.tsx --maxWorkers 1` 通过 10 文件 73 项。
- `VITEST_MAX_WORKERS=2 GOMAXPROCS=3 pnpm check:changed HEAD --concurrency 1` 初版通过 103 项。同期更新文档，未缓存结果。
- 临时 HOME、5 GiB 父组，`pnpm exec vp test run apps/server/test/host/admission/resourceAdmission.delegated.test.ts --maxWorkers 1` 通过。首次 systemd 提前展开变量导致写入被拒，后改为 `--expand-environment=no`。见[进程组复验](environment-observation-host.md#工作区租约与进程组复验)。

**联合复核**

- Astra xhigh 首轮 HOLD。复现项目删除后游标仍从 1 推至 2、孤立到期时间绕过复用、新闻直提跳过通知事务。统一扫描和提交的项目存续判断，拒绝孤立到期时间和新闻替换，重启与订阅共用来源查找。次轮通过配置与采集，宿主 HOLD。修复[租约滞留和两处取消时序](environment-observation-host.md#工作区租约与进程组复验)后第三轮通过。
- Neon high 复审通过 28 文件版本。已补测调度创建顺序、未知排空关采样保租约。驱动定义构造时即拒绝旧别名，未增设校验。
- Neon 另指出既有的定时订阅缺口。SQLite 复现项目删除后游标仍从第一分钟推进到第二分钟、Webhook 仍进入限流、工作流空轮询仍获准。三者现共用归属判断，已取出的到期项和工作流启动前也复核。补齐工作流夹具缺失的项目记录。
- 最终 37 文件版本通过 Neon high 与 Astra xhigh 联合复审。两方均核对了项目删除后的到期推进、限流前过滤、事实提交和工作流启动准入，未发现阻塞项。运行验证由主线程执行。

**修后验证**

- `pnpm exec vp test run apps/server/test/{composition/connectors/{observationCollectors,forgeObservationCollectors},observation/subscription/observationCrud,observation/collectorDriverRegistry,automation/delivery/observationRecovery}.test.ts --maxWorkers 1` 通过 103 项。整合时夹具报 TS2379，改为只要求来源定义后通过。28 文件版通过 175 项，35 文件版通过 243 项。
- `pnpm exec vp test run apps/server/test/{automation/delivery/{automationReportDelivery,observationExecution,observationExecution.integration},composition/runtime/workflowWaitCollector,composition/startup/recovery,integration/automationAndDisclosure.e2e,testkit/lifecycle/lifecycleRecovery.integration}.test.ts --maxWorkers 1` 通过 45 项，执行与启动恢复两组因缺项目记录失败 13 项。补齐项目后纳入变更检查。
- 37 文件版复跑上文 `check:changed`，格式、Lint、两组 Knip、结构、34 包类型和 21 文件 274 项测试均通过，含先前失败的 13 项。结构 0 错误、0 失效例外、1,166 提示。

**游标语义。** 若 Issue 事实提交后、工作流启动前项目被删除，启动事务会拒绝执行。工作流本地轮询游标仍可记录已观察的条目，不代表启动成功。该时序经源码核对，未做并发注入。

**本轮未验。** 未重跑全仓、强制触顶和跨平台发行。使用合成账号及本地模型端点，未接个人账号、生产网站或外部模型。

# 跨平台 Bot 工具与 Pi 复用

**原生命令已集成，安装包待 CI 验收 · 2026-12-30 · 源码基线 `3af74ef34` · Pi 1.12.0。** 目标是在 Windows 原生、macOS 和 Linux 上用同一套 Bot、项目和授权规则完成工作。Windows 用户可主动选择 WSL2。原生会话无需切换后端，也不自动转到另一台 Host 或另一份本地数据。

沿用[产品决定](../specs/product.md)、[架构第 4、7、9、10、13 节](../specs/architecture.md)与[宿主资源实测](environment-observation-host.md#h1-受管进程实测)。三端使用宿主工具链，一期不另建通用 OS 沙盒。搜索与 MCP 的复用范围见第 2、4 批，平台实测见第 6 批。

## 首个合并点

在原生 Windows 的普通 Main 中，不绑定项目，用户说「找出我上次讨论的事项，看看能用哪些设备，把共享给你的事项和当前环境列成卡片」。同一场景在 macOS、Linux 和 WSL2 运行。准备一条本人已分享的事项、一条未分享的事项、可见历史和不可见历史。只用隔离数据及本地可编程模型。

1. 走真实 [Main 发送入口](../../apps/server/src/conversation/main/ExodusRuntimeAdapter.ts)创建 Run，启动随包 Pi。禁止测试手填允许列表替代生产准入。记录首个模型请求、搜索后的下一请求、实际工具结果及卡片。先证实修复前在哪一步失配。
2. 首次请求可直接查历史和设备。用 `tool_search` 找到事项、环境与 UI，下一次模型请求能使用匹配工具。核对返回的具体历史、共享事项和设备范围，卡片完成一次渲染。现有 UI 在原生平台能用，正常披露策略下也必须可达。
3. 换成无分享、已撤权、搜索关闭、目录请求失败四种情况。分别验证有效空结果、拒绝、仅直出、故障可见。不得将上轮披露带入无权的新 Run。关闭搜索的测试继续遵守仅直出约定。
4. 第 0、1 批一起形成首个可独立合入的修复。无需等待 Shell 或 MCP 客户端替换。未具备的本地执行能力仍按操作拒绝，不能妨碍普通对话。缺少目标宿主证据时逐项记 `NOT_VERIFIED`。

## 故障回归表

用户确认后端为原生 Windows。11 个名称都返回 `Tool … not found`，仅 `exodus_ui` 成功。Pi 在当前工具集中查找失败时先于参数校验退出。现场 Run 的请求和回执未取得。下表同时保留原调用和合法对照，MCP 业务名省略 `mcp__exodus__` 前缀。

| 原调用                                     | 修复后的对照与断言                                                                                                                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ls(".")`、`grep("x",".")`、`find("*")`    | 在已授权、含已知文件的项目测试枚举和命中。再用未授权目录验证审批或拒绝。无项目时不能把默认工作目录当成授权。                                                                                   |
| `read(".")`                                | 已授权目录作为文件读取应得到文件类型或路径错误。换成已知文件应读到指定内容。                                                                                                                   |
| `exodus_history_search({query:"test"})`    | 有人格的 Bot 直出。分别验证可见命中、合法空结果、Room 私密边界和 Worker 禁用。                                                                                                                 |
| `exodus_hosts_list({})`                    | 直出，仅列当前 Bot 可用的 Host。列出设备不授予远程读取权。                                                                                                                                     |
| `exodus_remote_workspace_read({path:"."})` | 原参数应进入校验。按[远程读取契约](../../apps/server/src/transport/mcp/toolkits/environment/remoteHost/tools.ts)补齐环境、项目、种类、路径和端口，用隔离的双 Host 验证允许、拒绝、撤销和断连。 |
| `exodus_environment_read({})`              | 经搜索激活后读取当前环境。指定其他环境时另验链接和调用身份。                                                                                                                                   |
| `exodus_matters({})`                       | 在 Main 搜索激活后校验原参数。传 `{snapshotId:null, progress:null, next:null}` 列出已分享事项，按批准快照读取正文。沿用[事项约定](matter-continuity.md#共同维护)。                             |
| `tool_search`、`mcp__exodus__tool_search`  | Pi 模型使用前者发现延迟工具。后者按 MCP 客户端协商模式测试，不要求 Pi 同时声明两个入口。原查询只找文件工具，已激活的工具无需再次加载。追加事项等延迟工具的查询作阳性对照。                     |
| 成功对照 `exodus_ui`                       | 验证发现、执行、模型收到结构化结果、前端显示及恢复。拒绝时不得展示已完成卡片。                                                                                                                 |

## 修复前的原因与职责

- **准入与注册分离。** [冻结工具上限](../../apps/server/src/execution/context/frozenToolAdmission.ts)包含历史、环境、工具发现等能力。[启动参数](../../packages/providers/pi/src/server/protocol/mcpInjection.ts)在原生 Windows 和 macOS 再与 `exodus_thread_read`、`exodus_ui` 取交集。[Pi 扩展](../../packages/providers/pi/src/server/protocol/mcpExtensionSource.ts)还在注册、激活和恢复时过滤。[调用审批](../../packages/providers/pi/src/server/protocol/mcp/toolApprovalExtensionSource.ts)再次检查。普通 Main 不授予旧的 `exodus_thread_read`。不能通过补授旧接口恢复历史。
- **上下文先于实际注册。** [稳定上下文](../../apps/server/src/execution/context/stableContext.ts)写入准入清单并提示使用历史工具。[会话组装](../../apps/server/src/execution/context/turnSession.ts)传入的是快照。此时尚未证实工具已经激活。原生平台还在[受保护启动](../../packages/providers/pi/src/server/protocol/transportGuard.ts)清空技能路径，[订阅授权](../../apps/server/src/access/disclosure/publicFeedGrant.ts)也按平台返回不支持。
- **测试覆盖不足。** [随包 Pi 测试](../../apps/server/test/testkit/pi/piBundledConversation.integration.test.ts)给合成的 `exodus_thread_read` 显式授权，证明桥接能往返。补充生产 Main 路线，保留底层传输测试。旧的「仅 UI」断言改为验证真实上限、可信来源和撤权。
- **平台约束确实存在。** [受管 Bash](../../packages/providers/pi/src/server/protocol/managedBashExtensionSource.ts)与[结构化 Git](../../apps/server/src/workspace/source-control/git/admission/gitResourceAdmission.ts)都使用 Linux cgroup 和 bubblewrap。[资源准入](../../apps/server/src/host/admission/resourceAdmission.ts)还依赖物理域锁和额度核验。只放开工具名无法兑现执行保证。

### 统一判定顺序

1. **谁可以做什么。** Exodus 按 Run、绑定代次、角色和授权冻结上限。保留 `undefined`、空列表和明确集合的语义。纯文本、草稿、Worker 和系统唤醒各走原入口。Full access 不扩大上限。
2. **宿主能做什么。** 执行 Host 根据真实运行时、可信注册来源、所需依赖和受管能力给出可用范围及原因。平台名只用于选择适配实现。探测失败为未知，不缓存成永久缺失。区分执行 Host 与 Web 或桌面所在设备。
3. **模型怎样使用。** 复用 [工具披露策略](../../apps/server/src/access/policy/internal/toolExposure.ts)和 [MCP 目录协商](../../apps/server/src/transport/mcp/server/McpHttpServer.ts)。在上限内按能力与可信注册结果收窄，区分直出、可发现和禁止。Pi 维护本分支已激活集合。稳定提示保留规则，实际可调用项以本次请求声明为准。动态提示只补充必要的发现方式和可见限制，避免重复注入全目录。
4. **调用能否落地。** 操作前由现有服务复核 Run、绑定、项目、来源、审批和资源许可。恢复、重试、切模型及换段后重新取交集。调用失败区分未发现、待批准、已拒绝、宿主缺能力、依赖暂不可用、参数错误和结果未知。未授权名称与私有信息不进入模型或诊断。
5. **用户如何判断。** 运行时状态和前端通过现有投影显示实际后端、受影响操作、原因及恢复入口。保持客户端单一状态来源，不再维护平台能力表。某个依赖失败时只影响依赖它的操作。已知限制避免引导模型重复试探，未知工具仍保留原始错误。

## Pi 复用与删除条件

按[锁定版本](../../pins.json)核对 [Pi 工具扩展](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/extensions.md)、[CLI](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/cli.md)、[MCP](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/mcp.md)和 [Windows](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/windows.md)。复用优先级为现有 Pi 公共接口、现有 Exodus 适配、经验证仍缺失的最小宿主实现。无需升级 Pi 或修改依赖源码。

| 范围       | Pi 已有能力与待做对照                                                                                                                                                 | 可删部分与保留条件                                                                                                                                     |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 工具发现   | 在禁用自动加载时单独启用 `builtin:tool-search` 或使用 `createToolSearchExtension`，只选一条。对照精确名、自然语言、重复搜索、隐藏项、同名来源、恢复和搜索关闭。       | 确认越权项在注册前已排除、返回内容和加载范围可接受后，删除自写打分和重复激活逻辑。若已激活项提示仍需要，只做受限提示。验证分支恢复后再删手工扫描历史。 |
| MCP        | 对比 `createMcpExtension` 的受控配置与传输、`registerMcpServer` 和现有 HTTP 桥。验证默认配置隔离、同名冲突、目录分页、直出协商、工具调用 ID、取消、结构化结果及错误。 | 只有同一 Run 身份、`t3-tool-call-id`、审批、来源与回执可完整关联时才替换相应协议代码。无法等价时保留明确缺口对应的适配。生产只保留一条调用路径。       |
| 文件       | 六个工具已使用 Pi 定义。复用参数、编辑匹配、截断、结果和可插拔 `operations`。核对 `grep` 内部直接启动 `rg`、`find` 默认使用 `fd` 的实际边界。                         | 只保留权限、路径身份、受管搜索根、写入确认所需逻辑。平台差异集中到实际文件操作。                                                                       |
| 命令       | 复用 `createBashToolDefinition`、`createPowerShellToolDefinition` 的模型接口、输出与取消机制。对照 Pi 本地执行器和注入 `operations.exec`。                            | 仅在满足相同启动、隔离、子进程收尾与资源保证时复用本地执行器。否则沿用 Pi 定义并接入受管启动，禁止退回裸执行。                                         |
| 技能与扩展 | 复用[技能过滤](../../packages/providers/pi/src/server/session/skillFilter.ts)，禁用自动发现后显式加载单个已批准文件或扩展。                                           | 删除按平台清空的分支。保留来源、版本、Bot 授权、撤销与路径保护。可执行扩展和文本技能分开验收。                                                         |

**已有实验仅供选择方案。** Node 26.13.1 下用安装的 Pi 1.12.0 及内存目录搜索事项，同次也激活了环境读取。重复查询返回无匹配，隐藏项未加载。PowerShell 定义能调用模拟执行器。实验没有启动真实 Shell，也没有验证随包 Pi 的扩展加载、完整权限链或真实搜索质量。重做对照时记录每次候选、激活和下一次声明的差集、工具声明字节数及调用次数。

## 实施顺序与验收条件

第 0 批先固定基线，第 1 批交付普通 Bot。之后第 2、3、4 批可按依赖分开推进。第 5 批随各能力接入验证，第 6 批核对同一候选制品。前一批开放的能力必须在后续批次持续通过。

### 0 · 建立可复现基线

- 复用 [Pi 测试宿主](../../apps/server/test/testkit/pi/piTestHarness.ts)与[渐进披露用例](../../apps/server/test/testkit/access/progressiveToolExposure.integration.test.ts)。在真实准入链增加上表场景，分清模拟平台分支、真实原生进程和已安装应用。用原生 Windows 记录故障，用 Linux 记录对照，macOS 独立取证。
- 按同一 Run 核对冻结上限、启动选项、MCP 可见目录、注册来源、激活集合、模型请求、调用及回执。只记录必要的工具名、模式、调用次数、状态和脱敏标识。禁止把令牌、正文或用户文件写入检查记录。
- 盘点所有平台限制的消费者，包括启动、状态提示、业务授权与旧测试。把已确认限制、待测能力和产品本来禁止的操作分列。先证明新用例能定位故障，再修改实现。

### 1 · 业务工具、发现与上下文

- 在现有准入、披露和运行时边界统一有效工具判定。同步处理启动过滤、扩展注册、调用前审批、分支恢复和状态提示。去掉按平台裁成两个工具的逻辑，保留受保护启动、可信扩展来源检查、禁止任意环境配置接管、发送屏障和空上限。尚未接入的本地工具不得因移除白名单而启用原生默认实现。
- 按复用表验证内置搜索。禁止通过搜索、脚本间接调用或会话恢复取得上限外工具。若原生搜索尚不能等价接入，本批继续使用唯一的受控搜索入口，明确缺项与移除测试。检查 `exodus_ui`、HTML、Persona、Bot 管理与附件的现有披露分级。
- 对照[公共关注授权](../../apps/server/src/access/disclosure/publicFeedGrant.ts)恢复按真实能力读写。仍需本人明确授权、固定单次目标、版本校验和撤销。探测不可用时保留撤权。同步 [Pi 状态](../../packages/providers/pi/src/server/session/status.ts)与[设备设置](../../apps/web/src/domains/settings/sections/WindowsBackendSettings.tsx)，明确当前后端及切换后数据分离。
- **通过条件。** 首个合并点全部成立。正常 Main、Room、Fork、Worker、无工具 Run、外部客户端分别验证可见范围。历史使用[真实历史用例](../../apps/server/test/testkit/conversation/botHistoryInspection.integration.test.ts)，事项使用[共享事项用例](../../apps/server/test/testkit/pi/piSharedMatters.integration.test.ts)。被拒绝的调用没有业务副作用。

#### 第 0、1 批验证记录

集成起点 `3337029fe`。旧实现运行[真实上限回归](../../apps/server/test/execution/context/frozenToolAdmission.test.ts)时，普通无项目 Main 的 Linux 分支通过，模拟 Windows 和 macOS 都只剩 UI。现由受保护的桥接按宿主支持的 RPC、角色上限、协商目录和可信来源取交集。切换分支时在新分支恢复发现记录，关闭搜索仅直出。空目录可启动，目录缺失或请求失败不记为有效空。稳定提示不再承诺全上限可用。公开关注沿用显式授权，可在宿主失去支持后撤销。

Colab Linux x64 使用本地可编程端点。[真实 Main](../../apps/server/test/testkit/pi/piMainTools.integration.test.ts)从生产接纳启动随包 Pi，分别验证事项列表与快照、空分享、撤权、无工具，以及历史和设备范围、发现环境和 UI、卡片持久化。Host 清单与环境描述受测试夹具控制。连同历史隔离、外部客户端、传输及上限等共 8 文件 30 项通过。浏览器独立渲染检查 23 项、前端单测 10 项、公开关注相关 6 项通过。各组有重叠。

[同目录对照](../../packages/providers/pi/test/server/protocol/toolSearchParity.test.ts)使用 Pi 1.12.0 的内置工厂和生产桥接。精确查询 `exodus_matters` 时，内置搜索同时激活环境读取，新增声明占用更多字节。重复查询返回无匹配。桥接仅激活事项，重复时说明已经激活。两条路径的自然语言查询均能找出事项与环境，隐藏项未进入声明。保留单一受控搜索，待精确加载、重复提示及恢复等价后再删。这里的字节对照只计样例工具声明。

以下命令按组执行。原生 Windows、两种架构的 macOS、WSL2、已安装制品与真实双设备均为 `NOT_VERIFIED`。平台分支模拟和浏览器夹具分开计，尚未验收第 2 批文件工具或第 3 批命令执行。

```sh
pnpm --dir apps/server exec vp test run --maxWorkers 2 test/testkit/pi/piMainTools.integration.test.ts test/testkit/pi/piBundledConversation.integration.test.ts test/testkit/access/progressiveToolExposure.integration.test.ts test/testkit/conversation/botHistoryInspection.integration.test.ts test/testkit/pi/piSharedMatters.integration.test.ts test/testkit/pi/piToolCeiling.integration.test.ts test/testkit/pi/piNodeTransportGuard.integration.test.ts test/testkit/access/executionMcp.integration.test.ts
pnpm --dir apps/server exec vp test run test/conversation/main/main.test.ts --maxWorkers 1
pnpm --dir apps/web exec vp test run --project browser --maxWorkers 2 test/domains/settings/WindowsBackendSettings.browser.test.tsx test/domains/conversation/rich-content/timelineRichContent.browser.test.tsx
pnpm --dir apps/web exec vp test run --project unit --maxWorkers 2 test/domains/conversation/rich-content/timelineRichContent.test.tsx test/domains/conversation/rich-content/registry/richContentRegistry.test.ts
pnpm --dir packages/providers/pi exec vp test run --maxWorkers 2 test/server/protocol/mcpInjection.test.ts test/server/protocol/mcpExtensionSource.context.test.ts test/server/protocol/mcpExtensionSource.test.ts test/server/session/status.test.ts test/server/protocol/mcpExtensionSource.admission.test.ts test/server/protocol/toolSearchParity.test.ts
```

#### 第 0、1 批整批复审

在 `4cc701f9c` 核对从冻结上限到运行时和调用回执的整条路径。发现四个缺口，分别补充原生桌面无本地读取能力时的目录授权入口、同进程第二次启动会话时的工具恢复、远端已授权但设备离线的返回类型，以及自定义 Pi 路径与不支持的架构混用同一提示的回归。设备拒绝、撤权和断连分别核对是否调用了对端。

在 `93aafb524` 首先复现 5 个失败，分别对应两个模拟平台的授权入口和会话切换，以及设备离线。修复后，桌面桥接不再提供本地目录申请，每次 `session_start` 按目标分支恢复工具。已授权设备断连返回 `provider_unavailable`，主动拒绝仍返回 `capability_denied`。不受支持的架构与需恢复随包 Pi 路径分别给出固定提示，不暴露用户路径。Colab 7 个文件 68 项通过，含随包 Pi 传输回归。平台模拟与真实 Windows、macOS 验收分开记录。

```bash
pnpm exec vp test run --maxWorkers 2 packages/providers/pi/test/server/protocol/mcpExtensionSource.admission.test.ts packages/providers/pi/test/server/protocol/transportGuard.test.ts packages/providers/pi/test/server/piRuntime.test.ts packages/providers/core/test/server/adapter/failure.test.ts apps/server/test/execution/context/frozenToolAdmission.test.ts apps/server/test/transport/mcp/toolkits/environment/remoteHost/handlers.test.ts apps/server/test/testkit/pi/piNodeTransportGuard.integration.test.ts
```

### 2 · 本地文件与搜索

**文件工具入口。** [桌面工具策略](../../packages/providers/pi/src/server/protocol/mcp/desktopToolPolicy.ts)供[启动参数](../../packages/providers/pi/src/server/protocol/mcpInjection.ts)和[运行时扩展](../../packages/providers/pi/src/server/protocol/mcpExtensionSource.ts)共用。桌面禁用 Pi 内置工具。[受管扩展](../../packages/providers/pi/src/server/protocol/filesystem/managedFilesystemExtensionSource.ts)按本次运行的工具范围注册 `read`、`ls`、`grep`、`find`、`write` 和 `edit`。目录申请还要求本次运行可以使用至少一种文件工具。Shell 和扩展加载分别验收。

**无项目 Main 实测。** Colab Linux 上运行 `pnpm --dir apps/server exec vp test run test/testkit/pi/piMainTools.integration.test.ts -t "Unicode filename" --maxWorkers 1`，选中的 1 项通过。[真实 Pi](../../apps/server/test/testkit/pi/piMainTools.integration.test.ts)在本次 Main 的临时工作目录列出并读取含中文和空格的文件，把目录传给 `read` 得到类型错误。执行后仍是原绑定、无项目。此用例不证明跨目录审批或原生平台行为。

**读取与枚举的准入验证。** 2026-12-30，在 Colab Linux 运行 `pnpm check:changed 1e71a26d0 --concurrency 2`，对应本地提交 `19a12deb3`。10 个文件的 150 项测试、34 个包的类型检查、格式、lint、结构和两项 Knip 均通过，含上述无项目用例。[读取与枚举测试](../../packages/providers/pi/test/server/protocol/managedReadLs.test.ts)在临时目录模拟 Windows 和 macOS 的扩展分支。首次运行发现两种平台下来源不匹配的工具虽已停用，已注册的执行函数仍能直接读取。现在审批和执行共用来源及激活状态检查。目录许可只归本次调用，工具停用期间执行失败，重新启用也不能重放。原生路径、真实目录授权链路、搜索、写入和安装包须分别验收。

**目录授权和文件身份。** 无项目 Main 可以读本次绑定的临时目录，无需登记项目。读取已有授权的其他项目复用当前读权。未登记的外部目录沿用一次目录申请，等待期间不能读取，拒绝或撤权后原调用不能继续。列目录可查询直接子项的类型，但不能持同一次许可改为列子目录。[宿主许可用例](../../apps/server/test/testkit/access/executionPermit.integration.test.ts)覆盖真实 SQLite、HTTP、只读 Worker、越界链接和 Unix 命名管道。[扩展用例](../../packages/providers/pi/test/server/protocol/managedFilesystemExtensionSource.test.ts)覆盖文件替换、目录枚举中换目标、图片识别与正文共用文件句柄。Windows 与 macOS 分支在 Linux 模拟，原生文件系统行为待实测。

**搜索依赖实测。** 受管运行获准使用 `grep` 或 `find` 时，[启动器](../../packages/providers/pi/src/server/protocol/mcpInjection.ts)传 `--offline`，不继承 `RIPGREP_CONFIG_PATH`。Pi 1.12 的离线选项也会关闭启动时的联网探测。Colab Linux x64 使用隔离 HOME、临时 Pi 目录和本地模型端点，在两个环境分别执行 `pnpm --dir apps/server exec vp test run test/testkit/pi/piMainTools.integration.test.ts -t "searches Main scratch" --maxWorkers 1`，各通过 1 项。

- 系统有 `rg` 14.1.0，缺少 `fd` 和 `fdfind`。真实 Pi 在中文及空格路径中找到正文，文件名搜索单独报告依赖缺失，后续读取成功。Pi 目录没有新增搜索程序。
- 临时解包 Ubuntu 的 `fd-find` 9.0.0，仅对该测试调整可执行文件搜索路径。确认调用了该程序，文件名搜索命中同一份笔记。此环境不代表发行制品。

**桌面搜索。** 2026-12-30，Colab Linux 在 `ab7a2c869` 运行 `pnpm check:changed 1e71a26d0 --concurrency 2`，18 个文件的 269 项测试与静态检查均通过。接入[受管搜索](../../packages/providers/pi/src/server/protocol/filesystem/managedSearchExtensionSource.ts)后，`pnpm check:changed 74f120dce --concurrency 2` 的 179 项测试、34 个包的类型检查、格式、lint 和两项 Knip 通过，协议目录文件数超限。将[路径策略](../../packages/providers/pi/src/server/protocol/filesystem/protectedHomeExtensionSource.ts)、文件操作和搜索归入同一目录后，`c958fcf2a` 的 `pnpm check:structure` 与 30 项相关测试通过，未调整上限。

[搜索测试](../../packages/providers/pi/test/server/protocol/managedSearch.test.ts)在模拟 Windows、macOS 分支覆盖目录替换、取消、停用、越界链接、缺少依赖和一次许可重放。Linux 使用描述符定位根目录。桌面在 Pi 调用外部程序前后比较对象身份，发现目录变化时丢弃结果。此验证不能证明外部进程运行期间从未访问瞬时替换的路径。原生 Windows、macOS 和安装包的依赖、文件系统语义及进程回收均为 `NOT_VERIFIED`。

**文件修改。** 已授权项目沿用当前运行模式。若目录申请卡已确认本次操作，不再弹出同一次写入的确认。许可绑定调用、工具、参数和路径，执行前核对文件与父目录身份，用后即失效。创建缺失的父目录沿用最终文件的同一次[执行许可](../../apps/server/src/transport/http/auth/ExecutionPermitHttp.ts)，宿主不接受把获准路径改成父目录或兄弟目录的请求。

Colab Linux 运行 `pnpm --dir apps/server exec vp test run test/testkit/pi/piMainTools.integration.test.ts -t "writes and edits" --maxWorkers 1`，选中的 1 项通过。真实 Pi 从无项目 Main 在已有写权的项目中创建中文子目录与文件，编辑后回读，当前绑定仍为无项目。另有 10 项宿主授权测试通过。

[写入回归](../../packages/providers/pi/test/server/protocol/managedWrites.test.ts)先后复现模拟 Windows 无法打开目录、模拟 macOS 最后一次拒绝后留下空文件，以及两端等待宿主授权时同路径文件被替换后仍写入。[写入实现](../../packages/providers/pi/src/server/protocol/filesystem/managedWriteExtensionSource.ts)在等待前记录对象身份，已有文件先核对打开的句柄再截断，新文件在最后一次许可通过后才独占创建。拒绝时只清理由本次调用创建、身份未变且仍为空的目录。以上用例随 10 个文件的 120 项 Pi 测试通过。另用临时 `fd` 9.0.0 执行搜索测试，8 项通过且记录到 8 次程序调用。

**第 2 批整批审查。** 基线 `1e71a26d0`，候选 `2439fe73c`。Colab Linux 的 `pnpm check:changed 1e71a26d0 --concurrency 2` 通过 24 个文件的 295 项测试、34 个包的类型检查、格式、lint、结构和两项 Knip。Astra Medium 和 agy_1 Neon High 分别审查同一差异。

Astra 提出的三项问题经核实，在 `8b98cf3e8` 修复。跨项目读取、枚举和搜索在执行前及交付前复核原始授权。等待 Pi 排队和宿主授权期间，写入与编辑继续核对审批时的对象身份。位置锁下新建多层父目录时，[位置许可](../../apps/server/test/workspace/location/workLocationPolicy.test.ts)只消费一次，后续复核使用同一文件、内容和调用标识。

Colab 定向验证通过 120 项 Pi 测试及 22 项宿主、位置锁与真实 Main 测试。对 `8b98cf3e8` 再跑同一条 `check:changed`，25 个文件 301 项通过，34 个包类型检查及其他静态检查通过。清除两处测试夹具的 lint 警告并加入撤权后不得启动搜索的断言后，单独复跑 [managedReadLs](../../packages/providers/pi/test/server/protocol/managedReadLs.test.ts) 的格式、lint 和 8 项测试通过。

Neon 的五项意见也已核对。两个模型的首轮意见均有需要修改的内容。

- `ed07bb14a` 用[生产函数生成无项目 Main 的工具清单](../../apps/server/test/execution/context/frozenToolAdmission.test.ts)，复现只读 Worker 继承了 `write`。现在冻结写入、编辑和命令工具前都核对目标项目工作授权。Worker 上限、远端放置和重试等 4 个文件 64 项通过。没有复现未批准写入成功。
- 宿主对读写目标复用[路径及对象类型检查](../../apps/server/src/conversation/segment/nativeProjectAccess.ts)。父目录不能单独消费文件许可，这一点已由 `8b98cf3e8` 覆盖。新增同路径的父目录被替换为外部链接时拒绝的用例。[位置锁测试](../../apps/server/test/workspace/location/nativeToolWorkLocation.test.ts)区分解除子目录锁后恢复项目内写入和跨项目仍需获权。
- `4ca8f053c` 在同一轮同步过滤中复用受保护根，目录后缀直接取自本次已核验的枚举结果。返回前继续核验目录身份。空目录与含 32 项的目录扫描用户目录次数相同。位置锁、文件读取、枚举和搜索等 5 个文件 34 项通过。
- `0664f6781` 将 Windows、macOS 凭据目录纳入[共享策略](../../packages/shared/src/host/desktop/devHome.ts)，项目登记和授权申请均拒绝，普通同名前缀目录可用。[写入测试](../../packages/providers/pi/test/server/protocol/managedWrites.test.ts)覆盖排队取消、等待许可时取消后宿主仍返回成功、保留原文件和清理空目录。相关 6 个文件 49 项通过。平台模拟不替代原生验收。

**复审与复现。** 在 `a592114d0` 上，Colab 同一条变更检查通过 26 个文件 312 项。两位评审确认首轮八项修复。Neon 判定通过，Astra 指出当前项目内的读取缺少撤权复核。在模拟 Windows 和 macOS 的[搜索测试](../../packages/providers/pi/test/server/protocol/managedSearch.test.ts)中，`grep` 和 `find` 四项均复现排队期间撤权后仍返回结果。未证明内容已发给远端模型。

`06a1c9e97` 把原生工具注册和审批放进[同一模块](../../packages/providers/pi/src/server/protocol/mcp/toolApprovalExtensionSource.ts)。工作区内和跨项目的四类读取均在执行前和返回前向宿主复核，不增加确认。授权已撤回时，排队中的调用不启动，运行中的调用丢弃结果。跨项目沿用原申请，技能继续按自身根目录处理。

**第 2 批代码复审通过。** GPT-6.3 Astra Medium 与 agy_1 Neon High 分别静态复核 `1e71a26d0..06a1c9e97`，均确认撤权分歧已解决，未发现剩余阻塞。Colab Linux 上 Pi 定向测试 116 项通过，`pnpm check:changed 1e71a26d0 --concurrency 2` 通过 27 个文件 318 项、34 个包类型检查、格式、lint、结构和两项 Knip。另用临时 `fd` 9.0.0 复跑 `managedSearch.test.ts`，12 项通过，新增 8 次实际调用。原生 Windows、macOS 文件系统、搜索进程运行期间瞬时路径替换及安装包离线运行与退出回收留第 6 批实测。

- 开发时核对 `rg`、`fd` 的来源和版本，安装后的离线可用性与退出回收留到第 6 批统一验收。缺依赖只报告对应操作，交付不依赖首次调用临时下载。
- Windows 验证盘符、UNC、大小写、目录联接与重解析点。macOS 验证大小写、Unicode 路径、符号链接及系统目录拒绝。Linux 保留描述符校验。三端覆盖空格、中文、只读目录、批准后目标被替换、越界链接及项目撤权。确认拒绝路径上没有内容泄露、截断或新建文件。
- **通过条件。** 有项目按授权读写，无项目按既有[目录授权流程](../../apps/server/test/conversation/segment/projectAccessRequest.integration.test.ts)处理绝对路径，拒绝后不重试。一次批准只匹配对应调用和内容，写前再次核对对象，重放不产生第二次写入。只读 Worker 不得获得写或命令权限。

### 3 · 受管 Shell、Git 与进程收尾

**2026-12-30 最新决定。** Windows 使用本机 PowerShell，macOS 和 Linux 使用本机 Bash，各端使用本机 Git 与用户已有的工具链。命令显示实际宿主、解释器与工作目录，不自动切换 WSL2。取消强制 Docker，保留可用的 Linux cgroup 和既有受管启动。普通本机调度不承诺操作系统沙盒或完整进程树强制内存上限。

**复用与职责。** Pi 1.12.0 提供六个文件工具和两种 Shell 的定义、本机执行、输出及取消。Exodus 仅接入现有 Run 上限、项目和工作位置授权、资源预约与回执。原生执行在放行前复核真实 cwd。结构化 Git 继续使用已有驱动，工作树与索引采用宿主路径。危险操作优先复用回收站、恢复与确认，明确区分工作台文档和外部文件。参见[产品约定](../specs/product.md#原生操作与确认)。

**原生执行复审。** 在 `9e1cd9093` 上，Astra 指出 Forgejo 检出未进入共享队列、`git -C` 与 `git checkout .` 会漏掉提醒。Neon 指出 Linux 缺少内存控制权时可能选错启动方式，原生 CI 还缺 Pi 测试配置和真实 Git。两者均确认 `d6e0ae95b` 已修复这四项。CI 现分别验证本机解释器的真实启动、取消，以及本机 Git 检出和拒绝执行。命令提醒只覆盖可识别的直接操作，无法判断脚本内部的所有副作用。

**合并冲突回归。** Git 2.43 在读取 34 MiB 的 UTF-16 工作文件时重复转换，超过项目的 120 秒上限。延长单项超时未通过 lint，已撤销。`ca2daf3c9` 复用预览的私有索引，按 Git 转换后的内容检查冲突标记。Colab Linux 上 `pnpm --dir apps/server exec vp test run test/workspace/source-control/git/driver/core/GitVcsPatch.test.ts --maxWorkers 1` 通过 35 项，跳过 2 项，大文件用例耗时 38.4 秒。拒绝时保留原索引、合并状态和工作文件。

**历史方案，已停止。** 在 `e3c0c31c7` 上，Astra 和 Neon 均指出容器路径问题。`f80f1430e` 通过 Colab 变更检查（484 项通过，12 项跳过），复审核实多仓项目和 Windows 清理仍存在映射问题。该方案未交付，旧成绩不计入本机验收。

`251f09822` 和 `a105919a6` 统一映射工作树路径、共享索引和撤销登记的回指。`24620f723` 在 VCS 构造前提供共享资源服务，确认命令按解释器、原文、运行和调用标识核对。Colab Linux 上 4 文件 29 项通过，覆盖 CLI 挂载不符、错误回指、共享索引、项目准备和 Pi 解释器。位置确认、HTTP 许可和位置策略共 11 项通过，缺少 bubblewrap 跳过 1 项。Git 核心和启动测试 46 项通过。首轮整批检查的 Chromium 用例只期望解释器名，界面实显解释器和命令。`73f28861a` 改为核对完整标题及展开位置，2 文件 17 项通过。各组有重叠。

**桌面适配前的历史基线。** `e6b08a246` 将[平台选择](../../apps/server/src/platform/process/scope/agentScope.ts)和 [Linux 操作组](../../apps/server/src/platform/process/scope/linuxOperationScope.ts)放在同一目录。[资源准入](../../apps/server/src/host/admission/resourceAdmission.ts)创建时选定实现。模拟 Windows 和 macOS 时，已获准的有界读取仍能执行，依赖受管进程的操作返回 `containment_unavailable`，不尝试取得 Linux 锁。Linux 仍共用原有队列和租约，无法确认排空时保留占用。

[准入测试](../../apps/server/test/host/admission/resourceAdmission.test.ts)使用生产服务层、受控文件系统和注入的宿主平台。Colab Linux 定向复跑 10 个文件，66 项通过。缺少 `/usr/bin/bwrap`，跳过实际允许启动的 1 项。测量用例的五个 SQLite 库分别迁移后，写入通知不再报缺表。该基线未覆盖真实 Linux 限额、进程树排空和桌面容器。

同一代码执行 `pnpm check:changed 1a7225c80 --concurrency 2`，格式、lint、两项 Knip、结构、3 个包类型检查和 9 个文件的 56 项测试通过。与上述定向测试有重叠。

```sh
pnpm --dir apps/server exec vp test run test/host/admission/physicalResourceAdmission.scenarios.test.ts test/host/admission/resourceAdmission.idle.test.ts test/host/admission/resourceAdmission.measurement.test.ts test/host/admission/resourceAdmission.test.ts test/host/perception/telemetry/HostResources.idle.test.ts test/host/perception/telemetry/HostResources.test.ts test/platform/process/scope/agentScope.operations.test.ts test/platform/process/scope/agentScope.test.ts test/host/admission/resourceReservation.test.ts test/host/admission/managedLaunch.test.ts --maxWorkers 2
```

**确认排空再返回成功。** `482713e72` 修复两处提前返回。修复前，宿主报告 `cleanup_unknown` 时，[受管启动](../../apps/server/test/host/admission/managedLaunch.test.ts)仍返回成功，[项目准备脚本](../../apps/server/test/workspace/project/worktrees/ProjectSetupScriptRunner.test.ts)也直接采用了终端给出的退出码 0。两项回归均先在 Colab 复现失败。

[预约入口](../../apps/server/src/host/admission/resourceReservation.ts)现在让成功路径和取消、失败时的清理共用一次 `finish`。清理无法确认时不返回成功，原命令已失败时保留原错误。受管 Git 共用此入口。项目准备脚本等待宿主收尾，保留已知非零退出码。[转换测试](../../apps/server/test/content/conversion/conversionCancellation.test.ts)使用真实子进程写出完整的临时结果，模拟宿主未确认排空，验证目标文件未打开、未写入。

Colab Linux 定向测试 7 个文件通过 51 项。变更检查通过格式、lint、两项 Knip、结构、3 包类型检查和 5 个文件 40 项测试，其中 37 项与定向测试重合。两组均运行真实 Linux 启动脚本的拒绝路径，成员文件由夹具提供。允许执行路径因缺少 `/usr/bin/bwrap` 跳过 1 项。真实 cgroup 限额和原生 Windows、macOS 仍待验证。

```sh
pnpm --dir apps/server exec vp test run test/host/admission/managedLaunch.test.ts test/workspace/project/worktrees/ProjectSetupScriptRunner.test.ts test/host/admission/resourceReservation.test.ts test/host/admission/physicalResourceAdmission.scenarios.test.ts test/workspace/source-control/git/admission/gitResourceAdmission.test.ts test/workspace/source-control/git/driver/core/gitAdmissionLock.test.ts test/content/conversion/conversionCancellation.test.ts --maxWorkers 2
pnpm check:changed 13ebb4451 --concurrency 2
```

**重型转换的续租失败。** `0690c7258` 让[主动取消与续租失败](../../apps/server/test/content/conversion/conversionCancellation.test.ts)两项测试共用同一份子进程脚本。测试从 `convertAuthorized` 进入，使用 Node 脚本代替 ffmpeg，以受控时钟触发[预约续租](../../apps/server/src/host/admission/resourceReservation.ts)。模拟宿主拒绝续租时，进程仍在运行。子进程收到终止信号后仍能访问输入并写出部分结果。宿主收到 `finish` 时进程已退出，两个暂存目录均已清理。调用方收到 `ADMISSION_DENIED`，没有打开目标文件或发布部分结果。无需修改生产代码。

Colab Linux 运行 `pnpm --dir apps/server exec vp test run test/content/conversion/conversionCancellation.test.ts test/host/admission/resourceReservation.test.ts --maxWorkers 2`，7 项通过。修正夹具格式后，`pnpm check:changed 0ff94ab98 --concurrency 2` 通过格式、lint、两项 Knip、结构、3 包类型检查和 5 项测试，其中 2 项与定向测试重叠。此次未运行真实 ffmpeg，未验证 Windows、macOS 或系统强制限额。

**Git 与项目准备共用启动入口。** `36cd8b54e` 将就绪握手、确认放行与暂存目录清理归入[宿主受管启动](../../apps/server/src/host/admission/managedLaunch.ts)。Git 保留命令分类与启动适配。项目准备直接使用宿主入口。[握手与回收测试](../../apps/server/test/host/admission/managedLaunch.test.ts)覆盖等待确认时取消、拒绝放行及续租失败。确认途中取消不会下发执行信号，预约清理一次并移除暂存目录。

Colab 定向测试 77 项通过、2 项跳过。修正测试中启动目录类型收窄和重复处理文件系统错误后，变更检查通过格式、lint、两项 Knip、结构、3 包类型检查及 83 项测试，另有 2 项跳过。两组有重叠。Colab 缺少 `/usr/bin/bwrap`，两组均跳过同一对真实启动用例。当前真实 cgroup、Windows 和 macOS 的进程保护仍为 `NOT_VERIFIED`。

```sh
pnpm --dir apps/server exec vp test run test/host/admission/managedLaunch.test.ts test/host/admission/resourceReservation.test.ts test/host/admission/physicalResourceAdmission.scenarios.test.ts test/workspace/source-control/git/admission/gitResourceAdmission.test.ts test/workspace/source-control/git/driver/core/gitAdmissionLock.test.ts test/workspace/project/worktrees/ProjectSetupScriptRunner.test.ts test/workspace/source-control/forge/SourceControlRepositoryService.test.ts --maxWorkers 2
pnpm check:changed 00bac15b5 --concurrency 2
```

**受管 Bash 启动与收尾。** `8d368dcc7` 将 [Linux 子进程握手与租约管理](../../packages/providers/pi/src/server/protocol/managedBashExtensionSource.ts)分开。子进程就绪后，只有宿主确认成功、进程仍存活、输入管道正常且调用未取消时才允许执行。排队仅适用于预约。确认被拒时，后续清理收到的过期响应不会覆盖拒绝原因。命令正常退出后，若清理失败则向上报告失败，若确认排空则读完管道再返回。主动取消与外部强制终止分别记录。

[生命周期回归](../../packages/providers/pi/test/server/protocol/managedBashExtensionSource.lifecycle.test.ts)通过共用加载器调用 Pi 注册工具，以内存进程和流模拟握手、断管、取消、撤权、异常退出及清理。首次运行发现夹具缺少文件系统常量，修正后又复现启动失败与取消连续触发两个错误。现已保留首次失败，并按事件同步测试。Colab 上两组定向回归分别通过 19 项与 108 项。`pnpm check:changed 6f8bf35c6 --concurrency 2` 通过格式、lint、两项 Knip、结构、7 包类型检查及 11 项测试，包含已计入定向回归的 8 项。没有运行真实命令载荷，原生进程保护仍待验证。

```sh
pnpm --dir packages/providers/pi exec vp test run --config ../../../vite.config.ts test/server/protocol/managedBashExtensionSource.lifecycle.test.ts test/server/protocol/managedBashExtensionSource.test.ts test/server/protocol/mcpExtensionSource.context.test.ts test/server/protocol/shellOperations.test.ts --maxWorkers 2
pnpm --dir packages/providers/pi exec vp test run --config ../../../vite.config.ts test/server/protocol/managedReadLs.test.ts test/server/protocol/managedSearch.test.ts test/server/protocol/managedWrites.test.ts test/server/protocol/mcpClientParity.test.ts test/server/protocol/mcpExtensionSource.admission.test.ts test/server/protocol/mcpExtensionSource.filesystem.test.ts test/server/protocol/mcpExtensionSource.test.ts test/server/protocol/toolSearchParity.test.ts --maxWorkers 2
```

**Linux 进程边界。** `ec771beec` 将物理域锁、内存控制器准备、操作组创建与扫描、限额回读、成员和工作目录核验归入[进程作用域](../../apps/server/src/platform/process/scope/linuxOperationScope.ts)。[资源准入](../../apps/server/src/host/admission/resourceAdmission.ts)继续决定排队、预约、启动与回收。创建后限额设置失败仍需清理。旧组不可读或未排空时不能按空闲处理。[操作组测试](../../apps/server/test/platform/process/scope/agentScope.operations.test.ts)用受控文件系统和临时目录覆盖这些边界。当前 WSL2 可见的 cgroup 根含 `cgroup.type`，按现有生产判定不能取得全机锁。全机互斥、真实限额和后代排空仍为 `NOT_VERIFIED`。

**当前证据。** [受管 Bash 测试](../../packages/providers/pi/test/server/protocol/mcpExtensionSource.context.test.ts)切换到 Pi 注册的真实执行入口后，复现被拒的调用仍能进入资源预约。统一审批入口现已拒绝缺少决定、命令被改动及已消费的调用。项目卡已批准的原命令不再询问，取消排队只收尾一次。[两种 Shell 定义测试](../../packages/providers/pi/test/server/protocol/shellOperations.test.ts)使用 Pi 公开定义和内存执行器，核对原始脚本、工作目录、超时、取消和退出状态。未启动解释器，未放开桌面受管命令。此前的 [WSL2 实测](environment-observation-host.md#双-bot第三路聊天与受限进程触顶)是历史证据，当前提交仍需在对应主机复跑。

- 先明确 Shell 执行权限与实际命令解释器。Windows 验证本机 PowerShell，macOS 验证本机 Bash，Linux 验证原生与受管 Bash。保留真实工具名、命令、目录、审批范围和回执的一致性，不把脚本文本自动转译给另一种 Shell。同步[角色上限](../../apps/server/src/access/policy/internal/toolAccess.ts)、无项目分支、审批、许可解码、位置锁、执行摘要与 UI。不得把新工具名自动加入历史冻结上限。
- 在[进程作用域](../../apps/server/src/platform/process/scope/agentScope.ts)和现有资源准入处验证平台实现。有条件的 Linux 和 WSL2 保留 cgroup 与 bubblewrap 实测。原生路径验证真实解释器、宿主位置、启动前拒绝、排队、取消与租约释放。缺少内核见证时不得报告强制隔离。
- Shell 与结构化 Git、worktree、项目准备及收尾共用既有物理域预约和工作区租约。按实际落点核对 Worker、受管本地服务与重型转换。启动前核验就绪，取消后先排空再释放。保留 `cleanup_unknown` 占用，超时或断连先对账，禁止盲重放。裸 RPC 命令和同名扩展不能绕过审批。
- **通过条件。** 复跑[多 Bot 争用](environment-observation-host.md#h1-受管进程实测)，同时有第三路轻量聊天。验证排队取消、限额触顶、子进程滞留、撤权和重启恢复。分别报告硬强制、协作受管、仅观测及不可用。无法证明必要保护时仅拒绝依赖该保护的操作，该平台完整支持仍未达标。若需改变架构第 4 节硬保证，先单列实测缺口与待决方案。

**第 3、4 批整合结果。** Astra Medium 和 agy_1 Neon High 均确认 `f8e4aa849..ca2daf3c9` 无阻塞。随后 `8a878e620` 仅修正含引号路径的提醒测试，按完整 JSON 输入核对命令。Colab Linux 上 `pnpm check:changed f8e4aa849 --concurrency 2` 通过格式、lint、两项 Knip、仓库结构和 34 个包的类型检查。43 个测试文件中 42 个通过，1 个整文件跳过，共 416 项通过、8 项跳过。大文件合并耗时 33.4 秒。另跑 `pnpm check:structure --base-ref c3b457863`，没有新增结构错误或陈旧豁免。

跳过项分别需要 Git 2.45 的 reftable（2 项）、bubblewrap（3 项）、委派的 Linux cgroup（1 项）、外部 CodeGraph 程序（1 项）和非 Linux x64 的宿主（1 项）。本轮没有据此认定原生系统或安装包已通过。第 6 批按同一推送版本记录结果。

### 4 · Skills、扩展与 MCP 精简

`7032a45e4` 将 HTTP MCP 发现和调用纳入桌面桥与宿主授权集合的交集。Colab 上运行 `pnpm --dir packages/providers/pi exec vp test run --config ../../../vite.config.ts test/server/protocol/desktopExternalMcp.model.test.ts test/server/protocol/mcpClientParity.model.test.ts test/server/protocol/mcpInjection.test.ts --maxWorkers 2`，3 文件 29 项通过。真实 Pi 会话使用本地脚本模型和模拟 HTTP 响应，按 Windows、macOS 分别核对授权、撤销、同会话恢复，外部本机 stdio 始终不可见。仅替换测试扩展内的平台值，加载器仍在 Linux 上运行。

**桌面集成和整批评审。** `523306a59` 核对本地 Pi 包的授权版本、摘要和资源文件，可执行包仅在受保护 Linux x64 上启用。`60219e594` 将 CodeGraph 标准输入输出进程交给宿主的受管启动入口，缺少准入入口时拒绝执行。自 `9e1cd9093` 起，准入通过后按当前宿主执行，继续使用专用临时目录和显式环境变量。在 `e3c0c31c7` 上 Neon 未发现第 4 批阻断，Astra 指出桌面名单额外过滤了宿主已授权的 HTTP MCP 发现和调用。按实际冻结上限、工具注册与模型请求核对这一差异。

**MCP 客户端取舍。** `bfd489332` 的[双客户端测试](../../packages/providers/pi/test/server/protocol/mcpClientParity.test.ts)使用同一套内存 HTTP 响应，分别加载 Exodus 桥和 Pi 1.12.0 的 `createMcpExtension`。15 项覆盖无配置、空目录、模拟初始化超时、分页、工具可见范围、配置冲突、错误、重连和取消。遇到重复游标时，两边均丢弃整份不完整目录。Exodus 在会话启动时可重新取一次目录。

运行中的 Bot 继续通过 [Exodus 桥](../../packages/providers/pi/src/server/protocol/mcpExtensionSource.ts)访问宿主工具。Pi 在模拟会话 404 后重连并重发一次 `tools/call`，请求未携带 `t3-tool-call-id`。503 时两边都没有重发。Pi 默认还会读取同名用户配置。替换前须证明能隔离配置、维持同一调用身份、先核对未知结果再重试，并保持模型可见工具一致。

**模型请求与业务回执。** `90e388f75` 的[模型对照](../../packages/providers/pi/test/server/protocol/mcpClientParity.model.test.ts)通过真实 Pi 会话驱动两种客户端。模型流和 MCP 响应均由内存脚本提供。直出配置一致时，模型搜索后都能看到 UI 工具。宿主调整直出集合并排除 UI 后，Exodus 遵守上限，使用静态配置的 Pi 仍能搜到 UI。参数被截断时两边都没有调用工具，完整参数分三段抵达时均等到流结束才调用一次。业务错误在下一轮可见，测试中的内部追踪字段与结构化错误码未进入模型消息。

[真实 HTTP 与 SQLite 回归](../../apps/server/test/testkit/access/richViewInvocation.integration.test.ts)独立验证宿主行为。受保护请求携带未知会话 ID 时返回 403。重新初始化后以原调用标识重试，取回原视图，库中只有一份视图和一条创建回执。绑定换代后，旧会话重取回执和新建视图均返回 403。没有调用标识的请求仍按独立调用处理。这项证据限于结构化视图，不能推及所有业务工具。

Colab 上执行以下命令。前两组分别通过 20 项与 5 项，变更检查通过格式、lint、两项 Knip、结构、7 包类型检查和 13 项测试，其中 10 项与前两组重合。加强后续请求及内部字段断言后，重跑 Pi 的 20 项、格式、lint 和包类型检查通过。

```sh
pnpm --dir packages/providers/pi exec vp test run --config ../../../vite.config.ts test/server/protocol/mcpClientParity.model.test.ts test/server/protocol/mcpClientParity.test.ts --maxWorkers 2
pnpm --dir apps/server exec vp test run test/testkit/access/richViewInvocation.integration.test.ts --maxWorkers 2
pnpm check:changed e4f8fc934 --concurrency 2
```

**两批联合验证。** 在 Colab 对 `bfd489332` 对应代码运行 `pnpm check:changed e1113ea00 --concurrency 2`，格式、lint、两项 Knip、结构、7 个相关包类型检查和 11 个文件 121 项测试通过。另在 `apps/server` 运行 `pnpm exec vp test run test/host/admission/physicalResourceAdmission.scenarios.test.ts test/host/admission/resourceReservation.test.ts test/host/perception/telemetry/HostResources.test.ts test/host/perception/telemetry/HostResources.idle.test.ts --maxWorkers 2`，4 个文件 27 项通过。两批均待功能集成后由 Astra 和 Neon 按批独立评审。

**集成中。** 文本技能与可执行包分别报告能力。设置页只依据当前连接的宿主信息和已安装包的支持状态展示安装、升级和启用入口。对暂时不支持的包仍可禁用、移除。两种能力都不写入客户端缓存。读取附带资料复用 `exodus_skill_file`，按当前 Run 授权和摘要读取指定路径，不因打开文本技能而启动脚本。

**文本技能。** `af50b50a1`、`f712fc680` 和 `9cd4a227d` 接通了[宿主能力](../../apps/server/src/host/settings/managedSkillPackages.ts)、[运行时授权](../../apps/server/src/execution/binding/skillResolution.ts)与 [Pi 显式加载](../../packages/providers/pi/src/server/session/skillFilter.ts)。每份文本独立存放。桌面启动时关闭自动发现，已批准的文本文件逐个传入。旧可执行包在不支持的宿主上不进入新任务，已冻结且包含该包的任务失效。普通文本与附带资料仍可单独使用。

Colab Linux 上，设置与扩展目录通过 30 项，配置缓存通过 10 项。[默认参数启动的 Pi](../../apps/server/test/testkit/pi/piSkillFiles.integration.test.ts)与 Main 联验通过 7 项。独立复跑技能、传输守卫和工具上限通过 15 项。两组有重叠，均跳过依赖外部 do-it 包的 3 项。模拟 Windows、macOS 的[桌面准入](../../packages/providers/pi/test/server/protocol/mcpExtensionSource.admission.test.ts)只验证策略。原生系统、可执行包和外部 MCP 子进程仍待验，整批评审待后续功能集成。

按代码落点分两次检查。`pnpm check:changed 00388f800 --concurrency 2` 在 `f712fc680` 的代码上通过 8 个文件 68 项，跳过上述 3 项，另通过 5 个文件的 React Compiler 检查。合入宿主与 Pi 后，`pnpm check:changed f712fc680 --concurrency 2` 在 `9cd4a227d` 的代码上通过 14 个文件 169 项。两次均通过格式、lint、两项 Knip、结构与 34 个包类型检查。 同一代码在 Colab 上执行 `pnpm build`，6 项构建任务均通过。保留了大文件分块、CSS 源映射与 CommonJS 中 `import.meta` 的构建警告。

**同一会话撤权与恢复。** `e9958a577` 的[无项目 Main 用例](../../apps/server/test/testkit/pi/piSkillFiles.integration.test.ts)用真实 Pi、SQLite 和本地脚本模型验证两个 Bot。首次获准后，模型经搜索发现工具，只读取指定参考文件。另一个 Bot 即使知道包摘要和路径也读不到正文。撤权后，同一会话仍有上轮合法读取的历史记录，新一轮无法搜索或直接调用该工具，宿主也拒绝用撤权前的快照再读文件。

重新授权后，[Pi 桥](../../packages/providers/pi/src/server/protocol/mcpExtensionSource.ts)根据当前分支历史和本轮权限恢复工具。模型可直接读取资料，无需重复搜索。撤权期间创建的任务仍不能读取。四轮共 11 次模型请求均未带入同包脚本正文。

Colab Linux 执行 `pnpm --dir apps/server exec vp test run test/testkit/pi/piSkillFiles.integration.test.ts test/execution/binding/skillResolution.test.ts test/host/settings/managedSkillPackages.test.ts --maxWorkers 2`，3 个文件通过 12 项，依赖外部 do-it 包的 3 项跳过。`pnpm check:changed 5e24b56cc --concurrency 2` 通过格式、lint、两项 Knip、结构和 3 个包的类型检查。关联测试 2 个文件通过 4 项，其中 1 项与前一组重合，跳过同样的 3 项。

**同路径升级。** `d9ea47f2b` 将上述会话延长两轮。技能名称、说明与文件路径不变，只替换参考资料。新版本产生独立 ID，启用和授权前模型看不到新摘要或正文。授权后，旧 Run 仍不能读取新资料，新 Run 按旧摘要读取被拒，按新摘要才取得新版正文。历史中已读的旧资料与本轮工具结果分别核对。

Colab Linux 执行 `pnpm --dir apps/server exec vp test run test/testkit/pi/piSkillFiles.integration.test.ts -t "isolates skill files" --maxWorkers 2`，定向用例通过。`pnpm check:changed c64997191 --concurrency 2` 通过格式、lint、两项 Knip、结构、34 包类型检查与 2 个文件 4 项测试，含这条用例。仍有 3 项外部 do-it 包测试跳过。

- 文本技能在第 2 批路径验证后开放。可执行扩展、外部 MCP 子进程按所需执行能力依赖第 3 批。验证显式文件加载、同名冲突、包版本变化、撤权后恢复、跨 Bot 隔离和工作目录切换。保留受管技能与外部 MCP 的既有授权入口。
- MCP 客户端对照可从第 1 批后开始。在相同服务端、工具目录和模型脚本下分别运行候选与当前实现。覆盖无配置、目录为空、连接超时、跨页、重连、旧代次、同名服务器、调用取消、部分流式参数、业务错误和结果未知。核对请求头、直接工具集合、错误归属、模型实际可见内容和唯一回执。
- **通过条件。** 能等价替换时同批删除旧代码、分支、过期测试及导出。不能替换时按缺项记录保留适配的消费者、必要性与退出用例。禁止以开启用户全局 MCP、自动加载项目扩展或运行第二套生产客户端换取通过。

### 5 · 协作、后台任务与恢复

**第 5 批整批评审。** Astra 在 `e2a262103` 指出的两处问题均在 Colab 用生产写入路径复现。修复见 `95dbaafdc`。

- 本地 Worker 尚未建立子运行，派发结果未知或已明确拒绝时，受保护的 Main 拒收通知。执行 `pnpm --dir apps/server exec vp test run test/work/remote/remoteOriginWake.integration.test.ts -t "recovers a local" --maxWorkers 2`，两例均未收到预期消息。[通知投递](../../apps/server/src/work/attempt/originConfirmation.ts)现按实际消息 ID 与来源绑定准备执行快照，在首次写入时复核待投递状态。[重放测试](../../apps/server/test/work/remote/remoteOriginWake.integration.test.ts)模拟写入成功后丢失应答，重开 SQLite 后再投递两次，仍只有一条消息、一个运行。仅明确失败有最终回执。
- Room 暂停队列后，Worker 结果已经入队，此时卸载项目再恢复，`pnpm --dir apps/server exec vp test run test/work/attempt/workerCompletionWake.integration.test.ts -t "room unmounted" --maxWorkers 2` 实得三次模型请求，预期两次。[队列恢复](../../apps/server/src/execution/commands/queue/queuedRunStart.ts)与[执行准入](../../apps/server/src/access/disclosure/SourceAuthorization.ts)共用[成员和挂载检查](../../apps/server/src/access/disclosure/roomSourceAuthorization.ts)，取消失效唤醒时一并清除父运行的投递保留。[恢复测试](../../apps/server/test/work/attempt/workerCompletionWake.integration.test.ts)同时核对取消、父运行清理和模型请求数。

Colab Linux 复跑结果如下，各组有重叠，分开记录。

- `pnpm --dir apps/server exec vp test run test/work/remote/remoteOriginWake.integration.test.ts test/work/attempt/workerUnconfirmedNotice.integration.test.ts test/work/attempt/workerOriginFollowUp.integration.test.ts --maxWorkers 2`，3 文件 29 项通过。
- `pnpm --dir apps/server exec vp test run test/work/attempt/workerCompletionWake.integration.test.ts -t "room unmounted|room resume|room clear" --maxWorkers 2`，3 项通过。
- `pnpm check:changed e2a262103 --concurrency 2`，格式、lint、两项 Knip、结构、3 包类型检查与 4 文件 49 项测试通过。
- `pnpm --dir apps/server exec vp test run test/conversation/room/delivery/roomMemberQueueControl.test.ts test/execution/kernel/queueProgress.test.ts test/execution/reactions/DelegatedTaskQuestionReactor.test.ts test/execution/commands/delegation/DelegatedCompletionDelivery.test.ts test/work/attempt/workerOriginFollowUp.integration.test.ts test/work/attempt/workerUnconfirmedNotice.integration.test.ts --maxWorkers 2`，6 文件 109 项通过。委派投递测试出现 Effect 测试时钟警告，未超时。

**首轮交叉核对。** Neon 在同一候选 `e2a262103` 上也发现本地派发通知缺少准入。另两项已在 Colab Linux 复现，修复于 `1cc350d08`。

- Room 卸载项目后，即使 Bot 仍有项目权限，原绑定也不能再派发 Worker、回答提问、重试该项目的运行或读取失败通知。[工作来源](../../apps/server/src/work/attempt/workAdmission.ts)、[执行派发](../../apps/server/src/execution/binding/executionDispatch.ts)和[任务查询](../../apps/server/src/work/item/workerTaskQuery.ts)复用同一成员与挂载判断。修复前创建任务返回成功，修复后在创建尝试前拒绝。退出 Room 或换挂载后，待发通知不会触发持续重试，也不冒充已送达。[远端派发](../../apps/server/src/work/remote/remoteWorkerDispatch.ts)在未发送时终止派发，结果未知时只按原回执查询。
- 无项目 Main 委派到远端项目时，旧代码按本地无项目 Worker 的工具清单求交集。[配对 Pi 测试](../../apps/server/test/testkit/work/remoteWorkerTwoHostPi.integration.test.ts)在目标端的实际快照中读到 `[]`，修复后为 `["read", "write"]`。[发起端](../../apps/server/src/execution/context/frozenToolAdmission.ts)按原生工具、父运行与请求取交集。显式空列表和缺失的 Bot 父快照都不给工具。[重试](../../apps/server/src/work/item/workRetry.ts)沿用冻结范围，再核对来源与 Host 授权。[接收端](../../apps/server/src/work/remote/remoteLease.ts)按自己的入站授权收窄。未增加确认步骤，未开放本地无项目 Worker 的文件工具。

Colab 分组结果如下，含重叠用例。

- `pnpm --dir apps/server exec vp test run test/execution/binding/executionDispatch.manualContinuation.test.ts test/work/remote/remoteOriginWake.integration.test.ts test/work/attempt/workerQuestionRouting.integration.test.ts test/work/attempt/workerOriginFollowUp.integration.test.ts test/work/attempt/workerDispatchFailure.test.ts test/work/attempt/workReconciler.idle.test.ts test/conversation/room/delivery/roomMemberQueueControl.test.ts --maxWorkers 2`，7 文件 66 项通过。
- `pnpm --dir apps/server exec vp test run test/work/item/workerTaskQuery.integration.test.ts test/work/remote/remoteOriginWake.integration.test.ts --maxWorkers 2`，2 文件 26 项通过。
- `pnpm --dir apps/server exec vp test run test/testkit/work/remoteWorkerTwoHostPi.integration.test.ts test/work/remote/remoteWorkerPlacement.test.ts -t "paired Pi returns|keeps the parent and request intersection" --maxWorkers 2`，3 项通过。覆盖接收端真实执行快照、审批后派发、收窄与空清单重试、撤权后拒绝。
- `pnpm check:changed 2579b1d8d --concurrency 2`，首次分组检查发现夹具参数的类型错误，修正后在 `1cc350d08` 对应的 19 个文件上通过格式、lint、两项 Knip、结构、3 包类型检查与 9 文件 121 项测试。配对测试使用同一台 Linux 上的两个隔离环境。

**复审核对。** Astra 指出，Room 仍挂载项目 A、成员仍在且远端项目 B 的 Host 授权有效时，单独撤销 Bot 对 A 的权限也应阻止新的远端执行。在 `1cc350d08` 上用[项目授权写入](../../apps/server/src/access/project-grants/ProjectGrants.ts)撤销 A，来源绑定已失效，两项[派发回归](../../apps/server/test/work/remote/remoteOriginAccess.integration.test.ts)仍触发了 `peer.accept`。

`1c3fc2554` 在[远端授权](../../apps/server/src/work/remote/remoteWorkerAuthorization.ts)复用 `readWorkerOrigin`，供派发、Bot 回答和[通知投递](../../apps/server/src/work/remote/remoteWorkerNotices.ts)共同使用。来源失效后，尚未派发的任务明确失败，可能已经送达的任务先查原回执。首次回答遇到断连后撤权，重试在本地终止，对端只收到一次回答。无会话的自动任务仍按原有入口执行。

- `pnpm --dir apps/server exec vp test run test/work/remote/remoteOriginWake.integration.test.ts -t "never sends a new remote accept" --maxWorkers 2`，修复前两项撤权用例失败，两项换挂载用例通过。
- `pnpm --dir apps/server exec vp test run test/work/remote/remoteOriginWake.integration.test.ts test/work/remote/remoteWorkerH2H5H6.test.ts test/work/remote/remoteWorkerReviewFixes.test.ts test/work/remote/remoteWorkerPlacement.test.ts --maxWorkers 2`，修复后 4 个文件 80 项通过。
- `pnpm --dir apps/server exec vp test run test/work/remote/remoteOriginWake.integration.test.ts -t "answer retry" --maxWorkers 2`，新增回答重试用例通过。
- `pnpm check:changed 1cc350d08 --concurrency 2`，格式、lint、两项 Knip、结构、34 包类型检查、2 文件 24 项测试通过。

**无项目会话的远端委派。** Neon 指出第一次修复仍按本地工作目录的工具清单限制所有远端请求。在 `1c3fc2554` 上用生产逻辑生成父运行工具清单，[Main 和 Room](../../apps/server/test/execution/context/frozenToolAdmission.test.ts)请求读取与命令执行，分别只传出 `read` 和空列表。[已选远端项目的 Fork](../../apps/server/test/work/remote/remoteWorkerPlacement.test.ts)请求读取也传出空列表。

`136fbfacc` 按 [D34](../specs/product.md) 区分本地工具和委派权限。无本地项目、父运行身份与代次吻合、且已冻结 `exodus_start_worker` 时，允许把请求的原生项目工具交给目标宿主裁定。目标仍须同时符合主控端的派发授权和接收端对该项目的入站授权。请求省略工具清单时以原生项目工具为限，显式空列表仍为空。有本地项目或缺少委派工具时按父运行清单收窄。找不到对应的 Bot 快照时工具清单为空。本地会话没有增加命令执行权限。

- `pnpm --dir apps/server exec vp test run test/execution/context/frozenToolAdmission.test.ts test/work/remote/remoteWorkerPlacement.test.ts -t "delegate requested native|places, reconciles" --maxWorkers 2`，修复前 3 项失败。
- `pnpm --dir apps/server exec vp test run test/execution/context/frozenToolAdmission.test.ts test/work/remote/remoteWorkerPlacement.test.ts test/work/remote/remoteLeaseToolIntersection.test.ts test/testkit/work/remoteWorkerTwoHostPi.integration.test.ts --maxWorkers 2`，修复后 4 文件 69 项通过，包含两个隔离数据库上的 Pi 配对与接收端权限交集。

**Room 有效项目与迟到结果。** Neon 指出两种相反的误判，已复现。原来没有项目权限的成员会因 Room 新挂载而被拒绝。原来有权限、现在已失效的绑定仍会生成待投递通知。改为[按成员实际可读项目判断](../../apps/server/src/access/disclosure/roomSourceAuthorization.ts)后，前者继续使用无项目绑定，后者在[结算事务](../../apps/server/src/work/remote/remoteAttemptSettlement.ts)只核对结果和用量，不再发布差异授权、提问或唤醒。

`8d8eae385` 同时处理撤权时尚无明确回执的派发。先查原回执，若仍未知，使用同一标识请求停止。停止调用断连时保留未知并继续对账，收到匹配的停止响应后按现有取消流程收尾。取消不证明远端从未执行。

- `pnpm --dir apps/server exec vp test run test/work/remote/remoteOriginWake.integration.test.ts -t "projectless Room member|unconfirmed remote dispatch|never sends a new remote accept|Room project" --maxWorkers 2`，修复前 7 项中 4 项失败，修复后 7 项通过。随后补充显式撤权与有效差异引用，验证有权和失权时的发布结果。
- `pnpm --dir apps/server exec vp test run test/execution/binding/executionDispatch.manualContinuation.test.ts test/work/remote/remoteOriginWake.integration.test.ts test/work/attempt/workerQuestionRouting.integration.test.ts test/work/attempt/workerOriginFollowUp.integration.test.ts test/work/attempt/workerDispatchFailure.test.ts test/work/attempt/workReconciler.idle.test.ts test/conversation/room/delivery/roomMemberQueueControl.test.ts test/work/item/workerTaskQuery.integration.test.ts test/work/attempt/workerCompletionWake.integration.test.ts test/work/remote/remoteWorkerH2H5H6.test.ts test/work/remote/remoteWorkerReviewFixes.test.ts --maxWorkers 2`，补强后 11 文件 110 项通过，其中含真实 Pi 的 17 种完成唤醒场景。

**远端提问。** Neon 发现 Room 卸载项目后，旧绑定仍能列出、读取或转交远端问题。`f41527be6` 把[来源核对](../../apps/server/src/work/remote/remoteWorkerAuthorization.ts)和[升级事务](../../apps/server/src/work/remote/remoteAttemptSettlement.ts)归入 Worker。[MCP 入口](../../apps/server/src/transport/mcp/toolkits/communication/thread/handlers.ts)保留调用身份核对和响应转换。转交给本人时，在写入事务内重读当前尝试，确认来源和提问受众，再一起更新回执、运行记录与投影事件。

[同一组 MCP 回归](../../apps/server/test/work/remote/remoteWorkerReviewFixes.test.ts)覆盖 Main、Room 与仅限本人处理的审批。卸载前原 Bot 能查到提问。卸载后列表为空，读取、转交及直接进入升级事务均失败，提问受众保持不变。合法转交在重新对账后仍归本人。Colab 执行 `pnpm --dir apps/server exec vp test run test/work/remote/remoteWorkerReviewFixes.test.ts test/transport/mcp/toolkits/communication/thread/handlers.test.ts --maxWorkers 2`，2 文件 11 项通过。首次服务端类型检查发现 Fork 测试断言使用普通字符串，改用 `ToolId.make` 后通过。

对 `f41527be6` 的代码和两份计划草稿执行 `pnpm check:changed 1c3fc2554 --concurrency 2`，格式、lint、两项 Knip、结构、34 包类型检查和 6 个文件 95 项测试通过。

**撤销远端 Host 授权。** Astra 复审指出，单独撤销负责 Bot 的 Host 派发授权后，远端停止尚未确认，提问仍可见。Colab 对 `f41527be6` 运行下列第一条命令，列表仍含 `req-mcp-question`。`c64997191` 将节点登记、目标项目和派发授权归到[远端 Worker 授权](../../apps/server/src/work/remote/remoteWorkerAuthorization.ts)。提问列表、读取和转交复用当前授权，派发、答复及待投递通知在发布前还要核对 Worker 绑定与原授权版本。撤权后列表为空，读取、转交和直接调用升级事务均被拒绝，受众保持原 Bot。无需用户再做一次确认。

第二条命令在 Colab Linux 通过 5 个文件 87 项，含同机配对 Pi。两组测试与前述变更检查有重叠。

```sh
pnpm --dir apps/server exec vp test run test/work/remote/remoteWorkerReviewFixes.test.ts -t "Host revoked" --maxWorkers 2
pnpm --dir apps/server exec vp test run test/work/remote/remoteWorkerReviewFixes.test.ts test/work/remote/remoteWorkerPlacement.test.ts test/work/remote/remoteOriginWake.integration.test.ts test/work/remote/remoteWorkerH2H5H6.test.ts test/testkit/work/remoteWorkerTwoHostPi.integration.test.ts --maxWorkers 2
```

`pnpm check:changed f41527be6 --concurrency 2` 通过格式、lint、两项 Knip、结构、34 包类型检查和 2 个文件 14 项测试，含上述 11 项远端回归。结构检查有 1191 条警告，错误和过期例外均为零。

**已经提交的远端差异。** Neon 在同一轮复审中发现，Room 卸载项目后，旧成员绑定仍可读取已提交的补丁。在 Colab 运行 `pnpm --dir apps/server exec vp test run test/work/remote/remoteOriginWake.integration.test.ts -t "fetching a committed diff" --maxWorkers 2`，远端取回补丁期间卸载项目，实际仍返回 `ready` 和正文。

`39972537f` 让[远端差异读取](../../apps/server/src/work/remote/artifacts/remoteWorkerDiffRead.ts)在联系远端前和收到响应后都复核 Bot 的来源。读取与派发共用 Worker 绑定、目标节点和授权版本检查，分别要求 `read` 和 `dispatch`。[Room 回归](../../apps/server/test/work/remote/remoteOriginAccess.integration.test.ts)验证卸载前能读、在途结果被拦截、再次读取不联系远端。本人在 Host 读取权限仍有效时可查看原补丁。复跑上述 5 文件远端组，88 项通过，包含前一轮 87 项。

**Room 卸载后的本人审批。** Astra 与 Neon 分别复审 `39972537f` 时指出，远端已经开始运行，Room 卸载项目后远端首次要求审批，主控端仍能投影这项请求，却没有可供答复的回执。Colab 执行 `pnpm --dir apps/server exec vp test run test/work/remote/remoteOriginWake.integration.test.ts -t "keeps new approvals" --maxWorkers 2` 复现本人答复返回 `target_invalidated`。

[远端结算](../../apps/server/src/work/remote/remoteAttemptSettlement.ts)在同一事务里分别判断当前尝试的 Host 授权和发起会话是否有效。前者有效时，运行中的请求仍能由本人处理。发起会话失效后不再唤醒原 Bot 或发布新补丁。Host 授权失效时不展示无法回答的新请求。首版修复只记录待处理项，导致两项终态历史回执断言失败，已恢复原有归档条件。

Colab Linux 执行 `pnpm --dir apps/server exec vp test run test/work/remote/remoteWorkerReviewFixes.test.ts test/work/remote/remoteWorkerPlacement.test.ts test/work/remote/remoteOriginWake.integration.test.ts test/work/remote/remoteWorkerH2H5H6.test.ts test/testkit/work/remoteWorkerTwoHostPi.integration.test.ts test/testkit/work/remoteMainReturn.integration.test.ts --maxWorkers 2`，6 个文件 90 项通过。新用例先创建远端运行，再卸载 Room 项目。首次审批由本人答复，执行可正常完成，未向旧 Room 写入消息或发布新补丁。

首次 `pnpm check:changed d9ea47f2b --concurrency 2` 在两处差异读取测试断言上报类型错误。将预期状态保留为字面量，合入本人审批修复后重跑，格式、lint、两项 Knip、结构、34 包类型检查、2 文件 28 项测试均通过。

**授权与唤醒用例分组。** `dbf9a7c18` 将[来源授权](../../apps/server/test/work/remote/remoteOriginAccess.integration.test.ts)与[唤醒恢复](../../apps/server/test/work/remote/remoteOriginWake.integration.test.ts)分开，两组复用[同一套运行环境](../../apps/server/test/work/remote/remoteOrigin.testkit.ts)。新增 Host 在状态请求途中撤权的用例，确认不投影新问题、不写答复回执、不唤醒 Bot，执行仍等待远端对账。

Colab 执行下列第一条命令，90 项通过，1 项因拆分时漏导入 `ProjectionStoreV2` 失败。补齐后执行第二条，受影响两组的 26 项全部通过。三份文件通过格式检查，服务端 `tsrs --noEmit --pretty false --incremental false` 通过。

```sh
pnpm --dir apps/server exec vp test run test/work/remote/remoteWorkerReviewFixes.test.ts test/work/remote/remoteWorkerPlacement.test.ts test/work/remote/remoteOriginAccess.integration.test.ts test/work/remote/remoteOriginWake.integration.test.ts test/work/remote/remoteWorkerH2H5H6.test.ts test/testkit/work/remoteWorkerTwoHostPi.integration.test.ts test/testkit/work/remoteMainReturn.integration.test.ts --maxWorkers 2
pnpm --dir apps/server exec vp test run test/work/remote/remoteOriginWake.integration.test.ts test/work/remote/remoteOriginAccess.integration.test.ts --maxWorkers 2
```

**验收范围。** 基线 `6732f160e`，Astra Medium 与 Neon High 均复审到 `39972537f`。两者指出的同一结算问题已修复于 `33f2ad5a4`，修复由整合者复验。真实双宿主、桌面重启及原生安装旅程保持 `NOT_VERIFIED`。

**Room 卸载项目。** [Room 集成用例](../../apps/server/test/testkit/conversation/roomCollaboration.integration.test.ts)保留发起 Worker 的实际调用身份，等到父运行明确取消唤醒或出现委派消息。修复前，结果已限制读取，旧绑定仍收到 `message.updated`。[唤醒检查](../../apps/server/src/execution/binding/systemWakeSnapshot.ts)现在与[来源读取](../../apps/server/src/access/disclosure/roomSourceAuthorization.ts)共用成员和项目判定。卸载后原调用者无法读取结果，父运行记录 `disposed`，Room 时间线无结果，模型也没有收到额外请求。

**批准后恢复 Worker。** [位置和权限回归](../../apps/server/test/testkit/execution/workerWorkLocation.integration.test.ts)复现用户批准项目写入后，恢复的任务仍缺少 `write`。[Worker 准入](../../apps/server/src/work/attempt/workAdmission.ts)原先在准备工作区时按旧授权冻结工具。现在同一事务先写入授权，再按发起方、目标项目、请求范围和技能计算执行快照。测试核对数据库和 Pi 实际收到的工具。只读时排除写入，批准后包含请求的 `write` 和 `edit`，重新授权不会恢复旧的位置确认。

**Fork 工具恢复。** [原生分支用例](../../apps/server/test/testkit/pi/piStrictFork.integration.test.ts)在父会话先发现事项和界面工具，分支点后再发现文档整理工具。子会话恢复分支点前可用的界面工具，调用后卡片归属子会话。分支点后的工具没有提前出现，Main 专属事项工具在子会话中无法搜索或调用。

**Colab Linux 联验。** `489545f9b`、`0c4035e21`、`b6f23d875` 分别对应 Room、Worker 和 Fork。Worker 定向组 5 个文件 53 项通过。随后合并重复的测试准备步骤，变更检查通过格式、lint、两项 Knip、结构、34 包类型检查和 4 个文件 15 项测试，其中 2 项与定向组重合。未提供 `EXODUS_TEST_DO_IT_PI`，跳过 1 项外部包在原生分支中挂载与释放的测试。

```sh
pnpm --dir apps/server exec vp test run test/testkit/execution/workerWorkLocation.integration.test.ts test/testkit/execution/workerExternalMcp.integration.test.ts test/execution/context/frozenToolAdmission.test.ts test/work/matter/matterWork.test.ts test/work/matter/matterWorkDocuments.test.ts --maxWorkers 2
pnpm check:changed 482713e72 --concurrency 2
```

**修正旧验收条件。** 关联组首次执行 100 项通过，2 项失败。在 `482713e72` 的服务端上单独重跑这两项，失败相同。[双父运行投递](../../apps/server/test/execution/commands/delegation/DelegatedCompletionDelivery.test.ts)缺少暂停队列依赖的 provider 线程。复用已有线程夹具后，仍要求两组任务共享一条排队消息并同时清除。[跨项目 Worker](../../apps/server/test/testkit/execution/workerExecution.integration.test.ts)在只读授权下等待一次性写入审批，与 `ed07bb14a` 确立的规则冲突。现在同时验证工作授权下经批准的文件内容，以及只读时模型收到工具拒绝、没有文件和待批请求。两项定向复跑通过。

`3610041ee` 的变更检查通过格式、lint、两项 Knip、结构、34 包类型检查和 3 个文件 80 项测试。包含上述两个文件的全部 77 项和 3 项上下文预算测试。关联组中另外 4 个文件原已通过 25 项。

```sh
pnpm --dir apps/server exec vp test run test/execution/commands/delegation/DelegatedCompletionDelivery.test.ts test/execution/reactions/ProviderContinuationService.test.ts test/testkit/execution/workerOriginProjectless.integration.test.ts test/testkit/execution/workerExecution.integration.test.ts test/access/project-grants/projectGrantRequest.test.ts test/workflow/step/workflowWorkerDecision.integration.test.ts --maxWorkers 2
pnpm --dir apps/server exec vp test run test/execution/commands/delegation/DelegatedCompletionDelivery.test.ts test/testkit/execution/workerExecution.integration.test.ts -t "shares one paused FIFO|runs protected Workers" --maxWorkers 2
pnpm check:changed b6f23d875 --concurrency 2
```

**恢复和重开。** Colab Linux 恢复组 7 个文件 45 项通过。包含真实 Pi 的 15 种 Worker 唤醒、暂停、取消及撤权路径，另有 Room 子进程在 6 个阶段收到 SIGKILL 后的恢复。模型切换使用回放适配器，远端执行使用测试驱动，未连第二台真实宿主。

首次运行[分支交接](../../apps/server/test/integration/forkAndHandoff.e2e.test.ts)虽通过，但摘要分支只等到消息受理就结束，日志出现后台任务被中断、数据库写入进程已退出。`5404c5183` 等到分支完成，核对实际运行采用覆盖模型，并在释放运行时前停止后台任务。复跑未见上述错误。[Worker 查看回执](../../apps/web/test/domains/work/worker/connected/workerReceipts.browser.test.tsx)在 Chromium 中卸载并重新挂载组件。其他任务的投递更新不触发误报，重开服务端已标记查看的投递不再上报，打开新结果只提交一次。该用例使用投影夹具，桌面进程重启留给安装包验收。

变更检查通过格式、lint、两项 Knip、结构、34 包类型检查和 3 个文件 8 项测试。其中 3 项为分支交接复跑，3 项为公共上下文预算检查，2 项为浏览器测试。Chromium 使用仓库锁定的 Playwright，Colab 缺少的共享库解压到临时目录并通过 `LD_LIBRARY_PATH` 提供。

```sh
pnpm --dir apps/server exec vp test run test/integration/forkAndHandoff.e2e.test.ts test/work/attempt/workerCompletionWake.integration.test.ts test/work/attempt/workerDispatchFailure.test.ts test/work/remote/remoteWorkerRetry.test.ts test/work/remote/remoteWorkerReviewFixes.test.ts test/conversation/room/recovery/roomCrashRecovery.integration.test.ts test/execution/sessions/SelectionRestart.integration.test.ts --maxWorkers 2
pnpm --dir apps/web exec playwright install chromium --only-shell
pnpm check:changed 3610041ee --concurrency 2
```

**失败回传与恢复。** [无项目 Worker 回归](../../apps/server/test/testkit/execution/workerOriginProjectless.integration.test.ts)最初在最终状态上通过，但日志显示旧通知反复被拒。阻塞 Main，等子任务提交失败结果，在 Main 调用 `task_status` 前查库，复现一条多余的 `confirmed` 待投递记录。此前读取结果会清掉这条记录，掩盖了重复投递尝试。

`1f48acb59` 在[写入通知的事务](../../apps/server/src/work/item/workTerminalOriginObligation.ts)中排除已有原生运行和委派归属的本地任务。启动修复清除这类旧的重复待投递项，保留未确认记录，不代写已读回执。测试在同一 SQLite 连接上重建旧记录并调用启动修复，再放行 Main。授权读取后只有一份回执，未另发普通消息。测试还让后台任务先于数据库关闭。

Colab 执行 `pnpm --dir apps/server exec vp test run test/testkit/execution/workerOriginProjectless.integration.test.ts test/work/attempt/workerOriginFollowUp.integration.test.ts test/work/remote/remoteOriginWake.integration.test.ts test/work/item/workStore.test.ts test/work/attempt/workReconciler.idle.test.ts --maxWorkers 2`，5 个文件 50 项通过，包含独立任务通知、远端唤醒及空闲恢复。复跑未再出现重复投递或数据库关闭警告。`pnpm check:changed 04a03e5a8 --concurrency 2` 通过格式、lint、两项 Knip、结构、3 包类型检查和 4 项测试，含上述无项目用例。

**无项目委派。** `04a03e5a8` 在[事项 Worker 集成用例](../../apps/server/test/testkit/pi/piMatterWorker.integration.test.ts)中核对发起方和执行方的权限快照及真实 Pi 请求。Main 有历史搜索，临时 Worker 没有。用实际委派提示识别子请求，允许其与 Main 的后续请求交错。Colab 执行 `pnpm --dir apps/server exec vp test run test/testkit/pi/piMatterWorker.integration.test.ts test/testkit/execution/workerExternalMcp.integration.test.ts test/testkit/execution/workerOriginProjectless.integration.test.ts --maxWorkers 2`，5 项通过，覆盖暂停事项、失败回传和外部 MCP 授权变化。此前合并的 Windows 回执格式修正后，`pnpm check:changed e7424d1b0 --concurrency 2` 通过格式、lint、两项 Knip、结构、34 包类型检查、12 项应用测试和 19 项脚本测试。中英文目录同步后 `pnpm i18n:check` 通过。

- Main 在有项目和无项目两种状态下委派。Room 核对成员可见性，Fork 核对原生分支、换段与回带，Worker 核对父级上限、项目读写档位、外部 MCP 显式授权、工作区准备与结果发布。前台能查历史不授予临时 Worker 历史权。远程执行需目标 Host 再授权。
- 中途撤回项目或工具权限，切模型、恢复旧分支、重启服务、关闭视图并重新进入。检查工具集合、绑定代次、WorkItem、Attempt、投递与结果回执。撤权阻断后续动作，迟到结果保留待核对状态。已完成副作用不因回复失败重复执行。
- **通过条件。** 工具结果、业务终态与用户看到的状态可分别追溯。正常完成、拒绝、取消和未知均有证据。与[事项工作归属](matter-continuity.md#共同维护)共用现有收尾与对账，不另建队列或授权存储。

### 6 · 安装包与交付

原生命令与系统 Git 集成并完成整批评审后推送 main，用同一候选统一验收安装包。开发期间在 Colab 验证服务端路径，实机结果按下表单独记录。

| 实际执行宿主      | 必验入口                                                                                                             | 初始状态     |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- | ------------ |
| Windows x64 原生  | [Windows 安装旅程](../../.github/workflows/installed-windows-journey.yml)，显式原生及无 WSL 条件，确认实际服务端平台 | NOT_VERIFIED |
| macOS x64、arm64  | [macOS 桌面旅程](../../.github/workflows/macos-native-desktop.yml)，两种架构分别记录，含首次发送、停止、重开         | NOT_VERIFIED |
| Linux x64         | [Linux 安装旅程](../../.github/workflows/installed-linux-journey.yml)，验证随包 Pi、资源边界及搜索依赖               | NOT_VERIFIED |
| Windows 选择 WSL2 | [WSL2 安装旅程](../../.github/workflows/installed-windows-wsl-journey.yml)，确认发行版、后端、路径与本地数据隔离     | NOT_VERIFIED |

矩阵按当前 `protectedHostTargets` 划定。可打包的其他架构不能据此宣称支持受保护运行。各行分别验证首个场景、文件读写、搜索、命令、Git、技能、委派与恢复。增加离线冷启动、升级后重开和取消路径。交叉编译或替换 `process.platform` 只作前置检查。按[发行说明](../../docs/release.md)保留候选版本、制品身份及真实后端。未跑、失败、部分通过和已通过分别登记。

#### 原生 CI 用例

各端使用[宿主准入用例](../../apps/server/test/host/admission/nativeProcessAdmission.test.ts)核对本机执行。原生 Windows 和 macOS 旅程不要求 Docker。Linux 额外记录受管 cgroup 正向见证。模拟平台分支不能替代原生证据。

`404746dbf` 合入远端 `c3b457863` 的 Windows 进程身份与收尾校验。[独立夹具](../../.github/scripts/stage-windows-journey-fixture.cjs)现在打包各平台共用的 Main 用例。[回执校验](../../.github/scripts/windows-journey-receipt.mjs)要求第二次启动出现首张卡片和模型、历史记录，第三次启动能重开卡片，并在退出后核对九次请求。一次请求的旧回执或缺少任一张卡片的记录均不通过。

Colab Linux 执行 `node --check .github/scripts/verify-installed-windows-journey.mjs && node --test .github/scripts/windows-process-identity.test.mjs .github/scripts/windows-nsis-install.test.mjs .github/scripts/stage-windows-journey-fixture.test.cjs`，语法检查及 19 项脚本测试通过。执行 `pnpm --dir apps/server exec vp test run test/transport/http/routes/webhookRoute.test.ts test/testkit/pi/piMainTools.integration.test.ts test/testkit/pi/piSkillFiles.integration.test.ts --maxWorkers 2`，14 项通过，3 项依赖可选外部技能包而跳过。脚本测试核对隔离目录、回环 HTTP 及回执协议，未运行原生安装。

Windows x64、macOS x64 与 arm64、Linux x64 都先跑[无项目 Main 服务端用例](../../apps/server/test/testkit/pi/piMainTools.integration.test.ts)。这里使用真实 Pi 和生产准入，设备清单与环境描述由夹具提供。共享、未共享、撤回、无权历史和空工具上限分别验证。

同一任务再跑[文本技能用例](../../apps/server/test/testkit/pi/piSkillFiles.integration.test.ts)。Pi 用默认启动参数，依次验证首次读取、跨 Bot 拒绝、同会话撤权及重新授权。按本轮工具调用标识检查返回内容，所有请求均不得出现同包脚本正文。可执行包另验。

三个安装旅程复用[同一条输入及工具回执断言](../../apps/server/test/testkit/model/installedMainTools.ts)。新用户目录中只发送一次，八次工具调用加最终回答共九次本地模型请求。逐次核对历史和共享事项为空、设备在线、工具搜索后可调用、实际后端系统与架构符合安装目标。核对卡片正文和两条消息持久化，退出重开后卡片仍可见，模型请求数不增加。全新安装的空清单用例不覆盖有内容的权限对照。macOS 停止用例单独执行，WSL2 仍需独立验证。

在 `dd27cd1a0` 把设备夹具从固定的 `local` 改成[设备注册表](../../apps/server/src/host/connection/peer/ExecutionHostRegistry.ts)实际使用的安装环境 ID 后，首个用例实得零台设备，期望一台。[Bot 设备清单](../../apps/server/src/work/remote/remoteWorkerDriver.ts)现在核对宿主环境 ID 与本机访问类型，再转换为工作目标 `local`。在 `b38514eef` 上重跑 `pnpm --dir apps/server exec vp test run test/testkit/pi/piMainTools.integration.test.ts --maxWorkers 1` 三项通过，含未授权远端不可见、SQLite 仅一问一答。

Colab 已解析三份工作流，两个安装旅程的 Node 脚本通过语法检查，macOS 工作流测试一项通过。提取 Windows PowerShell 中的 esbuild 命令打包夹具，在 Linux 导入并启动成功。未运行 PowerShell、桌面安装器或原生 GUI，以上矩阵保持 `NOT_VERIFIED`。

## 验证与交接

每批按[整批审查](README.md#整批审查)执行。第 2 批在读取、枚举、搜索、写入和编辑全部集成后，由 Astra 与 Neon 独立检查同一个候选，统一核对权限、用户操作次数、平台差异和失败恢复。

使用 [AGENTS.md](../../AGENTS.md) 和[测试规范](../../docs/testing.md)的隔离及资源规则。Node 26.13.1、pnpm 12.14.0，临时用户目录、独立数据目录和端口，仅本地可编程模型。下面是按批选择的起始命令，以各批验证记录为准。新增回归随所属批次加入。

```sh
pnpm exec vp test run --maxWorkers 2 packages/providers/pi/test/server/protocol/mcpInjection.test.ts packages/providers/pi/test/server/protocol/mcpExtensionSource.context.test.ts packages/providers/pi/test/server/protocol/mcpExtensionSource.test.ts
pnpm exec vp test run --maxWorkers 2 apps/server/test/testkit/pi/piBundledConversation.integration.test.ts apps/server/test/testkit/access/progressiveToolExposure.integration.test.ts apps/server/test/testkit/conversation/botHistoryInspection.integration.test.ts apps/server/test/testkit/pi/piSharedMatters.integration.test.ts
pnpm exec vp test run --maxWorkers 2 apps/server/test/conversation/segment/projectAccessRequest.integration.test.ts apps/server/test/testkit/access/executionPermit.integration.test.ts apps/server/test/transport/http/auth/ExecutionPermitHttp.test.ts
pnpm exec vp test run --maxWorkers 2 apps/server/test/host/admission/physicalResourceAdmission.scenarios.test.ts apps/server/test/workspace/source-control/git/admission/gitResourceAdmission.test.ts
pnpm exec vp test run --maxWorkers 2 packages/providers/pi/test/server/session/skillFilter.test.ts apps/server/test/testkit/pi/piSkillFiles.integration.test.ts apps/server/test/testkit/pi/piToolCeiling.integration.test.ts apps/server/test/testkit/pi/piNodeTransportGuard.integration.test.ts apps/server/test/testkit/access/executionMcp.integration.test.ts
```

- **每批合入。** 先核对最新基线及并行变更。准入与披露由服务端策略维护，Pi 注入与扩展统一整合，平台执行由宿主实现，前端只消费现有投影。共享契约、迁移、装配、清单和锁文件由整合者单写。影响事项或授权契约时先协调相应批次。
- **工程检查。** 各批跑 `pnpm check:changed` 与受影响用例。集成跑类型、lint、结构、knip 两项及测试规范列出的真实 Pi 核心回归。变更清单、导出或发行入口补构建。里程碑按测试规范跑全仓门禁。平台证据独立于工程检查。
- **证据记录。** 在本计划各批下追加候选与基线、实际后端及架构、运行命令、通过与失败、删除或保留的实现、未验项和下一步。不要把内存实验、历史测试或模拟宿主算作原生通过。
- **回退与收口。** 新适配出现权限扩大、未授权副作用、重复执行或进程失管时停止该能力交付，复核已发出的操作及回执，再回退对应变更。不得自动切 Host、扩大授权或重跑未知动作。全部目标宿主完成相同用户任务、拒绝与恢复验证后，更新架构、测试和发行说明及本目录索引。

# 扩展平台后端验收

基线 7f77e8134。依据扩展平台计划、架构 §1.2、产品 D18/D19。前端独立接线。

- 目录投影只合并各宿主现有的包、Skill、MCP、随附能力读取结果，保留来源、原生版本和可执行操作。未知保持未知。连接、安装、授权和运行分别显示。
- Main 按需发现工具，受信任运行身份定位原会话。安装申请仅固定来源、版本、批准字节、请求范围与隔离试跑结果。用户决定回到现有注册表，审批与安装同事务，不自动启用、授权、发布。拒绝和重连不重放副作用。
- 派生 Worker 受负责 Bot 实时授权与任务快照交集约束，自动化另需明确许可。外部 MCP、Skill 与声明式服务分别保持自己的调用和撤销权威，Bot 不能批准。
- 来源接入共用既有安装路径。先验证来源与隔离，再开放对应载荷，禁止宿主直接加载第三方模块或执行安装脚本。未通过隔离验证的脚本关闭。

## 接线与验收

- `f400a99b4` 同一环境调用 `extensionDirectory`。Main 中 `resolveExodusMcpToolId(item.toolName) === "exodus_extensions"` 且有 `item.output.requestId` 才挂申请卡。真实 Pi 返回 `mcp__exodus__exodus_extensions`，压缩后 `outputOmitted: true` 仍保留该指针。用 `documentExtensions({action:"requests",conversationId,runId,requestId})` 读权威记录，重复卡共享同一决定。审批传 `{action:"decide",requestId,digest,decision:"approve"|"reject"}`。需要真人操作与设置写权限。
- `2203fcd39` MCP grant 支持 `delegatedWorkers`、`automation`、`askEveryTime`。新授权默认仅打开任务内委派，旧授权迁移保守关闭。自动化单独确认，固定版本、工具和参数。列表 `pendingCalls` 的 requestId 用于 `change:{kind:"decideCall",approve}`，同时带 serverId 与 expectedVersion。两分钟后或宿主退出放弃等待。Skill 前两项同义，`prepareSkillDirectory` 生成 document 和可选 directory，引用和脚本只按需读文本。
- `d44ee6620`、`fff565525`、`3ace546ca` 见[作者说明](../../docs/handbook/document-extensions.md)。`runtime:"quickjs"` 的安装和批准必须由用户明确勾选后发 `acceptScript:true`。预览可返回 `component`，仅 text 和 badge。官方 Markdown 1.3 保留旧版回退。数据库新增 12–15，工具清单预算由 67408 调至 68543 字节。

## 串行复跑

在已安装依赖的独立工作树根目录使用 Node 26.13.1。每条单独运行，避免并发。不同轮次有重叠，不累加。

```bash
export PATH="$PWD/node_modules/.bin:$PATH" HOME="$(mktemp -d)" TMPDIR=/tmp
export GOMAXPROCS=2 GOMEMLIMIT=1900MiB RAYON_NUM_THREADS=2
cd apps/server
vp test run --maxWorkers 1 test/automation/delivery/observationClaim.integration.test.ts test/testkit/execution/workerExternalMcp.integration.test.ts test/integration/frozenToolAdmission.e2e.test.ts test/access/external-mcp/registry.test.ts test/automation/rule/automationGrantSourceKind.test.ts test/work/item/workService.test.ts test/execution/provider/host/AgentContextBudget.test.ts
vp test run --maxWorkers 1 test/observation/extensionSdk.integration.test.ts test/testkit/pi/piExtensionRequests.integration.test.ts test/observation/extensionSources.integration.test.ts test/testkit/pi/piSkillFiles.integration.test.ts
vp test run --maxWorkers 1 test/platform/process/{documentWorker,isolatedText}.test.ts test/composition/runtime/{documentPackage,documentProgram}.test.ts
vp test run --maxWorkers 1 test/observation/documentRegistry.test.ts test/testkit/pi/piEditorDisclosure.integration.test.ts test/observation/extensionObservation.integration.test.ts
vp test run --maxWorkers 1 test/observation/documentRegistry.test.ts test/testkit/pi/piExtensionRequests.integration.test.ts test/observation/extensionSdk.integration.test.ts test/workspace/files/observation/workspaceFileAutomation.integration.test.ts
effect-tsgo tsrs --noEmit
vp pack
cd ../..
vp lint --report-unused-disable-directives
node scripts/ci/check-repository-structure.mjs
```

分组实测依次通过 34、8、25、14、14 项。预览提取后注册表和 SDK 10 项复跑通过。结构、受影响包类型、lint 与两类 Knip 分段执行；结构和 lint 有警告。Pi 使用本地固定应答，验证实际请求与授权，不证明生成质量。MCP 上游 DNS/HTTP 使用夹具。申请走真实 RPC 处理器与中间件的内存客户端，未通过浏览器 WebSocket 联调。签名源只测本机，Git 和 npm 读取受信任本地提交和归档。未测公网、整机桌面安装及跨平台；SEA 禁用工作线程。仅开放同步字符串变换，不提供任意宿主模块、原生脚本、通用外部监听进程或自定义可执行界面。前端和整机三路径验收由协调线接续。

## Pi 原生接入

基线 0bacdd668。保留受管 RPC 的 --no-extensions 和 --no-mcp，避免自动发现个人和项目配置。宿主在既有 externalMcp 注册表内选择传输，以 Pi 1.10.0 的 McpClient 和 StdioTransport 持有短会话。每次重新确认可执行版本、项目、工具签名和当前派发许可。远程沿用固定地址校验和凭据解析。OAuth 凭据归宿主秘密存储，账号变化清空授权。原生包由受管 Skill 注册表持有，只有已审查、锁定内容并获授权的扩展可以显式随 Run 加载。跨 Bot Worker 仍需解决来源身份、目标授权交集和结果受众，本批不开放。

### 接线与实测

- 7ed6fb81e 定界，6663aa4ab 接 MCP、OAuth 和迁移 16，681866b24 对齐导入名称。设置写权限调用 EXODUS_EXTERNAL_MCP_METHODS.list/change/oauth。previewMcpImport(json, {id, workspaceRoot}) 只预览 mcpServers，确认后 ready.draft 加 requestId。configureCodeGraph 指定 name、projectId，check 成功再按新版本 grant 具体 tools。宿主 EXODUS_CODEGRAPH_BINARY 指向可信绝对路径，项目需已有本地索引。只开放 1.6.4 的 codegraph_explore，固定 cwd、路径、环境，签名含真实路径、版本、根和工具声明，不校验可执行字节。toolDetails 给原名、描述及可用示例。extensionDirectory 的 grantsForBot 和 grantsForExtension 共用授权记录。
- HTTPS configure 使用 credential 或 credential=null 加 oauth={issuer,clientId,scope?}。OAuth 命令带 serverId、expectedVersion、action。begin 返回 authorizationUrl，回调后 finish，pending 时稍后再查，authorized 后重新 check。revoke 区分 revoked 和 revoked_local。仅预注册公开客户端。实测 Pi PKCE、回环回调、秘密存储、重建注册表后轮换及撤销，身份方经测试传输注入。另测本地 TCP 的 SSE 结束、限额和会话释放。未验公网 TLS、真实账户和浏览器。
- f7820e98c 接 Linux x64 的 @tdwhere/do-it-pi 0.20.0。将 package.json、LICENSE 和 agents/extensions/hooks/skills 下常规文件组成 {path,contents}[]，用 @exodus/shared/exodusSkills 的 reviewedPiPackage(files) 取 document、digest。ManageSkillPackageCommand 提交 {operation:"install",document,piPackage:{files,digest,acceptNativeHooks:true}}，单独启用和 SetBotSkillEnabledCommand 授权。components 列 10 技能、引用、8 个提示模板、扩展和钩子。只接受审定字节。实测授权前、授权后及停用后的真实 Pi 请求，重建宿主层后卸载、恢复和独立 Skill 回退。未逐个验证 tool_result、shutdown 等回调。禁用 Git 差异检查、证据观察和 Pi 子代理，其他宿主钩子不移植。发送前复验授权，未证明可抢占运行中的钩子。Fork 桥接替换及最终释放用驱动替身验证。进入桥接前取消可能留临时文件至宿主关闭。
- 独立静态复审后禁用钩子的项目 Git 发现，目录释放改归外层会话，复查通过。集成留意迁移号及 managedSkillPackages.ts 的 license 解析。没有修改 Web、跨 Bot 策略和授权默认值。

以下从仓库根在已有锁定依赖下串行执行。四组分别 33、73、16、7 项，有重叠。修改 OAuth 测试层后单测再过。首次手工建临时索引显示遥测提示，未确认是否上报，以下测试与宿主均显式关闭。

```bash
export PATH="$PWD/node_modules/.bin:$PATH"
export EXODUS_TEST_DO_IT_PI=/home/tdwhere/vibe/do-it/plugins/do-it-pi EXODUS_TEST_CODEGRAPH_BINARY="$(readlink -f "$(command -v codegraph)")"
export HOME="$(mktemp -d)" TMPDIR=/tmp CODEGRAPH_TELEMETRY=0 GOMAXPROCS=2 GOMEMLIMIT=1900MiB RAYON_NUM_THREADS=2
(cd apps/server && vp test run --maxWorkers 1 test/testkit/pi/piCodeGraph.integration.test.ts test/access/external-mcp/{registry,oauth.integration,streamableHttp}.test.ts test/platform/http/outboundUrlGuard.test.ts test/testkit/execution/workerExternalMcp.integration.test.ts test/automation/delivery/observationClaim.integration.test.ts test/integration/frozenToolAdmission.e2e.test.ts)
(cd apps/server && vp test run --maxWorkers 1 test/transport/ws/exodus/ProjectionStream.test.ts test/access/session/RpcAuthorization.test.ts test/testkit/persona/personaRpc.integration.test.ts test/composition/startup/migrations/Migrations.test.ts test/platform/sqlite/Sqlite.test.ts test/host/settings/managedSkillPackages.test.ts test/bot/identity/BotService.test.ts test/access/external-mcp/oauth.integration.test.ts)
(cd apps/server && vp test run --maxWorkers 1 test/access/external-mcp/{oauth.integration,streamableHttp}.test.ts test/testkit/pi/{piCodeGraph,piSkillFiles}.integration.test.ts test/transport/http/auth/ExecutionPermitHttp.test.ts test/execution/engine/sessions/agentRuntimeBridge.test.ts)
(cd packages/client-runtime && vp test run --maxWorkers 1 test/protocol/command/rpcCoverage.test.ts test/observation/{extensionDirectory,mcpImport}.test.ts)
```

分段通过受影响包 effect-tsgo tsrs --noEmit、改动文件 vp lint、node scripts/ci/check-repository-structure.mjs（889 个警告）、Knip 两类检查和 apps/server 的 vp pack。直接使用本地工具并停用自动提交钩子，新增依赖从已有锁定版本本地链接。未验干净安装、全仓构建、桌面和非 Linux 平台。

### do-it 生命周期与替换（追加于 d134cffca）

- 真实 Pi 1.10.0 加载审定的 0.20.0。测试只在临时进程记录已完成的回调名。项目内授权后依次为 session_start、before_agent_start、context、tool_result、context、session_shutdown。未授权及停用后均为零。无项目场景未编辑文件，其余四项同样通过。真实 strict Fork 两次导入同一子会话目录，子请求时文件仍在，关闭后目录消失。
- 成功的 edit 只比较工具提交的旧、新片段，write 按整份写入检查。合计至多 1 MiB，在一次性私有 Git 仓库运行原包检查，用固定环境、空模板和合成文件名，回包只给片段可判定的规则名。真实测试将项目 Git 配置设为无效，实际编辑落盘，下一请求收到 narrative-comment，保留行没有触发 orphan-todo。未读项目 Git 差异，不判定消费者、文件大小、调试路径等。不可用诊断仅静态复核。没有开启证据采集、遥测或子代理。
- 已装 do-it-core 时直接 install 会冲突。用户确认整包和原生钩子后，通过 makeManageSkillPackageEnvelope 传当前 expectedVersion、全新 requestId 和 payload={operation:"upgrade",skillId,document,piPackage:{files,digest,acceptNativeHooks:true}}。缺少确认在契约层拒绝，旧版本请求不改变安装。返回新 skillId，默认停用，另行启用和授予。回退用整包当前版本和 ID 再 upgrade，提供原单技能 document（如为目录还需原 directory），省略 piPackage。须保留原始输入，宿主没有自动版本归档。MCP 仅返回工具自己的 description，缺失为空，不生成示例。
- 复用上节隔离环境，执行下列命令。首组 7 文件 34 项全部通过。将原生入口归入 provider/host 后复跑两份 Pi 测试 8 项通过。服务端类型、构建、改动 lint 和结构通过（886 项结构警告）。检查使用已有依赖，串行手动执行，关闭自动提交钩子。

```bash
(cd apps/server && vp test run --maxWorkers 1 test/testkit/pi/{piCodeGraph,piSkillFiles,piStrictFork}.integration.test.ts test/access/external-mcp/registry.test.ts test/transport/http/auth/ExecutionPermitHttp.test.ts test/host/settings/managedSkillPackages.test.ts test/execution/engine/sessions/agentRuntimeBridge.test.ts)
node scripts/ci/check-repository-structure.mjs
(cd apps/server && effect-tsgo tsrs --noEmit)
(cd apps/server && vp test run --maxWorkers 1 test/testkit/pi/{piSkillFiles,piStrictFork}.integration.test.ts)
(cd apps/server && vp pack)
vp lint $(git diff --name-only d134cffca | grep "[.]ts$")
```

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

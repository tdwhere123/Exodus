# 专项 · 执行内核替换与旧引擎退役

**目标。** 按[架构 §1.1、§2、§5、§7](../specs/architecture.md#2-权威拓扑与正交边界)彻底退役继承自 T3 的 `execution/engine`，不保留旧引擎、双投影或包装层。Main、Room、Fork、Worker 只组合同一个 Exodus 执行内核：唯一 binding FIFO、Run 顺序、D22 停止与暂停、单一命令回执、`exodus_effect_outbox` 和单一领域投影流。Pi 继续拥有会话树、工具循环和压缩，隔离进程与预加载护栏不降级。

**完成标准。**

- 删除 `apps/server/src/execution/engine/` 和 `packages/client-runtime/src/execution/engine/`，同批删除对应测试、导出与结构守卫例外。
- 按[架构 §5](../specs/architecture.md#5-持久化010-压平基线与接纳)收敛表：`exodus_domain_events` 取代 `orchestration_events`，`exodus_effect_outbox` 取代 `orchestration_v2_effect_outbox`，合并 `orchestration_command_receipts`。删除 22 张 `orchestration_v2_projection_*` 影子与 FTS 表及 11 个引擎触发器。
- `AgentRuntimeProtocol` 收窄到 10 项原语、9 种事件、4 个宿主端口，不再把运行时事件转回 T3 V2 概念。
- [验收场景](acceptance.md) S01–S37 在新实现上重新取证，真实 Pi 边界覆盖成功与拒绝、撤权、恢复。

## 现状（基线 `4d89d3387`）

| 项                    | 实测                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 服务端引擎源码        | 约 8.1 万行：`commands` 2.27 万、`projection` 1.23 万、`sessions` 0.84 万、`execution` 0.73 万、`threads` 0.71 万、`reactions` 0.53 万，其余共约 1.8 万 |
| 引擎测试              | 服务端约 11.4 万行，client-runtime 约 1.4 万行                                                                                                          |
| client-runtime 双投影 | `execution/engine` 约 1.56 万行，Web 经 `@exodus/client-runtime/execution` 消费                                                                         |
| 运行时适配            | `AgentRuntimeProtocol.ts` 640 行（目标 350–450）；`providers/core` 约 5.7k 行，`execution/provider` 约 4.5k 行                                          |
| 引擎外依赖            | 服务端引擎外有 103 个文件导入引擎；约 73 个引擎、transport 与迁移之外的文件直接用 SQL 读写 `orchestration_*` 表                                         |
| 事件日志              | 4 个模块各自 INSERT `orchestration_events` 并自算 `stream_version`，`bot/lifecycle/deletionResources.ts` 另有 UPDATE                                    |
| 命令回执              | `orchestration_command_receipts` 与 `exodus_command_receipts` 并存，`protocol/command/EvidenceQuery.ts` 需要联表                                        |
| Worker 生命周期       | `work/attempt/workReconciler.ts` 同时读引擎 subagent 投影并调用 `requestDelegatedTask`，靠对账对齐两套状态                                              |
| 恢复                  | 引擎自有约 5.8k 行重启与恢复逻辑，产品层另有 Work、Room 对账、`nativeEffectRecovery` 与 `startupBarriers`；重试是否跨层叠加未核实                       |
| 共享装配              | `composition/runtime/runtimeLayer.ts` 799 行，紧贴 800 行上限，含 38 处引擎导入                                                                         |

## 执行规则

- 每张卡迁完最后一个消费者后，同批删除旧路径、导出、表、测试与守卫例外。不写包装旧引擎的适配层。确需短期桥接时写明消费者与移除卡，且与新实现共用同一权威。
- `Migrations.ts`、`packages/contracts` 导出、`runtimeLayer.ts`、`repository-structure-policy.json`、`package.json` 与 `pnpm-lock.yaml` 由协调者串行合入，并行卡不同时修改。
- 跨 SQLite、Outbox、Pi 运行时或权限边界的卡至少有一项真实边界检查，同时覆盖成功和拒绝、撤权或恢复。重型检查按[仓库规则](../../AGENTS.md)交协调者在远端串行执行。
- 每卡交付源码与测试的增删行数、删除清单、复跑命令、实测结果和 `NOT_VERIFIED` 项。

## 工作卡

**当前候选 `a32319ed2` · K0–K9 结构/契约清零与单候选后端门禁（2026-12-21）。** 相对基线 `503c1a5ee`（19 笔提交），全仓变更 474 文件（含结构拆分、目录迁移、契约清理与测试）。

- **K0–K9 清零。** `repository-structure-policy.json` 清零所有目标欠账：`functionBudgets.maxFunctionLines` 136→**0**、`bannedDirectories` 6→**0**（全部 `exodus/` 目录退役，含 `transport/{ws,mcp}/exodus`、`packages/shared/{src,test}/exodus`、`scripts/exodus`）、`privateBarrels` 1→**0**、非 desktop/mobile `sizeBudgets.maxLines` 48→**0**（仅剩阶段二 `apps/desktop` 9 + `apps/mobile` 30）、非 desktop/mobile `siblingBudgets.maxSiblings` 1→**0**（`scripts/lib` 20→12）、`cycles` **0**。
- **P1 协议收敛。** `packages/providers/core/src/server/AgentRuntimeProtocol.ts` 由 647 行收窄至 **447 行**，抽离端口层/认证/模型契约/转录模块，原生事件合并为 **9** 种判别类型，保留 **4** 个宿主端口，并清零 `packages/providers/pi` 3 条函数预算例外。因手动压缩结果字段仍有活跃生产消费者，精确 10 原语目标仍剩 1 项未达。
- **B17 契约收口。** 移除死代码 `scheduled-tasks.cleanup` 与全仓 66 个文件中的 `ScheduledTaskId` wire bridge 及对应运行时分支，完整删除策略中的 `ratchetOwners.scheduledTaskContractBridges`；现役 Automation schema 与历史归属识别保留。
- **单候选验证（精确 SHA `a32319ed2`，Node 26.13.1 / pnpm 12.14.0）。**
  - Colab High-RAM 静态与构建：`pnpm typecheck` **37/37**、`pnpm --dir apps/server exec effect-tsgo tsrs --noEmit --pretty false` **0 错误**、`pnpm lint` **0 错误**（16 警告）、`pnpm check:structure` **PASS**（7715 文件、0 错误、0 失效例外）、`pnpm run knip:check:files && pnpm run knip:check:exports` **PASS**、`pnpm build` **6/6**。
  - Colab + 本地 WSL2 真实边界回归：Pi 红线与 R4 套件（Colab 9 文件 89/89 通过、1 项因未设 `EXODUS_TEST_DO_IT_PI` 跳过，含真实固定 Pi `1.10.0` 双 Host E2E `remoteWorkerTwoHostPi.integration.test.ts`；`piEditorDisclosure.integration.test.ts` 在 Colab 因 Pi 403 自动重试 `2+4+8=14s` 压线 15s 超时，本地 WSL2 独立复跑 **3/3** 通过）、后端 E2E 与重构核心（Colab 18 文件 **259/259** 通过、1 跳过 + 本地 WSL2 `bwrap` `workLocationCommandExecution.integration.test.ts` **1/1** 通过）、`pnpm test:perf:v2-wire`（Colab 14 文件 **295/295**）、本地包回归 `providers/core`+`providers/pi`+`shared`+`scripts`（30 文件 **192/192**）、`contracts`+`ssh`+`source-control`（85 文件 **871/871**）、`client-runtime`（28 文件 **551/551**）。
  - 后端基准（Colab Linux，详见[验收采样](acceptance.md#单候选后端门禁与性能采样产品源码-a32319ed2)）：`bench:projection`（1k/10k/100k 快照 p95 18.43/24.81/19.08 ms，增量 p95 7.39/9.43/6.97 ms）、`bench:sqlite`（14/0/11 提交、6/1/1 自动提交、1/0/1 FTS 插入，无退化）、`bench:observers`（1/5/20 订阅者 p95 66.41/115.95/234.77 ms）。
  - **`NOT_VERIFIED`**：本轮暂缓的 Web/桌面 UI 旅程与 B1–B3/B5–B6/B8 桌面浏览器基准、原生移动端、物理双机网络、R1–R3/R5–R7 实机与外网账号。

**历史候选 `11fed6465` · 执行协议 5。** 相对 `5461acd77`，按 Git 重命名检测统计 `.ts`、`.tsx`、`.mts`，非测试源码 +7908/−8587 行，测试与集成 +3907/−4010 行。变更包含目录迁移、契约替换与格式化。

- K4–K5　远端任务经专用写入口提交。Worker 在结算时读取准入时冻结的任务 ID。本地 Worker 的成功、撤销、恢复由 WorkAttempt 裁决。通用委派、跨机任务及同一父运行下混合派发的通知仍消费父子任务记录。
- K6–K7　Pi 压缩走统一回合入口，保留授权、忙闲与非 Pi 拒绝检查。本地和同伴端共用线程历史与增量合并，重叠分页不覆盖更新后的条目。删除重复 RPC schema 表，Web、移动端、脚本和服务端同时切换。旧协议 4 无写入兼容通道。
- K8　删除执行域内 Issue、PR 服务与 PR 同步的三个转接模块。启动层直接为工作区服务注入端口。工作树同步在一次查询中读取分支与路径，写入时核对两项预期值。分支或路径已变时保留较新的状态。
- K9　原服务端 220、客户端 42、契约 16 个生产文件所在的三个 `execution/engine` 目录及测试镜像已清空并列为禁用路径。仍在使用的命令、存储、会话和流实现按职责归位。旧导入例外删除 181 条。当前结构策略有 140 条函数预算例外，其中 111 条位于 `apps/server/src/execution/`；queued-run context 拆分移除两条例外，checkpoint restore lineage 拆分把对应上限由 140 收紧到 122。K9 仍需继续分解存量函数并完成终验。

**历史候选 `38f10c480`。** 相对 `034b627e3`，三个引擎目录内源码 +1399/−2519 行。全仓 TypeScript 非测试源码 +3104/−3172 行，测试 +1932/−397 行。删除 `commandRouter.ts`、`commandWrites.ts`、`DispatchModeLimit.ts`、`commandPlanning.ts`、`messageDirectStart.ts` 和直接启动专用替身测试。结构策略只收紧。

- K4　写入口与命令类型由同一组表限定，普通写入、远端委派、访问请求以及四类线程专用写入在成功回执重放前核对归属。内核统一直接、延迟、交接与排队的运行身份、准入事件顺序、会话预留和释放。延迟启动等工作区就绪后再分配检查点。归档和删除都会释放仍绑定的错误会话，临时切换保留重连凭据。内核统一决定排队交接的领取、释放和取消。启动失败只读当前运行、尝试、根节点、提供者线程和用户条目，另取待处理的转移及本次预留的交接。单条取消、清空队列和转为插话不再预读全部历史交接。
- K5　普通与远端委派的在线结算、恢复和唤醒策略按任务、运行和交付读取。保留同一排队唤醒中其他组的贡献者。已消费的位置确认绑定具体 Worker 尝试，允许父运行正常结束后继续派发。撤权、尝试替换或锁版本变化均拒绝。
- K6　Pi 桥不再生成工具、压缩和审批的展示身份。工具和父项按原生回合与调用 ID 定位，后台恢复按持久条目标识合并。旧尝试不能写入后继回合。写入事务阻止迟到的原生终态覆盖人工答复。先过期的请求会阻止尚未提交的人工响应和投递副作用。
- K7　同一快照读取线程和审批详情。历史窗口与外壳共用待处理访问请求查询。本地与同伴事件使用同一增量排序规则。移动端不再将消息 ID 当成发送回执。客户端只按已记录的根错误去重，不再凭限额提示词隐藏助手正文。

**主区 `622b200bb`。** K4 删除独立记录规划和提交路径。命令归属表同时限定服务输入类型和运行时入口，远端委派、访问请求、插话清理与普通命令共用线程写入和回执事务。锁范围判断保持纯函数。实测错误入口不会写入，原拒绝可重放，合法入口可提交。

相对 `97fc44b44`，三个引擎源码目录合计 +865/−2319 行，服务端净减 1346 行、客户端 105 行、契约 3 行。目录尚有生产消费者。首次检查发现命令计划和锁范围模块互相依赖，已把加锁与写入放回同一模块。执行 `pnpm check:changed a23f7caa6 --concurrency 1 --timeout 1800`，格式、lint、两项 Knip、结构、36 包类型检查和 12 文件 154 项测试通过。结构检查 0 错误、0 失效例外、887 警告。

**协议 4 · `a23f7caa6`。** 相对 `97fc44b44`，服务端、客户端和契约的引擎源码合计 +854/−2287 行，仍分别有 223、42、16 个文件。K4 由内核统一计划构造。K5 以当前 Worker 尝试和获准来源确定可读结果。K6 删除同一 Pi 实例挂接多个应用线程、闲置线程卸载和原生标题同步，迁移只清除废弃的标题通知。K7 删除不限量快照与协商开关，服务端和各客户端同步使用限窗历史。Worker 只读详情按锚点补回折叠轨迹。

固定工具链执行 `pnpm check:changed 97fc44b44 --concurrency 1 --timeout 1800`，36 包类型检查、格式、lint、两项 Knip、结构、54 文件 913 项测试及 React Compiler 检查通过。结构检查 0 错误、0 失效例外、887 警告。`pnpm test:perf:v2-wire --maxWorkers 2` 通过 14 文件 295 项。构建和受影响旅程见[验收记录](acceptance.md#本地正式-web-复跑)。

**早期基线 `26f2819a3`。** 相对 `a34865b9b`，两个引擎源码目录合计 +1015/−3813 行，全仓 `src/` 内非测试源码 +1838/−3931 行，测试 +5971/−4757 行。未删除的引擎文件为服务端 223 个、客户端 42 个、契约 16 个。执行 `pnpm check:changed 5194c6877 --concurrency 1 --timeout 1800`，36 包类型检查、格式、lint、两项 Knip、结构和 26 项变更测试通过。结构检查 0 错误、0 失效例外、888 警告。应用构建 6/6 通过。

**K4 回执竞争与排队实例。** `5194c6877` 统一了规划前和事务内两次命中回执的处理。用真实 SQLite 在规划后写入获胜回执，原实现额外推进一次插话队列。修复后序号和事件与再次重放一致，不触发新推进。原有的队列恢复仍核对持久化证明。`pnpm --dir apps/server exec vp test run --maxWorkers 2 test/execution/kernel/ test/execution/engine/commands/delegation/DelegatedCompletionDelivery.test.ts SteeringCompletion.integration.test.ts RunFinalizationQueue.test.ts runtimeLayer.lifecycleQueue.test.ts` 通过 12 文件 230 项。

排队实例原先在设置缺项时一律按启用处理。入队后移除自定义 Pi 实例会将任务误记为失败。现在准入和恢复共用 `resolveProjectProviderInstanceEnabled`。项目禁用或已删除的实例保留排队状态并暂停，内置 Pi 仍可按默认配置运行。`pnpm --dir apps/server exec vp test run --maxWorkers 2 runtimeLayer.queueRecovery.test.ts runtimeLayer.lifecycleQueue.test.ts test/execution/kernel/queueProgress.test.ts` 通过 3 文件 60 项。

**退役旧后台脚本（`f7c9a7644`）。** 删除依赖 Claude 原生后台命令和 `delegate_task` 的核验脚本及 Knip 登记。Pi 会话不再引导模型调用宿主没有注册的委派与取消工具。产品 Worker 由工作项服务派发，结果仍经 `task_status` 查询。工具指引、策略与上下文预算 5 文件 63 项通过。

对 `f54b9136b`、`f7c9a7644` 分别以 `f22dc546a`、`f54b9136b` 为基线执行 `pnpm check:changed <base> --concurrency 1 --timeout 1800`，通过 13 文件 154 项、6 文件 73 项。两次 `pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 都通过。构建不覆盖桌面安装与启动。

**队列生命周期与线程快照（`f54b9136b`）。** K4 由内核在同一持久游标订阅终态、插话与子任务。按绑定串行推进，先处理续跑与子任务结算，释放子锁后通知父任务。插话按运行序号取出，保留版本和稳定命令 ID。旧队列目录删除两份实现。K7 删除完整线程 HTTP GET 和对应契约。旧缓存夹具能沿游标找回早期命令。无分页加载器的 WebSocket 客户端仍需要完整快照。

- 首轮完整队列测试的发送竞态超时。提前取得锁函数令观察器错过事件。改用同一锁服务后，普通结束和工作副本失败两个分支都通过。`pnpm --dir apps/server exec vp test run --maxWorkers 2 runtimeLayer.lifecycleQueue.test.ts bindingQueueLifecycle.test.ts SteeringCompletion.integration.test.ts` 共 97 项通过。
- 传输夹具原先省略历史消息行。按真实记录关系补齐后，默认格式的快照为 5926 字节，超过 5000 字节上限。改用正式客户端参数，还原后检查十轮共 20 条消息、80 个条目和无更多历史，未上调上限。`pnpm --dir apps/server exec vp test run --maxWorkers 2 integration/transferBudgetV2.integration.test.ts traceRelayRequest.test.ts orchestrationHttp.test.ts boundedSnapshotTransport.test.ts` 共 16 项通过。预算结论限于正式客户端参数。
- 从 `a34865b9b` 到 `f54b9136b` 两个引擎目录增加 1010 行、删除 3803 行，服务端仍有 223 个文件，client-runtime 仍有 42 个文件。旧线协议另有 16 个契约文件。K4 的命令规划和执行结算、K5 普通与远端委派、K6 会话转换、K7 客户端消息和审批迁完后才能执行 K9。

**队列、Pi 与历史读取（`07dc75575`）。** K4 直接发送与排队共用内核的 `userTurnItemForRun`。退回插话与重启保留原条目和序号。K5 任务保留完整结果，实时与重放使用同一个 32 KiB UTF-8 截断规则。K6 删掉只供测试读取的启动标记，换模型直接核对原生线程、移交内容和下一次请求。K7 导出和 Git 只读取时间线需要的记录，保留继承行、标题、更新时间和导出大小限制。

- `e25d10165` 运行 `VITEST_MAX_WORKERS=2 pnpm check:changed a7e7f640e --concurrency 1 --timeout 1800`，18 文件 312 项通过。`f22dc546a` 运行同命令，基线 `e25d10165`，4 文件 143 项通过，期间文件变化未缓存。两次 `pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 都通过 6 项。
- 队列与恢复定向检查 13 文件 235 项。历史读取、导出、Git、运行控制和 Room 结构化引用定向检查 15 文件 238 项。两组服务端 `pnpm --dir apps/server exec effect-tsgo tsrs --noEmit --pretty false` 通过。测试有交叉。
- 从 `a34865b9b` 到 `07dc75575`，服务端与 client-runtime 的两个引擎目录共增加 995 行、删除 3599 行。旧命令规划与结算、普通委派、Pi 转换和客户端投影仍有调用方。K9 不能以净删行数验收。

**K5 父任务事件（接续 `c39d88635`）。** 普通委派运行中、停止、本地或远端结算只发布父任务更新。SQLite、内存和客户端按同一任务身份派生已有节点和时间线条目。保留创建时的节点与条目身份和顺序。父线程按自己的 ID 订阅，不能删掉任务通知。已删除旧子线程枚举查询和两条重复写路径。远端停止欠账、追问与完成唤醒仍读委派投影，尚未统一到 WorkAttempt。

本地 `pnpm exec vp test run` 覆盖委派、停止、数据库投影、线程管理、运行控制和客户端投影共 12 文件 259 项。复验按任务身份只发一条远端结果事件，失败重试同时恢复节点与条目，部分历史不补造旧条目。结构检查通过。K6 会话复用和 Room 准入另验 2 文件 26 项。真实跨机执行未验。

**K7 线程流（接续 `7467d1f0d`）。** 删除单次线程投影 RPC、输入契约、授权和追踪映射，收回两条例外并把 WS 处理函数上限从 321 行收紧到 293 行。移动端测量、行为验收、桌面空闲基准使用协议 3 限窗订阅。客户端对外提供 `execution/thread-stream`，关联宿主和诊断脚本共用同一增量归并逻辑。尚无分页加载器的客户端仍需完整快照。

运行 `pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 和 `pnpm check:structure` 通过。协议、关联线程和 WebSocket 测试 4 文件 60 项，限窗、订阅资源释放和基准脚本 3 文件 20 项通过。原生移动端、桌面整包及外部提供商未验。

**实例选择（接续 `6d2249d48`）。** 该提交运行事件和启动回归 9 文件 275 项，真实 Pi 驱动、转向、许可和空闲压缩 4 文件 33 项通过。后续 K6 从生产删除测试注册路径、重复的元数据查询和备用 ID 分配器。切换模型从同一实例读取启用状态、延续身份和运行时。服务端类型与 `ProviderAdapterRegistry.test ProviderSwitchService.test SelectionRestart.integration ProviderSwitch.integration` 四文件 107 项通过。

**运行时事件与启动（接续 `205353a0d`）。** 该提交对 `1673e014e` 的变更门禁通过 3 文件 78 项，应用构建通过 6 项。正式 Web 复验 `main`、`main-retry`、`main-stop`、`main-reconnect`、`worker-project`、`files` 全通过。随后补测复用非空线程的拒绝，修复前出现两个副本。现在准备阶段的拒绝释放本次附件，已提交消息不受影响。

K6 删除没有生产写入者的原始事件 ID、分配接口和单独的规范化入口。此前 SQLite 将 Pi 的交互请求、节点和条目都记成宿主写入。现在由运行时提交入口区分宿主合成结果和原生事件，保留迟到回复的事务保护。新测试直接核对日志来源，未改写历史行。

**附件重放（接续 `e9a5a25dd`）。** 复审补测同一命令的重放也读失败，修复前实测磁盘多留一份副本。现在以写入首条消息的实际命令回执区分首次提交和重放。线程、准备阶段或消息记录读取失败时，重放只释放本次副本。SQLite 用例连续注入两次重放读取错误，逐次检查磁盘仅有一份原件、原始字节未变，最后成功取回同一条消息。

**启动附件恢复（接续 `1673e014e`）。** 该候选的 `pnpm check:changed c70f0c6c0 --concurrency 1 --timeout 1800` 通过 30 文件 674 项，应用构建通过 6 项。独立复审随后发现，创建线程随首条消息一起提交后，读取线程失败仍会误删附件。真实 SQLite 测试在修复前读回原文件报 `ENOENT`。现在按已提交的 Run 事件区分两种失败，提交后的项目核验和结果读取都不会触发拒绝清理。复验原字节、引用、重放仅保留一份和明确拒绝时释放副本。

**接续 `44c22ed16`。** ThreadManagementService 不再提供整线程读取。协议 3 的启动回执只返回线程 ID、重放状态和可选初始序号。服务端按已提交的 Run 和消息 ID 取回初始记录，缺记录时报错，不能据此释放待核对附件。写入接管精确读取租约对应的 Attempt、原生回合及提供者线程。Git 摘要和继承历史共用时间线可见性算法。完整快照仍由投影服务提供给历史读取者。

- Pi 会话复用同时校验 Run、绑定代次和实际挂载。重试换路径时，空闲会话重开，忙碌会话拒绝替换。首次回归误从快照读 Run ID，修正后用受审 do-it 包跑 `piSkillFiles.integration ProviderSessionManager.test`，83 项通过。
- `pnpm --dir packages/contracts exec vp test run --maxWorkers 1 test/execution/engine/orchestrationV2.test.ts` 通过 41 项。服务端 `pnpm --dir apps/server exec vp test run --maxWorkers 2 --testTimeout 60000` 分两批执行。启动、接管、Git、投影、远端委派和 MCP 等通过 25 文件 544 项。队列、生命周期、委派完成、Fork 和 Worker 通过 10 文件 170 项。另有跨域联验 33 文件 179 项，未逐项签收 S01–S37。
- [性能采样](acceptance.md#本地性能采样产品源码-c70f0c6c0)仍有切换长任务与流式帧率缺口。尚未完成 K4–K7 的剩余写入、委派、运行时和订阅读取迁移。K9 不能删除仍在使用的目录。

**主区 `173727fd8`，相对 `a34865b9b`。** 两个引擎源码目录合计 +510/−2516 行，仍有服务端 225 个文件、客户端 43 个。旧目录只能在下列生产依赖逐项替换后删除。

- K4 与 K5。内核在同一写入路径完成计划校验、幂等重放、拒绝记录、日志提交与队列推进。移除通用 OrchestratorV2 服务和单独的运行时回复入口。内部命令、委派请求、远端任务、访问请求、队列恢复和委派恢复分别注入。原装配文件仅导出 Layer。普通及远端委派仍有投影消费者。
- K6。去掉无实现的后台等待工具、伪快照与重复的启动确认。会话队列先排空已接收事件再传递结束或异常。启动许可负责未采用的原生技能目录，已采用的目录随会话关闭清理。运行时事件到旧领域记录的转换仍在。
- K7。线程订阅统一使用协议 3，完整与限窗读取共用紧凑帧、正文恢复和完成标记，客户端与宿主须同步升级。删除旧单线程搜索、跨线程 WebSocket 搜索补位、无消费者的查询及整线程差异接口。保留正式会话搜索、MCP 跨线程搜索及 Git 区间差异。历史与审批仍有旧协议消费者。

在 `173727fd8` 执行 `VITEST_MAX_WORKERS=2 pnpm check:changed a34865b9b --concurrency 1 --timeout 1800` 通过。147 文件 2134 项通过，1 项跳过，另选 React Compiler 14 项通过。运行 `pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build`，6 项通过。

后续删除通用规划兜底和线程管理的委派恢复转发。共享规划先验证命令族，再穷尽分派。专属写入误入时拒绝并保存回执，重放不再规划。继续运行或捕获检查点后的恢复直接调用同一委派恢复服务。独立 do-it Pi 夹具通过仓库的受审包校验，补验无项目、有项目和原生 Fork 替换时的技能目录释放。

**以下为前一阶段记录。**

**当前退役范围（相对 `c7f6affd5`）。** 两个引擎源码目录由 311 个文件减至 272 个（服务端 229、客户端 43）。删除 41 个文件，新增宿主委派构造和 Run 结算两个文件，目录内 +2979/−18201 行。服务端源码已没有旧事件表、回执表、Outbox 表及 `orchestration_v2_projection_*`。K4 命令规划与执行、K5 普通与远端委派读取、K6 会话绑定到领域记录的转换、K7 消息与审批订阅仍用引擎代码。K9 需随这些消费者迁出删除旧目录、线协议和测试，再在同一候选核对 S01–S37。

**K4、K6 手动续接（接续 `fbfcc8a2c`）。** 移除只有测试替身实现的 `resumeTurn`、两次输入转换、`supportsNativeResume` 契约与客户端会话查找。客户端和服务端都沿手动续接链核对已送达的尝试。原消息未送达时可以重发，携带已授权的待交接上下文时可提示继续。已送达且没有新上下文时，不启动空回合。恢复暂停的队列仍是独立操作。源码 +22/−79，测试 +36/−68。

- 在 Node 26.13.1、pnpm 12.14.0 下执行 `VITEST_MAX_WORKERS=2 pnpm check:changed fbfcc8a2c --concurrency 1`，七项通过，4 文件 104 项。执行中输入变化，未缓存结果。另用 `VITEST_MAX_WORKERS=2 pnpm exec vp test run --maxWorkers 2 --testTimeout 60000 resume-thread.test orchestrationV2ManualContinuation.test ThreadStop.test Orchestrator.receipt-race.test Orchestrator.control-reads.test RestartContinuation.test`，6 文件 160 项通过。
- 整轮 `VITEST_MAX_WORKERS=2 pnpm check:changed c7f6affd5 --concurrency 1` 九项通过。280 文件 3979 项通过、4 项跳过，React Compiler 另选 25 项通过。未跑仓库全套测试、Rust、桌面整包、原生移动、真实账号或跨机联验。
- 按下方 K6 运行时事件的 Pi 与构建命令复跑，分别通过 48 项和 6 个构建任务。[本地正式 Web](acceptance.md#本地正式-web-复跑) 25 个入口全部通过。早前的 Worker 撤权偶发失败见 K5 记录。

**K6 运行时事件（接续 `7d0ef8b12`）。** 删除进程内 `ProviderAdapterV2Event` 的重复 Schema 和测试专用解码。Pi 事件正文由 `AgentRuntimeEvent` 定义，宿主补入归属和顺序，领域提交继续校验持久化记录。会话层已按原生回合取当前执行。执行层也要拒绝原生回合不匹配的正文和没有回合的空闲压缩。源码 +160/−300，测试 +104/−72。

- `pnpm --dir apps/server exec vp test run --maxWorkers 1 RunExecutionService.test.ts -t 'routes shared-runtime events'` 补测空闲压缩，先失败，收紧路由后通过。手动压缩仍进当前 Run。初验 `pnpm --dir apps/server exec effect-tsgo tsrs --noEmit --pretty false` 通过。收紧后 `VITEST_MAX_WORKERS=2 pnpm check:changed 7d0ef8b12 --concurrency 1` 七项通过，13 文件 388 项测试。
- `pnpm --dir apps/server exec vp test run --maxWorkers 2 piIdleCompaction.integration piProductionDriver.integration piSteerReturn.integration executionPermit.integration workerCompletionWake.integration --testTimeout 60000` 通过 5 文件 48 项。使用本机可编程端点。`pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 完成 6/6。同一构建的[本地正式 Web](acceptance.md#本地正式-web-复跑) 25 个入口通过。桌面整包、原生移动、真实账号与双机仍为 NOT_VERIFIED。

**K5 宿主委派（接续 `318a65ea4`）。** 本地与远端共用宿主委派构造函数。两者都不产生原生任务引用或 T3 工作流成员。删除 `nativeTaskRef`、嵌套工作流及脚本句柄契约、客户端成员树、移动端分组和仅覆盖旧行为的测试。普通委派按活动回合展示，保留远端只读、模型名称回退与 Unicode 标题。独立 Workflow 服务及其运行记录不变。两个解码器复用通知的严格对象规则，拒绝将旧记录当作可操作委派。带旧字段的开发数据需重建。源码 +185/−1014，测试与验证脚本 +80/−547。

- `pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 通过 37/37。`VITEST_MAX_WORKERS=2 pnpm check:changed 318a65ea4 --concurrency 1` 八项通过，29 文件 667 项测试。运行中输入键变化，未缓存通过结果。收紧远端委派函数限制 326 → 303。
- `pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 完成 6/6。按[正式 Web 复跑](acceptance.md#本地正式-web-复跑)逐一执行 25 个入口，全部通过。上一构建 `318a65ea4` 有 1 次 `worker-project` 在撤权后失败，当时同一阶段同时涵盖审批、查看结果与返回 Main。拆分阶段标记后同构建单跑通过，本次整组也通过，首轮失败原因未确定。
- 同一候选按下方 K6 命令复跑真实 Pi 4 文件 40 项通过。`pnpm bench:sqlite` 两种模式均单请求三块、终态完成且回复一致。`pnpm bench:projection` 服务端快照与增量 p95 分别为 5.51 和 2.61 ms，不含网络。桌面整包、原生移动和双机均为 NOT_VERIFIED。
- `VITEST_MAX_WORKERS=2 pnpm check:changed c7f6affd5 --concurrency 1` 九项通过。279 文件共 3979 项通过、4 项跳过，React Compiler 另选 25 项通过。初跑失败的四项已更新，重连测试覆盖回放期间暂停和同步后恢复，历史差异测试从工作区查询入口取数。

**K6 内容与会话归属（接续 `16a4c78a0`）。** 删除 `content.snapshot` 和 `provider_session.updated` 适配器入口。正文和压缩事件必须属于已接纳且未结束的提供方线程、回合和根节点。段落缓冲在提交前移除未显示的尾段，空闲刷新复核归属。会话管理器只持久化状态、扩展提示、错误和更新时间，既有会话提供身份、目录与能力。删去第二份会话引用和 Run 对会话快照的写入分支。收紧事件路由函数长度豁免。源码 +143/−140，测试 +165/−153。

- 本地 Node 26.13.1 与 pnpm 12.14.0。`pnpm --dir apps/server exec effect-tsgo tsrs --noEmit --pretty false` 通过。`pnpm --dir apps/server exec vp test run --maxWorkers 2 --testTimeout 30000 ProviderSessionManager.test agentRuntimeBridge.test RunExecutionService.test runContentStream.test assistantStreaming.test ProviderEventIngestor.test` 通过 191 项。`VITEST_MAX_WORKERS=2 pnpm check:changed accb1671f --concurrency 1` 通过全部八项检查，54 文件 1,276 项测试通过。
- `pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 完成 6/6。`pnpm --dir apps/server exec vp test run --maxWorkers 2 piProductionDriver.integration piSteerReturn.integration executionPermit.integration workerCompletionWake.integration --testTimeout 60000` 通过 4 文件 40 项。整包桌面、原生移动和跨机未验。

**K6 适配器快照（接续 `5c184388b`）。** 删除适配器的节点、消息和时间线条目三类输入，保留提交后生成的领域事件。运行服务串行消费 Pi 内容、工具和交互，后台工具状态来自成功提交的条目。删除仅为旧快照排队的 `ProviderCommitBatch`、订阅者优先级计数和写入屏障。命令和 Fork 仍使用共享事务、保存点及提交后发布。源码 +255/−1057，测试 +506/−2003。

- 扩大到 `accb1671f` 之后的关联测试时，首轮 1,138 项中 5 项失败。会话未挂接、确认没有调用提供方时允许原队列重试。调用结果未知仍保留待对账。重启用例改以实际动态工具模拟丢失的后台工作。精简说明后工具目录由 68,573 字节降至 68,528 字节，低于原上限 68,543。未用付费模型评估措辞。
- 两个 Worker 共用唤醒消息的测试直接创建父回合与实际 WorkAttempt。清除额外的旧委派夹具和手工删表步骤，验证暂停时队列中唯一的唤醒消息 ID、两组任务的归属与清空结果。
- Node 26.13.1、pnpm 12.14.0。本地串行 `VITEST_MAX_WORKERS=2 pnpm check:changed accb1671f --concurrency 1` 初次 1,271/1,272，修正夹具后 53 文件 1,272/1,272。Lint、两项 Knip、结构、类型与 React 编译通过。整条命令因本计划格式退出 1，修正后 `vp fmt --check --no-error-on-unmatched-pattern` 复核 123 文件通过。`pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 通过 6/6。

**K6 运行时子线程与 K4 停止（接续 `accb1671f`）。** 运行时不再代建应用线程、发布子任务快照、保持无 Run 的子树，或接收面向原生子任务的停止。删除旧树遍历、失联回收、重启扫描和索引。宿主委派保留自主结算，Pi 进程退出只回收命令与动态工具。带已删除目标字段的中断在读取 Outbox 时拒绝，避免扩大为整回合停止。移动端移除旧停止按钮、子代理计时与脚本开场，保留只读保护、普通委派和工作流分组。

- 源码 +514/−2901，测试与基线 +493/−5642。服务端 `pnpm --dir apps/server exec vp test run --maxWorkers 2 --testTimeout 60000` 加本批改动的 23 个测试文件、`test/testkit/provider/PiReplayFixtures.integration.test.ts ReleaseBaseline.test releaseDatabaseFormat`，25 个匹配文件、704 项通过。含真实 SQLite，覆盖宿主委派隔离、中断拒绝、后台命令、审批及重启恢复。
- `pnpm --dir packages/contracts exec vp test run --maxWorkers 2 orchestrationV2.test` 40 项，通过两个编解码器保留工作流文本，旧来源被拒。相同参数在 `packages/client-runtime` 运行 `threadExecution.test subagentRuntime.test linkedThread.test` 42 项，在 `apps/mobile` 运行 `threadAgentsPresentation.test SubagentStopButton.test threadActivity.test filePreview.test pending-thread-feed.test use-thread-composer-state.test ThreadFeed.test ThreadDetailScreen.test ThreadRouteScreen.test` 匹配 5 个文件、185 项。均通过。
- `pnpm bench:sqlite` 两种模式均完成。新夹具 `pnpm bench:projection` 的 1,000 条消息、16 个重放事件，服务端全量与增量 p95 分别为 5.74 与 2.14 ms。客户端分别为 0.075 与 0.072 ms。统计不含线路和 DOM。
- Node 26.13.1、pnpm 12.14.0，`pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 37/37，`pnpm lint` 无错误、16 条警告，`pnpm check:structure` 无错误与过期豁免。`pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 6/6。按[正式 Web 旅程](acceptance.md#本地正式-web-复跑)逐项执行 25/25，服务端同参数跑 `piProductionDriver.integration piSteerReturn.integration executionPermit.integration workerCompletionWake.integration` 40/40。未验真机、桌面安装包、跨机及 S01–S37 全矩阵。

**K4 中断续跑（接续 `accb1671f`）。** 删除旧路由的两项续跑查询和错误包装。发起、恢复、停止和等待共用 Outbox 的效果标识与待结算判断。订阅后才中断的运行也跟踪续跑结算，拒绝续跑没有线程事件也能唤醒。真实 SQLite 用例覆盖订阅前后中断，等待已进入 Outbox 后再结算，另验损坏记录不能当作已结束。函数上限收紧至 124、341 行。源码 +82/−79，测试 +133/−120。

- 时间线迁移后 `pnpm --dir apps/server exec vp test run --maxWorkers 2 piProductionDriver.integration piSteerReturn.integration executionPermit.integration workerCompletionWake.integration --testTimeout 60000` 40/40。续跑改动落定后同前缀 `ThreadCommandWaiter.test ThreadManagementService.test EffectOutbox.test ThreadStop.test ProviderRuntimeRecoveryService.test RestartContinuation.test SteeringCompletion.integration.test --testTimeout 30000` 270/270。类型检查 37/37，构建 6/6，结构检查 0 失效豁免，lint 16 条警告，命令同下。重新构建后复跑 `main-stop main-reconnect worker-project worker` 全部退出 0。其余旅程未在本次续跑改动后重验。

**K4、K7 时间线与游标（接续 `e3771365d`）。** 删除最后四张旧投影表和引擎迁移目录，移除 34 个 SQL 文件例外与 3 个目录例外。线程、执行节点、运行时子任务和时间线只写记录，按记录生成索引列，主键与正文不符或 JSON 非法时拒绝写入。新基线 `1_ExodusV010ExecutionTimeline` 要求重建旧开发库。本地订阅从已应用的状态序号续接，过滤事件也推进序号。服务端和客户端源码 +512/−733，测试 +1351/−1130。旧线程协议和远端子任务仍在使用。

- 分组运行 `pnpm --dir apps/server exec vp test run --maxWorkers 2 --testTimeout 40000`，筛选本批 `apps/server/test` 改动的测试文件。投影、控制读取与发布基线 4 文件初跑 103/105，其余 59 文件 833/843。修复索引读取验证、清理测试会话表名、Fork 失效重取快照、Pi 完成事件、祖先访问故障注入与 Worker SQL 后，同前缀筛选 `ProjectionStore.test storageCleanup.test executionMcp.integration botHistoryInspection.integration forkCollaboration.integration ExecutionQueueProjection.test`（30 秒）317/317，另以单 worker 跑 `runtimeResponseActor.test` 2/2。分组有重叠。客户端 `pnpm --dir packages/client-runtime exec vp test run --maxWorkers 2 threads-sync.test threads-atoms.test` 70/70。
- `node scripts/fixtures/desktop-launch/rebuild.js`、`python3 scripts/dev/seed-issue-21397.test.py`（4 项）、`pnpm exec vp test run --maxWorkers 1 scripts/mobile/mobile-e2e/fixtureEnvironment.test.ts`（3 项）通过。`pnpm bench:projection` 的 1000 条消息、16 条增量重放、30 次测量中，服务端快照和增量的 p95 分别为 5.39 和 2.49 毫秒。`pnpm bench:sqlite` 首次调用已删接口，改用提交事件流后两组均为一次请求、三段、完成，正文一致。
- `pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 37/37，`pnpm lint` 16 条警告，`pnpm check:structure` 7577 个源文件、906 条警告、0 失效豁免，`pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 6/6。桌面安装包、移动真机与跨机验证仍为 `NOT_VERIFIED`。
- 在上述构建上逐项运行 `node .github/scripts/verify-conversation-journey.mjs . --browser <入口>`，`main-stop main-reconnect worker-project approval approval-allow room-handoff main worker room-reconnect project-access main-retry room-draft room room-coordinator rich files onboarding settings inbox daily-files file-listener extensions extension-local extension-registry extension-author` 25 项退出码均为 0。使用临时 HOME、启用沙箱的 Chromium、本地 Pi 和可编程模型端点。此轮覆盖时间线改动，未纳入后续等待逻辑变更。

**K4、K7 执行记录（接续 `58cf532f4`）。** 删除执行尝试、运行时回合、原生线程、会话和会话绑定五张旧表及其索引。记录只写一次，SQLite 由 JSON 生成索引列，校验主键与记录身份相同。会话绑定独立于最后写入的线程，外键防止悬空绑定。损坏记录按所有当前绑定隔离，解除最后绑定后按恢复线程隔离。开发库裁剪同时识别生成的线程列。源码 +200/−333，服务端测试 +284/−300。不迁移用户数据库。

- `node scripts/fixtures/desktop-launch/rebuild.js` 和 `python3 scripts/dev/seed-issue-21397.test.py`（4 项）通过。拒绝测试发现一个拟用名称与历史基线重名，改为 `1_ExodusV010RuntimeOwnership`，旧名称与检查点基线都拒绝。按 `pnpm --dir apps/server exec vp test run --maxWorkers 2` 运行 `ReleaseBaseline.test Migrations.test migrate-dev-db.test ProjectionRecovery.test ProjectionStore.test ProviderRuntimeRecoveryService.test --testTimeout 30000 UsageAttribution.test exodusQueryHandlers.test roomCollaboration.e2e.test localTimeline.test Orchestrator.control-reads.test usageBudget.test permanentDeletion.test lifecycleRecovery.integration FoundationPersistence.test`，249 项通过，1 项仍用旧前缀定位 SQL。修正并保留索引与禁止扫描断言，补裁剪样本后复跑 `ProjectionStore.test ProjectionRecovery.test migrate-dev-db.test --testTimeout 30000` 93 项通过。
- 同前缀 `piProductionDriver.integration piSteerReturn.integration executionPermit.integration workerCompletionWake.integration --testTimeout 60000` 40 项通过。`pnpm check:structure`、`pnpm lint`（16 条警告）、`pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 37/37、`pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 6/6 通过。

**K6 原生回合归属（接续 `1ffe9cf77`）。** 删除两类旧适配事件、终态后追写入口及子回合快照缓存。Pi 派发前以 `turn.admitted` 登记可停止的回合，原生确认不重放运行中状态。桥接层不再构造回合投影。提交层从同一身份生成运行和终态记录，保留交互请求与被丢弃的交接信息，拒绝过期尝试、错误线程与重复结算。保留供重放使用的已提交领域事件。服务端源码 +236/−455，测试 +869/−1543。

- Node 26.13.1、pnpm 12.14.0。以下各组前缀为 `pnpm --dir apps/server exec vp test run --maxWorkers 2`。首次切换用例中，自动发送抢在排队的新上下文之前进入旧会话。修复后 `ProviderSessionManager.test ProviderSwitch.integration OrchestratorMcpService.test agentRuntimeBridge.test piCompatibility.integration piModelEvidence.integration --testTimeout 30000` 210 项通过。`SelectionRestart.integration SteeringCompletion.integration DelegatedChildTerminalRetry.test BackgroundWorkStop.integration CommandPolicy.test --testTimeout 20000` 124 项通过。
- 故障注入首轮有 6 项失败。修复路由先于提交导致跳过中断后，`RunExecutionService.test ProviderTurnStartService.test ProviderEventIngestor.test FoundationPersistence.test BackgroundWorkStop.integration agentRuntimeBridge.test --testTimeout 20000` 252 项通过。补齐迟到事件拒绝断言后 `ProviderEventIngestor.test RunExecutionService.test` 116 项通过。各组有重叠。`pnpm check:structure` 通过。 `pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 37/37，`pnpm lint` 通过，16 条警告。

**K7 工作区检查点（接续 `ff014fa10`）。** 删除旧检查点与作用域两张表和三条索引。工作区基线从记录生成用于读取、排序和唯一约束的列，拒绝不一致的主键，移除重复字段写入和没有生产者的状态。重放、保留、Fork、回滚和工作区清理共用新记录。开发格式更新为 `1_ExodusV010WorkspaceCheckpoints`，打开写者前拒绝先前清单。源码 +55/−130，测试与目录快照 +96/−68，另重建合成启动库。

- Node 26.13.1、pnpm 12.14.0。`node scripts/fixtures/desktop-launch/rebuild.js` 成功；`python3 scripts/dev/seed-issue-21397.test.py` 4 项通过；`pnpm --dir apps/server exec vp test run --maxWorkers 2 ReleaseBaseline CheckpointRollbackService.test CheckpointCaptureService.test storageCleanup.test FoundationPersistence.test ThreadFork.execution.test projectlessDeAde.integration ProjectionRecovery.test` 匹配 8 文件，344 项通过。未打开个人数据库，未验证原生桌面升级。

**K4、K6、K7 原生插话（接续 `767ec9dad`）。** 移除旧 `provider-turn.restart`、模拟插话中断、替代 Attempt、等待旧终态和相关交付分支。Pi 直接插话，不能接收的附件在写入前拒绝。用户主动重启按 Stop 和队首新 Run 处理。已交付的提示词即使后来重试也不再补发。直接启动、交接、排队和认领使用同一个待绑定线程构造函数。兼容账号在队列接续时沿用原生线程 ID，不兼容账号仍走交接。删除未消费的运行时能力、客户端错误来源字段及重复扫描。源码 +232/−1343，测试 +323/−1401。

- 服务端执行 `pnpm --dir apps/server exec vp test run --maxWorkers 2 SelectionRestart.integration SteeringCompletion.integration SecretRequestRecord.test ProviderTurnControlService.test ProviderTurnStartService.test RunTerminalAuthority.test CommandPolicy.test EffectWorker.test ProviderRuntimeRecoveryService.test ThreadLaunchService.test dispatchPlan.test --testTimeout 20000` 初跑 337/340。修正重复线程身份、独占会话测试与续跑断言后追加 `ThreadManagementService.test QueuedRunStart ThreadStop.test ProviderSwitch.integration DelegatedCompletionDelivery.test ProjectionStore.test RestartBackgroundNote.test PeerLinkRequests.test OrchestratorMcpService.activity.test`，实际匹配 19 文件，681 项通过。合并待绑定线程构造后同参数跑 `messageDirectStart.test dispatchPlan.test SelectionRestart.integration messageMergeBack.test SteeringCompletion.integration QueuedRunOrder.test QueuedRunExecutability.test DelegatedCompletionDelivery.test`，161 项通过。
- 按 `pnpm --dir <包> exec vp test run --maxWorkers <并发> <筛选>` 运行 `packages/shared` 1 `orchestrationV2ManualContinuation.test` 7 项、`packages/contracts` 1 `orchestrationV2.test` 40 项、`packages/client-runtime` 2 `itemSupport.test threadWorkflows.test threadExecution.test threadRunPresentation.test` 73 项。清理客户端后同包 2 `threadExecution.test models.test threadDetail.test threadWorkflows.test` 96 项通过。各组有重叠。
- 服务端 `pnpm --dir apps/server exec vp test run --maxWorkers 2 piSteerReturn.integration piProductionDriver.integration piIdleCompaction.integration executionPermit.integration workerCompletionWake.integration` 5 文件 48 项通过。Node 26.13.1，pnpm 12.14.0。集成中 `pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 37/37，`pnpm lint` 16 警告。此处未覆盖全部验收场景、原生桌面与移动端。外部旧库不作兼容。

**K7 旧计划投影与订阅（接续 `1921b6d58`）。** 删除不再有生产创建者的 `orchestration_v2_projection_plans` 表及索引、`plan.updated`、`sourcePlanRef`、完成回调和活动列表标志。保留历史条目正文、工作流、事项计划、提问及 plan 模式权限限制。初始化清单更新为 `1_ExodusV010ExecutionRecords`。工作流直接发布里程碑，删除引擎的独立里程碑服务及四条导入例外。旧目录还剩服务端 232 文件、客户端 44 文件、旧投影表 11 张。源码 +239/−637、测试目录 +72/−285、传输集成 +11/−36。

- 在这一版正式构建运行 `node .github/scripts/verify-conversation-journey.mjs . --browser <入口>`，`main-stop main-reconnect worker-project approval approval-allow room-handoff main worker room-reconnect project-access` 十条通过。
- 传输预算最初失败，同一轮 26 条 WebSocket 消息，上限 8。实时订阅批量投递，补读按剩余条数与字节容量组批，超大单条或满队列仍可推进一个补读项，客户端确认前不释放。原门槛下复验单轮 1 条，线上传输 1,249 字节、解码 21,883 字节。
- Node 26.13.1、pnpm 12.14.0。运行 `node scripts/fixtures/desktop-launch/rebuild.js`，`pnpm check:structure`、`pnpm lint`（16 警告）、`pnpm exec vp run -r --cache --concurrency-limit 1 typecheck`（37/37）、`pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build`（6/6）通过。
- 使用 `pnpm --dir <包> exec vp test run --maxWorkers 2 <筛选>` 分阶段复查。服务端 `storageCleanup.test ReleaseBaseline.test Orchestrator.control-reads.test ThreadForkService.test ProviderTurnControlService.test ProviderTurnStartService.test WireProjection.test threadHistoryPaging.test ProjectionStore.test shellState.test timelineVisibility.test IdleCompactionService.test ThreadSettlementService.test ThreadTransportPerformance.test --testTimeout 15000` 557 项，`EventSink.backpressure.test EventSink.test threadUpdates.test threadStreams.test ThreadStream.test ShellStream.test ThreadTransportPerformance.test test/transport/ws/ws.test.ts --testTimeout 15000` 90 项，`BoundedLiveDelivery.test eventJournal.boundary.test MilestoneHub.test threadMilestones.test WorkflowStore.test milestoneEventsHttp.test observationFeedWait.test OrchestrationEventStore.test --testTimeout 15000` 41 项。单 worker `integration/transferBudgetV2.integration.test.ts` 通过。移动端 `environment-cache-store.test homeThreadList.test thread-provider-instance.test pending-thread-creation.test thread-task-permissions.test threadListV2.test` 113 项，契约 `orchestrationV2.test` 40 项，客户端 `models.test shellCacheEncoding.test shellReducer.test` 37 项，Web `test/environments/threads.test test/environments/shell.test` 8 项。

**K4 停止（接续 `24de7bbf8`）。** 删除未接入产品的 `forceStopThread` RPC、客户端权限、移动端入口、专用结算、会话释放分支及进程强杀接口。保留绑定级 Stop、排队控制、退出回收和 OOM 诊断。超时仍表示未确认，迟到的真实结算仍可写入。源码 +28/−717、测试目录 +89/−824，删除函数豁免 1 项，收紧 5 项。

- Node 26.13.1、pnpm 12.14.0。用 `pnpm --dir apps/server exec vp test run --maxWorkers 2 ThreadStop.test ThreadManagementService.test ProviderSessionManager.test EffectWorker.test ProviderTurnControlService.test resourceCleanupExecutorAssembly.test rpcCoverage.test agentScope.test test/transport/ws/ws.test.ts --testTimeout 15000` 通过 8 文件 233 项。`packages/client-runtime` 同参数 `commandPermissions.test threadRunPresentation.test` 43 项，单 worker `rpcCoverage.test` 1 项通过。结构检查通过，lint 16 警告。修复 WS 创建路径的服务依赖声明后 `pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 37/37。真实桌面和移动端 UI 为 `NOT_VERIFIED`。

**早期集成（接续 `615a3c7b2`）。** 删除 `engine/projects` 和 `engine/live`，移除 18 条引擎导入豁免、两条函数长度豁免。服务端旧目录余 235 个文件，客户端余 44 个文件，仍有 12 张 `orchestration_v2_projection_*` 表。服务端、契约和应用源码合计 +1056/−1988，测试目录 +845/−1071。

- **K4** 工作区解析目录，绑定层复核准入快照。删除旧策略服务和生产重放钩子。前一次派发回执不明时保持未知，直到同一命令的回执可核对。Worker 接单时保留冻结的派发标识，标识本身不证明已派发。
- **K6** 原生与宿主共用 `turn.settled`。删除旧终态转换、提示词预测订阅、适配器覆盖模型选项与计划的入口、独立后台标记与请求快照。真实会话级交互只写请求与节点。正常 Run 交互仍有时间线条目。运行指标在同一事务判定终态转换，提交后上报。
- **K7** 事件进度、保留标记与裁剪边界共用 `exodus_event_progress`，当前初始化清单为 `1_ExodusV010EventProgress`。订阅作用域释放最后一个观看者，WebSocket 同批更新保留首尾和次序。活动列表只保留一个增量处理器，独立查询归档，保留离线首屏。工作记录与工作区差异查询已移出客户端引擎。
- 复验使用 Node 26.13.1、pnpm 12.14.0。重建启动夹具和 `python3 scripts/dev/seed-issue-21397.test.py`（4 项）通过。按 `pnpm --dir <包> exec vp test run --maxWorkers 2 <筛选>`，`apps/server` 的 `ProviderSwitch.integration RunExecutionService.test ProviderSessionManager.test projectlessDeAde.integration EventRetention.test eventJournal.boundary.test FoundationPersistence.test ReleaseBaseline.test ProjectionStream.test observationResumeWindow.test observationQuery.test EvidenceQuery.test DatabaseStorage.test runtimePolicy.test rpcCoverage.test` 通过 330 项。后续删除实时层后，`ProviderSessionManager.test RunExecutionService.test ProviderCommitBatch.test RunOutcomes.test EventSink.backpressure.test EventSink.test threadUpdates.test WireProjection.test ShellStream.test FoundationPersistence.test ThreadStream.test ThreadTransportPerformance.test test/transport/ws/ws.test.ts --testTimeout 15000` 通过 341 项。单 worker 运行 `workerExecution.integration` 通过 1 项。
- 同命令在 `packages/client-runtime` 运行 `shellReducer.test shellCacheEncoding.test environmentHttpAuth.test threadRunPresentation.test test/execution/work-log` 通过 227 项，`apps/mobile` 运行 `environment-cache-store.test use-composer-drafts.test threadActivity ThreadFeed` 通过 149 项，`apps/web` 运行 `test/environments/shell.test test/environments/threads.test` 通过 8 项。上述分组有重叠，不能累加作全量结果。
- 服务端同参数运行 `executionPermit.integration piProductionDriver.integration piSteerReturn.integration piStrictFork.integration piIdleCompaction.integration piCompatibility.integration piCurrentRequestSource.integration piBundledConversation.integration workerCompletionWake.integration piModelEvidence.integration`，72 通过、Main 返回压缩 1 失败、缺 `EXODUS_TEST_DO_IT_PI` 跳过 1。另用 SQLite 复现了时钟回拨后旧 Run 用量覆盖当前根节点的问题。修复后 `ProjectionStore.test IdleCompaction.test piIdleCompaction.integration piOnReturnCompaction.integration` 85 项通过，增加失败轮次过滤后单跑 `ProjectionStore.test` 65 项通过。根目录 `pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 37/37，`pnpm check:structure` 通过，修复前 `pnpm lint` 有 16 条警告，`pnpm exec vp run --filter "./apps/*" --concurrency-limit 1 build` 6/6。

**本地主区续迁。** 删除 `engine/journal` 和 EventStoreV2 服务，提交、发布、重放直接共用平台日志。回执和时间线位置归内核，Outbox 归执行域，附件认领归内容域。项目表归工作区，交接证据合表，重放只清运行记录。该提交的基线为 `1_ExodusV010HandoffEvidence`。新表约束禁止跨类型混入绑定、会话和压缩来源。同批移除 20 条旧引擎导入豁免，删除一条函数长度豁免并收紧其余上限。

本地 Worker 不再生成父级子任务、节点或条目，取消走 WorkAttempt，移除无生产调用的取消入口。客户端队列徽标和列表共用一个选择器。会话桥按原生 `turn.settled` 提交结算，当时仍保留宿主控制终态与启动阶段事件。普通委派和远端任务仍有旧投影。该提交旧目录有服务端 240 个文件，K4–K7、K9 未结。服务端和客户端运行源码合计 +1206/−1493，测试 +923/−817。

- `node scripts/fixtures/desktop-launch/rebuild.js` 通过。主区 `pnpm --dir apps/server exec vp test run --maxWorkers 2 ReleaseBaseline releaseDatabaseFormat ProjectionRecovery.test ProjectionStore.test Orchestrator.control-reads ThreadFork.execution fork.test migrate-dev-db ProjectStore.test RemoteDelegation.test` 233 项通过。相同命令以 `ReleaseBaseline.test domain/conversations.test domain/forks.test permanentDeletion.test segments.test forkAndHandoff.e2e projectAccess.test ProjectService.test` 复核 41 项通过。
- `pnpm --dir packages/client-runtime exec vp test run --maxWorkers 2 threadDetail.test threadWorkflows.test` 56 项通过。服务端 `workerCompletionWake.integration workReconciler.idle WorkerDelegation workerDispatch workerCompletionEvidence ProviderEventIngestor.test agentRuntimeBridge.test RunExecutionService.test runContentStream.test ProviderSessionManager.test ThreadCommandExecutor.test dispatchPlan.test Orchestrator.receipt-race` 11 文件 289 项通过。
- 合入日志删改后，修复失效的结算函数导入、Worker 旧卡断言、本地解绑与远端拒绝竞态。服务端 `DelegatedCompletionDelivery.test RemoteDelegation.test PeerLinks.test ProviderEventIngestor.test FoundationPersistence.test EffectOutbox.test AttachmentClaims.test CommandReceiptStore.test TurnItemPositionStore.test ReleaseBaseline.test` 初次 273/275，通过订阅提交等待结果入库，并在测试中注入运行时共用的日志服务，复跑 `DelegatedCompletionDelivery.test` 75/75。各批有重叠，不合计。`pnpm --dir apps/server exec effect-tsgo tsrs --noEmit --pretty false`、`pnpm lint`、`pnpm check:structure` 通过。同一最终候选全量验收仍为 NOT_VERIFIED。

**本地主区进度。** K1b、K2、K3 和 K8 已集成。K4 已迁移业务写入口、队列和加锁决策，仍有旧命令规划和执行器。K5 的本地 Worker 已接入持久结果、通知与查询，仍有远端委派和子任务投影。K6 的会话桥不再构造时间线条目，已移除线程、回合、原生子代理、节点、消息和条目快照输入。宿主内部会话转换及旧领域记录仍需迁移。K7 的消息索引、快照装配和 Main、Fork、Room 队列已迁移，消息和审批等读取仍需旧线程流。K9 的目录删除及 S01–S37 重验尚未完成。

`c7f6affd5` 复跑记录。Node 26.13.1、pnpm 12.14.0，远端构建机离线，本机串行执行。`pnpm exec vp run -r --cache --concurrency-limit 1 typecheck` 通过 37/37，`pnpm lint` 通过并有 16 条警告。`pnpm check:structure` 通过，7583 个源文件，918 条警告，0 条失效豁免。`pnpm run knip:check:files` 和 `pnpm run knip:check:exports` 通过。`pnpm exec vp run --filter './apps/*' --concurrency-limit 1 build` 通过 6/6，仍有包体、CSS 源映射与 Electron 打包警告。该构建上的 [25 项正式 Web 旅程](acceptance.md#本地正式-web-复跑) 全部通过。整包桌面、原生移动端、真实账号与跨机验收为 `NOT_VERIFIED`。

| 卡                                                | 交付                                                                                                                                                                                                                                                                                                                                                                      | 回归场景                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| K0 · 盘点与守卫（已合入 `13cdccc60` `68abcb8f9`） | 列出引擎每个入口、调用者、状态所有者和目标归属，写回本文件。把现有 27 条迁移压回单一基线并更换格式标识，验证新建库、旧库拒绝和旧备份拒绝。结构守卫禁止新增引擎外导入和 `orchestration_*` 裸 SQL，把 `exodus` 加入禁用目录名，修正失效的 `scheduledTaskContractBridges` 范围                                                                                               | 结构守卫、S01、S55      |
| K1 · 单一事件日志                                 | 分两步。K1a（已合入）：所有写入改经 `platform/sqlite/DomainEvents.ts`，删除态的报告改写与主机资源通知的保留期清理成为具名操作。原定：所有写入经同一个 append 所有者，删除 6 处内联写入（含 `resourceAdmission` 的 `INSERT OR IGNORE`），验证并发追加的序号、事务内原子性、投影重同步与崩溃重开。K1b 已改为 `exodus_domain_events`，同步更名索引和查询，删除 5 条 SQL 豁免 | S04、S29、S31           |
| K2 · 单一命令回执                                 | 引擎回执并入 `exodus_command_receipts`，Room 投递、Work 提问回答与原生效果恢复只读产品回执，`EvidenceQuery` 不再联表                                                                                                                                                                                                                                                      | S04、S20、S26           |
| K3 · 单一 Outbox 与恢复                           | `exodus_effect_outbox` 取代引擎 Outbox。引擎恢复与产品恢复合成一条启动顺序，按 `outcome_code` 分类，未知先对账，任何层不叠加重试                                                                                                                                                                                                                                          | S20、S26、S29           |
| K4 · 执行内核                                     | 新内核拥有 binding FIFO、Run 顺序、插话、停止与队列暂停，以及 `exodus_runs`、`exodus_runtime_interactions`、`exodus_messages`。Main、Room、Fork 从 `ThreadManagementService` / `OrchestratorV2` 切到内核                                                                                                                                                                  | S06–S09、S13–S22、S27   |
| K5 · Worker 生命周期                              | WorkAttempt 成为唯一所有者，委派只保留内核派发原语，删除 subagent 投影和两套状态间的对账                                                                                                                                                                                                                                                                                  | S23–S26、S42            |
| K6 · Runtime Protocol                             | 按 10 原语、9 事件、4 端口收窄协议，删除到 V2 turn item 的桥接，同步缩减 `providers/core` 与 `execution/provider`                                                                                                                                                                                                                                                         | S03、S07、S08、S16、S37 |
| K7 · 单一投影                                     | 服务端只发领域投影流，`exodus_messages` FTS5 取代旧影子表与触发器。`ProjectionSnapshot` 从 transport 移到 `protocol/projection`。client-runtime 删除双投影，Web 与移动端同批改读领域投影                                                                                                                                                                                  | S17、S21、S29、S31      |
| K8 · 编码能力归位                                 | checkpoints、checkpoint diff、PR 同步、Issue 与 worktree 同步约 4.4k 行移入 `workspace/source-control`，作为按需激活的内置应用；`pullRequests/handlers.ts` 的编排下沉为服务，transport 只做解码、鉴权、单次调用和错误映射                                                                                                                                                 | S13、S38                |
| K9 · 删除与终验                                   | 删除引擎目录、旧线协议契约、退役测试与函数长度例外（`38f10c480` 引擎内剩 111 项）。同一候选跑全量门禁、S01–S37 与真实 Pi 安全边界，复测 R7 基准                                                                                                                                                                                                                           | S01–S37、R7             |

**顺序。** K0 先行。K1 与 K8 互不依赖，可并行。随后 K2 → K3 → K4 → K5 → K6 → K7 → K9 依次推进。K4 风险最高，开工前先在 K0 的消费者清单上确认切换步骤和回退点。前端 [Composer 状态与投影订阅](web-client.md)先收口到 client-runtime，K7 只替换 client-runtime 内部数据源。

**K0 守卫与样本。** 旧例外只减不增。桌面启动与首屏、投影基准共用两段合成历史，已由 `node scripts/fixtures/desktop-launch/rebuild.js` 通过真实迁移重建。投影基准使用实际 EventSink 和存储层，`node scripts/exodus/bench/execution/bench-projection.mjs` 默认 1000 条消息、预热 6 次、30 次采样，服务端快照 p50/p95 为 5.68/7.11 ms，增量为 1.51/2.72 ms。仅测同步处理与序列化，不含网络与渲染。K7 更换投影时重新生成和复测。

**K5 · 已接入派发与结算，仍有旧投影消费者。** 预留委派 ID 只标识 WorkAttempt。内核在父线程锁内核对项目启用状态与快照，已接单的命令不重发。首次 Run 必须匹配原始提示。交互按 run_id 记录，继续执行沿已回答问题、成功回执与续答消息追溯。取消后保留未确认的派发，迟到结果归档。远端首次接单前持久化派发状态，取消后只停止和对账。远端通知在接收事务内冻结正文和授权版本，沿用来源通知扫描，撤权后不补发。

已删除 WorkReconciler 对线程管理服务的依赖、结算与恢复对旧子任务投影的推断及 3 条结构例外。源码 +1020/−619，测试含建表基线 +833/−79。用 Node 26.13.1、pnpm 12.14.0 在仓库根串行执行 `pnpm --dir apps/server exec vp test run --maxWorkers 2`，各批筛选如下。

- `workerAndRichContent.e2e workerOriginFollowUp workReconciler.idle workCancelConvergence runtimeResponseActor.test workerQuestionRouting.integration workerCompletionWake workerDispatchFailure test/work/attempt/workCausalGuards.test.ts`，9 文件 55 项通过。
- `test/work/remote/ test/work/item/workService.test.ts workerUnconfirmedNotice workCancelConvergence workReconciler.idle`，5 文件 46 项通过。远端使用本地模拟对端及真实 SQLite 重开，未连接其他机器。
- `pnpm exec vp run --filter @exodus/server build` 构建 Web 和宿主，`node .github/scripts/verify-conversation-journey.mjs . --browser worker` 在沙箱 Chromium 通过。Main 仅收到一次结果，收件箱和动态可见，引用留在未发草稿。
- `pnpm --dir apps/server exec effect-tsgo tsrs --noEmit --pretty false` 与 `pnpm check:structure` 通过。

**K5 · 完成通知与工具查询。** 本地委派以已提交的当前 Attempt 和冻结的子 Run 为准。Run 结束后仍有待回答的消息时，`task_status` 返回等待。正常完成、取消与重启共用父线程锁及原有 FIFO。取消通知本身不能唤醒父会话。目标撤权只关闭该任务的通知，其他 Worker 可继续回报。读取已发布结果需要有效调用身份和来源授权，只有持久观察回执能消费排队通知。

首次 Run 以冻结快照和原始请求证明归属，后续 Run 还要核对响应链。旧版子任务视图缺失时可直接读取结果。已删除旧的产品取消入口和两项相关结构例外。非产品委派、远程委派和部分线程历史读取仍消费旧投影。双机与整包桌面仍为 `NOT_VERIFIED`。

本轮 K5 源码 +900/−679、测试 +682/−144。仓库根执行 `pnpm --dir apps/server exec vp test run --maxWorkers 2 DelegatedCompletionDelivery.test workerCompletionWake.integration workCausalGuards.test workCancelConvergence workReconciler.idle workerTaskQuery.integration OrchestratorMcpService.test OrchestratorMcpAuthorization.test`，8 文件 144 项通过，覆盖失去单个项目授权后的同父任务、等待回答、断点恢复、跨父任务共用队列与无观察回执时拒绝消费。

K6 删除 `ProviderHost` 的两项重复资源跟踪注入，只保留 `ResourceTrackerPort`。源码 +1/−19、测试 +24/−11。服务端同参数执行 `ProviderInstanceRegistryHydration.test agentRuntimeBridge.test McpEndpointPort.test` 通过 17 项，`packages/providers/pi` 的 `piRuntime.test` 通过 12 项。

**K5 问题与 K7 读取。** 本地 Worker 问题按当前 Attempt、冻结父 Run 和交互所属 Run 路由。取消按持久排队记录处理，不再依靠旧子任务投影。非产品委派保留原路径。快照分页及组装已移至 `protocol/projection`，各领域提供读取接口。Room 联系人及搜索补位只读已发表的共享消息，成员线程不能提供预览。Main 仍使用 Shell 消息，队列、运行与审批尚未切到单一投影。合计源码 +352/−177，测试 +199/−12，移除一条函数上限例外。

同一批 `pnpm --dir <包> exec vp test run --maxWorkers 2 <筛选>` 串行通过。服务端 `DelegatedTaskQuestionReactor runtimeLayer.test -t 'wakes an idle coordinator|non-waking'` 3 项、`workerQuestionRouting.integration workerCompletionWake` 19 项、`ProjectionStream.test permanentDeletion.test` 17 项。Web `test/domains/relations/contacts/` 49 项，client-runtime `test/conversation/room/selectors.test.ts test/protocol/projection/projectionReducer.test.ts` 27 项。三包 `effect-tsgo tsrs --noEmit --pretty false` 与结构检查通过。

**K4 共享写入与执行记录。** `c420cd299` 把普通发送与绑定投递交给同一个收件锁和线程写锁，统一重放、发送前补推进、插话提交后推进，移除旧执行器、重复加锁和 7 条引擎导入豁免。源码 +409/−346，测试 +348/−26。随后由内核选择 FIFO 候选、检查暂停与插话栅栏、认领、处理启动失败和终态推进。移除旧顺序和可执行策略，删除 4 条导入、22 条 SQL 和 1 条函数长度豁免，收紧 7 条函数预算。新库基线 `1_ExodusV010ExecutionRecords`。同一事件事务对 `exodus_runs`、`exodus_runtime_interactions`、`exodus_messages` 单写，旧投影仍提供线程谱系和搜索资格，K7 删除。第二批源码 +1268/−1118，测试 +598/−393。

**K4 业务入口。** Work 来源通知复用绑定发送的锁、项目及模型准入与回执，不允许打开已消失的线程。Main、Room、Fork 的绑定控制只读 thread、runs、attempts，严格原生分支保留源与目标的锁。分段打开、成员移除、Worker 取消与 Bot 删除共用写入口，移除旧公开控制方法和 22 条导入豁免。源码 +336/−223，测试 +493/−218。首次跨域回归暴露 3 处夹具错误（上下文合并未移除服务、测试 provider 被禁用），修正后 14 文件 82 项通过。原生提交适配和部分维护、委派、投影消费者仍在 engine 内，需随生命周期、协议及投影切换后删除。

仓库根 `pnpm check:structure` 通过，服务端 `pnpm exec effect-tsgo tsrs --noEmit --pretty false` 通过。服务端 `pnpm exec vp test run --maxWorkers 2` 分批执行，`test/execution/kernel runtimeLayer.lifecycleQueue runtimeLayer.queueRecovery Orchestrator.receipt-race ThreadStop BackgroundWorkStop.integration SteeringCompletion.integration piSteerReturn.integration ProviderRuntimeRecoveryService EffectOutbox.test CommandReceiptStore.test forkControl.test roomDelivery.test main.test workerCompletionWake.integration mainQueueAdmission.integration --testTimeout 20000 --bail 3` 19 文件 360 项通过，`ReleaseBaseline.test Migrations.test test/execution/kernel QueuedRunExecutability QueuedRunOrder Orchestrator.control-reads ProjectionStore.test.ts localTimeline.test ProjectionControlReads ProjectionRecovery --testTimeout 20000` 12 文件 142 项通过。两批有重叠。尚需迁移业务入口，S06–S09、S13–S22、S27 整场未验。退回必须还原整个候选和对应格式数据库。

**K3 集成。** 产品表 `exodus_effect_outbox` 收口派发与续投。启动恢复按证据结算，原生结果未知时保留，Room 只在证明没有跨过发送边界时重新排队或确定取消。续投按命令身份与完整载荷恢复，耗尽后仅由启动恢复重新接纳。移除进程内续投队列、旧基础设施层、按错误文案判断中断和清理资格的逻辑及 5 条 SQL 豁免。基线 `1_ExodusV010EffectOutbox`。源码 +519/−418，测试 +836/−686。

服务端 `pnpm exec vp test run --maxWorkers 2` 分批执行。使用 `EffectWorker.test.ts EffectOutbox.test.ts RemoteDelegatedTask.test SteeringCompletion.integration.test PeerLinkRequests.test RemoteDelegation.test --testTimeout 15000` 通过 205 项，`DelegatedCompletionDelivery.test.ts ProviderContinuationService.test.ts --testTimeout 7500 --bail 1` 通过 87 项，`roomRecovery.test.ts runtimeLayer.lifecycleQueue runtimeLayer.queueRecovery workerCompletionWake.integration` 通过 75 项。补齐 held 取消与清理回归后，`roomRecovery.test.ts EffectOutbox.test.ts test/composition/startup/recovery.test.ts ProviderContinuationService.test.ts` 通过 71 项。批次有重叠。根目录 `python3 scripts/dev/seed-issue-21397.test.py` 4 项、服务端类型检查和结构检查通过。正式 Web 17 项见[验收](acceptance.md#本地正式-web-复跑)，未覆盖全部崩溃点及 S20、S26、S29 完整矩阵。

**K2 集成。** 产品请求与原生命令各自使用唯一键，互斥行约束保留两类回执的完整字段。删除旧回执表及索引，Room、Work、恢复和 EvidenceQuery 使用产品表。当前基线 `1_ExodusV010CommandReceipts`。源码 +61/−42，测试 +168/−83。服务端 `pnpm exec vp test run --maxWorkers 2 ReleaseBaseline.test Migrations.test CommandReceiptStore.test EventSink.test Orchestrator.receipt-race CommandAdmission.test EvidenceQuery.test roomRecovery.test roomDelivery.test roomCrashRecovery.integration workRuntimeRequestAnswer fork.test.ts ProjectService.test.ts migrate-dev-db.test.ts` 匹配 13 文件 149 项通过。未独立匹配的 Work 回答及 S04、S20、S26 整场待复验。

**K1b 验证。** 单一基线更新为 `1_ExodusV010DomainEvents`，相同 EX02 文件头但旧账本名的库也会被拒绝。当时投影基准仍读 EX01 样本，K4 已重建。服务端 `pnpm exec vp test run --maxWorkers 2 ReleaseBaseline.test Migrations.test serviceLauncherBackupProfile.test OrchestrationEventStore eventJournal.boundary.test ProjectionStream.test migrate-dev-db.test PhysicalResourceProjection.test` 通过（9 文件 69 项），覆盖旧库拒绝、并发追加、回滚、重开和投影重同步。完整 S04、S29、S31 仍待同候选联验。

**K8 集成状态。** 本地合入 `3388352eb`、`d1d0cc5b0` 与 `aed4e02b5` 的合并改动。固定工具链复查发现原提交仍有可选参数、写操作依赖、字面量和 Effect 装配问题。服务按调用读取授权，路由字段留在 transport，PR 与 Issue 共用调用者依赖，保留 `satisfies`。删除 13 条引擎导入豁免和 3 条体积与函数长度豁免，保留分级规则。源码 +3624/−2994，测试 +168/−101。Node 26.13.1 下 `pnpm check:structure`、服务端 `pnpm exec vp run typecheck`、`pnpm exec vp test run --maxWorkers 2 executionMcp.integration progressiveToolExposure.integration McpHttpServer.test transport/mcp/toolkits/pullRequests transport/mcp/toolkits/workspace/issues workspace/source-control/git/checkpoint workspace/source-control/pull-request/sync workspace/source-control/issue engine/checkpoints` 通过（22 文件 288 项）。线程端口在 K4/K7 切换后退役。S13、S38 整场与按需激活的整机资源开销 `NOT_VERIFIED`。

**K6 · Pi 已接入四个宿主端口。** 驱动构造时注入许可、进程跟踪、模型认证和活动端点。只有宿主会话管理者签发凭据。打开受保护会话前核对线程、提供者实例、Run、绑定与代次。退出与作用域关闭共用一次释放。去掉 Pi 内部的备用许可、凭据签发、全局目录锁及未使用的停止和版本字段。源码 +131/−234，测试 +237/−74。仍由 `execution/engine/sessions/bridge` 把事件转给旧 turn item 消费者，待迁完消费者再删除，K6 未整体完成。

Node 26.13.1、pnpm 12.14.0 串行执行 `pnpm --dir <包> exec vp test run --maxWorkers 2 <筛选>`。

- `packages/providers/core` 的 `AgentRuntimeProtocol ModelAuthPort` 通过 6 项，`packages/providers/pi` 的 `piRuntime.test driver.test piAuthController.test piAuth.integration runtimeSteerReply` 通过 46 项。
- `apps/server` 的 `McpEndpointPort ProviderInstanceRegistryHydration.test piOAuthDiscovery ProviderRegistry.test ProviderSessionManager.test CheckpointRollbackService` 通过 182 项。首轮真实 Pi 测试因占位注册表影响本地凭据而失败 30 项，改为只读宿主活动会话后复跑 `executionPermit.integration piProductionDriver.integration piSteerReturn.integration piStrictFork.integration piIdleCompaction.integration` 通过 37 项。未设置 `EXODUS_TEST_DO_IT_PI`，原生 Fork 替换时保留授权包与释放子树的 1 项跳过。
- 三包 `pnpm --dir <包> exec effect-tsgo tsrs --noEmit --pretty false` 和 `pnpm check:structure` 通过，结构检查 918 条警告，无过期例外。

**K6 原生失败事件。** 非 Stop 失败保留原生 `turn.settled` 进入提交层。会话桥不再构造失败对象和重复终态，运行收尾读取同一个终态引用。SQLite 只写一次现有读者需要的错误条目，校验过期运行拒写并复读事件日志。工具和其他终态仍有旧桥消费者。

在 `apps/server` 执行 `pnpm exec vp test run --maxWorkers 2 agentRuntimeBridge ProviderEventIngestor RunExecutionService RunTerminalAuthority ProviderSessionManager piCompatibility.integration piProductionDriver.integration piModelEvidence.integration`，8 文件 245 项通过。删去重复终态标志后复跑前四个筛选，4 文件 129 项通过。`pnpm --dir apps/server exec effect-tsgo tsrs --noEmit --pretty false` 和 `pnpm check:structure` 通过，三项函数预算收紧，922 条警告，无过期例外。

**K6 内容增量。** 删除会话桥的 `translateContentEvent`、重复文字累加和三类旧事件发送。Pi 每条消息重新识别内容块，同一 Run 中工具前后的消息使用不同编号。驱动在增量中提供本块累计正文，会话记住它与工具的相对顺序和首次时间。Run 沿用同一段落与空闲刷新策略，提交层一次生成现有时间线和恢复读者所需的记录。接管后首次收到后缀也不会用后缀覆盖已提交的开头。旧展示记录应在消息读者完成 K7 时删除。

K6 失败路径源码 +72/−32，测试 +137/−15。内容路径源码 +354/−209，测试 +408/−68。执行 `pnpm --dir packages/providers/pi exec vp test run --maxWorkers 2 piRuntime.test` 通过 12 项。`pnpm --dir apps/server exec vp test run --maxWorkers 2 agentRuntimeBridge.test runContentStream.test assistantStreaming.test RunExecutionService.test ProviderEventIngestor.test providerEventRouting.test` 匹配 5 文件、150 项通过。服务端类型检查和结构检查通过。接手后中断前的空闲刷新由受控事件验证，未在两台真实宿主间复现。

在 `de2cf38b8` 对应应用上运行 `pnpm --dir apps/server exec vp test run --maxWorkers 2 piCompatibility.integration piStrictFork.integration piProductionDriver.integration piCurrentRequestSource.integration piBundledConversation.integration`，5 文件 32 项通过。未提供 `EXODUS_TEST_DO_IT_PI`，涉及独立 do-it 包的 1 项按原条件跳过。

**K7 Main 和 Fork 队列。** 源码 +340/−99，测试 +375/−36。领域快照读取当前有效绑定的运行，增量共用事件日志游标，结束时移除。运行约束只传存在标记，既不传出自定义格式也不传工作目录。绑定变化先要求重建，断线重连仍从之前的游标重放，避免漏队列。Web 在断线和仅有缓存时禁用队列操作，移动端在状态未知时保持等待。该阶段尚有 Room 队列及 Worker 私有队列等旧读者。

首轮用例发现快照、增量都带出了输出格式正文，改为 SQL 仅传存在标记，重跑拒绝敏感正文及撤权重放通过。仓库根执行 `pnpm --dir <包> exec vp test run --maxWorkers 2 <筛选>`。`apps/server` 的 `ExecutionQueueProjection.test ProjectionStream.test OrchestrationEventStore.test` 通过 24 项，`packages/client-runtime` 的 `threadDetail.test threads-atoms.test projectionReducer.test projectionSubscription.test` 通过 55 项，`apps/web` 的 `composerInteraction.test ConnectedExodusComposer.test` 通过 37 项。补充断线回归后复跑服务端 `ExecutionQueueProjection.test` 2 项和 Web `ConnectedExodusComposer.test hotspotRegressions` 9 项通过。移动端原生界面未实测。

复审后增加仅领域订阅中断、传输连接仍健康的回归。中断和正常结束都保留最近应用的游标，重放期间队列为未知；新的 `synchronized` 到达后恢复操作。

**K7 站内检索。** `exodus_message_search` 仅索引 `exodus_messages.search_text`。流式增量不查线程归属，正式消息写入时排除子任务、占位和非用户发出的用户消息。编辑、撤回与删除由产品侧触发器同步，重建和无索引扫描读取同一列。旧索引、引擎触发器文件、查询时 JSON 正文回退和两条导入例外已删除。旧线程与 turn item 仍提供可见性过滤，不能据此删除。发行基线为 `1_ExodusV010MessageSearch`，已重建样本与目录。源码 +141/−215，测试含目录 +224/−124，开发迁移脚本 +1/−1。

`pnpm --dir apps/server exec vp test run --maxWorkers 2 messageSearchSchema ThreadSearch DatabaseMaintenance ReleaseBaseline releaseDatabaseFormat` 匹配 4 文件、44 项通过，服务端类型与结构检查通过。`node scripts/exodus/bench/execution/bench-projection.mjs` 在相同 1000 条消息、6 次预热、30 次采样下，服务端快照 p50/p95 为 5.16/6.65 ms，增量为 1.37/1.96 ms。该基准不测检索耗时。

**K6 工具生命周期。** Pi 的工具开始和结束直接进入 Run。提交层按同一条记录生成执行节点与时间线条目，子任务接管仅追踪成功提交的记录。独立复审发现实时命令输出仍只在旧事件结束时释放，已让原生完成、失败和中断归还相同线程和条目的缓存。工具参数片段不触发执行。交互、压缩和部分结算事件仍有旧桥接。

源码 +437/−351，测试 +206/−9。仓库根运行 `pnpm --dir <包> exec vp test run --maxWorkers 2 <筛选>`。与内容路径相同的服务端筛选通过 151 项，Pi 的 `piRuntime.test` 通过 12 项。修复输出缓存后，服务端 `agentRuntimeBridge.test CommandOutputHub.test ProviderSessionManager.test` 通过 99 项，包含重叠用例。

**K7 Room 队列。** 当前成员的有效项目授权、Bot 状态与成员资格共同决定可见绑定。没有项目授权时只能读取独立的无项目绑定。快照与事件流使用同一条件，客户端发现可见绑定变化就清空并重取。单人、多收件人和移动端都从领域队列读取运行，离线或尚未同步时不允许编辑。Worker 私有队列未公开，暂停版本、历史消息和审批仍读线程投影。

源码 +187/−104，测试 +268/−18。使用上面的包内测试命令。服务端 `ExecutionQueueProjection.test ProjectionStream.test OrchestrationEventStore.test` 通过 25 项，客户端 `projectionReducer.test threadDetail.test projectionSubscription.test` 通过 53 项。Web 首次测试把已有成员绑定但线程尚未就绪误判为无线程，拆分两种断言后 `ConnectedExodusComposer.test composerInteraction.test composerRoomRecipients.test` 通过 44 项。移动端 `thread-task-permissions.test` 通过 18 项，未在设备上操作。

**K4 统一写锁。** 内核 `commandScope.ts` 统一选择目标、消息收件锁、父子写锁和 Fork 源锁。审批回复、受派任务、普通消息和绑定发送共用相同写入入口。删除旧路由的分支、重复加锁判断及 Fork 类型断言。保留在创建绑定时跳过父级查询、已有目标不得反向加锁的约束。源码 +184/−287，测试 +43/−17。用实际写入器让绑定消息和元数据续写争用同一收件锁，验证等待父级时不会越序。

**K6 原生交互和压缩。** 会话桥不再创建时间线条目。提交层统一生成交互请求、节点和条目，压缩用量补充只更新条目。适配器序号用于流顺序，持久位置由日志分配。首轮两个新用例误把前者当成数据库位置，现检查第一条记录位置为 1，后续更新与日志回放保留这一位置。源码 +508/−399，测试 +469/−118。

复核发现同一 Run 的旧 Turn 可以送入交互，子线程压缩和交互记录未进入终态追踪。改为匹配当前根 Turn 和 ProviderThread，根请求提交时校验活动 Attempt；只有已提交的记录进入追踪。事务内拒绝迟到的取消或过期写覆盖已有答复、节点与条目。独立复审通过。完整子线程中断后跨进程移交仍为 `NOT_VERIFIED`。

主区联验 `pnpm --dir apps/server exec vp test run --maxWorkers 2 ProviderEventIngestor.test EventSink.test agentRuntimeBridge.test RunExecutionService.test runContentStream.test ProviderSessionManager.test assistantStreaming.test ThreadCommandExecutor.test dispatchPlan.test Orchestrator.receipt-race Orchestrator.control-reads policyLookupRetry.integration forkControl.test fork.test WorkerTaskQuery nativeBindingControl runtimeLayer.lifecycleQueue`，16 文件 372 项通过。收紧两条函数长度预算。

真实 Pi 复跑 `pnpm --dir apps/server exec vp test run --maxWorkers 2 executionPermit.integration piProductionDriver.integration piSteerReturn.integration piStrictFork.integration piIdleCompaction.integration piCompatibility.integration piCurrentRequestSource.integration piBundledConversation.integration`，首次 46 项通过、1 项失败、1 项跳过。压缩等待仍在查旧时间线，改为等待原生开始事件，未延长超时。嵌套工具也按原生开始和结束事件检查父子关系、错误和中断。用同一命令筛选 `piProductionDriver.integration piCompatibility.integration`，2 文件 23 项通过。未设置 `EXODUS_TEST_DO_IT_PI`，原先跳过的独立包用例未验。

## 已确认

- **库结构直接改单一基线。** 不保留现有开发数据库和旧备份。K0 已把原先 27 条清单折入 `1_ExodusV010`，并更换 `RELEASE_APPLICATION_ID` 为 `EX02`（`0x45583032`）。之后各卡的表结构变更直接写进该基线，不再追加迁移。格式守卫只比对 `application_id` 与迁移记录的编号和名称，不比对表结构；EX01 库与旧备份一律按不兼容拒绝，不静默改写。架构 §5 已改为实测状态。用户外部项目文件与凭据文件仍不触碰。
- **移动端同批迁移。** 移动端现在消费 `deriveThreadQueueWorkflowState` 等引擎投影，K7 与 Web 一起改读领域投影，不为移动端保留双投影。移动端改动按[移动端验证](../../.agents/skills/test-exodus-mobile/SKILL.md)取证，原生设备未跑时记 `NOT_VERIFIED`。

## K0 消费者清单

盘点基于本卡工作树、结构图 AST 边与 `apps/server/src` 源码扫描。测试与 client-runtime 不计入引擎导入守卫。标 **FACT** 的为本次实测；标 **ASSUMPTION** 的为归属判断。

### 引擎入口与域外调用者

结构守卫 `no-engine-imports-outside-engine` 实测 **112** 个生产文件、**283** 条 import 边（FACT；含 `apps/server/scripts/migrate-dev-db.ts`。基线表写的 103/约 265 是更早提交上的计数）。按调用域：transport 56、conversation 19、composition 17、execution 9、work 5、workflow 4、bot 1、scripts 1。

| 入口（引擎内）                                                                                                                                       | 域外调用者（按域）                                                  | 当前状态所有者                      | 目标卡                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------- | --------------------------- |
| `ThreadManagementService`（60 导入）                                                                                                                 | transport 40、conversation 9、composition 5、work 4、bot、execution | 引擎线程命令/队列                   | **K4**                      |
| `Orchestrator`、`ThreadCommandExecutor`、`ThreadLaunchService`                                                                                       | composition、conversation、transport                                | 引擎编排与启动                      | **K4**                      |
| `EventSink`、`EventStore`、`ProviderEventIngestor`                                                                                                   | composition、conversation、bot、transport、execution                | 引擎提交扇出；产品另有独立事件写入  | **K1**                      |
| `CommandReceiptStore`                                                                                                                                | composition、conversation、execution                                | 引擎回执表                          | **K2**                      |
| `EffectOutbox`、`outboxEffectHandlers`、`EffectWorker`、`EffectExecutor`                                                                             | composition、conversation、execution                                | 引擎 outbox                         | **K3**                      |
| `ProviderRuntimeRecoveryService`、`RestartBackgroundNote`、`UsageLimitRecoveryWorker`、`ProviderContinuationService`                                 | composition、transport                                              | 引擎重启恢复                        | **K3**                      |
| `workReconciler` 所读 subagent 投影、`DelegatedTaskQuestionReactor`、`runtimeRequests`                                                               | work、composition                                                   | 引擎 Worker 投影 + 产品 WorkAttempt | **K5**                      |
| `ProviderSessionManager`、`ProviderAdapterRegistry`、`providerRuntimeTypes`                                                                          | composition、bot、execution、transport                              | 引擎会话/运行时适配                 | **K6**                      |
| `ProjectionStore`（25）、`ProjectionMaintenance`、`WireProjection`、`ThreadSearch`、timeline/shell 流                                                | composition、transport、conversation、scripts、bot、execution       | 引擎影子投影                        | **K7**                      |
| `CheckpointStore`/`Capture`/`Rollback`/`DiffQuery`、`ThreadIssueService`、`WorktreeBranchSync`、`ThreadPullRequestService`、`PullRequestSyncReactor` | composition、transport                                              | 引擎内编码能力                      | **K8**                      |
| `runtimeLayer.ts`（38 处引擎导入）                                                                                                                   | composition                                                         | 共享装配                            | 随各卡拆；**K9** 删引擎时清 |

其余约 40 个只被 composition/transport 引用的执行细节（结算、标题、删除、策略、错误类型等）随 **K4** 内核切面一起迁走，不单开卡（ASSUMPTION）。

### `orchestration_*` 裸 SQL（引擎 / transport / 迁移之外）

`no-orchestration-sql-outside-engine` 实测 **73** 个 `apps/server/src` 文件（FACT；与基线表一致）。按域：conversation 26、work 10、execution 9、composition 5、workspace 4、bot 3、content 3、host 3、source 3、access 2、observation 2、platform 2、protocol 1。

完整路径记在 `scripts/ci/repository-structure-policy.json` 的 `contentGuards.no-orchestration-sql-outside-engine.allowedFiles`。

### `orchestration_events` 写入者

FACT，生产 `INSERT`/`UPDATE` 共 **6** 处（计划写 4 INSERT + 1 UPDATE；多出 `resourceAdmission` 的 `INSERT OR IGNORE`）：

| 模块                                                   | 操作             | 目标卡 |
| ------------------------------------------------------ | ---------------- | ------ |
| `platform/sqlite/DomainEvents.ts`                      | INSERT           | K1     |
| `platform/sqlite/OrchestrationEventStore.ts`           | INSERT ×2        | K1     |
| `observation/truth/observationStore.ts`                | INSERT           | K1     |
| `observation/awareness/observationProjectionStream.ts` | INSERT           | K1     |
| `host/admission/resourceAdmission.ts`                  | INSERT OR IGNORE | K1     |
| `bot/lifecycle/deletionResources.ts`                   | UPDATE           | K1     |

### K4 切换顺序与回退点（建议）

1. 先完成 **K1–K3**（单一事件、回执、outbox/恢复），内核不要再写入 `orchestration_*`。
2. 由内核统一接管 binding FIFO 的认领、终态推进、发送前补推进、插话唤醒、停止与暂停。共享锁和回执不可分批交给不同写入者。
3. 先切有稳定命令身份的 Work origin notice，再按 **Main → Room → Fork** 切业务消费者及对应 transport 入口。逐项核对恢复、维护、Workflow、Bot 删除的依赖。旧读投影保留至 K7。
4. **回退点在写权转移前。** 新内核一旦写入 Run、消息或队列，回退必须同时还原相应状态与实现。不能只把单个消费者接回旧引擎，也不能双跑。引擎目录在 K9 删除。

ASSUMPTION：Main 先于 Room/Fork，因为 Room 投递与 Fork 切点都依赖 Main binding FIFO 与 Run 顺序已经由内核拥有。

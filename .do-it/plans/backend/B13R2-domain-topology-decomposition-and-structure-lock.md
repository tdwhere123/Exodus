# B13R2 — 三层统一领域拓扑、核心单体拆解与全仓结构守卫锁死

| 状态 | 依赖  | 实现                                                                         | 评审                                                           |
| ---- | ----- | ---------------------------------------------------------------------------- | -------------------------------------------------------------- |
| done | B13R1 | Grok（纯机械搬迁与导出迁移）+ Sol + AGY2/AGY1 Hydrogen（核心拆解与守卫升级） | 双评审（Astra 拓扑与依赖红线 + Neon 简洁度与去旧壳）+ 串行终验 |

**规范**：[product](../../specs/product.md) §1–§2、D24–D28；[architecture](../../specs/architecture.md) §1–§12；[`AGENTS.md`](../../../AGENTS.md)（结构、导出与大小预算）；[`B13R1`](B13R1-protocol-environment-and-extension-seams.md)（前置完成协议、环境吸收与依赖反置）。

## 目标

在 `B13R1` 彻底理顺协议与依赖方向后，一次性重整 `packages/contracts`、`packages/client-runtime`、`apps/server` 及对应 `test/` 镜像目录：

- 撤掉三层中的 `exodus/` 产品壳，按 **12+2 个跨层统一领域前缀**对齐，使 `rg --files | rg '/<domain>/<subdomain>/'` 在契约、服务端、客户端运行时与测试树中一眼贯通；
- 解决大文件、零散文件与扁平目录（如服务端 13 个 ≥12 兄弟目录、客户端运行时 113 文件扁平 `state/`、契约层 >1,000 行巨型文件与运行逻辑混入）；
- 升级 `scripts/ci/check-repository-structure.mjs` 与 `repository-structure-policy.json`，用全覆盖 11 级服务端 DAG、`no-target-imports-legacy`、`no-direct-concrete-driver-imports`、递归目录前缀守卫与 merge-base 棘轮永久锁死新架构。

## 范围内（目录统一、单体拆解、驱动归属与 CI 守卫升级）

### 1. 跨层统一领域拓扑与纯机械搬迁（W1，纯机械提交与语义改动严格隔离）

- **同步规范与写域文档**：在搬迁启动同批次同步更新 `AGENTS.md`、`.do-it/specs/architecture.md`（纳入七条基本架构边界：Bot≠Runtime、Bot≠Conversation、Observation≠Automation、Persona≠Alaya、Work≠Orchestration、Orchestration≠Host、Resource≠Presentation，以及「环境统一、经验独立」「统一执行原语而非业务状态机」原则）与后续卡（`B15`、`B16`、`B17`、`F0R`）的目录路径约定，消除两套路径规范冲突。
- **Monorepo 扩展包分组（选项 A + 外部连接器逻辑分组）**：
  - `packages/observation-core/`：纯端口细腰包（`EnvironmentSourceDefinition`、`ObservationCollectorDriver`、`ObservationFactSink`、`ObservationTruthQuery`、`ObservationChangeFeed`），零 `apps/server` 依赖；
  - `packages/connectors/*`（在 `pnpm-workspace.yaml` 纳入，避免顶层 `packages/` 平铺爆炸）：放**外部连接器**（`webhook`、`pull-request`、`issue`，未来平级扩展 `email`/`news`/`calendar`/`rss`/`iot`），专管不可信外部世界监听、验签、限流与远端游标；
  - **内部/本机传感**保留在 `apps/server/src/host/perception/`（OS/cgroup 实时采样内存快车道、物理资源关键跃迁、本地单调时钟 Schedule、未来本地文件变化），与外部连接器维护逻辑彻底分离，但通过同一 `@exodus/observation-core` `ObservationFactSink` 端口单向写入。
- **三层统一领域目录树**（只在有真实实现时建子目录，禁止空目录壳；`test/<domain>/<subdomain>` 镜像 `src`，跨域旅程归 `test/integration`，共享夹具归 `test/testkit`）：

| 三层共用领域前缀 | 稳定子域（按需创建）                                                                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host/`          | `identity`、`connection`（原 `environment/`、配对/Relay/云链路/Peer 连接监管）、`settings`、`perception`（本机高频采样/关键跃迁/本地时钟 Schedule）、`admission`、`diagnostics`        |
| `access/`        | `session`、`project-grants`、`disclosure`、`secrets`、`tool-policy`                                                                                                                    |
| `source/`        | `catalog`、`reader`、`experience`                                                                                                                                                      |
| `bot/`           | `identity`、`persona`、`readiness`、`lifecycle`（通过注入的生命周期参与口解耦高层停机）、`presence`                                                                                    |
| `conversation/`  | `main`、`room`、`fork`、`segment`、`chapter`、`timeline`、`handoff`（`B16` 将在此增 `read-cursor`）                                                                                    |
| `execution/`     | `binding`、`engine`（保留内部 12 级无环 DAG）、`provider`、`context`、`recovery`、`usage`                                                                                              |
| `work/`          | `item`、`attempt`、`result`（单次工作目标与独立 Worker，被 `conversation/` 与 `automation/` 共用）                                                                                     |
| `observation/`   | `subscription`、`fact-sink`、`truth`（状态快照/基线/正式事件/游标 CAS/覆盖/缺口/关联）、`feed`（持久游标 `ChangeFeed`）、`awareness`（收件箱与动态）；**零连接器依赖、不观察内部对话** |
| `automation/`    | `rule`、`grant`、`proposal`、`delivery`（持独立游标消费 `observation/feed`，派发 `work/` 或 `workflow/`）                                                                              |
| `workflow/`      | `definition`、`run`、`step`、`signal`（核心确定性多步引擎）                                                                                                                            |
| `workspace/`     | `project`、`files`、`source-control/{git,forge,pull-request,issue}`、`terminal`、`preview`、`device`（主动操作与写入协调）                                                             |
| `content/`       | `rich`、`artifact`、`attachment`、`media`（含语音，独立于编程项目）                                                                                                                    |
| `protocol/`      | `identity`、`command`、`projection`、`resource-ref`（仅放跨域线协议与投影组合，禁放业务实现）                                                                                          |
| `legacy-ade/`    | 仍有登记活消费者的原生线程配置/控制/投递/专属投影（以 `F1i`/`B17` 为退出条件）                                                                                                         |

- **各包精确根差异**：
  - `packages/contracts/src/`：上表 12+2 领域，专职 wire schema；
  - `packages/client-runtime/src/`：上表 12+2 领域 + `transport/rpc`，领域内放命令、查询、follower、selector；
  - `apps/server/src/`：上表 12+2 领域 + `platform/{process,filesystem,clock,sqlite}` + `transport/{ws,http,mcp,cli}` + `composition/{runtime,startup,drivers,connectors,legacy}`（SQLite 连接与事务原语归 `platform/sqlite`，领域 SQL 随写入权威，DDL 注册与总装配归 `composition/`；`composition/connectors` 分别把外部 `packages/connectors/*` 与内部 `host/perception` 挂接到 `observation/fact-sink`；启动入口可迁入 `composition/` 并同步 package manifest）。
- **显式领域包出口（零私建 barrel、零 wildcard 透传）**：
  - `packages/contracts` 与 `packages/client-runtime` 显式导出 12 个领域 subpath（`./{host,access,source,bot,conversation,execution,work,observation,automation,workflow,workspace,content}`）、`./protocol/{command,projection,resource-ref,identity}` 与必要的显式二级公开子路径（如 `./workspace/source-control`、`./conversation/timeline`、`@exodus/client-runtime/host/connection`）；
  - 为 `apps/mobile`（当前静态引用 142 个 `client-runtime` 子路径）及尚未切换 `F1i` 的 `apps/web` 登记最小 `./legacy-ade/<capability>` 清单；逐域迁移 `apps/web`、`apps/mobile`、`apps/desktop` 活调用方后，删除 `contracts` 根总桶、`./exodus` 总桶与 0 消费者死导出。

### 2. 多权威单体拆解、平铺目录收敛与扩展归属清理（W2）

- **高优先级必拆（多权威混杂核心）**：
  - 服务端运行时与执行：`ProviderTurnStartService`（按「冻结输入 / 取得许可 / 真正提交 / 确认采纳 / 超时与失败结算」拆 phase）、`ProviderSessionManager`（进程注册与启停 / 空闲回收 / 事件泵）、`RunExecutionService`（流摄取 / 终态事件合成）、`EffectWorker`（拆开 `EffectExecutor` 与 daemon `EffectWorker`）、`ProviderRuntimeRecoveryService`（纯决策规则 vs 事务协调）、`ThreadManagementService`（查询 vs 命令等待）、`ThreadLaunchService`（worktree 准备 vs 调度）、`ScheduledTaskService`（剥离 webhook 入口与队列，明确隔离 B17 存量）、`server.ts`（将 ~450 行运行时状态与云链路协调 fiber 移至 `composition/startup` 与 `host/connection`，保留纯装配根）；
  - 契约层大文件与去运行逻辑：按消息族/读写/能力拆解 `settings`、`ipc`、`relay`、`environmentHttp`、`pullRequest`、`previewAutomation`、`server`、`orchestratorMcp`；实现声明式 `RICH_UI_COMPONENT_SPECS`（派生 wire 联合，保留结构解码与硬限制，将内容安全/引用提取/写入/动作 continuation 下沉至服务端、共用纯解析下沉至 `shared`）；将时间线 opaque cursor 编解码移至服务端查询服务、Main 展示 selector 移至 `client-runtime`；
  - 客户端运行时 `state/` 113 文件清零：按领域迁入对应目录，原 44 个 `thread*` 文件逐项分流至正式 `conversation/`、`execution/` 或 `legacy-ade/`；清零 `client-runtime` 残留 2 条 type cycles。
- **服务端 ≥12 兄弟扁平目录语义分层**：在目标领域树中按真实子域/阶段拆分原 `cli/`、`cloud/`、`device/`、`auth/`、`pullRequest/`、`vcs/`、`workflows/`、`mcp/`、`project/`、`persistence/`、`preview/`、`speech/`、`workspace/`、`observability/`，严禁使用 `utils`/`helpers`/`misc`/`common`。
- **驱动归属收敛（不建空四件套）**：复用 `IssueTrackerRegistry.fromTrackers` 与 `secret-provider-definitions`，把 Linear URL 解析（`client-runtime`）与 1Password 表单特例（`apps/web`）收进浏览器安全的 definition 包，宿主机 `composition/drivers` 负责注册具体 driver 并拒绝重复 kind；彻底消除浏览器/前端对服务端具体驱动（`/server/`、`secret-provider-onepassword`）的直接导入。
- **纯 ADE 巨型文件按触点克制拆分**：对 `PullRequestService`、`GitManager`、`GitVcsDriverCore`、`ServerBrowser`、`terminal/Manager`、`DeviceService`，**只抽离正式 collector/物理准入/线程绑定所需的共享只读与窄边界接口**，剩余内聚代码继续受 size ratchet 约束，不因行数本身触发高风险重造。
- **B17 存量显式清单化**：把保留给 `F1i` 前旧 UI 的 native schedule / PR watch / thread 控制归入 `legacy-ade/` 并写入消费者清单，确保与四类 Exodus binding 零交叉。

### 3. 全仓 11 级服务端 DAG 与 CI 结构守卫升级（W3）

- **升级 `scripts/ci/check-repository-structure.mjs` 与 `scripts/ci/repository-structure-policy.json`**（同时改检查器代码与 JSON 策略）：
  1. **递归允许目录前缀 + 根文件清单**：修复当前 `rootFileAllowlists` 仅做精确目录匹配的盲区，对 `contracts` / `client-runtime` / `server` 的 `src/` 与 `test/` 启用递归允许目录前缀检查，拒绝未归属散落目录，保留域内正常新增文件自由；
  2. **服务端全覆盖 11 级 `directoryRanks`**（`requireAllFilesAssigned: true`、`checkTypeEdges: true`、`forbidSameRankCrossBucket: true`、`allowedUpwardEdges: []`、`allowedSameRankEdges: []`、`allowedExternalImports: []`，并保留文件级 SCC 检查捕获桶内环与 `execution/engine` 内部 12 级细粒度 DAG）：
     - Rank 0：`platform/`
     - Rank 1：`protocol/`
     - Rank 2：`host/`、`access/`
     - Rank 3：`workspace/`、`source/`、`content/`
     - Rank 4：`execution/`、`observation/`（纯真相层，零连接器/workspace/automation/bot/conversation 依赖）
     - Rank 5：`bot/`、`work/`
     - Rank 6：`conversation/`、`workflow/`
     - Rank 7：`automation/`
     - Rank 8：`legacy-ade/`
     - Rank 9：`transport/`（附加禁止目标 transport 导入 `legacy-ade/`）
     - Rank 10：`composition/`（仅 `composition/legacy` 允许装配登记中的旧能力）
  3. **硬隔离导入守卫**：
     - `no-target-imports-legacy`：同时拦截相对路径、包出口、`import type`、`export ... from` 与动态字面量 `import()`，仅登记旧 UI 与 `composition/legacy` 可跨边界；
     - `no-direct-concrete-driver-imports`：仅放行驱动本包、显式 definitions / `composition/drivers` 与受限测试装配点，并禁止浏览器侧导入任何 `/server/` 子路径；
     - 目标三包 `privateBarrels` 归零（manifest 声明的公开 entrypoint 独立识别）。
  4. **防绕过 merge-base 棘轮与反例夹具**：将新规则配置本身纳入 merge-base 棘轮，防止通过删规则、缩扫描根或搬文件绕过既有 size ratchet；补充反例单测夹具（未归属目录、类型导入 legacy、经 barrel 引入具体 driver、复制 RPC tag、缺权限声明、孤立出口、搬移掩盖 size ratchet）。

## 范围外

- 新增 `B15` / `B16` 业务功能（本卡完成后立即解锁 [`B15`](B15-worker-dispatch-semantics.md)、[`B16`](B16-conversation-read-cursor.md) 与以 F0 定稿为前置的 [`F0R1`](../frontend/F0R1-space-and-visual-foundation.md)）。
- 彻底重写 `GitVcsDriverCore`、`ServerBrowser`、`terminal/Manager`、`DeviceService` 等纯 ADE 内聚核心。
- Web 界面重构与视觉设计（`F0R–F2`）及移动端原生架构重构（保留 `legacy-ade/` 出口确保 `apps/mobile` 持续编译通过）。

## 写入范围

- `packages/contracts/{src,test,package.json}`、`packages/client-runtime/{src,test,package.json}`、`packages/shared/{src,test,package.json}`、`packages/observation-core/`、`packages/connectors/*`、`packages/secret-provider-definitions/`、`apps/server/{src,test,package.json}`、`pnpm-workspace.yaml`。
- 活消费者导入同步：`apps/web/src/`、`apps/mobile/src/`、`apps/desktop/src/`（机械导入迁徙与最小适配）。
- 结构检查器与策略：`scripts/ci/check-repository-structure.mjs`、`scripts/ci/structureRules.mjs`、`scripts/ci/repository-structure-policy.json` 及对应测试夹具。
- 文档同步：`AGENTS.md`、`.do-it/specs/architecture.md`、`docs/handbook/fork-baseline.md`、`.do-it/plans/backend/{B15,B16,B17}-*.md`、`.do-it/plans/frontend/F0R{1,2}-*.md`。
- **单写者共享文件**：各包 `package.json`（`exports`）、`scripts/ci/repository-structure-policy.json`、`apps/server/src/composition/`。

## 分片与执行计划（顺序波次为主，纯搬迁与语义改动分提交）

| 波次   | 目标与交付                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 建议模型                                                                                           | 独占写域 / 单写者注意                                                | 自绿与验收焦点                                                                                                                                                          |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **W1** | 同步规范与卡片目标树；逐域纯机械搬迁 `contracts` / `client-runtime` / `server` 的 `src/` 与 `test/` 镜像、切换显式领域 `exports`、迁移 `web`/`mobile`/`desktop` 活导入、删除旧根桶与 `./exodus` 总桶                                                                                                                                                                                                                                                                                    | Grok（纯机械搬迁与 codemod）+ AGY2 Hydrogen（exports 校验与复杂导入收口）                          | **纯移动单独提交**，零语义改动混杂；单写者：`package.json` `exports` | `pnpm typecheck`、`pnpm build`、`pnpm run knip:check:files && pnpm run knip:check:exports` 全绿                                                                         |
| **W2** | 拆解核心多权威单体（`ProviderTurnStartService`、`ProviderSessionManager`、`RunExecutionService`、`EffectWorker`、`ProviderRuntimeRecoveryService`、`ThreadManagementService`、`ThreadLaunchService`、`ScheduledTaskService`、`server.ts`）；拆 contracts 大文件并完成 `RICH_UI_COMPONENT_SPECS` / cursor / selector 归属；清空 `client-runtime/src/state/` 113 文件与 2 条 type cycles；收敛 issue/secret definitions；对纯 ADE 巨型文件仅做触点只读抽离；落盘 `legacy-ade/` 消费者清单 | Sol（执行引擎/会话/恢复核心拆解）+ AGY2/AGY1 Hydrogen（contracts/client-runtime/definitions 拆解） | 单写者：`composition/`、`package.json`                               | 目标域零 >800 行多权威文件、零平铺目录超限、受影响包定向测试与核心红线全绿                                                                                              |
| **W3** | 升级 `check-repository-structure.mjs` 与 `repository-structure-policy.json`（递归允许前缀、11 级全覆盖 server DAG、0 MCP 例外、`no-target-imports-legacy`、`no-direct-concrete-driver-imports`、0 private barrels、merge-base 棘轮 + 反例夹具）；在同一集成 SHA 上执行串行全量/跨层验证                                                                                                                                                                                                 | Sol（检查器逻辑与反例夹具）+ Grok（同一 SHA 串行终验跑批）                                         | 单写者：`scripts/ci/*`                                               | 结构守卫 0 errors + 反例夹具全过；同一 SHA 串行跑 `typecheck`、`lint`、`build`、`knip`、受影响包测试、SQLite/WS/Pi 本地端点跨层旅程、`test:resource-monitor` 与隔离启动 |

## 关键事实与落点

- 服务端现有 43 顶层目录 + 28 `exodus/` 子目录、13 个 ≥12 兄弟平铺目录、`exodus ↔ orchestration-v2`（52 vs 45 边）、`host/` 底层原语与顶层装配混居；客户端运行时 `state/` 113 扁平文件、`apps/mobile` 静态消费 142/164 导出；契约层 8 个 >1,000 行文件与 474 行 `rich-content/validation.ts`。
- `scripts/ci/check-repository-structure.mjs:263` 当前 `rootFileAllowlists` 只做精确目录匹配，必须先扩展检查器逻辑再写 JSON 策略；`scripts/ci/structureRules.mjs:94` 的 `directoryRanks` 按前缀首次匹配，根桶必须互不重叠，`execution/engine/` 用独立子树 rank 规则保留 12 级内部 DAG。
- `bot/lifecycle/` 位于 Rank 5，不得静态向上导入 `conversation/`（Rank 6）或 `automation/`（Rank 7），须沿用窄生命周期参与口由 `composition/` 装配。

## 验收

- **结构铁律**：`pnpm check:structure` 零错误、零 upward/same-rank 边、零 `orchestration-v2 → mcp` 例外、三目标包零 private barrels、全部新增反例夹具验证通过；`rg --files | rg '/observation/'` 等领域前缀在三层源码及 `test/` 镜像一致可检索。
- **同一最终集成 SHA 串行终验**：依次跑通 `pnpm check:structure`、`pnpm typecheck`、`pnpm lint`、`pnpm build`、`pnpm run knip:check:files && pnpm run knip:check:exports`、`pnpm run test:resource-monitor`、跨层 SQLite/WS/Pi 本地端点旅程测试与隔离启动脚本，并如实分项报告实测项与未测平台（如移动端原生运行时）。
- **双评审收口**：Astra（依赖方向、DAG、事务/隔离边界与结构检查器防绕过）+ Neon（简洁度、无多余抽象、无假占位、旧壳/死导出清零）。完成后解锁 `B15`、`B16`（及满足 F0 前置的 `F0R`）。

## 完成记录

- **提交范围与基线**：`1e73c1b7..ce75cef9` + 本收口提交（基于 `B13R1` 收口基线 `5a27c50a` / `22460ddb` 在本地 `main` 完成，零远程推送）。
- **统一拓扑与架构锁死**：
  - 全仓三层统一为 **12+2 跨层领域前缀**（`host`、`access`、`source`、`bot`、`conversation`、`execution`、`work`、`observation`、`automation`、`workflow`、`workspace`、`content`、`protocol`、`legacy-ade`）+ 服务端 `platform/`、`transport/`、`composition/` 及对应 `test/<domain>/` 镜像；彻底撤除 `exodus/` 产品壳与 `packages/client-runtime/src/state/`（113 文件）残余，消除根总桶与私有 barrel，全部改为显式子路径导出（`packages/contracts` 23 项、`packages/client-runtime` 30 项，`forbidWildcardExports: true`）。
  - 核心单体拆解均收口至 `<800L`：`server.ts`（141L）、`runtimeLayer.ts`（761L）、`serverDependencies.ts`（727L）、`workAdmission.ts`（779L）、`workStore.ts`（724L）、`ScheduledTaskService`（按 `schedule/` 与 `webhook/` 拆出 8 份子模块）、`execution/engine/` 分阶段拆解、`contracts` 大文件拆分与声明式 `RICH_UI_COMPONENT_SPECS` / cursor / selector 归属整理，以及 `client-runtime` 残留 type cycles 清零（`0` 条）。
  - 零例外结构硬锁（`policyBaseline: "domain-topology-v2"`）：11 级 `server-domain-dag`（`0` 例外）、内部 11 级 `execution-engine-dag`（`0` 例外——注：原 `orchestration-v2-dag` Rank 11 `transport/` 提升为外层 `server-domain-dag` Rank 9，语义严格等价且更强）、`no-direct-concrete-driver-imports`（`0` 例外，`allowSamePackageSelfImport: true`）、`no-browser-server-subpaths`（`0` 例外）、`no-target-imports-legacy`（服务端内部零跨边，仅余 8 条归属 `B17` 的 `ScheduledTask` 契约桥接）、6 作用域 `cycles`（runtime + type 均 `0` 环）、6 处目标树递归 `rootFileAllowlists`，以及在 `structureRatchet.mjs` 中代码锁死的一次性 `v1 -> domain-topology-v2` merge-base 迁移校验（含规范秩分配、目标根前缀、`testkitIsolation` 覆盖与 `v2 -> v2` 防空置守卫）。
- **双评审与修复闭环**：
  - Round 1（Astra + Neon 双评审）定位并修复：`ProviderInstanceRegistryHydration` 中 `SecretResolver` 延迟求值/memoization 顺序、`SettingsDriverMetadataRef` 在 `serverSettings`/`settingsSecrets`/WS 配置脱敏中的完整接线、5 处残留纯重导出垫片与死壳 `ProviderUsageLimitsIngestion.ts` 删除、`WebhookObservationConnector` 生产运行时挂载与测试夹具补齐（`53f963c2`），以及 `structureRatchet.mjs` / `structureRules.mjs` 守卫加固（`3f18328a`、`ce75cef9`）。
  - Round 2 复审：Neon 对 `ce75cef9` 给出 **`APPROVE`**；Astra 核验全部运行时/驱动/环/manifest 修复后指出最后 2 项 `structureRatchet.mjs` 收口加固（`v1 -> v2` 规范秩/允许前缀钉死、`testkitIsolation` 生产根与匹配器棘轮覆盖），均在本收口提交关闭并附定向反例单测。
- **验证记录（`ce75cef9` 同 SHA 验证，本收口提交后于本地 `main` 复核）**：
  - `check:structure`（默认、`--base-ref 5a27c50a`、`--base-ref 70db87b7`）：PASS（`errors=0 staleRatchets=0`），`check-repository-structure.test.ts`：PASS，`pnpm lint`：PASS（0 errors），`typecheck`：PASS（32/32 workspaces），`knip:check:files` 与 `knip:check:exports`：PASS（26 workspaces 0 issues），`@exodus/web` + `@exodus/server` `build`：PASS，`verify-isolated-coexistence.ts`：PASS，`test:perf:v2-wire`：PASS（16/16 文件、310/310 用例），`test:resource-monitor`：PASS（20/20），以及实边界运行时/legacy/hydration/settings/observation 定向回归全绿。
  - **`NOT_VERIFIED`**：Playwright Web 浏览器 E2E、原生 iOS/Android 运行时、Electron/SEA 桌面打包、Windows/macOS 宿主，以及真实第三方 Forge OAuth 线上端点。

# E00 — 底座版本锁定、工作区脚手架与前后端共享契约

**状态：待执行（首张启动前置卡）。**
本卡拥有项目从 0 到可并行编码的地基：锁定可复现的 `DSH` 与 `Alaya` 上游版本，建立仓库 monorepo 结构、`.gitignore`、`docs/handbook/`、Provider-free/User-data-free 测试隔离守卫、第三方许可证核查门禁（`NOTICE`），以及前后端唯一共用的领域类型、RPC 命令/回执与事件订阅契约（含可替换 Mock / Live 数据端口边界）。

全局硬约束与推进顺序归 [`README.md`](README.md)；架构权威归 [`../specs/core-architecture.md`](../specs/core-architecture.md) §2–3、§10；并行开发边界归 [`../specs/overview.md`](../specs/overview.md) §4。

## 1. 为什么必须最先收口本卡（防走偏前提）

- 若不先锁定单一 `DSH` 与 `Alaya` 版本并明确包引入方式，前端（`E05`–`E07`）与后端（`E01`–`E04`）会各自照着历史散落提交（`fcc0ad462`、`e8f7b93`、`master` 动态链接、`Alaya 6d148de` vs 本地 `469e1908d`）猜接口，导致合拢时大面积返工。
- 若前后端没有唯一共享的 TypeScript 契约叶包（`protocol` / `contracts`），前端写 UI 时会在组件里自造状态枚举或硬编码 Mock，后端写插件时又发明另一套字段，违背“一个事实只有一个语义权威”的准则。
- 本卡**只建骨架与业务差异契约**，严禁把“读完整个 DSH 源码仓库”做成阻塞前后端开工的漫长审计。

## 2. 防走偏红线（Anti-drift guardrails）

- **不继承旧仓库包布局：** 严禁恢复 `5c4fd02` 清空前的 `apps/runtime/src/pi`、`apps/desktop` 自建 Electron 进程桥或 `evidence/g1` 校验目录；部署与打包形态服从选定 `DSH` 原生 Web / Host 运行组合，不额外引入微服务、第二个 Host 或外部消息队列。
- **契约只覆盖 Exodus 业务增量：** `Main` / `Fork` / `Worker` 的原生会话消息流、Tool Call 事件、Provider 目录优先直接复用/透传 `DSH` 原生类型；共享契约包只定义 `DSH` 缺失的持久 `Bot`、`Room`、`SessionBinding`、`WorkItem`/`Attempt`、`Delivery`、可信主体/受众范围、`ContextSnapshot` 与统一业务状态枚举。
- **Mock 适配器在端口层而非组件层：** 提供一套实现相同 `ExodusClientPort` 的内存/夹具模拟适配器供 `E05`–`E07` 先行开发，所有模拟响应必须携带显式 `dataSource: "mock_unwired"` 标记，以便 UI 渲染未接线提示并在 `E08` 静态检查清零。
- **`.do-it/` 本地隔离：** `.gitignore` 必须忽略 `.do-it/`、`.worktrees/`、`.codegraph/`、`node_modules/`、`dist/`、`var/`、`data/`、`*.db*`、`.env*`（保留 `.env.example`）；任何构建脚本或运行时测试不得读取 `.do-it/` 内文件。

## 3. 上游接线核定项（初始均为 `NOT_VERIFIED`）

1. **`DSH` 发行/源码引入方式与固定提交：**
   - 核实 `deepseek-harness` 在本机/团队环境中的标准获取方式（Git submodule / vendor workspace / 锁定 commit tarball / npm registry 私有或公开包），选定单一 commit SHA 并记录包集合（`agent-loop`、`session`、`session-controller`、`cordis` Host 插件机制、`ui-chat`、`ui-conversation`、`ui-tool`、`ui-sidebar-*`、`ui-settings-*`、`token-meter`）。
   - 核实 `DSH` 要求的 `Node.js` 与 `pnpm` engines 版本，保持与工作区严格一致，不得为迁就旧环境降低上游 engines。
2. **`Alaya` 接入版本与包/守护进程边界：**
   - 对照同级仓库 `/home/tdwhere/vibe/Do-SOUL-Alaya`（当前 `main` 或稳定 tag）锁定 `@do-soul/alaya-protocol` 与 daemon/MCP 调用边界，记录精确 commit SHA 与协议版本号，禁止跨版本混用私有内部路径。
3. **测试隔离底座：**
   - 建立测试启动守卫（参考 Alaya `provider-free` 思路）：单元测试与本地集成测试默认拦截外网 HTTP/HTTPS 模型请求（仅放行本测试自建的本地 loopback 端口/Unix socket），强制将 `HOME` / 配置目录 / SQLite 路径指向临时沙箱目录，严禁触碰真实 `~/.codex`、`~/.claude` 或 `.env`。

## 4. 核心共享契约范围（唯一叶包，仅依赖 `zod` 与必要上游基础类型）

在共享契约包（例如 `packages/protocol`）中一次性立住以下不可混同的类型边界：

- **显式品牌化身份（Branded IDs）：**
  `BotId`、`RoomId`、`RoomMessageId`、`RoomSeq`、`WorkItemId`、`AttemptId`、`BindingId`、`DshSessionId`、`DeliveryId`、`RequestId`、`ActionId`、`SourceRef`、`ImportBatchId`、`ContextSnapshotId`、`EventCursor`。编译期阻止将 `DshSessionId` 当作 `BotId` 或将 `AttemptId` 当作 `WorkItemId` 传参。
- **四类 `SessionBinding` 判别联合：**
  - `bot_main`（`botId` + 唯一 `DirectTimeline`）
  - `room_member`（`roomId` + `botId`）
  - `bot_fork`（`botId` + `parentBindingId` + 闭合切点 `cutPointRef` + `workItemId?`）
  - `ephemeral_worker`（临时执行 ID + `callerBotId` + `originBindingId` + `workItemId`；固定 `alayaEnabled: false`）
- **全局显式状态与回执枚举：**
  完整编码 [`README.md`](README.md) 状态字典（`sending`、`queued`、`running`、`waiting_user`、`stopped`、`completed`、`zero_memory_formed`、`failed`、`unknown_pending_reconcile`、`model_unavailable`、`mock_unwired`），明确区分 `null` / `undefined` / `[]` 与“用量未知（`usage: { status: "unknown", reason }`）”，禁止用数值 `0` 表示未知用量。
- **请求冻结快照（`FrozenSendSnapshot`）与幂等命令信封：**
  每个写命令携带 `requestId`、目标实体 `expectedVersion`；接受回执携带冻结的 `recipients`、`coordinatorRoleVersion?`、`providerId`/`modelId`/`effort`、`workspaceTarget`/`cwd`、文件引用版本列表。
- **可续读事件流契约（`ExodusEventEnvelope`）：**
  包含单调/唯一 `eventId`、`cursor`、实体类型与 `entityVersion`、来源执行关联；支持断线或实例重启后基于 `cursor` 续读或触发权威快照重同步（`resync_required`）。

## 5. 分步可执行切片

1. **切片 0.1 — 上游定版与工程初始化：** 核定并锁定 `DSH` 与 `Alaya` 版本引用；创建根 `package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`.gitignore`、`NOTICE` 初始模板与代码结构/卫生检查脚本（禁止 `as any`、禁止业务包反向依赖应用层、文件大小预算检查）。
2. **切片 0.2 — `docs/handbook/` 最小权威索引：** 建立 `docs/handbook/README.md`、`invariants.md`、`architecture.md`、`glossary.md` 精简骨架，承接仓库级代码不变量并与 `.do-it/specs/` 对齐职责，避免双份维护。
3. **切片 0.3 — 共享契约叶包（`packages/protocol`）：** 实现上述 Branded IDs、对象 Schema、状态机合法转换表、RPC 命令/查询签名与事件游标契约，编写 Schema 边界单测（覆盖非法组合拒绝、`unknown` 用量保真、ID 混用类型报错）。
4. **切片 0.4 — `ExodusDataPort` 与可替换 Mock 适配器：** 定义前端消费的统一客户端接口及带 `mock_unwired` 标识的确定性内存适配器（覆盖多 Bot、Room、Worker/Fork、排队、异常与空态夹具），确保前端 `E05` 可零阻塞启动，同时提供静态扫描规则识别任何 Mock 绑定点。
5. **切片 0.5 — Provider-free & User-data-free 测试守卫：** 落地 Vitest 全局前置守卫并编写自检用例（主动尝试发起外网请求或读取宿主机 `~/.codex` 必须立即抛错拦截并留下诊断记录）。

## 6. 完成与验收判据（Done means）

- `DSH` 与 `Alaya` 固定版本及引入方式已在仓库配置与 `docs/handbook/architecture.md` 明确落盘，干净环境下 `pnpm install`、`pnpm build`、`pnpm typecheck`、`pnpm test` 一次跑通。
- `.gitignore` 已验证生效，`git status` 不暴露 `.do-it/`、`.worktrees/`、`.codegraph/` 或构建产物；`NOTICE` 与许可证白名单检查脚本可运行。
- `packages/protocol` 零业务层反向依赖，所有核心业务身份、状态字典、冻结快照与事件游标均有 Zod 运行时校验与单测覆盖。
- Provider-free / User-data-free 测试守卫经真实负向探针验证无法绕过。
- `E01`（后端）与 `E05`（前端）可直接依赖 `packages/protocol` 与 `ExodusDataPort` 在各自独立 worktree 中并行开工。

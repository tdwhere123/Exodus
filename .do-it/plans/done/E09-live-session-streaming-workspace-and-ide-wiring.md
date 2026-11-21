# E09 — 实时会话流式/过程投影、受控工作区与五页签 IDE 全栈真接线

**状态：已验收归档（2026-11-21；Wave 1 `c1e10ea` 落盘，全栈收口整合于 `main` `0e6fadd`，并入 [`E11`](E11-end-to-end-zero-mock-closeout-and-ux-signoff.md) 签收）。**

> **已验证边界与诚实 `NOT_VERIFIED` 声明：**
> - 根路径 `/` 自动进 `AppShell`（保留 `#mode=proof` 与 `E00` 兼容性）、`pnpm dev`（`scripts/dev-exodus.mjs`）、`exodusTranscript` 流式增量/`TurnProcessRow`/`ConnectorDock`、`exodus-workspace/*` 五页签只读 IDE 与 `@file`（含路径逃逸/符号链接拒绝）、单 `Bot` `skillFilterPolicy` 运行时过滤（公共 `Worker` 维持独立），以及 `exodus-models/*` + `ConfigurableLlmAdapter` + `ctx.credentials`（`0600` 只写不回传）均已通过真实 `ExodusHost` + Chromium + 本机回环 SSE 网关测试。
> - **`NOT_VERIFIED`（策略性外网豁免）：** 付费外部云端 LLM 端点真实线上联调（已通过本机 `127.0.0.1` 回环 SSE 网关与 DSH `0600` 凭据库验证；按仓库策略不执行付费外网调用）。

本卡负责补齐 **非 Alaya 域的全部 `#mode=live` 前后端断层**：让根入口默认直达真实工作台、提供本地持久化运行入口（`pnpm dev`）、将 `exodusTranscript` 从仅含完结纯文本的最小投影升级为具备真实时间戳/实时流式增量/工具与审批过程折叠（`TurnProcessRow`）/活跃连接器遥测（`ConnectorDock`）的完整原生派生视图、通过独立 `exodus-workspace/*` 受控只读端口彻底打通右侧五页签 IDE（`文件 / 预览 / 更改 / 终端 / PR`）与 Composer `@file` 候选，并落地单 Bot `skillFilterPolicy` 的会话级运行时生效。

## 权威规范与 UI 区域索引

| 职责域 | 权威文档 | 对接边界 |
| --- | --- | --- |
| 原生 Session 与路径权威 | [`core-architecture.md`](../../specs/core-architecture.md) · [`AGENTS.md`](../../../AGENTS.md) | 不复制聊天日志；仅扩展 DSH `SessionProjection` 派生视图；工作区读取严格遵守 `realpath` + `O_NOFOLLOW` 沙箱包含 |
| 中央流式与工具过程 | [`Zone 02`](../../ui-ux/zones/02-center-chat-and-identity.md) · [`Zone 04`](../../ui-ux/zones/04-composer-and-queue.md) | 实时流式追加（不做假打字机）、`TurnProcessRow` 工具折叠与待审批/失败外露、`Preparing` 半截参数零外部副作用 |
| 右栏伴侣与五页签 IDE | [`Zone 03`](../../ui-ux/zones/03-right-panel-and-work-tracks.md) · [`visual-spec.md`](../../ui-ux/visual-spec.md) | `ConnectorDock` 真实工具调用态；五页签 `文件 / 预览 / 更改 / 终端 / PR` 只读安全浏览，绝不修改下方 Composer `cwd`，绝不造假回滚或假 PR |
| Bot Skill 过滤策略 | [`Zone 06`](../../ui-ux/zones/06-profile-memory-and-settings.md) | `Main` / `Room` / `Fork` 执行生效已保存的 `skillFilterPolicy`；公共 `ephemeral_worker` 保持全局 + `cwd` 项目 Skills 不受污染 |

## 分步可执行切片

### 切片 9.1 — 根入口自动挂载正式工作台与本地持久化运行器（`pnpm dev`）

- **`packages/native-client/src/client/index.tsx`**：
  - 当 URL 未显式指定 `#mode=mock` 或 `#mode=proof` 时，通过轻量只读探测 `rpc.call('/api', 'exodus/settings', { args: { request: {} } })` 判断服务端是否挂载 `ExodusHost`：
    - 若已挂载（正常 Exodus 运行态），直接进入 `<LiveWorkspaceRoot />`（`AppShell`），告别裸 `/` 停留在 `Exodus native boundary` 测试壳；
    - 若未挂载（如 `E00` `browser.spec.ts` 仅启动 `bootNativeChain()` 的底层冒烟测试）或显式 `#mode=proof`，无损保留 `<NativeProof />`，确保 `E00` 门禁 100% 绿灯。
- **`scripts/dev-exodus.mjs` + `package.json` (`"dev"`)**：
  - 提供本地持久化开发运行入口（默认存储于 `.local/exodus-dev` 或环境变量 `EXODUS_HOME`，`.local/` 纳入 `.gitignore`），挂载真实 `ExodusHost` + 本地工作区根目录（可配 `EXODUS_WORKSPACE`）+ 浏览器入口，幂等复用既有 SQLite/Sessions 数据而非每次清空临时目录。自动化测试保持 100% Provider-free & User-data-free。

### 切片 9.2 — `exodusTranscript` 实时流式增量、`TurnProcessRow` 与 `ConnectorDock` 真接线

- **`packages/protocol/src/port.ts` + `packages/native-chain/src/transcript-projection.ts`**：
  - 在**严格向后兼容**既有 `messages[].{role, text, sourceKind, sourceRef}` 字段的前提下，扩展派生投影视图（严禁另建持久化聊天表）：
    - 为每条消息记录真实事件时间戳 `createdAt`（替代客户端 `Date.now() - idx * 1000` 伪时间戳）；
    - 派生当前活跃 Turn 的流式文本增量 `streamingTurn`（聚合 `llm/text-delta`，在 `assistant/message` 落盘或 `turn/end` 时原子归零，杜绝双影重复）；
    - 派生按消息/Turn 归属的 `turnProcesses`（聚合 `tool/call`、`tool/result`、`approval/asked`、`turn/start`、`turn/end` 耗时与状态；对流式半截工具参数仅作只读 `Preparing` 状态展示，绝不触发外部副作用）；
    - 派生当前会话活跃/近期工具遥测 `connectorActivity`，驱动伴侣栏 `ConnectorDock` 在 `#mode=live` 下真实点亮并 FLIP 滑至首位。
- **`packages/native-client/src/client/shell/live-transcript-source.tsx`、`center-workspace.tsx`、`center-branch-view.tsx`、`use-work-tracks.ts`**：
  - `#mode=live` 下 `Main` 与 `Fork` 会话直接消费流式增量与真实 `TurnProcessView`；`Worker` 只读视图从真实会话投影/事件提取执行步骤与输出文档，支持一键在右侧 `预览` 画布打开。

### 切片 9.3 — `WorkspaceSurfacePort` (`exodus-workspace/*`) 与右侧五页签 IDE / `@file` 真接线

- **独立端口与远程命名空间（避免膨胀 `plugin.ts` 与 `host-command.ts`）**：
  - 新增 `@exodus/protocol` `workspace-surface.ts`（`WorkspaceSurfacePort`，`dataSource: 'live' | 'mock_unwired'`）与 `@exodus/host` `workspace-surface.ts` + `workspace-remote.ts`（`TypertRemoteService` 命名空间 `exodus-workspace`，要求可信 `owner` 主体）。
  - 所有文件系统与 Git 只读操作强制经过宿主受控根目录校验（`realpathSync` + `O_NOFOLLOW`，拒绝越界路径、符号链接逃逸、二进制 NUL 文件与超大文件）：
    1. `tree`：返回受控工作区有界目录树与扁平文件候选（自动跳过 `.git`、`node_modules`、`dist`、`.cache`、`.local` 等噪音目录，上限 500 项）——同时接通 **IDE `文件` 树筛选** 与 **Composer `+` / `@` 实时文件引用菜单**！
    2. `readFile`：有界只读读取 UTF-8 文本（上限 256 KiB），返回内容、`sha256` 版本指纹、行数与语言类型——接通 **IDE `预览` 真实文件/Markdown/代码阅读**（保留五元组去重，绝不篡改下方 Composer `cwd`）！
    3. `gitDiff`：在已授权工作区内以无锁子进程（`git --no-optional-locks` + 超时保护）读取真实分支、领先/落后计数、变更文件列表及 Unified Diff Hunks（非 Git 目录优雅返回 `isGitRepo: false`）——接通 **IDE `更改` 实时只读 Diff**！
    4. `ideContext`：聚合当前绑定会话内已记录的工具/命令执行输出（供 **IDE `终端` 只读执行日志** 浏览，如实标注沙箱与 `cwd`）以及本地 Git 分支/上游远端状态（供 **IDE `PR` 页签** 展示真实分支对比元数据，无远端或无 PR 时展示干净诚实空态，绝不伪造假 PR）。
- **客户端接线（`packages/native-client/src/client/data/live-workspace-surface.ts`、`surfaces.tsx`、`right-panel.tsx`、`ide-workbench-views.tsx`、`ide-preview-view.tsx`、`ide-terminal-pr-views.tsx`、`composer-attachments.tsx`）**：
  - `LiveWorkspaceRoot` 注入真实 `createLiveWorkspaceSurface(rpc)`；`StateGallery` (`#mode=mock`) 注入 `mockWorkspaceSurface`（保留 `mock_unwired` 标记）。

### 切片 9.4 — 单 Bot `skillFilterPolicy` 会话运行时生效

- **`packages/host/src/bot-skills.ts`、`live-native.ts`、`plugin.ts` + `packages/native-client/src/client/profile/bot-skill-filter.tsx`**：
  - 在 `bot_main`、`room_member` 与 `bot_fork` 会话执行/上下文装配边界按目标 Bot 已持久化的 `skillFilterPolicy`（`null`/`all` vs 允许列表）过滤可见 Skills 与 `/skill` 调用；
  - 公共 `ephemeral_worker` 严格保持独立发现全局 + 自身 `cwd` 项目 Skills，不受调用方私人 `skillFilterPolicy` 污染；
  - 更新个人中心 `BotSkillFilter` 状态提示并补齐真实 Host 正反边界回归测试。

### 切片 9.5 — 模型服务商、API Key（`ctx.credentials`）与自定义网关全链路配置（`exodus-models/*`）

- **核心产品定位**：没有配置长期记忆前，Exodus 本身必须是一个**开箱即可配置真实模型、立即可聊、完整闭环**的产品，绝不能停留在只读目录展示（消除原 `dsh_key_write_not_wired` 断层）。
- **可信宿主与凭据隔离（`packages/protocol/src/model-connections.ts` + `packages/host/src/{model-connections.ts,configurable-llm-adapter.ts,model-connections-remote.ts}`）**：
  - 独立 `TypertRemoteService` 命名空间 `exodus-models`（要求可信 `owner` 主体）：
  - **密钥只写不回传**：通过已锁定的 DSH `@deepseek-ai/dsh-credentials`（`ctx.credentials.set` / `unset` / `describe`）读写本机 `0600` 凭据库；SQLite `model_provider_routes` 仅存非机密路由配置（`providerId`、`displayName`、`protocol`、`baseURL`、`credentialRef` 变量名、`keylessAllowed`、`enabled`、`modelsJson`），客户端永远只拿到脱敏 `CredentialInfo { configured, source, writable, masked }`，**绝不落库或回传明文密钥**。
  - **内置主流预设 + 自定义网关热加载**：内置 `DeepSeek`、`OpenAI`、`Anthropic`、`Google Gemini`、`OpenRouter` 开箱模板，并支持新增/编辑任意 `OpenAI-Compatible`（如 Ollama / vLLM / SiliconFlow / OneAPI）、`Anthropic Messages` 或 `Gemini` 自定义路由；基于 Node 原生 `fetch` SSE 实现 `ConfigurableLlmAdapter extends LlmAdapter`（不覆盖 `exodus-fake` 等既有适配器），修改密钥或路由后立即热更新 `ctx.llm` 目录并重算 Bot `readinessState`（`model_unavailable` → `ready` 实时生效，无需重启）。
  - **连接测试与模型拉取**：`testConnection` 对目标路由执行带超时保护的 `/models` 探测，返回延迟与候选模型列表供一键采纳（自动化测试 100% 绑定本机 `127.0.0.1` 回环模拟服务，保持零外网请求）。
- **客户端交互闭环（`packages/native-client/src/client/profile/profile-connections.tsx` + `first-bot-flow.tsx`）**：
  - 对标 Linear / Cursor 模型设置页：展开服务商卡片即可录入/更新/清除 API Key、修改 `Base URL`、测试连接并采纳模型、增删模型 ID，以及新增自定义网关；
  - 首次创建引导（`FirstBotFlow`）或会话模型未就绪横幅提供一键跳转「配置模型与 API Key」并在完成后按 `returnContext` 无缝返回原会话。

## 验收门禁（Done Means）

1. 真实 `ExodusHost` + Chromium 测试覆盖：根路径 `/` 自动进入 `AppShell`（且 `E00` `browser.spec.ts` 保持全绿）；在「个人中心 → 模型连接」写入 API Key（经 `ctx.credentials` 存储且不回传明文）、添加本机回环 OpenAI-Compatible 网关、测试连接拉取模型并绑定未就绪 Bot 后，该 Bot 立即转为 `ready` 并完成真实流式对话；`#mode=live` 下展示真实 `TurnProcessRow` 工具折叠步骤；IDE `文件 / 预览 / 更改 / 终端 / PR` 与 Composer `@file` 菜单在真实临时 Git 工作区成功浏览文件、预览 Markdown/代码、渲染真实 `git diff` Hunks，并对 `../` 与符号链接越界请求 100% 拒绝。
2. 单 Bot `skillFilterPolicy` 在 `Main`/`Room` 生效过滤，同时 `Worker` 维持全局 + `cwd` Skills。
3. 所有新增与改动源码单文件严格 `<500` 行，`tokens.css` 外零硬编码颜色，零卡号入码，通过 `pnpm build && TMPDIR=/tmp pnpm check`。

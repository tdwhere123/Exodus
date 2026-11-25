# B14 — Exodus 引擎包名、运行时、MCP 与环境变量命名统一

| 状态        | 依赖 | 实现                                                                                                      | 评审                               |
| ----------- | ---- | --------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| in_progress | B4R3 | Grok 4.6 xhigh（Codemod/外围）+ AGY2→AGY1 Hydrogen xhigh / GPT-6.2 Sol high（协议族串行/修复）→ Grok 收口 | 双评审（Astra + Neon，零锚定盲审） |

**规范**：[architecture §1](../../specs/architecture.md#1-运行结构与目录)、[architecture §3](../../specs/architecture.md#3-领域对象与身份)、[architecture §9](../../specs/architecture.md#9-工具上限能力解耦渐进披露与发送屏障)、[architecture §13](../../specs/architecture.md#13-本机隔离与发行)、[product §5](../../specs/product.md#5-一期范围)、[fork-baseline.md](../../../docs/handbook/fork-baseline.md)。

## 目标

在 `B4R3` 封板之后、`B5` 业务开工之前的静默窗口内（前置立住纯净 Exodus 基线），将精简后保留的全部 workspace 包名（含 `apps/mobile` 本地 `file:` 包的 JS 包名/导入名）、模型可见 MCP/能力命名、Prompt 标签及全部内部运行时环境变量一次性收口为 Exodus 命名，并在 `pnpm check:structure` 加装防回流守卫，同时严格保护底层定位字段、原生 Swift/Kotlin/C++ 桥接符号、Connect 线协议、历史证据 SHA 引用与 MIT 版权声明。

## 范围内

本卡按**原子机械切换 + 按协议族拆细的短周期自绿提交**串行/分片推进，杜绝单个 Agent 同时改工具名、环境变量与注入脚本导致长耗时排错：

- **阶段 1（原子机械包名切换，必须使用确定性脚本/Codemod，禁止 LLM 逐文件手改）**：
  - 将根仓库、所有保留 workspace 包、`apps/mobile/package.json` 引用的本地 `file:` JS 包 manifest/import 名，以及全仓脚本、`.github/workflows/*.yml`（如 `release.yml` 中的 `--filter @t3tools/*`）与文档中的现行 `@t3tools/*` 统一重命名为 `@exodus/*`（`apps/server/package.json` 的 `"name": "t3"` 统一为 `@exodus/server`，`infra/relay/package.json` 的 `"name": "t3code-relay"` 统一为 `@exodus/relay`）。
  - 同步刷新 `pnpm-lock.yaml`、`tsconfig*`、`knip.jsonc`、`scripts/ci/repository-structure-policy.json`、`evals`、构建与测试脚本（注：`acceptance.md`、`fork-baseline.md` 及各已完成卡片“完成记录”中绑定历史提交 SHA 的原始复现命令快照行，以及本卡自身的审计模式字面量列入显式行级例外，其余正文一律更新并同步扫描）。
  - 保持**零运行时语义改动**，独立提交并跑通 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm check:structure`、`knip:check`。
- **阶段 2（按三个独立协议族拆细收口，每片各自编译与边界测试全绿）**：
  1. **协议族 ① — MCP Server 与工具名/前缀生产者、规范化器、发现及全仓调用/提示消费方同步切换**：`t3-code` → `exodus`；`mcp__t3-code__` / `mcp__t3_code__` → `mcp__exodus__`；保留暴露的内部 `t3_*` 工具统一为 `exodus_*`（同步服务端 toolkit、`packages/provider-pi/src/server/execution/toolCeiling.ts`、`apps/server/src/mcp/McpToolExposure.ts`、`packages/provider-pi/src/server/protocol/mcpExtensionSource.ts` 别名映射、`packages/provider-core/src/server/sessions/orchestrationInstructions.ts`、引用已注册工具名的全部 Prompt 生成器如 `apps/server/src/orchestration-v2/continuity/ContextHandoffDelivery.ts` 与 `packages/shared/src/orchestration/composer/composerContextReferences.ts` 及对应测试/`evals`）。
  2. **协议族 ② — 全部 `T3_MCP_*` 与 `T3_PI_*` 运行时环境变量族同步切换**：将 `T3_MCP_URL`、`T3_MCP_BEARER_TOKEN`、`T3_MCP_ALLOWED_TOOLS` 及整个 `T3_PI_*` 运行时变量族（`T3_PI_RUNTIME_MODE`、`T3_PI_MCP_EXTENSION_PATH`、`T3_PI_TOOL_CEILING`、`T3_PI_REQUIRE_MCP`、`T3_PI_REQUIRE_GUARD`、`T3_PI_ALLOWED_SKILLS`、`T3_PI_BIN`、`T3_PI_EXECUTION_GUARD` 等）的写入、读取与清除逻辑一次性切换为 `EXODUS_*`（含 `apps/server/scripts/`、`evals/` 与 `adapter.test.ts`）。
  3. **协议族 ③ — Prompt 标签与全仓宿主/桌面/开发容器/技能脚本/CI 配置及指标前缀切换**：`orchestrationInstructions` 中的 `<t3_code_instructions>` 等包装标签与系统提示自称切换为 Exodus；`T3CODE_HOME`、`T3CODE_PORT`、`T3CODE_HOST`、`T3CODE_LAN` 等内部 `T3CODE_*` 环境变量（含服务端配置/CLI、`apps/desktop/src/app/DesktopEarlyElectronStartup.ts`、`evals/shared/proxy.ts`、`.github/workflows/*.yml`、`.devcontainer/devcontainer.json`、保留的 `.agents/skills/*/scripts/` 如 `pair-client.sh`）收口为唯一 `EXODUS_*` 权威；本地 `observability/` 内部指标前缀 `t3_*` 统一为 `exodus_*`；在 `scripts/ci/repository-structure-policy.json` 中加装防回流守卫（禁止新代码再引入 `@t3tools/*`、`mcp__t3-code__`、`<t3_code_`、`T3CODE_*`/`T3_MCP_*`/`T3_PI_*`）。

## 范围外（显式白名单，禁止误改）

- **底层执行定位字段**：如 `ExecutionSnapshot.t3ThreadId` 等刻意区分底层执行线程引用与业务 `conversationId` 的字段。
- **桌面与移动原生桥接符号/二进制**：`apps/mobile`、`apps/desktop` 中的 Swift / Kotlin / C++ / ObjC 原生类名与二进制符号（如 `T3ReviewDiffView`、`T3ComposerEditorView`、`T3TerminalView`、`HybridT3Highlights`、`t3-browser-secret`）保持不动（仅切换其上层 JS 包名 `@t3tools/*` → `@exodus/*`）。
- **旧 Web UI 内部展示组件名**（随 `B5–B12` 触及域顺手清理，主界面留给 `F0R/F1` 替换）、**MIT `LICENSE` / `NOTICE` 版权声明与历史 SHA 台账**、**Connect / Relay 跨端配对线协议常量**。

## 写入范围

阶段 1 为全仓 Git 跟踪文件中（除历史证据白名单外）的确定性 `@t3tools/*` 包名/filter codemod（含 `.github/workflows/`、脚本与文档，零并行写任务）；阶段 2 覆盖 `packages/provider-pi/src/server/`、`packages/provider-core/src/server/`、`apps/server/src/mcp/`、`apps/server/src/exodus/`、服务端配置/CLI/`observability/`、`apps/server/scripts/`、`apps/desktop/src/app/`、`packages/shared/src/`、`scripts/`（含 `scripts/ci/repository-structure-policy.json`）、`evals/`、`.github/workflows/`、`.devcontainer/`、保留的 `.agents/skills/` 与 `.env.example`。

## 分片与并行计划（单切片紧凑自绿）

| 波次                 | 切片    | 模型                | 独占写入范围（`b1 → b2 → c` 串行领取共享文件）                                                                                                                                                                                                         | 负责内容与独立自绿检查                                                                                                                                 |
| -------------------- | ------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wave 1（串行原子片） | `B14a`  | Grok 4.6 xhigh      | 全仓 Git 跟踪文件（含 `apps/mobile` `file:` JS 包名、`apps/server` → `@exodus/server`、`infra/relay` → `@exodus/relay` 与 `.github/workflows/*.yml` `--filter`）`@t3tools/*` → `@exodus/*` Codemod + lockfile + `repository-structure-policy.json`     | 独立纯机械提交；跑通 `install --frozen-lockfile`、`build`、`typecheck`、`lint`、`check:structure`、`knip:check`                                        |
| Wave 2（串行短片 1） | `B14b1` | AGY1 Hydrogen xhigh | MCP Server 名、`mcp__exodus__` 前缀、`exodus_*` 工具名、`toolCeiling`、`McpToolExposure`、`mcpExtensionSource`、`orchestrationInstructions` 前缀段及全仓引用该批注册工具名的 Prompt 消费点（如 `ContextHandoffDelivery`、`composerContextReferences`） | 一次性切齐 MCP 名称生产者、规范化器与全仓工具名消费方；跑通真实 Pi `piToolCeiling`、`executionMcp`、`personaMcp` 与 MCP 工具单测                       |
| Wave 2（串行短片 2） | `B14b2` | GPT-6.2 Sol high    | 基于 `B14b1`：整个 `T3_MCP_*` 与 `T3_PI_*` 运行时变量族写入/读取/清除全链（含 `mcpExtensionSource`、`transportGuard*`、`adapter*`、`apps/server/scripts/`、`evals/`）                                                                                  | 切齐全部 Pi/MCP 运行时与守卫环境变量；跑通真实 Pi `piNodeTransportGuard`、`piProductionDriver`、`adapter.test` 与兼容合同测试                          |
| Wave 2（串行短片 3） | `B14c`  | Grok 4.6 xhigh      | 基于 `B14b2`：`orchestrationInstructions` Prompt 标签 + 服务端/CLI/`DesktopEarlyElectronStartup`/`observability/`/`scripts/`/`evals/`/`.github/workflows/`/`.devcontainer/`/`.agents/skills/` `T3CODE_*` → `EXODUS_*` + 防回流结构守卫                 | 收口 Prompt 标签、全仓跟踪配置与脚本中的 `EXODUS_*` 及本地指标前缀；跑通配置、桌面早启、`check:structure` 与 `evals` 测试                              |
| Wave 3（终验封板）   | `B14d`  | Grok 4.6 xhigh      | 基于合流最终 SHA 的全仓 Git 跟踪文件静态审计与独立串行全量门禁                                                                                                                                                                                         | 在改名后的**最终 SHA** 上对全仓 Git 跟踪文件验证零白名单外残留、白名单完好，重跑 `S01`、`S35`、真实 Pi 安全边界与独立全量门禁，登记 `fork-baseline.md` |

## 关键事实与落点

- 因 `orchestrationInstructions.ts` 同时含 MCP 前缀与 Prompt 标签、`adapter.test.ts` 相邻校验多类环境变量，阶段 2 严格按 **`B14b1 → B14b2 → B14c` 串行短片**推进，每片 15–20 分钟自绿提交，零文件争用。

## 验收

- **全仓 Git 跟踪文件静态审计**（仅对以下显式范围豁免：`LICENSE`、`NOTICE`、受保护原生桥接/Connect 线协议文件，以及 `.do-it/plans/acceptance.md`、`docs/handbook/fork-baseline.md`、已完成卡片“完成记录”节中的历史 SHA 证据行与本卡自身的审计命令字面量；上述文档的其余章节仍正常纳入扫描）：
  - 包名残留检查：`git grep '@t3tools/'` 除上述行级历史/审计豁免外为 0 命中；
  - MCP Server、已注册工具名与 Prompt 标签检查：① 全仓扫描 `git grep -E 'mcp__t3[-_]code__|<t3_code_'` 为 0 命中；② 在 MCP 身份与传输相关路径（`apps/server/src/mcp/`、`packages/provider-pi/`、`packages/provider-core/`、`packages/contracts/`、`packages/client-runtime/`、`evals/`）扫描裸服务名 `["']t3-code["']` 为 0 命中（排除 `themePalettes.ts` 默认主题 ID 与留待 `F1` 替换的旧 UI 图标等显式非 MCP 白名单）；③ 提取改名前全部已注册 `t3_*` 工具名清单，在全仓 Git 跟踪文件（含 `ContextHandoffDelivery.ts`、`composerContextReferences.ts` 等 Prompt 文本与测试）逐名精确扫描，除历史记录豁免外为 0 命中；
  - 环境变量与本地指标名检查：`git grep -E '\bT3CODE_[A-Z0-9_]+\b|\bT3_MCP_[A-Z0-9_]+\b|\bT3_PI_[A-Z0-9_]+\b'` 除显式登记白名单外为 0 命中；在 `apps/server/src/observability/` 及全仓所有 `Metric.` 定义点检查不带后缀限制的任意 `["']t3_[a-z0-9_]+["']` 指标名为 0 命中；
  - 白名单（`LICENSE`、`NOTICE`、底层定位字段、Connect 线协议、`apps/mobile` & `apps/desktop` 原生符号、历史 SHA 证据记录）完好。
- **S35 与最终 SHA 回归**：在改名后的最终 SHA 上通过真实 Pi 安全边界（`piToolCeiling`、`piNodeTransportGuard`、`executionMcp`、`personaMcp`、`personaInjection`）、`S01` 隔离并存、`pnpm check:structure`（含防回流守卫）与独立全量门禁（后续 `B13` 终验再做全旅程与零回流复核）。

## 完成记录

（待填写）

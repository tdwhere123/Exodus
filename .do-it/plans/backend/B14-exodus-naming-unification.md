# B14 — Exodus 引擎包名、运行时、MCP 与环境变量命名统一

| 状态 | 依赖 | 实现                                                                                                      | 评审                               |
| ---- | ---- | --------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| done | B4R3 | Grok 4.6 xhigh（Codemod/外围）+ AGY2→AGY1 Hydrogen xhigh / GPT-6.2 Sol high（协议族串行/修复）→ Grok 收口 | 双评审（Astra + Neon，零锚定盲审） |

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

- **合并提交与最终代码 SHA**：本地 `main` 合并提交 `be59759828a1019402ba93060cc9f0e1dd8eb96d`（基于 `c8fb1ac42f97cad7aa9f218767dcfe9df216f743`）+ 门禁后 6 份陈旧测试夹具对齐修复 `e8b1227e4b3981fa86346b99b91bf8247394d5e1`（相对 `c8fb1ac4` 累计 `4,801 files changed, +30,655 / -37,403`）。
- **核心落地与清扫摘要**：
  - **阶段 1（`B14a` `cde80feb`）**：确定性 Codemod 一次性将全仓 workspace 包、`apps/mobile` 本地 `file:` JS 包、`@exodus/server`、`@exodus/relay`、`pnpm-lock.yaml`、脚本、CI/Release 工作流与现行文档统一切换为 `@exodus/*` 命名空间。
  - **阶段 2（`B14b1` `718a3a33` / `B14b2` `f659fae3` / `B14c1` `209a6406` / `B14c2` `4889fd79`）**：MCP Server 名统一切换为 `exodus`、工具前缀切换为 `mcp__exodus__`、38 项暴露工具名切换为 `exodus_*`；全部运行时/守卫/宿主/桌面/CI/技能环境变量收口为 `EXODUS_*`；Prompt 包装标签切换为 `<exodus_*>` 族；30 项本地观测指标切换为 `exodus_*`；将配置/插件/技能统一为 `exodus.json`、`oxlint-plugin-exodus`、`.agents/skills/{exodus-workflows,test-exodus-app,test-exodus-mobile}`，拆解 `exodusToolSummary`/`exodusToolSentences` 消除 2 条结构棘轮，并退役残留 `.task-cache.json` 与 `infra/task-cache/`。
  - **安全隔离与防回流加固（R1–R8：`02eafcc3`..`fe1445c1`）**：将固定 Pi `1.6.0` 依赖（`@earendil-works/pi-coding-agent@1.6.0`，CLI SHA-256 `e79626f2dd6f94aa45d30f3fa63cd84319a6eefcd150b353cfaf274366926774`）直接纳入工作区与 `apps/server/package.json`，生产与测试零 `~/.pi` 依赖且 `forkSessionIntoCwd` 统一经 `resolvePiLaunchCommand` 启动；服务端与 Electron 早启及安装脚本均按真实规范路径校验并阻断 `.t3`/`.pi`/`.codex`/`.claude` 四个受保护宿主目录（同时避免无关悬空链接误伤合法隔离 `EXODUS_HOME`）；非模型子进程环境清洗覆盖全部固定 Pi Provider 凭据并保留 GitHub/SSH；`scripts/ci/structureNaming.mjs` 落地全仓 Git 跟踪文本防回流守卫（含 `.d.ts`、`.py`、`.env.example` 与 `S35` 结果列独立扫描）。
- **评审与独立门禁验证**：
  - 双盲评审历经 8 轮收敛（Neon Round 8 `APPROVE`，Astra Round 8 收口最后 4 项定点微修并落地于 `fe1445c1`）。
  - 独立串行全量门禁 `B14d`（Grok 4.6 `xhigh` @ `be597598`）结果：
    - 静态与白名单审计全通过：`LICENSE`/`NOTICE` 0 改动、`ExecutionSnapshot.t3ThreadId` / `MOBILE_DEFAULT_THEME_ID` / 12 处移动原生桥接完好、白名单外旧包名/旧 MCP 前缀/旧 Prompt 标签命中均为 `0`；
    - 构建与静态门禁全绿：`vp i --frozen-lockfile`（0）、`pnpm build`（6/6）、`node apps/server/dist/bin.mjs --version`（`exodus v0.1.11`，且 `apps/server/dist` 直接解析固定 Pi `1.6.0` CLI SHA-256 吻合 `pins.json`）、`pnpm typecheck`（28/28）、`pnpm lint`（6,996 文件，0 errors）、`i18n:check` & `i18n:untranslated`（0 未译）、`check:structure` & `--base-ref c8fb1ac4`（7,005 文件 / 28 包，`errors=0 staleRatchets=0`）、`knip:check:files` & `knip:check:exports`（均 0 问题）；
    - 空 `HOME` 真实 Pi 安全边界 7 套件全绿：**7 文件 / 51 通过 / 0 失败**（`piToolCeiling` 7、`piNodeTransportGuard` 7、`executionMcp` 5、`personaMcp` 4、`personaInjection` 6、`piCompatibility` 5、`piProductionDriver` 17）；
    - 全工作区串行测试：`shared`（113 文件 1,901 通过）、`contracts`（35/229）、`provider-core`（22/266）、`provider-pi`（16/309）、`ssh`（4/90）、`client-runtime`（191/2,417）、`scripts`（45/347）、`evals`（6/499）一次全绿；`desktop` 1 份（`DesktopPreReadyPlatform.test.ts`）与 `server` 6 份（`browser.test.ts`、`cliCompileCache.test.ts`、`ServerEnvironment.test.ts`、`ws.test.ts`、`PiReplayFixtures.integration.test.ts`、`OrchestratorMcpToolkit.integration.test.ts`）经查均为改名/隔离加固后的陈旧测试夹具断言或 mock 遗漏，在 `e8b1227e` 对齐修复后 7 份定向复跑全部通过（desktop 1/1 7 tests + server 6/6 71 tests），且 `e8b1227e` 上 `pnpm typecheck`（28/28）、`pnpm lint`（0 errors）、`check:structure --base-ref c8fb1ac4`（`errors=0 staleRatchets=0`）与 `knip:check:{files,exports}`（0 issues）全绿。
- **`NOT_VERIFIED` 项**：`@exodus/web` 单元与 247 份 Playwright Chromium 套件、真机/模拟器移动端 E2E、Windows 原生 PowerShell 实机执行（含 `install.ps1` 最后一处 `-LiteralPath` 微调）与独立 SEA 发行包实装。

# FE-03 — 顶层分裂内核合并、git/core 去重与 lib/ hooks/ 杂物间清退

| 阶段                   | 依赖             | 单写者共享文件                                |
| ---------------------- | ---------------- | --------------------------------------------- |
| Stage 1 · 底层架构重构 | `FE-01`、`FE-02` | `scripts/ci/repository-structure-policy.json` |

**规范与依据**：[AGENTS.md（Directory layout: zero utils/helpers/common grab-bags）](../../../AGENTS.md)、[space-architecture §§2–3、§11](../../ui-ux/space-architecture.md)、[前端准则 §2.6–2.8](../../ui-ux/README.md#2-前端工程准则强制基线)。

## 目标

彻底消除 `apps/web/src/` 中「同一能力在顶层旧目录与 `domains/*` 各有一半」的分裂状态，清理 `domains/git/core/` 中被新 `DiffSurface` 取代的旧 T3 Diff 代码，并将违背仓库目录原则的 `lib/`（3,369 行）与 `hooks/`（2,287 行）兜底杂物间按真实领域职责拆解归位。

## 范围内

- **四大分裂能力内核同域合一**：
  - `apps/web/src/markdown/`（7 文件 / 2,395 行）与 `domains/conversation/markdown/` 合并归口，消除跨目录拆散的复制/链接/词法辅助；
  - `apps/web/src/terminal/`（11 文件 / 4,951 行 Ghostty WASM 内核与链接处理）归入 `domains/environment/terminal/` 内部内核子目录；
  - `apps/web/src/speech/`（9 文件 / 745 行麦克风/PCM/语音输入）归入 `domains/interaction/voice/`；
  - `apps/web/src/browser/`（6 文件 / 552 行预览目标与 surface 管理）归入 `domains/environment/preview/`（若有桌面宿主桥接则留最小 host 接口）。
- **清理 `domains/git/` 内部新旧双轨重影（当前 51 文件 / 9,856 行）**：
  - 核查 `domains/git/core/`（18 文件，含旧 `DiffPanel.tsx` 与 14 个 `core/diff/*` 模块）与新 `domains/git/diff-surface/`、`domains/git/workbench/` 的实际消费关系；
  - 删除已被 `DiffSurface` / `GitWorkbench` 取代的旧 `DiffPanel` 分支、无消费者组件与重复树逻辑，仅保留真正仍在使用的纯算法/分支动作并归入清晰子域。
- **拆解清退 `lib/`（28 文件 / 63 处引用）与 `hooks/`（13 文件 / 27 处引用）**：
  - 将明显属于特定业务域的模块迁回唯一 owner（例如 `assistantTextSelection` / `selectionActions`、`composerContextReferences`、`turnDiffTree` / `diffRendering`、`sourceControlPresentation`、`EnvironmentMarkdownProvider`、`useOpenLocalWorkspace`、`useRemoveClonedProject` 等）；
  - 真正跨全站通用的底层纯设施归入 `ui/`（如视觉/DOM 观察、剪贴板、媒体查询）或平台基础目录，删除无消费者死工具；禁止保留泛化的 `lib/utils.ts` 式杂物桶。
- **结构守卫收紧**：更新 `repository-structure-policy.json` 的 `publicEntries` 与允许顶层目录白名单，锁死清退成果。

## 范围外

- 改动业务行为、快捷键语义或终端/语音/Markdown 的渲染结果（纯架构归口与死代码删除，行为严格等价）。

## 写入范围

`apps/web/src/{markdown,terminal,speech,browser,lib,hooks}/`、`apps/web/src/domains/{conversation,environment,interaction,git,files}/`、`apps/web/src/ui/`（仅接收纯 UI 通用 hook/工具）、`scripts/ci/repository-structure-policy.json` 及对应测试导入路径。

## 关键源码事实

- 当前 `apps/web/src/` 顶层仍有近 20 个非 `{ui,shell,space,domains,gallery}` 目录，其中 `lib/` 被 63 个文件导入、`hooks/` 被 27 个文件导入，掩盖了跨能力域的隐式耦合（例如 `gallery` 与 `shell` 借道 `lib/` / `hooks/` 共享业务细节）。

## 验收门禁

- 顶层 `markdown/`、`terminal/`、`speech/`、`browser/` 完成归域并移除，`lib/` 与 `hooks/` 中的领域逻辑全部归位且零死代码残留（`knip` 零新增未用导出）。
- `domains/git/` 旧冗余 Diff 分支清理完毕；`pnpm check:structure` 顶层目录与跨域边界棘轮收紧并通过。
- 全量 Web 单测、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm --filter @exodus/web build` 通过。验收通过后删卡。

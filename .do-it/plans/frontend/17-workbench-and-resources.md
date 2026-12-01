# FE-17 — 专业工作台、Git 工作副本、Diff、文件编辑与环境资源旅程收口

| 阶段                             | 依赖                      | 单写者共享文件 |
| -------------------------------- | ------------------------- | -------------- |
| Stage 4 · 核心页面与旅程对标收口 | `FE-05`、`FE-08`、`FE-12` | —              |

**规范与依据**：[product D24–D26、D29–D30、D33](../../specs/product.md)、[前端准则 §3（议题 D）](../../ui-ux/README.md)、[space-architecture §§4–7](../../ui-ux/space-architecture.md)、升级后的 [DESIGN.md](../../ui-ux/DESIGN.md)。

## 目标

对标升级后的新北极星精密工作台（`FE-08`），在真实项目仓库、独立 worktree、文件读写与终端/预览/PR 会话下收口资源区三层页签、液体吸附分栏、Git「工作副本」工作台、`DiffSurface`、活跃写保护与「工作台 ↔ 对话」双向联动体验。

## 范围内

- **资源区容器、凹弧页签与分栏持久化收口（`space/{connected-panel,dock,layout}/`）**：验证 L1 SVG 凹弧页签（溢出/`+` 视图池/分组）、L2/L3 页签、按 `widthHint` 自适应宽度与对话中栏 `≥420px` 保底、液体吸附拖拽拆两栏与持久化恢复、窄屏转 Sheet 平滑过渡。
- **Git 工作副本与 `DiffSurface` 收口（`domains/git/`）**：验证真实主工作区与 Worker 独立副本切换、来源 Worker 跳转/合并/清理快捷操作、`更改` 与 `图谱` 宽度门控双栏虚拟化渲染及全场景极简 `DiffSurface`。
- **文件编辑、写作帷幕与环境资源收口（`domains/{files,editing,environment}/`）**：验证多格式文件预览、Bot/Worker 活跃写入时的只读切换 + L3 页签写者角标 + `ActiveWriterVeil`（含 `reduced-motion`）与外部变更三选一冲突处理；统一终端、浏览器预览与 `FE-12` `PullRequestResourceView` 的状态表达及「带入当前对话」草稿芯片联动。

## 范围外

- 默认关闭且尚未排期的 `Issue`、`Workflow`、`Device` 次级入口（留存 [backlog.md](../backlog.md)）。

## 写入范围

`apps/web/src/space/{connected-panel,dock,layout}/`、`apps/web/src/domains/{git,files,editing,environment}/` 及对应测试。

## 验收门禁

- 隔离真实运行环境下验证变更胶囊/Worker 跳工作副本 Diff、多面板拖拽保活、活跃写保护与冲突保存、终端/预览/PR 切换及「带入当前对话」（严守 D25 无项目零编程页签、D30 不改目标与 `cwd`、D33 关闭视图不停后台）。
- 对照 `FE-05` 确认多保活面板与分栏缩放零性能退化；通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

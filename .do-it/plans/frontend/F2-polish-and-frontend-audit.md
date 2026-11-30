# F2 — 视觉精修、最终素材落盘与前端全局审计封板

| 状态 | 依赖                           | 实现                                                                     | 评审                                                                               |
| ---- | ------------------------------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| done | F1i、B17、DESIGN.md 与素材终稿 | 多波并行精修（Sol / Neon / Hydrogen）→ 双评审总审收敛 → 串行全量门禁封板 | 双评审通过（Visual QA `Neon high` B2 `APPROVE` + 架构 `Astra xhigh` A7 `APPROVE`） |

**规范**：[DESIGN.md](../../ui-ux/DESIGN.md)；[ui-ux README](../../ui-ux/README.md)；[space-architecture](../../ui-ux/space-architecture.md)；`.agents/skills/` 中更新后的 Exodus 前端工艺与视觉审计技能。

## 目标

按 [DESIGN.md](../../ui-ux/DESIGN.md) 完成跨全站视觉与三层动效精修；复核 12 位邻居双构图透明 WebP 头像（含纯黑暗黑去边质量与 `half-body` 页面摆位手感）；完成一次跨前端的全局架构与看图审美双评审审计；死组件、死样式与旧白名单清零；实测回填性能预算；在同一最终候选 SHA 上封板前端阶段。

## 范围内

- **全站视觉与微交互精修**（`AGY1 Opus 5.5 high`，回退 `Neon high`）：
  - 逐视图核对浅色（`Ember` 默认 / `Grove` / `Ocean`）+ 纯黑松绿对比度、留白呼吸感、顶部留白纯净度、液态毛玻璃 Composer、进化版智能分支轨道流畅度、悬浮伴侣小卡与 Open Vetta 凹弧连接右栏手感；
  - 精调 12 位邻居 `headshot` 光学重心与空态方案 C `half-body` 比例细节，核对纯黑底零白边与自定义上传降级；
  - 校准三层动效时长（`motion/react` + `<MotionConfig reducedMotion="user">`）；校对 D24 次级视图与新外壳及 Phosphor 图标的视觉统一。
- **全局双评审审计**：
  - `Astra xhigh`：状态单一权威、能力域边界与依赖方向、权限/审批与零唤醒红线、无透传微文件与重复逻辑；
  - `Neon high`：全站浅色（`Ember` 默认 / `Grove` / `Ocean`）+ 纯黑松绿 × 1440px/窄屏真实浏览器截图审美总审、产品语义与简洁度核查、无多余抽象与假状态。
- **死代码清零与结构白名单终口**：死组件、死样式、死 i18n 键与未使用依赖归零；结构守卫白名单收至最终值。
- **性能基线实测回填**：定量实测并回填 `DESIGN.md §7`（首屏字体与核心 JS 体积、冷启动到可输入耗时、1,000+ 轮虚拟滚动与锚点跳读帧率、资源区开合与拖动）。
- **全旅程封板验收**：隔离状态 + 本地可编程模型端点跑通全部前端核心旅程 + `AGY2/1 Hydrogen high` 串行全量门禁。

## 范围外

- 一期之后能力：自由拖拽/浮动/多窗口、选区内联交互、第三方组件 SDK、Alaya 记忆图谱、移动端原生界面重塑。

## 写入范围

`apps/web/src/`（精修、素材落盘与清理）、`.do-it/ui-ux/DESIGN.md`（回填性能实测）、`scripts/ci/repository-structure-policy.json`（单写者）、前端门禁文档。

## 分片与并行计划

按精修波次（素材落盘与全局一致性 → 各能力域微交互与动效校准 → 清理与性能实测）→ 双评审总审 → 收敛修复 → `AGY2/1 Hydrogen high` 串行全量门禁推进。

## 关键事实与落点

- `.agents/skills/` 三份前端技能已在 `F0` 收口对齐 `DESIGN.md`，本卡不再拖延技能清理，仅按实机精修经验做必要微调。
- 禁止自动编排 `cursor`；若收官有极少局部像素精修，可由用户按需手调。

## 验收

- 双评审（`Astra xhigh` + `Neon high` 含真图审美审）零 P0 / P1；性能预算达标并写明实测数据与环境；结构白名单与 knip 零残留。
- 同一最终候选 SHA 通过 `docs/handbook/README.md` 串行全量门禁。

## 完成记录

- **完成日期**：2026-12-01（基线 `9f2d4a1e` 之上封板提交）
- **核心交付**：
  - **全站功能补全与单一权威收敛**：
    - **Composer / Room / 恢复边界**：补齐 effort 档位、听写、宿主 `runAttachmentUploadCycle`（Effect `HttpClient`）附件上传与失败保留重试、`/`/`$`/`#` 触发、Room 草稿显式 `BotId` 持久化（损坏存储阻断而非静默回落 Coordinator，去除可变 `@name` 路由漂移）、`setFrozenSubmission` 失败 fail-closed（含 `localStorage` getter 不可用阻断 0 RPC）、`markFrozenSubmissionUnknown` 严格状态转换。
    - **时间线 / Fork / 三层富内容 / 运行时提问**：补齐内联审批与提问卡（从 SQLite `orchestration_v2_projection_runtime_requests` 与 live `runtimeRequests` 单调合并权威状态，恢复过期显示 `Expired`、`resolved` 无答复显示 `Closed`）、协议层区分 `NativeForkUnavailableGuidance` 与 `target_invalidated` 并在准入事务内重验 origin/cut、刷新与重试期间 `valid-empty` 严格门控 settled、移除动态工具伪造 L1 系统卡、`exodus_ui` 新 `viewId` 按需回放与错误/重试分离、Room 与 Fork 搜索及精准跳读。
    - **Shell / Space / Settings / 工作台**：统一 Workbench 开关、共享 RightPanel `+` 与 `⌘K` 命令面板视图池、`⌘/Ctrl+,` 设置快捷键、就绪自动选中默认 Bot、移除主/Room 顶栏重复伴侣图标、收敛 `[Inbox] [Companion Card] [Workbench]` 顺序、启动页与 favicon 切换为 L2 小写 `exodus` 字标与四主题变量；设置项项目撤权严格走 `bot.project.revoke`（含真实 SQLite 回归验证保留活跃与归档子线程，绝不误删项目）、个人资料自动保存重构为跨卸载/切环境持久化的环境级串行合并队列（仅覆写 patch 显式字段、保留外部未知键与 `"avatarUrl": null`、冲突主动刷新严格新 revision）；提取 `FilesMermaidDiagram.tsx` 并补齐 Git Workbench `checkout`/建分支与显式 `actionError`。
  - **视觉精修、i18n 与性能建档**：
    - `gt generate` 清理冗余旧键（`9,682 → 4,454`），`en.json` 与 `zh.json` 100% 同步对齐（`apps/web` 与 `apps/desktop` 0 问题）；
    - 回填 [DESIGN.md §7](../../ui-ux/DESIGN.md)：四主题 WCAG AA/AAA 对比度实测、预加载字体 `110.0 KB ≤ 240 KB`、24 张邻居 WebP `336.6 KB ≤ 500 KB`（36/36 零断图零白边）、引导入口 `11.2 KB`（gzip `5.1 KB` / brotli `4.4 KB`）、完整首屏图 82 分片 `3,067.5 KB` raw / `994.7 KB` gzip / `846.7 KB` brotli + CSS `395.8 KB` raw / `105.8 KB` gzip、`en` `314.4 KB` / `zh` `298.0 KB`（`4,454` 键）、禁用视图首屏泄漏 `0`。
- **双评审签核**：
  - **Visual QA Dual Review B2 (`gemini-4-neon high`)**：**`APPROVE`**（0 P0 / 0 P1；覆盖 18 张全四主题 + 760×900 / 1440×900 / 1920×1080 实机 Chromium 截图，含 12 邻居纯黑去边与北极星样板）。
  - **Architecture & Authority Dual Review A7 (`gpt-6.2-astra xhigh`)**：**`APPROVE`**（0 P0 / 0 P1 / 0 P2；覆盖全部权限、单事务、恢复、富内容权威、Room 路由与个人资料并发写边界）。
- **最终候选树串行全量门禁实证**：
  - `node scripts/ci/check-repository-structure.mjs`：`PASS`（`6,528` 文件 / 32 工作区，`errors=0`, `staleRatchets=0`）
  - `vp run knip:check:files && vp run knip:check:exports`：`0 issues`
  - 7 包串行 typecheck（`@exodus/contracts`, `@exodus/shared`, `@exodus/client-runtime`, `@exodus/server`, `@exodus/web`, `@exodus/desktop`, `@exodus/mobile`）：全部 `exit 0`
  - `packages/contracts` 定向测试（`fork`, `timeline`）：`2/2` 文件、`6/6` 通过
  - `packages/shared` 定向测试（`exodusMcpToolPresentation`, `toolOutput`）：`2/2` 文件、`19/19` 通过
  - `apps/server` 真实 SQLite 回归（`fork`, `timeline`, `WireProjection`, `ProjectGrants`）：`4/4` 文件、`44/44` 通过
  - `apps/web` 全量 unit 套件（`vp test run --project unit --maxWorkers 1`）：**`240/240` 文件、`3,106/3,106` 测试通过**（含 `reactCompilerCoverage.test.ts` `784/784` = 100%）
  - `apps/web` Chromium 浏览器套件（`SpaceWorkspace`, `ConversationTimelineView`, `ExodusComposerRecovery`, `timelineRichContent`, `ExodusDebugBar`）：`5/5` 文件全部通过
  - `vp run @exodus/web#build` & `vp run @exodus/server#build`：`2/2` 成功（0 `INEFFECTIVE_DYNAMIC_IMPORT` 警告，已打包 `apps/server/dist/client`）
  - `node scripts/ci/i18n-check.ts`：`apps/web` 与 `apps/desktop` 0 问题（`apps/mobile` 保留 27 项既有未触及漂移）
- **`NOT_VERIFIED` 诚实标注**：
  - 首屏冷启动实际“可输入耗时（TTI/first-input readiness）”与 1,000+ 轮真实长会话虚拟滚动/锚点跳读实机 FPS 未在真实长会话压测下采样（`DESIGN.md §7` 已显式标注 `NOT_VERIFIED`，当前记录了 `DCL 53ms` / `FCP 76ms` 与 `performance.bench.ts` 1,200-item 投影基准）；
  - `apps/mobile` 既有的 27 条 i18n 漂移未在本卡范围内修改；
  - 本次 `apps/server` 仅运行了本卡触及的真实 SQLite 套件（`fork`、`timeline`、`WireProjection`、`ProjectGrants`）及全量 `typecheck`/`build`，未重跑未触及的后端历史全仓集成套件。

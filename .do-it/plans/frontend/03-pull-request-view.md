# FE-03 PR 资源最小真实闭环

目的：将已有 PR View 从 metadata 占位接成可读、可定位、可带入会话的真实资源。先完成最小闭环，评论/approve/merge 等写操作只有明确产品任务时再做。

依赖 FE-01。基线 `f222ee157e34681ba16c87c51320aac2b3f4c09d`。规范：[product D24–D26、D29–D33](../../specs/product.md)、[space-architecture](../../ui-ux/space-architecture.md)、[DESIGN](../../ui-ux/DESIGN.md)。

## 事实与写范围

`apps/web/src/space/exodusViewManifests.ts:185–235` 注册 PR/Issue/Workflow/Device，默认关闭；`domains/environment/secondary/PullRequestResourceView.tsx:17–81` 当前仅 repository/number/host 与文字引用。启用 manifest 不等于集成完成。

`packages/client-runtime/src/workspace/source-control/pull-request/state/pullRequests.ts:1–170` 已有 PR contracts、query/command/cache 与更新机制。开工先追到可用 public API、授权与订阅生命周期，复用现有状态，不在 Web 另建 PR cache。写范围为 PR 领域 view/adapter、必要 manifest/入口和相关 tests；公共合同/运行装配缺口单独交 backend。

## 可派发的结果

解析当前环境、项目/仓库、host 与 PR ref；读取当前真实详情、状态和 checks；提供文件/差异入口以及带有稳定资源引用的会话引用。展示 loading、empty/not found、无权限、离线、失败/重试和部分数据，区分“没有结果”与“无法读取”。引用时使用用户当次活动目标会话，不能由查看 PR 偷换 Composer 目标或 cwd。

接入可用能力的默认开关由产品体验决定；功能未完成时保持诚实占位/禁用，不把 Gallery 样例当生产能力。不将 Issue/Workflow/Device 同时塞进此 PR。

## 验收

- 从真实资源入口打开，经过 runtime API/订阅到 UI，再到文件/差异和会话引用；不只断言 metadata 文本存在。
- 切环境、账号、项目或 PR 后不串数据；撤权/断线显示正确状态，旧响应不覆盖新目标。
- 禁用组件不 lazy-load/建立其订阅；关闭视图只释放展示需求，不停止 Bot、共享采集或后台工作。
- 资源放置失败时原会话保留；Space 切换、保活、临时层恢复与引用目标正确。
- 使用本地 fixture/adapter 或已授权的只读验证，不需要真实 PR 写操作。保留实际检查、浏览器状态证据与未验证范围。

完成 review 与本地验收后删卡。Issue/Workflow/Device 的独立就绪条件保留 [backlog](../backlog.md)，不作为本卡或页面打磨的统一前置。

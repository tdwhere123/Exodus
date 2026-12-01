# FE-04 — Shell / Space / Domains 组合解耦与 Connected 三明治层瘦身

| 阶段                   | 依赖             | 单写者共享文件                                          |
| ---------------------- | ---------------- | ------------------------------------------------------- |
| Stage 1 · 底层架构重构 | `FE-01`、`FE-03` | `apps/web/src/shell/ConnectedConversationWorkspace.tsx` |

**规范与依据**：[AGENTS.md（Frontend architecture & Deep modules）](../../../AGENTS.md)、[space-architecture §§1–4、§8](../../ui-ux/space-architecture.md)、[前端准则 §2.1–2.3、§2.7](../../ui-ux/README.md#2-前端工程准则强制基线)、[web-ui.md](../../../docs/internals/web-ui.md)。

## 目标

把混入 `shell/` 的会话与交互业务逻辑彻底归还对应能力域，同时消除 `domains/*` 内部「纯展示层 + 过重中间 Controller/Projection + 二次包装 `Connected*` 组件与 `*-connected.css`」造成的三明治臃肿和双层 UI 外壳，让数据接线层变薄、展示契约唯一，并为 Stage 2 真组件北极星同源化及 Stage 3 新请求/资源接入铺平接口。

## 范围内

- **`shell/ConnectedConversationWorkspace.tsx`（667 行）业务职责归位**：
  - 将 Fork envelope 构造、单飞锁与晚到焦点守卫（`L218–263`）归入 `domains/conversation/fork/`（与 `shell/workspace/useWorkspaceFork.ts` 合并去重）；
  - 将时间线请求响应命令与分发槽位（`L94–97,265–310`）下沉至 `domains/conversation/timeline/`，定义为可扩展的声明式请求卡边界（使 Stage 3 `Secret` / `Link` 接入无需再触碰 `shell/`）；
  - 将 Room 收件人草稿投影与失效清理（`L394–462`）、Main 章节锚点与项目准入弹窗状态（`L525–637`）归回 `domains/conversation/{room,history,header}/` 与 `domains/interaction/composer/`；
  - 审视 `shell/workspace/*`，确保 `shell/` 只持有壳层布局、Space 容器挂载与跨视图「打开资源/切换会话」回调注入。
- **压薄 `domains/*` 内部 `Connected*` 三明治层与消除二次包裹外壳**：
  - 核查 `domains/{conversation/room,conversation/fork,work/automation,work/worker,settings}/connected/` 及其独立的 `*-connected.css`（共约 940 行：`fork-connected.css` 338 行、`automation-connected.css` 241 行、`room-connected.css` 224 行、`connected-settings.css` 75 行、`connected-worker.css` 63 行）；
  - 消除 `Connected*` 组件在纯展示组件外额外套一层顶栏、重复头像触发器、额外状态横条或双层容器边框的做法——将合法的加载/错误/保存/操作状态纳入单一展示组件的显式 props/slots 契约，`Connected*` 仅做薄 `client-runtime` 选择器读取与命令绑定，删除冗余 `*-connected.css` 与一次性透传胶水文件。

## 范围外

- 改动产品交互规则、重新设计主题配色或在此卡新增 `Secret`/`Link`/`PR` 业务功能。

## 写入范围

`apps/web/src/shell/**`、`apps/web/src/domains/{conversation,interaction,work,settings,relations}/` 中的 `connected/` 接线层及对应测试（`ConnectedConversationWorkspace.test.tsx` 等）。

## 关键源码事实与必保不变量

- 严格保留重复 Fork 防护与晚到结果焦点守卫、`composerSubmission.ts:173–320` 的快照提交/`unknown` 不重发/同 `requestId` 重试/仅 `accepted` 清草稿，以及 `KeepAliveViewHost` 的 `identityKey` 生命周期与 D30 三种切换分离。
- 纯展示组件在收口后须继续保持无路由、无全局连接依赖即可直接通过 props 在 `/_gallery` 独立挂载（直接支撑 Stage 2 `FE-08`）。

## 验收门禁

- `shell/ConnectedConversationWorkspace.tsx` 退化为纯容器组合与导航注入，既有会话/Room/Fork/准入测试全部通过。
- 上述 5 处 `*-connected.css` 冗余双层壳清理收口，展示组件具备单一完整的状态与事件契约。
- 通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`knip`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

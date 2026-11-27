# F0R2 — 交互目标权威、可复用内核抽取与前端结构守卫

| 状态    | 依赖 | 实现                                                                                 | 评审                                          |
| ------- | ---- | ------------------------------------------------------------------------------------ | --------------------------------------------- |
| planned | F0R1 | Sol（交互目标与草稿）+ AGY2/1 Hydrogen xhigh（7 内核）+ AGY2/1 Hydrogen high（守卫） | `Astra high` 单评审一轮（状态权威与边界红线） |

**规范**：[space-architecture.md](../../ui-ux/space-architecture.md)（§2–§3、§8、§11–§12）、[ui-ux README §2](../../ui-ux/README.md#2-前端工程准则强制基线)、[product](../../specs/product.md) D30。

## 目标

在不破坏旧 ADE 界面的前提下，立住客户端交互目标与草稿唯一权威，将 7 个经验证的可复用底层引擎从 T3 巨石组件中干净剥离到 `apps/web/src/exodus/` 对应能力域（旧调用方改指新位置，旧实现删除），并在 `repository-structure-policy.json` 中以 AST 级结构守卫永久锁死新旧边界与旧目录只减不增白名单。

## 范围内

1. **交互目标与草稿权威**（`apps/web/src/exodus/interaction/`）：
   - `InteractionTarget { conversationId }` 与按目标会话持久的本地草稿存储（`exodus:` 前缀，仅存未发送内容与附件引用）；同一目标多处呈现共享同一权威；
   - 模型、项目、队列等领域状态绝不进草稿，只读 `@exodus/client-runtime/*` 投影；
   - 不迁移旧 `composerDraftStore` 的领域粘性部分，旧 store 随 `F1i` 删除。
2. **7 大可复用内核抽取**（切断对 `ChatView`、`ChatComposer` props、`rightPanelStore` 与线程路由的依赖；旧调用方改为导入新位置并删除旧实现）：
   - Markdown 渲染与流式分块（原 `ChatMarkdown.tsx`）→ `exodus/conversation/markdown/`
   - 时间线行渲染器、审批行、minimap 几何与流式稳定化（原 `MessagesTimeline.logic.ts` 相关段）→ `exodus/conversation/rows/`
   - `html_render` 框（原 `HtmlRenderFrame.tsx`、`BrowserDocumentFrame.tsx`）→ `exodus/conversation/html-frame/`
   - Tiptap 编辑器内核（原 `ComposerPromptEditorTiptap.tsx`）→ `exodus/interaction/editor/`，并新增结构化 **Bot 提及节点** 与 **中文输入法（IME）组合测试**（实测确认 `prosemirror-view` 中文重复上屏修复）
   - Diff 渲染器（原 `DiffPanel.tsx` 内核，改为纯 props 输入，删除 `useThreadRouteRef`）→ `exodus/git/diff-core/`
   - 文件预览器（原 `FilePreviewPanel.tsx` 预览内核）→ `exodus/files/preview-core/`
   - Ghostty 终端内核 → `exodus/environment/terminal/`（`keepAlive` 下跨容器移动不断连）
3. **前端结构守卫与棘轮白名单**：
   - 按 `space-architecture.md` §11 写入 `scripts/ci/repository-structure-policy.json`：
     - 禁止 `apps/web/src/exodus/**` 导入任何旧 ADE 外壳（`ChatView`、`Sidebar`、`ChatComposer`、`composerDraftStore`、`rightPanelStore` 等）；
     - 能力域之间只经公开清单/组件/类型协作，禁止循环依赖；
     - 为旧目录（`apps/web/src/components/` 根、`components/chat/`、`apps/web/src/` 根）建立只减不增的白名单，禁止新增文件；
     - 守卫新外壳禁止硬编码原始颜色字面量（允许 `DESIGN.md` 定义处白名单）。

## 范围外

- 业务视图拼装（`F1a–F1h`）；旧 ADE 外壳删除（`F1i`）；新外壳视觉原语（`F0R1` 已完成）。

## 写入范围

- 新增：`apps/web/src/exodus/{interaction,conversation,git,files,environment}/` 下的内核与目标权威模块。
- 修改：旧调用方导入切换（删除被抽离的旧实现文件）；单写者：`scripts/ci/repository-structure-policy.json`。

## 分片与并行计划

| 波次           | 切片    | 模型                    | 独占写入范围                                                 | 内容与自绿检查                                                                    |
| -------------- | ------- | ----------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Wave 1（并行） | `F0R2a` | Sol `high`              | `exodus/interaction/target/`                                 | 第 1 项目标与草稿权威；卸载、切空间、刷新后草稿保留，同目标多处共享               |
| Wave 1（并行） | `F0R2b` | AGY2/1 Hydrogen `xhigh` | `exodus/conversation/{markdown,rows,html-frame}/` 及旧调用点 | Markdown、行渲染、审批行、minimap、`html_render` 框迁入；旧时间线浏览器测试不回归 |
| Wave 1（并行） | `F0R2c` | AGY2/1 Hydrogen `xhigh` | `exodus/interaction/editor/` 及旧调用点                      | Tiptap 迁入、结构化 Bot 提及节点、中文 IME 浏览器测试                             |
| Wave 1（并行） | `F0R2d` | AGY2/1 Hydrogen `xhigh` | `exodus/{git/diff-core,files/preview-core}/` 及旧调用点      | Diff 渲染器与文件预览器迁入，Diff 彻底脱离线程路由                                |
| Wave 1（并行） | `F0R2e` | AGY2/1 Hydrogen `xhigh` | `exodus/environment/terminal/` 及旧调用点                    | Ghostty 终端内核迁入，`keepAlive` 下移动不断连                                    |
| Wave 2         | `F0R2f` | AGY2/1 Hydrogen `high`  | `scripts/ci/repository-structure-policy.json` 与反例单测     | 第 3 项结构守卫落地与分层快门禁                                                   |

## 关键事实与落点

- `ChatView.tsx`（179 KB / 4,133 行单函数）、`ChatComposer.tsx`（169 KB / ~80 props）、`composerDraftStore.ts`（198 KB / 92 消费者）、`rightPanelStore.ts`（60 KB / 64 消费者）均不在本卡改造或迁移，只切掉被抽离内核对它们的反向依赖，整块留待 `F1i` 删除。
- `prosemirror-view` 中文 IME 重复输入问题需在 `F0R2c` 浏览器测试中实测确认，未测不得宣称已修复。

## 验收

- **交互目标**：同一目标两处挂载共享一份草稿；查看资源/切换空间不改变目标；草稿不含领域执行状态。
- **内核抽取**：7 大内核在画廊五态中可独立挂载渲染；旧 T3 界面受影响的浏览器测试全绿；Diff 不再读路由；中文 IME 与 Bot 提及测试通过。
- **结构守卫**：`pnpm check:structure` 附带反例单测证明能拦截 `exodus/` 导入旧壳与旧目录新增文件。
- **分层快门禁**：`pnpm typecheck`、`pnpm lint`、`pnpm check:structure`、`pnpm run knip:check:{files,exports}`、定向 `vp test run` 与隔离浏览器测试。

## 完成记录

（待填写）

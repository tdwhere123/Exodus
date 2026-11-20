# E06 — 中央会话视图、Composer 控制带、右侧四合一面板与工作轨道 UI

**状态：前端阶段已验收归档（2026-11-21；Alaya 记忆与通用 §6.1 Context 替真留至晚期 `E04`）。**

## 权威规范与 UI 区域索引

| 职责域 | 权威文档与精确章节 | 拥有关系 |
| --- | --- | --- |
| 中央视图与身份迁移 | [`Zone 02`](../../ui-ux/zones/02-center-chat-and-identity.md)（[`§1`](../../ui-ux/zones/02-center-chat-and-identity.md#1-中央三类视图与右栏同步规则) · [`§2`](../../ui-ux/zones/02-center-chat-and-identity.md#2-身份块迁移与-记忆-浮层) · [`§5`](../../ui-ux/zones/02-center-chat-and-identity.md#5-实现参考与代码上下文附录供子代理一步到位阅读)） | 中央主区交互、过程折叠与同步权威 |
| 右栏、磁吸身份与毛玻璃拓扑 | [`Zone 03`](../../ui-ux/zones/03-right-panel-and-work-tracks.md)（[`§1`](../../ui-ux/zones/03-right-panel-and-work-tracks.md#1-右栏容器四枚纯图标-tab-与文件预览更改边界) · [`§2`](../../ui-ux/zones/03-right-panel-and-work-tracks.md#2-顶部身份区重叠磁吸展开magnetic-overlap与右键菜单2026-11-20-修订) · [`§3`](../../ui-ux/zones/03-right-panel-and-work-tracks.md#3-下部区域纯图形多泳道拓扑图--非活跃分支毛玻璃变暗直显文字2026-11-20-确认定稿) · [`§4`](../../ui-ux/zones/03-right-panel-and-work-tracks.md#4-工作状态结果交付失败重试与三级取消边界) · [`§5`](../../ui-ux/zones/03-right-panel-and-work-tracks.md#5-实现参考与代码上下文附录供子代理一步到位阅读)） | 右栏与分支拓扑图最高权威（2026-11-20 定稿） |
| Composer 与队列 | [`Zone 04`](../../ui-ux/zones/04-composer-and-queue.md)（[`§2`](../../ui-ux/zones/04-composer-and-queue.md#2-composer-主体modeleffort-与整-turn-冻结) · [`§3`](../../ui-ux/zones/04-composer-and-queue.md#3-运行中队列等待条与-stop-契约) · [`§5`](../../ui-ux/zones/04-composer-and-queue.md#5-实现参考与代码上下文附录供子代理一步到位阅读)） | 输入、Model/Effort、`@`、`cwd` 与 IME 权威 |
| Room 协作与 RPC | [`Zone 05`](../../ui-ux/zones/05-room-collaboration.md)（[`§2`](../../ui-ux/zones/05-room-collaboration.md#2-消息路由投递冻结与交办记录) · [`§7`](../../ui-ux/zones/05-room-collaboration.md#7-实现参考与代码上下文附录供子代理一步到位阅读)） | Room 共享流、多收件控制与 RPC 权威 |
| 架构与视觉 | [`架构 §3.1–3.3`](../../specs/core-architecture.md#31-分域状态合同) · [`§6.1`](../../specs/core-architecture.md#61-请求上下文接口与证据) · [`visual §5–8`](../../ui-ux/visual-spec.md#5-形状间距与层级) · [`README`](../README.md) | 消费 `E01`–`E03` 真实回执与投影，不推导终态 |

---

## 1. 目标、范围与防走偏红线

- **目标与拥有路径：** 改造 `packages/native-client/src/client/` 的 `shell/{center-workspace,center-branch-view,composer,right-panel,identity-stage,work-track-graph,branch-view-models,bot-context-menu,scroll-index}` 与 `transcript-panel.tsx`，交付四类中央视图、Composer 控制带、右栏四合一面板、重叠磁吸身份区与毛玻璃分支拓扑图，并逐条接真 `E01`–`E03`。
- **四类中央视图控制差异：**
  - `Main`：后台 `Worker`/`Fork` 不锁输入；自身 `Turn` 未结束前主发送为入队请求，拿到原生回执前维持 sending/待核实，严禁乐观标 `queued`。
  - `Fork`：顶栏显分支会话名（≠任务标题）与 `返回原对话`（还原锚点/滚动/草稿/右栏）；Composer 改 Model/Effort **仅作用于本分支后续请求，不反写 `Bot` 默认**。
  - `Worker`：**纯只读，严禁渲染聊天 Composer**；`回原对话补充要求` 回到原发起 `Main`/`Room` 并带 `workItemId`（绝不一刀切跳 `Main`）。
  - `Room`：按 `seq` 原位流式；Composer **严格只读**（无 Model/Effort 覆盖）；已发消息下按 `deliveryId` 单独取消未 `claim` 项或 Stop 指定 `Bot`（绝不误杀他成员）；不做原位编辑，引导追加自然更正。
- **右栏与文件硬边界：** ① 严禁右栏文件树拖拽进聊天；② 看旧资源绝不改 Composer 未来 `cwd`，预览去重按 `(executionTarget, workspace, resourceId, viewKind, version)`；③ 后台事件不自动弹开右栏或抢 Tab，右栏不复制迷你聊天框，点拓扑节点直切中央；④ 零假后置按钮（无「重新生成」、`1/n` 或「恢复文件」，Diff/回收≠`git checkout/merge`）。

---

## 2. 分步可执行切片（Deliverables）

详细视觉尺寸、轻量向上 Model/Effort 选择器、重叠磁吸头像与毛玻璃拓扑见 [`Zone 02`](../../ui-ux/zones/02-center-chat-and-identity.md)–[`Zone 05`](../../ui-ux/zones/05-room-collaboration.md)：

1. **切片 6.1 — 中央消息流、过程单行折叠与身份块迁移：** 基于 `DSH ui-chat/ui-tool` 落地用户轻气泡 / Bot 无气泡、实质中间回复保位、过程单行真实计数折叠与展开（失败/待批不隐藏，自然流式无打字机特效）、`scroll-index` 与中央⇄右栏身份块共享迁移。
2. **切片 6.2 — Composer 控制带、`@` 双类引用、`cwd` 与 IME/Send/Stop：** 接通 DSH 目录 Model 与轻量向上 Effort 选择器、`@Bot`/`@文件` 结构化芯片（文件保 `workspaceTarget+version`）、临时附件重试、轻量 `cwd` 条及中文 IME `isComposing` 保护下的 Send/Queue/Steer/Stop 形变。
3. **切片 6.3 — 同 `Session` 等待条与 `Room` 多收件控制：** `Main`/`Fork` 等待条展开、未 `claim` 纯文本乐观版本编辑/移除与冻结配置校验的 `Steer`（不符拒绝保队列，不静默换模型）；`Room` 只读模型栏、多 `Bot` 并行状态行与按 `deliveryId` 独立取消/Stop。
4. **切片 6.4 — 右侧纯图标四合一面板与资源去重：** 对接 `DSH` 右栏、`ui-sidebar-files`、`ui-sidebar-documentpreview` 与 `workspace-changes`，落地四纯图标+流体提示、按对象记忆 Tab、`320px–60vw` 弹性调宽与多文件去重标签。
5. **切片 6.5 — 重叠磁吸身份、毛玻璃拓扑图、`Room` 聚焦与「待处理」联动：** 按 [`Zone 03 §2–§3`](../../ui-ux/zones/03-right-panel-and-work-tracks.md#2-顶部身份区重叠磁吸展开magnetic-overlap与右键菜单2026-11-20-修订) 落地重叠磁吸头像与右键菜单、纯图形毛玻璃拓扑直切中央 `Main`/`Fork`/只读 `Worker`、`Room` 聚焦仅滤右栏轨道（不藏中央、不改 Composer/Context/记忆、不唤醒模型）及会话/全局「待处理」幂等回执，替真 `E01`–`E03`。

- **切片 6.2/6.3 合同补充：** 区分「下一次发送默认」与每条已接受请求的冻结配置；SQLite 已发表、DSH 已接纳、实际请求已消费三事实分离；丢回执显待核实；模型就绪、执行与出处独立组合。
- **前端阶段盲区与 T3 Code（MIT）补充（2026-11-19）：** ① 借鉴划词引用回填、逐附件重试/移除与排队 follow-up（禁将 Room 拆多独立线程/worktree）；② 双窗口/重连按提交修订共用唯一 `requestId` 先对账；③ 附件暂存→发送→受众引用→衍生图清理与删 Bot 互锁，Room 发送前提示媒体能力不兼容；④ 多 Bot 流式仅在跟随底部时自动滚底，否则锚定偏移保护划词与 IME 焦点。

---

## 3. 未核上游接线点（`NOT_VERIFIED`）

- 原生队列（`followup`/`steer`/未 `claim` 编辑/`keepInbox: true`）、Desktop vs Web 拖入差异、实时拓扑取消/重试与右键 RPC 详列于 [`Zone 03 §6`](../../ui-ux/zones/03-right-panel-and-work-tracks.md#6-未接通--待核边界-unwired--not_verified)、[`Zone 04 §6`](../../ui-ux/zones/04-composer-and-queue.md#6-未接通--待核边界-unwired--not_verified) 与 [`Zone 05 §8`](../../ui-ux/zones/05-room-collaboration.md#8-未接通--待核边界-unwired--not_verified)。

---

## 4. 验证门禁与完成判据（Done means）

**前端阶段完成（frontend phase complete）：** `6.1`–`6.5` 视图/交互、刷新/失败/恢复与下方已就绪 DSH/Host 真边界检查全过；记忆跳转与通用 `§6.1` Context 缺口走同端口 `mock_unwired`，未接线操作不可用。当前验正常接纳/成员门禁下 Room 路由与新共享消息，不依赖真实 `E04`；`3.4` 候选/最终授权/证据消费与通用撤权留至 [`E04 4.6`](../E04-alaya-integration-acl-and-import-pipeline.md#3-分步可执行切片) 关闭。

- **真实 Host 端到端（接入 `E01`–`E03`）：** `Main` 流式与过程折叠 → 忙时入队编辑未 `claim` 文本与 `Stop` 保队列 → 派发只读 `Worker`（无聊天框、补充回原会话带 `workItemId`）与可对话 `Fork`（改分支模型不改默认、返回精确回锚点）→ `Room` 多 `@` 并行流式与头像聚焦仅筛右栏轨道。
- **冻结与投递证据联调：** 工具执行中改模型/Effort/下一 `cwd`，后续 Step 仍用旧冻结快照、新 Turn 用新默认；丢回执刷新不假报 `queued`、不重复提交；Room 候选被过滤/裁剪不标已消费。
- **防污染回归：** ① 中文拼音候选态按 Enter 100% 只上屏不误发；② 预览旧 `Worker` 文件后 Composer 下一 `cwd` 不跳变；③ 审批项关面板/刷新仍留「待处理」直至收到真实回执；④ 全量 `pnpm build && TMPDIR=/tmp pnpm check` 与 `workspace-shell.spec.ts` 绿灯。

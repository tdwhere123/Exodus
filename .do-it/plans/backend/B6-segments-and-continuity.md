# B6 — 执行段、Pi 空闲压缩、交接与轨道投影

| 状态    | 依赖 | 实现                                                                 | 评审                                  |
| ------- | ---- | -------------------------------------------------------------------- | ------------------------------------- |
| planned | B5   | GPT-6.2 Sol high + AGY2 Gemini 4 Hydrogen xhigh → AGY2 Hydrogen 收口 | 单评审一轮（Neon 或 Astra，红线快检） |

**规范**：[conversations §3–§5](../../specs/conversations.md#3-main-连续时间线与执行段)、[architecture §1](../../specs/architecture.md#1-运行结构与目录)、[architecture §4](../../specs/architecture.md#4-状态域与环境观察六分离)；产品决定 D08–D13、D25、D27。

## 目标

每个 Bot 的 Main 呈现为跨无项目与多项目的连续时间线：切项目默认续接最近有效段，重新开始支持干净或带摘要续接，空闲压缩连同全仓消费者一次性原子替换为 Pi 窗口与缓存 TTL 机制，长历史支持零模型请求的章节与轨道锚点跳读。

## 范围内（功能与局部架构重整）

- **当前新发送指针与段连续性**：带版本原子切换；切换后旧段已接纳队列与运行在原线程、原目录独立收尾，按真实 Run 投影，不捏造 Bot 全局忙闲。
- **切项目与无项目往返（D10、D25）**：切入项目先验 `BotProjectGrant`，无准入返回“需授予准入”，不切段、不建线程。切回已有项目或无项目（`projectId = null`）默认续接最近有效段，否则懒建新段；回到已有段时按授权与预算带入离开期间其他 Main 段的有界近期交流，**切换动作本身零模型请求**。支持“开新段”与重验准入的“恢复指定段”。
- **重新开始与安全失效换段（D09、D11）**：重新开始一律新建底层线程，默认干净上下文，可一键选“带本段摘要续接”（定义 L1 确认卡合同）。不可安全重放段在下次发送前阻断旧材料重放并换干净段，仅携带合法材料并在时间线记录原因。
- **空闲压缩全链路原子去 Claude 化重整（局部重整，D13、D27）**：
  - 一次性原子重整 `IdleCompaction`、`IdleCompactionService`、`packages/shared` 压缩模块及其全部活跃消费者（含 `packages/shared/package.json` 导出、`packages/client-runtime/src/state/contextWindow.ts`、`apps/web/src/components/chat/MessagesTimeline.logic.ts`、**`apps/mobile/src/lib/threadActivity.ts`** 与设置解析）：**彻底删除 `claudeCompaction` 旧模块名、Claude 实例硬编码与过时专属测试**。
  - 缓存 TTL 读取 Pi `getPromptCacheTtlMs`：返回 `undefined`（缓存关闭或模型无 TTL）**或当前上下文 token 未达模型窗口阈值**时直接跳过（零请求）；满足窗口阈值且有正常 TTL 时，在缓存过期前约 2 分钟发起受 `B3` 发送屏障保护的单次维护压缩请求（不产生新对话 Run），并与 Pi 缓存保温（`idle` 模式）协调去重。
  - 记录压缩摘要定位、覆盖范围与来源引用，时间线投影可展开轻提示。
- **交接选材与公共装配对接**：依托 `B4R2` 拆出的交接规划模块与 `ContextHandoffService`，向 `ContextAssembler` 提供交接材料（最近一份全来源可披露的压缩摘要 + 有界近期交流 + 用户显式引用），切换时不调模型；目标段首 Run 持久化 handoff 证据，恢复时重验权限，受污染混合摘要整体舍弃。供 `B9` 复用。
- **章节与跨段轨道投影**：`exodus_chapter_anchors` 表；用户标记/改名与自动路标（仅项目切换点与跨天分隔，零模型调用）。依托 `B4R2` 时间线单事务只读查询模块，提供整线比例刻度桶、`windowAround(anchorId)` 跨段定位与早期历史检索；跳读零模型请求、不改当前发送指针。

## 范围外（零兼容与旧壳边界）

- **本卡直接替换删除（零兼容原子切净）**：在同一切口内跨全部五个活跃包（`shared`/`client-runtime`/`web`/`mobile`/`server`）彻底删除 `claudeCompaction`、Claude 硬编码分支、旧导出及专属测试；同步更新活跃 web/mobile 消费者。
- **暂不动 / 归属他卡**：轨道与章节的新前端视觉界面（`F0/F1`）；Room 成员 binding 重建与 Room 历史材料（`B7`）；严格 Fork 与带摘要续接命令入口（`B9`）。

## 写入范围

`apps/server/src/exodus/{segments,handoff,chapters,timeline}/`、`apps/server/src/orchestration-v2/commands/thread/{contextTransfer,contextTransferState}.ts`、`apps/server/src/orchestration-v2/continuity/{ContextHandoffService,ContextHandoffDelivery}.ts`、`apps/server/src/orchestration-v2/projection/{historyWindow,localTimeline,timelineIndex}.ts`、`apps/server/src/orchestration-v2/policy/IdleCompaction.ts`、`apps/server/src/orchestration-v2/reactions/IdleCompactionService.ts`、`packages/contracts/src/settings/settings.ts`、`packages/shared/src/orchestration/v2/claudeCompaction.ts`（替换及 `packages/shared/package.json` 导出）、活跃消费点 `packages/client-runtime/src/state/contextWindow.ts`、`apps/web/src/components/chat/MessagesTimeline.logic.ts` 与 `apps/mobile/src/lib/threadActivity.ts`、章节迁移（跨卡共享 `apps/server/src/persistence/Migrations.ts` 按协调者单写者领取）、`packages/client-runtime/src/exodus/{segments,timeline}/`。**可与 `B8` 并行推进；路径已按 `B4R2`/`B4R3` 刷新，开工前执行 Pre-flight 模块重审。**

## 分片与并行计划（单切片 15–25 分钟自绿预算）

| 波次                 | 切片             | 模型                                            | 独占写入范围                                                                                                                                                                                                                                                                                                                                                                                                                             | 负责内容与独立自绿检查                                                                                                                                 |
| -------------------- | ---------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wave 1（并行顺序组） | `B6a`（`a1→a2`） | GPT-6.2 Sol high                                | `apps/server/src/exodus/{segments,handoff}/`、`apps/server/src/orchestration-v2/commands/thread/{contextTransfer,contextTransferState}.ts`、`apps/server/src/orchestration-v2/continuity/{ContextHandoffService,ContextHandoffDelivery}.ts`                                                                                                                                                                                              | `a1` 版本化发送指针、项目/无项目往返续接与重新开始/安全失效换段；`a2` 首 Run 授权交接选材与证据（S14 段部分、S15）                                     |
| Wave 1（并行顺序组） | `B6b`（`b1→b2`） | `b1` AGY2 Hydrogen xhigh；`b2` GPT-6.2 Sol high | `apps/server/src/orchestration-v2/policy/IdleCompaction.ts`、`apps/server/src/orchestration-v2/reactions/IdleCompactionService.ts`、`packages/contracts/src/settings/settings.ts`、`packages/shared/src/orchestration/v2/claudeCompaction.ts` 及 `packages/shared/package.json`、`packages/client-runtime/src/state/contextWindow.ts`、`apps/web/src/components/chat/MessagesTimeline.logic.ts`、`apps/mobile/src/lib/threadActivity.ts` | `b1` 原子替换 `claudeCompaction` 共享模块及 `shared`/`client-runtime`/`web`/`mobile`/`server` 五包全部消费者；`b2` 真实 Pi 窗口阈值+TTL 调度与摘要记录 |
| Wave 1（并行）       | `B6c`            | AGY2 Hydrogen xhigh                             | `apps/server/src/exodus/{chapters,timeline}/`、`apps/server/src/orchestration-v2/projection/{historyWindow,localTimeline,timelineIndex}.ts`、章节迁移、轨道合同、`packages/client-runtime/src/exodus/{segments,timeline}/`                                                                                                                                                                                                               | `exodus_chapter_anchors` 与自动路标、单事务一致 `windowAround(anchorId)` 与整线刻度桶、早期历史检索与客户端投影（S17）                                 |
| Wave 2（合流）       | `B6d`            | AGY2 Hydrogen xhigh                             | 基于 `B6a`–`B6c` 合流分支及根装配                                                                                                                                                                                                                                                                                                                                                                                                        | 串联 `B6b` 真实压缩摘要被 `B6a` 交接消费并由 `B6c` 时间线投影轻提示，闭合 S14（段）、S15、S16、S17                                                     |

## 关键事实与落点

- **卡前核心算法审视（开工前 1 页拆解给用户确认）**：审视 `IdleCompaction`（Pi 窗口阈值 + TTL 触发）、`ContextHandoffService` 选材裁剪以及 `historyWindow`/`timelineIndex` 长历史跨段跳读索引算法，确认哪些直接简化重写。
- `B6b1` 必须在同一提交同步更新 `shared`、`client-runtime`、`web`、`mobile`（`threadActivity.ts` 及测试）、`server` 五包的压缩模块导入，保证五包编译与定向单测全绿且全仓零 `claudeCompaction` 残留。

## 验收

- **评审聚焦与分层快门禁（3–5 分钟，不跑全仓旧测试）**：单评审一轮红线快检聚焦五包原子替换零 `claudeCompaction` 残留、真实 Pi TTL/窗口阈值跳过与单次触发、项目准入拒访、授权交接、旧段队列归属与零请求跳读；合并前跑通静态快检 + 五包定向测试 + 核心 Pi 安全红线烟测。
- **S14（段部分）**：同 Bot 两个段并行运行互不阻塞，停止与结果精确归属原段。
- **S15**：无准入切项目被拒且当前段不变；往返项目与无项目续接最近有效段并带入有界近期交流；旧段原目录收尾；重新开始默认干净，带摘要续接仅含合法材料。
- **S16**：真实 Pi + 测试端点验证 **TTL 为 `undefined` 或上下文未达窗口阈值**时测试端点零请求跳过；满足阈值且有正常 TTL 时在缓存过期前触发单次压缩；切段交接直接消费该摘要，切换动作本身测试端点零请求；全仓无 `claudeCompaction` 残留。
- **S17**：长历史仅加载最近十轮时 `windowAround` 准确跳读早期锚点，浏览后新发送仍落入当前段。

## 完成记录

（待填写）

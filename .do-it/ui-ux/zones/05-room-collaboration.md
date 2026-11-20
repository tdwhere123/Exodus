# Zone 05｜Room 多 Bot 协作与共享时间线

> **单区作战规范**：本文件自包含 Room 创建与 `Coordinator` 职责交接、`@` 精准路由 vs 默认 Coordinator 路由、共享正式时间线（`seq`）与原位流式更新、跨 Bot 选择性上下文同步、交办记录、per-member 忙闲队列控制、追加更正以及 Room 共享记忆与撤权边界。
> **权威来源**：[ux-ui-design.md](../ux-ui-design.md) §11；[visual-spec.md](../visual-spec.md) §3.1、§3.4、§7.3；[ui-components-and-api-reference.md](../ui-components-and-api-reference.md)（Room 协作章节）；后端与内存合同见 [core-architecture.md](../../specs/core-architecture.md#5-room-协作消息与协调职责) 与 [alaya-memory-and-source-contract.md](../../specs/alaya-memory-and-source-contract.md#2-botroom-与委派的访问边界)。

---

## 1. Room 定义、创建与 `Coordinator` 职责交接

### 1.1 已确认产品决策 (Confirmed)

- **Room 架构定位**：Room 是用户与多个持久 Bot 的**共享正式时间线**。Exodus Host 仅拥有成员列表、路由、`Coordinator` 职责、共享正式序列（`seq`）与业务投影；实际模型与工具仍由**各 Bot 在该 Room 独立的 DSH Session（`roomId + botId`）**执行，绝不新造执行引擎，也不把 Room 缩成单个 Lead Session。
- **`Coordinator` 是可更换职责，不是新 Agent 类型**：
  - 创建 Room 时选择现有持久 Bot、填写名称并指定一位 `Coordinator`。
  - `Coordinator` 必须属于该 Room 的有效持久 Bot 成员；**不天然获得成员管理权、来源授权权或其他 Bot 私有记忆的访问权**。
  - 成员增减与 `Coordinator` 调整只在 Room 资料/设置（或已授权的快捷菜单，见 [Zone 03](03-right-panel-and-work-tracks.md#2-顶部身份区重叠磁吸展开magnetic-overlap与右键菜单2026-11-20-修订)）进行；顶部身份区点击只做工作轨道聚焦。
- **原子换人与降级边界**：
  - 移除当前 `Coordinator` 与指定继任者在**同一次受控变更**中完成。
  - 正常更换 `Coordinator` **不重建 Room、不重跑已接受工作、不迁移任何私人记忆或个人任务**；全局更换主 Bot **绝不自动改动**已有 Room 的 `Coordinator`。
  - 无有效继任者时：保留历史与已有工作，**暂停新的无 `@` 请求并提示用户指定新 `Coordinator`**；明确 `@` 收件人与仍获授权的已有工作仍按各自路径运行。**不做自动选举或定时轮换**。

### 1.2 工程默认 (Engineering Default)

- **创建草稿默认**：新建 Room 草稿时自动加入当前主 Bot 作为成员与默认 `Coordinator`，用户提交前可自由调整。

---

## 2. 消息路由、投递冻结与交办记录

### 2.1 已确认产品决策 (Confirmed)

- **零额外唤醒路由规则**：
  - **无 `@` 消息**：路由给当前 `Coordinator`，由其在正常 Turn 中自行回答，或按需向特定成员交办。
  - **明确 `@` 一个或多个 Bot**：**直接投递给这些点名目标**，不额外唤醒 `Coordinator` 或未点名成员，**绝不做“全员先跑一次相关性判断”**。
  - **静默操作**：加入 Room、查看历史、切换右栏头像聚焦、展开交办记录或打开工作卡**绝不唤醒任何模型**。
  - **强类型 `@` 隔离**：`@Bot` 与 `@工作区文件` 使用不同结构化引用类型和稳定 ID，**严禁按纯字符串或同名标签猜测收件人**。
- **一次提交、分目标冻结与独立投递**：
  - 用户原消息在 Room 时间线**只提交一次**。Host 接受时一次性冻结原文版本、实际收件人集合、`Coordinator` 及职责版本、各目标当前默认模型与执行目录，并为每个收件人生成独立的 `deliveryId`。
  - 已接受的投递**不因随后更换 `Coordinator`、修改默认模型或切换头像聚焦而被重路由**。
  - **`claim` 前实时权限重核**：离开、撤权或归档的目标不可凭旧快照继续读取，按真实状态呈现取消、不可投递或待处理。
  - **部分失败隔离**：多收件人中部分失败时，完整保留其他成功投递；**重试仅针对失败收件人，绝不复制原用户消息**。
- **交办记录（Delegation Record）**：
  - 当 `Coordinator` 真正完成交办并获受托方接受后，在共享正式时间线保留一条简洁可点击记录，如 **`已交给 Bot A、Bot B`**（仅列真实接受对象；请求中、拒绝与失败如实呈现）。
  - 点击该记录定位右栏/中央对应工作节点，不唤醒模型。`Worker` 内部调度与完整工具日志**不铺进 Room 共享聊天**；向共享流贴入片段或结果前，必须由 Host 核验来源与 Room 受众授权。
- **只读模型显示**：Room Composer 与已接受消息上的模型信息均遵循 [Zone 04](04-composer-and-queue.md#2-composer-主体modeleffort-与整-turn-冻结) 的只读与冻结展示规则。

---

## 3. 共享正式时间线、原位流式与跨 Bot 选择性同步

### 3.1 已确认产品决策 (Confirmed)

- **单一时间线 + 各自身份**：所有成员 Bot 以自己的身份光球与 `identity-ink` 名称在共享时间线正式发言，**不分并排私聊列**。
- **稳定位置原位流式（In-Place Streaming）**：
  - Bot 首次进入共享正式流时由 Host 分配稳定的提交位置（`seq`），后续流式 token、正文与富组件**原位更新**。
  - 其他并发回复的 Bot 按各自**实际提交次序追加**，不等前者答完，也**绝不按完成时间重新排序**。
  - Host `seq` 决定共享时间线业务顺序，各 DSH Session 仍维护自身事件顺序。暂态流与最终持久消息以同一稳定身份核对，断线可回读，**绝不重复发言，也不把中断半段标为已完成**。
- **不自动复述**：保存共享消息、用户浏览、成员上下文注入与模型唤醒四者分离。其他 Bot 正在流式输出的暂态片段不能冒充已确认最终内容。**`Coordinator` 不自动重复转述或总结其他成员已正式发表的结果**；仅在用户明确要求总结时形成正常请求。

### 3.2 工程默认：跨 Bot 选择性上下文同步 (Engineering Default)

- **按需在下次请求装配，绝不全量复制群聊**：Room 共享时间线不等于向每个成员的 DSH Session 广播复制全量消息。
- 仅当某成员 Bot **实际接到下一次 Room 请求**时，Host 才按 `(该 Bot 可读) ∩ (Room 可交付)` 的最新权限，挑选此前已稳定提交且必要的其他成员消息或可追溯摘要：
  - 必须标清原作者、来源引用与顺序，并按稳定消息身份去重；
  - 绝不为同步上下文而唤醒未受指派的空闲 Bot；
  - 绝不把其他成员的发言伪装成新的用户指令；
  - 模型实际消费范围由该请求的真实 **Context Snapshot** 证明（见 [Zone 04](04-composer-and-queue.md#1-context-用量环与真实快照明细)），**严禁以页面“已读”或最大 Room `seq` 猜测**。

---

## 4. 多收件人忙闲控制与自然更正

### 4.1 已确认产品决策 (Confirmed)

- **按成员 Room Session 独立判定忙闲**：
  - 若 `Bot A` 空闲而 `Bot B` 正在该 Room 流式输出，发送 `@A @B` 后：`A` 立即开始处理，`B` 的那份进入 `B` 在该 Room Session 的 FIFO 队列。`B` 的私聊（`Main`）或独立 `Fork`/`Worker` 忙碌不阻塞 Room 队列。
  - 用户消息下方以轻量状态行呈现真实分项状态，如 **`A 回复中 · B 排队中`**。点击其中某个 Bot 展开其 `deliveryId` 对应的等待、取消、补充或停止控制，严禁错控其他会话。
- **精确取消与停止范围**：
  - 可单独取消 `B` 尚未 `claim` 的投递；**`取消所有尚未处理的发送`** 仅作用于**当前这条消息**下仍待处理的收件投递，不清整个 Room、不停已开始的回复、不撤销已完成结果。取消与 `claim` 竞态以 Host 回执为准。
  - **Stop** 仅针对指定 Bot 的当前 Room Session 活动 Turn，并保留该 Session 原 FIFO 队列（`keepInbox: true`）；严禁通过 Room 入口误杀其他成员正在进行的回复。
- **右栏头像展开与轨道聚焦联动**：Room 身份块迁移、三级头像尺寸（聚焦/Coordinator `~52–56px` > 其他长期 Bot `~36px` > Worker `~24–28px`）、点击聚焦过滤轨道且不隐藏中央时间线、头像右键菜单，全部统一遵循 [Zone 03](03-right-panel-and-work-tracks.md#2-顶部身份区重叠磁吸展开magnetic-overlap与右键菜单2026-11-20-修订)。

### 4.2 工程默认：Room 仅追加自然更正 (Engineering Default)

- **提交后保留原文，不做原位编辑**：Room 消息一经提交进入共享时间线即保持原文不可原位改写（与 `Main`/`Fork` 单 Session 未 `claim` 文本编辑明确区分）。
- 用户需要修正时，直接向相关 Bot 追加一句更正消息并明确收件人：
  - 仍在排队的 `B` 按 FIFO 顺序先收到原话、再收到更正，不自动合并改写；
  - `A` 已执行的操作不回滚，旧模型输出不重写为新版本；
  - 更正不会自动发给之后换上的新 `Coordinator`。发送前的草稿在本地可自由编辑。

---

## 5. Room 共享记忆与撤权边界

### 5.1 已确认产品决策 (Confirmed)

- **共享历史与独立认知分离**：
  - 新加入成员在当前权限下可读取加入前的完整共享历史，**入群不自动触发模型生成摘要或灌入全文**。
  - Room 具备共享记忆范围，长期留存什么由 Alaya 决策（共同决定/任务背景，而非逐句入库）；各 Bot 对同一 Room 来源形成各自独立认知，**同源多次读取绝不算多份独立证据**。
  - **私有记忆永不合库**：正常委派只传递该任务必需且获授权的摘录，绝不授予整库读取权；**同伴转述“用户已批准”绝不是授权凭据**。
- **跨会话召回与实时撤权**：
  - 仍具访问权的成员可在私聊中按需召回 Room 来源并追溯原共享消息；跨另一个 Room 分享时必须重新核查新受众、任务与来源权限（曾经看过≠永久可用）。
  - **成员移除或来源撤权**必须在 Host 服务端真实生效——同步门控后续 Alaya Recall、条目展开、缓存读取以及**受影响旧 Session 下次请求的上下文重放**，严禁只在界面隐藏头像。
  - 永久删除某成员 Bot 时，该 Bot 已正式发表的 Room 共享消息继续保留，作者显示为不可反向解析的 **`已删除`** 墓碑（见 [Zone 06](06-profile-memory-and-settings.md#4-设置权限与-bot-生命周期)）。

---

## 6. 视觉与参考组件映射 (Visual & MIT Reference Mapping)

| 参考组件 / 参照 | 许可 | 映射职责 | 采用边界 |
| --- | --- | --- | --- |
| `kokonut:ai-message-queue` / `ai-elements:queue` | MIT / Apache-2.0（须入 `NOTICE`） | Room 单成员等待条与队列展开列表 | 绑定真实 `deliveryId` 与目标 Room Session，不做跨 Bot 统一队列 |
| `motion-primitives:morphing-popover` | MIT（须入 `NOTICE`） | 多收件人状态行展开单个 Bot 投递控制菜单 | 焦点与 Esc 回收须回到对应 Bot 状态芯片 |
| Slack Threads / T3 Code `thread-sidebar` | 公开产品文档参照 | 主流共享时间线 + 右栏分支/轨道的层次感 | Slack 线程≠Exodus Worker/Fork，不引入大团队多层频道密度 |
| **Leibox（Share Invite）** | **无开源授权**（[声明](https://leibox.pantoria.cn/copyright)） | 仅作头像组与成员列表展开节奏观察 | **严禁复制任何代码、TSX 或 GSAP 引擎**；且**严禁引入**外部人员邀请、链接分享或 `Owner/Editor/Viewer` 角色体系 |

---

## 7. 实现参考与代码上下文附录（供子代理一步到位阅读）

### 7.1 本地 MIT 参考源码与协作交互要点（主检出 `.do-it/tmp/ui-ref/`，已入 `NOTICE`）
- **多收件人投递控制浮层（`morphing-popover`）**：`.do-it/tmp/ui-ref/morphing-popover.tsx`（MIT, Copyright (c) 2024 ibelick）——点击 `A 回复中 · B 排队中` 状态芯片展开单 Bot `deliveryId` 控制菜单，`Escape`/外点回收焦点。
- **成员并发与分支对照（`kokonut:ai-agent-lanes` / `ai-branches`）**：`.do-it/tmp/ui-ref/ai-agent-lanes.tsx` 与 `.do-it/tmp/ui-ref/ai-branches.tsx`（MIT, Copyright (c) 2025 kokonutUI）——多成员并行状态与独立泳道参照，与 Zone 03 重叠磁吸成员簇 + 毛玻璃分支拓扑图联动。
- **只读底栏与列表节奏（`solidglass:workspace`）**：`.do-it/tmp/ui-ref/solidglass-workspace.tsx`（MIT, DeepLethe）——紧凑只读模型提示与成员队列行。
- **Leibox 严格禁令**：无开源授权，严禁复制 Share Invite 代码或 GSAP，亦严禁引入外部邀请、链接分享或 `Owner/Editor/Viewer` 权限体系。

### 7.2 当前仓库核心文件地图（`packages/native-client/src/client/`）与 Room Host RPC
- **客户端模块**：`orb/room-orb-cluster.tsx`（`RoomOrbCluster` 重叠成员簇 + `+N` 溢出）、`shell/center-workspace.tsx`（共享正式时间线、Room 只读模型栏）、`shell/composer.tsx`（Room 只读配置与 `@Bot`/`@文件` 结构化引用）、`shell/identity-stage.tsx`（Room 磁吸聚焦主位）、`shell/app-shell.tsx`（`roomFocusBotId` 仅滤右栏轨道）、`rail/left-rail.tsx`（Room 分区与三类独立徽标）。
- **Room Host RPC（`packages/protocol/src/host-command.ts` & `room-command-codecs.ts`，经 `data/host-rpc.ts` 调用）**：`createRoom`、`getRoom`、`listRooms`、`addRoomMember`、`removeRoomMember`、`handoffCoordinator`、`archiveRoom`、`restoreRoom`、`sendRoomMessage`、`cancelRoomDelivery`、`markRoomRead`、`roomMessages`、`roomContextUsage`、`createRoomSummary`、`searchRoom`。
- **硬护栏与 Playwright（`packages/native-chain/tests/workspace-shell.spec.ts`）**：全量 `--ex-*` Token、零裸色值（`theme/tokens.css` 外）、单文件 `<500` 行、零卡片号与 `.do-it/` 路径、Lucide `strokeWidth={1.5}`、零 emoji；保 `[data-cluster-overflow]`（`+2`）、`[data-visual-state="deleted_tombstone"]`（`tempo="paused"`、零 `.ex-orb__weather-canvas`）、`[data-right-panel="true"]` 窄窗覆盖与零外部网络请求。

---

## 8. 未接通 / 待核边界 (Unwired / NOT_VERIFIED)

- **DSH `agent-team` 不可直接等同持久 Room (`NOT_VERIFIED`)**：历史读码中的 DSH `agent-team` 是 root Session 子 Agent 树、T3 多模型 fan-out 是独立 thread/worktree，均不证明持久多 Bot Room 已开箱即用；Room 成员、交办与按需上下文装配须由 Exodus Host 插件实测验证。
- **多作者共享来源与撤权闭环 (`NOT_VERIFIED`)**：Alaya 对多人作者、共享来源映射、`room_shared` 交付边界以及成员移除后的历史 Session 回放门控，须按 [alaya-memory-and-source-contract.md](../../specs/alaya-memory-and-source-contract.md) 逐项接线验收。
- **跨区衔接**：左栏 Room 分区与未读模型见 [Zone 01](01-shell-and-left-rail.md)；中央身份迁移与记忆入口见 [Zone 02](02-center-chat-and-identity.md)；右栏 Room 头像展开/聚焦与轨道见 [Zone 03](03-right-panel-and-work-tracks.md)；Room 只读模型与分收件人 Context 环见 [Zone 04](04-composer-and-queue.md)；成员归档/删除墓碑见 [Zone 06](06-profile-memory-and-settings.md)。

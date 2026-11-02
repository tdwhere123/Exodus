# CONSUMER-NEEDS｜前端待领域冻结的消费面

> **路径/事件以 `DESKTOP-CONTRACT.md` v0 为准**（已落盘）。冲突时以该文件为准；HTTP 挂载仍待领域 tip。


前端**不发明**路由。下列为 renderer 纵链所需的契约清单；路径/方法/字段以领域 API/事件约定为准。库内已有能力仅作文义锚点。

## 1. Agents（对齐 009）

| 需要 | 用途 | 库内锚点（非路由） | 待冻结 |
| --- | --- | --- | --- |
| 列表 | Agent 列表页替换 fixture | `BizStore.listAgents` / `AgentRecord` | 方法+路径；含 `agentId,name,status,isDefault,modelRef,instructions,…` |
| 读详情 / 当前配置修订 | 详情只读→真值 | `getAgent` / `getConfigRevision` | 响应形状；归档/未配置如何表示 |
| 更新模型（及可选指令） | 「模型配置」墨线 | `updateAgent` → 新 `configRevision` + `modelRef` | 写路径、幂等、pending-apply vs 立即生效；**勿**用 `/v1/settings/providers` 冒充 agent 绑模 |

> 现状：**无** `/v1/agents*`。Settings providers 已挂，只管供应商密钥/目录，不替代 agent 配置。

## 2. Rooms / Messages（对齐 010）

| 需要 | 用途 | 库内锚点 | 待冻结 |
| --- | --- | --- | --- |
| rooms 列表 | 会话列表 | `listRooms` / ViewSnapshot.rooms | 路径；房间 `kind/title/status/revision` |
| messages 分页列表 | 历史+重开可见 | `listMessagesPage` / `HistoryPage`（`before: {createdAt,messageId}`） | 路径+查询参数；与 SSE 投影如何分工 |
| post message | 输入→落库 | `postRoomMessage`：`requestId` 幂等；**作者仅宿主**（忽略 client author） | 路径；body 必含 `requestId,roomId,content|contentParts`；可选 `deliveries[]`；401/冲突码 |
| （可选）单条 ack / delivery 态 | 发送中→已入队/失败 | `getMessageDeliveryAck` / outbox 派生 | 是否单独 GET 或仅靠 SSE |

> 乐观 UI 仅允许 pending-send；**禁止**乐观「已批准 / 成功」。

## 3. SSE / View（对齐 007）

| 需要 | 用途 | 库内锚点 | 待冻结 |
| --- | --- | --- | --- |
| 订阅流 | 实时 upsert / 消息追加 | `ViewHub.subscribe(res, cursorSeq)`；测试曾用 `/v1/stream` **仅测试**，非已挂路由 | **正式路径**、鉴权头、`Last-Event-ID` / cursor 查询名 |
| 事件 | 投影 | `snapshot`（初始）、`gap`（须 refetch snapshot）、`message.appended`、`upsert`、`outbox.updated`、`approval.updated`、`work_item.updated` | 帧：`id=seq`，`event=type`，`data=ViewEvent|ViewSnapshot|gap payload` |
| gap 行为 | 断线重连 | `hint: refetch-snapshot`；`fromSeq` / `ringOldest` | 客户端：存 cursor；gap→拉 snapshot+history；**断线 ≠ 任务停** |
| 中间 token | 流式输出 | 设计：中间 token **可丢**；以 durable `message.appended` / 最终正文为准 | 是否另有 ephemeral 事件名；UI 不把 token 当权威 |

`ViewSnapshot` 库内字段：`runtimeInstanceId,seq,at,rooms,workItems,pendingApprovals,outboxByStatus` — **无 agents/messages 全文**；消息靠 history 页+事件。前端 fixture `ServerSnapshot` 是原型形状，接线时应对齐领域投影，勿把 fixture 当契约。

## 4. Stop generation（对齐 runtime / Pi cancel）

| 需要 | 待冻结 |
| --- | --- |
| 停止当前回复 | 命令/路径/目标（room / delivery / pi requestId）；成功/已停/不可停 码 |
| 语义 | 必须打到 runtime/Pi **cancel**；UI 不得只切「假停」chip |
| 与 global-stop | 区分会话级 cancel vs 进程/writable global stop（已有 stop-state）；前端默认只要会话级 |

## 5. Auth / token → renderer（对齐 008）

| 约束 | 建议（供领域拍板） |
| --- | --- |
| 008：密钥禁 Renderer；`main/auth-channel.ts`：**勿**把 local-auth token bridge 进 preload/Renderer | **首选**：main 持有 token；preload 只暴露 `baseUrl`（及非密连接态）；renderer→main IPC 代发 HTTP，或 main 本地反代 |
| 勿把 token 写进源码 / fixture | 硬约束 |
| 若领域坚持 renderer 直连带 Bearer | 须**显式冻结例外**相对 008，并限定 loopback、短命、不可日志；前端默认不按此实现 |
| 已挂可探活 | `GET /health`（可无 bearer，字段最小）；带 bearer 的 health 更全；`/v1/settings/*` 需 Host+Bearer |

## 6. 前端适配准备（不依赖路由发明）

- 抽出 `apps/desktop/renderer/src/cache/runtimeClient.ts`：接口 + 默认 mock 实现；页面依赖接口。
- 真 HTTP 实现待路径冻结后另加；默认仍 mock，直至领域挂路由。
- 符号命名禁任务卡号。

## 阻塞（领域）

1. 冻结 agents / rooms / messages / stream / stop 的路径与字段（上表）。
2. 冻结 auth 进桌面的模式（IPC 代发 vs 例外直连）。
3. bootstrap 实际挂载 ViewHub + biz HTTP（库内已有、进程未挂）。

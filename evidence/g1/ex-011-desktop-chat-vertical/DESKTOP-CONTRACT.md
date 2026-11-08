# EX-011 桌面消费面契约（v0 草案 · 领域冻结给前端 adapter）

基线 tip：`4c9a94787f94c13e23baa7725c61fc6f1b3e2449`  
权威：biz SQLite（`profile/biz.sqlite`）+ ViewHub；**禁止**第二套 mock 真源。  
划界：无 `/v1/rooms*` 完整 REST、无独立 `room_members`、无 `/v1/agents*`（009/010 已钉）；勿抬。  
本文件路径：`evidence/g1/ex-011-desktop-chat-vertical/DESKTOP-CONTRACT.md`

## 0. 启动与鉴权（已有）

| 项 | 约定 |
|---|---|
| Profile | `exodus-runtime-cli init --profile <dir>`；运行 `exodus-runtime --profile <dir>`（或 `EXODUS_PROFILE_DIR`） |
| 端口 | `EXODUS_RUNTIME_PORT`（`0`=系统分配）；仅 `127.0.0.1` |
| 健康 | `GET /health` 或 `GET /v1/health`（可无 Bearer；无 Bearer 时最小字段） |
| 鉴权 | 非 health：`Authorization: Bearer <token>`；token 在 **main** 读 `local-auth.json`（0600），**Renderer 禁读密钥/vault** |
| 宿主 | Host/Origin 本地闸（见 `local-auth/middleware`） |
| 真源 | 重开见原记录 → 同一 profile 下 `biz.sqlite`；勿用 renderer cache 当真源 |

Desktop main：拉起 runtime、持有 Bearer、经 preload 暴露**非密钥** API；密钥只走 `/v1/integrations/:id` 写路径（008）。

---

## 1. Agent 列表 / 模型配置

### 已有权威（库内，尚无生产 HTTP 挂载）
- `listAgents` / `getAgent` / `getDefaultAgent` / `createAgent` / `updateAgent` / `setDefaultAgent` / `archiveAgent` …（`apps/runtime/src/biz/agent-registry.ts`）
- `agent_id` 稳定；换 `modelRef` → 新 `config_revision`，不换 id
- Attempt 创建时冻 revision（009）；进行中勿热切

### 已有 HTTP（008，不是 Agent registry）
- `GET/PUT /v1/settings/providers` — provider 元数据（无密钥回读）
- `PUT /v1/integrations/:id` — 密钥只写
- `POST /v1/settings/providers/:id/connect-test`

### 011 将挂的桌面消费面（拟议，本卡实现）
| Method | Path | 语义 |
|---|---|---|
| GET | `/v1/biz/agents` | → `listAgents`（默认不含 archived） |
| GET | `/v1/biz/agents/:agentId` | → `getAgent` |
| GET | `/v1/biz/agents/default` | → `getDefaultAgent` |
| PATCH | `/v1/biz/agents/:agentId` | → `updateAgent`（`modelRef` / instructions；可选 `ifMatchRevision`） |

**不**引入 `/v1/agents*` 别名。前端先做 adapter 接口名对齐上表；在挂载前可 stub，但形状冻结。

响应字段最小集：`agentId`, `status`, `configRevision`, `modelRef`, `displayName`, `isDefault`（以 `AgentRecord` 为准）。

---

## 2. 房间消息 list + post（幂等）

### 已有权威（库内）
- `ensureRoom` / `listRooms` / `getRoom`
- `postRoomMessage(hostActor, cmd)` — `requestId` 幂等；同键异体 → `IDEMPOTENCY_CONFLICT`；**作者只取 hostActor**，忽略 client `author`
- `listRoomMessages(db, roomId, { limit, before? })` / `getRoomMessage` / `getMessageDeliveryAck`
- recipient 在 `payload.recipientAgentIds`；**无** `room_members` 表

`PostRoomMessageCommand` 关键字段：`requestId`, `roomId`, `content`|`contentParts`, `recipientAgentIds?`, `replyTo?`, `threadId?`, `workItemId?`, `deliveries?`, `visibility?`

结果：`outcome: committed|deduped`, `messageId`, `author`, `payload`, `deliveryState`, …

### 011 将挂（拟议）
| Method | Path | 语义 |
|---|---|---|
| GET | `/v1/biz/rooms` | listRooms |
| POST | `/v1/biz/rooms` | ensureRoom `{ roomId, kind, title? }` |
| GET | `/v1/biz/rooms/:roomId/messages?limit=&beforeCreatedAt=&beforeMessageId=` | listRoomMessages |
| POST | `/v1/biz/rooms/:roomId/messages` | body=`PostRoomMessageCommand`（roomId 以 path 为准）；hostActor 由服务端会话绑定（user），**禁止**客户端自报作者 |

冲突：HTTP 409 + `error: IDEMPOTENCY_CONFLICT`（或 contracts ErrorCode）。

---

## 3. 流式输出（SSE / ViewEvent）

### 已有权威
- `ViewHub`（`apps/runtime/src/biz/view/hub.ts` + `events.ts`）
- 测试探针形态：`GET /v1/stream?cursor=<seq>` → `hub.subscribe(res, cursorSeq)`
- **生产 `bootstrap.ts` 尚未挂载** → 011 必须挂上

### 事件
SSE `event` 名 = `ViewEvent.type`（或初始 `snapshot` / `gap`）  
字段：`seq`, `runtimeInstanceId`, `at`, `kind`, `entityId`, `revision`, `type`, `payload`

`type`：`snapshot` | `gap` | `message.appended` | `outbox.updated` | `approval.updated` | `work_item.updated` | `upsert`

Header：`x-runtime-instance-id`；帧 `id:` = seq（可用 Last-Event-ID）

### 语义
- 中间 token **可不经** ViewEvent（可丢）；**已提交** `message.appended` 不得丢
- 订阅断开 **不** 停 outbox/worker（断≠停）

---

## 4. 断线重连

1. 重连：`GET /v1/stream?cursor=<lastSeq>`（或 Last-Event-ID）
2. 若收 `gap`（`hint: refetch-snapshot`）：拉 snapshot（流内首帧或等价）+ `GET .../messages` 历史页补洞
3. `runtimeInstanceId` 变化 → 全量当新实例（勿混 seq）

---

## 5. 停止回复

| 机制 | 用途 | 桌面聊天？ |
|---|---|---|
| `global-stop.json` / CLI `stop` | 整 runtime 只读急停 | **否**（勿当「停本条回复」） |
| Pi cancel / abort 当前 generation | 停进行中模型回合 | **是**（011 目标） |

### 011 将挂（拟议）
| Method | Path | 语义 |
|---|---|---|
| POST | `/v1/biz/sessions/:logicalSessionId/stop` | 取消该逻辑会话当前 generation；**不**杀无关进程；业务消息终态仍走 biz（abort ≠ completed） |

实现落点：复用 052 Pi cancel 切片 + outbox/session_map；细节以本卡实现 commit 为准，形状先冻。

---

## 6. 前端 adapter 建议

```
RuntimeClient
  health()
  listAgents() / getAgent() / updateAgentModel(...)
  listRooms() / ensureRoom()
  listMessages(roomId, page)
  postMessage(roomId, { requestId, content, ... })  // host-bound
  subscribeView({ cursor, onEvent, onGap })
  stopSession(logicalSessionId)
  // settings/providers + integrations：沿用现有 008 路径；密钥绝不进 renderer
```

去 mock：`cache/mockApi` 只许测夹具；产品路径必须打上表。

---

## 7. 本卡领域待办（相对前端）

1. 在 `bootstrap` 挂：`/v1/stream` + §1/§2/§5 的 `/v1/biz/*`
2. hostActor 绑定（桌面 user）与 local-auth 一致
3. 与 Pi 投递/停止接线（deliveries → outbox；stop → cancel）
4. 契约测 + 干净 profile 端到端证据

前端可先做 adapter 骨架与接线位；**真实 fetch 等本卡挂载 tip 后再绑**。形状变更须双方同意并改本文件。

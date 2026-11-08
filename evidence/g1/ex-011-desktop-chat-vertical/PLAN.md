# PLAN｜桌面聊天真实纵链（领域）

- 卡号：EX-011（仅证据/本计划可用；源码符号禁卡号/波次号）
- 勘察 tip（已检出，未改码）：`4c9a94787f94c13e23baa7725c61fc6f1b3e2449`
- 分支 WT：`g1/desktop-chat-vertical` @ `Exodus-ex011`
- 证据根（仓库相对）：`evidence/g1/ex-011-desktop-chat-vertical/`
- **桌面消费面合同（已发前端，权威）**：同目录 `DESKTOP-CONTRACT.md`  
  → 本 PLAN 路由/事件/adapter **与之对齐**；若冲突 **以该 md 为准**（勿另发明第二套合同）。

## 馆员波次10约束（必须遵守）

1. **EX-048 留着不回滚**：011 用 main 现壳做功能纵链，**勿再开视觉 PR**；IME/实机验收本卡自钉（前端主责 IME；领域确保后端不挡）。
2. **010 划界勿抬**：无 `room_members`；**无**裸 `/v1/rooms*` 完整 REST、**无** `/v1/agents*`（009/010 已钉）。消费面走合同冻结的 **`/v1/biz/*`**（委托既有 `postRoomMessage` / `listAgents` / ViewHub，非第二套真源）。业务幂等 ≠ Pi/工具副作用。**前后端合同先钉再合**（已钉：`DESKTOP-CONTRACT.md`）。
3. tip 变须短抽；`package.json` test 冲突取并集且两侧实测。
4. 禁止 Cloud Agent；禁止 push/合；本任务只勘察+写计划草稿。

## 墨线（短）

- **改**：lifecycle 打开 biz；bootstrap 按合同挂 `/v1/stream` + `/v1/biz/*`；Pi 投递/停止接线；Desktop 去 mock、main 持 Bearer（密钥不进 renderer）。
- **不改**：048 视觉大改；另造执行内核；room_members；裸 `/v1/rooms*`、`/v1/agents*`；012/013；014 任务完成态/epoch 覆盖（可并行）。
- **何谓对**：干净 profile → 输入→真实回答；重开见原记录；SSE 断≠停；停止回复≠ global stop；IME 不被协议拆坏。

## 已有入口（主责文件）

| 能力 | 现状 | 主责路径 |
| --- | --- | --- |
| Agent registry | 域完备；无生产 HTTP（009） | `apps/runtime/src/biz/agent-registry.ts`、`store.ts` |
| Room 消息 list/post + requestId | 域完备；无裸 rooms REST（010） | `apps/runtime/src/biz/messages.ts`、`journal.ts` |
| Outbox / 对账 | 库函数完备；未进 lifecycle | `apps/runtime/src/biz/outbox.ts`、`pi/delivery-deps.ts` |
| ViewHub SSE | 类完备；bootstrap **未挂** `GET /v1/stream` | `apps/runtime/src/biz/view/hub.ts`、`events.ts` |
| Pi host / DTO | open/resume、dto-map、WorkOutcome sketch | `apps/runtime/src/pi/host.ts`、`dto-map.ts` |
| 模型凭据 HTTP | providers / integrations / connect-test | `apps/runtime/src/http/settings-routes.ts`、`creds/*` |
| 全局 stop | CLI/bootstrap；**≠** 停单条回复 | `apps/runtime/src/stop-state/global-stop.ts` |
| Desktop 壳 | 048 + mock | `apps/desktop/renderer/src/cache/mockApi.ts`、`pages/ChatPage.tsx` |
| Desktop auth | main 可读 token；未代理 HTTP | `apps/desktop/main/auth-channel.ts`、`preload/index.ts` |
| Contracts | Ids / WorkOutcome / ErrorCode | `packages/contracts/src/*` |

## 缺口（相对合同 · 本卡须补）

1. `lifecycle.startRuntime` 未 `openBizStore` / ViewHub / Pi / outbox reconcile。
2. bootstrap 未挂合同 §1/§2/§3/§5：`/v1/biz/agents*`、`/v1/biz/rooms*`、`GET /v1/stream`、`POST /v1/biz/sessions/:id/stop`。
3. stop-reply（Pi cancel 当前 generation）域+HTTP 未落地；勿误用 global-stop。
4. Desktop 仍 `mockApi`；main 未持 Bearer 代理。
5. 干净 profile 端到端探针缺失（仅单测碎片）。

## 改什么 / 不改什么

### 改（路径以 `DESKTOP-CONTRACT.md` 为准）

- `lifecycle.ts`：writable 时 open biz（+ Pi 句柄按需）。
- `bootstrap.ts`：挂载合同表内路由；hostActor=桌面 user，与 local-auth 一致。
- 薄 HTTP 适配（符号禁卡号）：委托 `BizStore` / `ViewHub` / Pi cancel。
- Desktop：main 代理；renderer `RuntimeClient` 按合同 §6；保留 048 壳。

### 不改

- 048 视觉 / 新视觉 PR；`room_members`；裸 `/v1/rooms*`、`/v1/agents*` 别名。
- Pi 私表；执行内核另造；014 epoch/验收条件实现。

## 做到什么算对

1. 空 profile 启 → 默认 Agent → 中文消息 → 回答可见（流式/增量按合同：partial 可丢，`message.appended` 不丢）。
2. SSE abort 后 outbox 仍推进；cursor/gap 重连后历史在。
3. `POST .../sessions/:logicalSessionId/stop` 停当前生成；可续发；无 global-stop 文件。
4. 同 profile 重开：`biz.sqlite` 仍有记录。
5. Renderer 无 apiKey / local-auth token。
6. IME：完整 text 字段；前端实机自钉。

## 硬验收探针草案

| 探针 | 期望 |
| --- | --- |
| clean-profile-chat | 空目录启 → post → list 见 committed |
| sse-reconnect | abort → cursor 再连 → gap 或 catch-up；已提交不丢 |
| stop-reply | 生成中 stop → 可再 post；无 global-stop |
| secrets-boundary | renderer/preload 无密钥 |
| reopen-history | 重启同 profile → 消息仍在 |
| ime-contract | 后端收完整字符串；前端实机自钉 |

## 与前端同线 PR 边界

- **合同已钉**：`DESKTOP-CONTRACT.md`；形状变更须双方改该文件。
- **领域 PR**：lifecycle + bootstrap `/v1/stream`+`/v1/biz/*` + 探针；不改视觉。
- **前端 PR（同线）**：mock→RuntimeClient + SSE resume + stop；**不新开视觉 PR**；IME 自钉。
- 合并：合同 ack（已）→ 领域挂载 tip → 前端绑真实 fetch；scripts 冲突取并集两侧实测。

## 建议卡序

1. **先做 EX-011**（unblock 前端纵链）。
2. EX-014 可并行 attempt/epoch，勿堵 011 挂载。

## 已知风险

- 今日 bootstrap 无 biz → 端到端不可用（勘察事实）。
- partial token 不经 ViewEvent（合同已允许丢）；勿双写业务库当 partial。
- stop 与 Pi abort/ownerless 边界对照 `pi/contract-suite`。
- tip 漂移须短抽更新本头；010：delivered ≠ 工具副作用完成。

## 命名

- 源码按域（biz、chat、view stream、session stop）；禁 `ex011`/波次号。
- 卡号仅 CLAIMS/本 PLAN/提交说明。

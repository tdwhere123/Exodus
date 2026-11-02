# CLAIMS｜桌面聊天纵链（领域 HTTP/SSE 挂载）

- **基线**：见 `BASELINE`（`4c9a94787f94c13e23baa7725c61fc6f1b3e2449`）
- **契约**：`DESKTOP-CONTRACT.md` v0
- **证据包**：`evidence/g1/ex-011-desktop-chat-vertical/`
- **本轮 tip**：见 `TIP.txt`（本地 commit，未 push）

## 本轮主张

1. 生产 bootstrap / lifecycle（writable）：`openBizStore(profile/biz.sqlite)` + `ViewHub`；`ensureDefaultAgent` 经 `openBizStore`。
2. 已挂合同路由（鉴权同其它 `/v1`）：
   - `GET /v1/stream?cursor=` → ViewHub.subscribe（断≠停）
   - `GET /v1/biz/agents`、`/default`、`/:id`；`PATCH /v1/biz/agents/:id`
   - `GET/POST /v1/biz/rooms`；`GET/POST /v1/biz/rooms/:roomId/messages`（hostActor=`desktop-local` user，忽略客户端 author）
   - `POST /v1/biz/sessions/:logicalSessionId/stop` → generation cancel 注册表；**不**写 `global-stop.json`
3. 消息 post 后 publish `message.appended`；Pi deliveryDeps 未接时 outbox 走库路径 pending（见 RISKS / TODO(pi-wire)）。
4. 硬探针：`test-raw-biz-routes.txt`（6/6）；全量 `@exodus/runtime test`：`test-raw-runtime.txt`（138/138）；typecheck 通过。
5. **未**引入裸 `/v1/rooms*`、`/v1/agents*`；未改 048 视觉；未 push。

## 明确非主张

- Pi host / deliveryDeps 尚未在 lifecycle 打开 → 无真实模型回复端到端（post+list+SSE 真源已通）。
- 前端仍默认 mock `runtimeClient`；HTTP 客户端绑定属前端跟进（形状已冻，领域已可绑）。
- IME 实机、MERGEABLE/可合 main：否。

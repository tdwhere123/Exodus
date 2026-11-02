# CLAIMS｜桌面聊天纵链（领域 HTTP/SSE + Pi deliveryDeps）

- **基线**：见 `BASELINE`（`4c9a94787f94c13e23baa7725c61fc6f1b3e2449`）
- **契约**：`DESKTOP-CONTRACT.md` v0
- **证据包**：`evidence/g1/ex-011-desktop-chat-vertical/`
- **本轮 tip**：见 `TIP.txt`（本地 commit，未 push）
- **rebase**：本分支已 rebase 到 `origin/main` tip `569e552d…`（EX-053 CodingProfile 已合）

## 本轮主张

1. 生产 bootstrap / lifecycle（writable）：`openBizStore(profile/biz.sqlite)` + `ViewHub`；`ensureDefaultAgent` 经 `openBizStore`。
2. 已挂合同路由（鉴权同其它 `/v1`）：
   - `GET /v1/stream?cursor=` → ViewHub.subscribe（断≠停）
   - `GET /v1/biz/agents`、`/default`、`/:id`；`PATCH /v1/biz/agents/:id`
   - `GET/POST /v1/biz/rooms`；`GET/POST /v1/biz/rooms/:roomId/messages`（hostActor=`desktop-local` user，忽略客户端 author）
   - `POST /v1/biz/sessions/:logicalSessionId/stop` → generation cancel 注册表；**不**写 `global-stop.json`
3. **Pi wire（本轮）**：writable 时 `attachPiWire` 打开 `pi.sqlite` host，复用 `piDeliveryDepsFromHarness`（007/052）；`deliveryDeps` 挂入 bizCtx。
   - post 带 `deliveries`：先 `ensureLogicalSession`（session_map↔Pi conversation）→ outbox → `deliverAllPending` → Pi `submit`。
   - 活跃 submit 注册到 `generation-cancel`（`conversation.abort`）；`POST .../stop` 在有句柄时 `cancelled:true`。
   - **无 vault 密钥**：submit 门闩显式失败（outbox `blocked` + `missing-provider-secret`），**勿**假成功；仍不写 global-stop。
   - 可测路径：`EXODUS_PI_FAUX=1|hang`（仅探针/本地）。
4. 硬探针：`test-raw-biz-routes.txt`（7/7）；全量 runtime `*.test.ts`：`test-raw-runtime.txt`（149/149）；typecheck 通过；import-boundaries 通过。
5. **未**引入裸 `/v1/rooms*`、`/v1/agents*`；未改 048 视觉；未改前端 renderer（同 wt 未提交前端仍保留）；未 push。

## 明确非主张

- **卡级 E2E（干净 profile → 真实模型回复可见）未通**：无密钥时投递失败态显式；有密钥的真人模型回合未在本 tip 验收。
- 前端仍默认 mock / 未提交 HTTP 客户端绑定属前端跟进（形状已冻，领域已可绑）。
- IME 实机、MERGEABLE/可合 main：否。

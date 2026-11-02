# CLAIMS｜桌面聊天纵链（前端 HTTP/SSE 接线）

- **基线**：见 `BASELINE`（领域勘察 tip）
- **契约**：`DESKTOP-CONTRACT.md` v0
- **证据包**：`evidence/g1/ex-011-desktop-chat-vertical/`
- **本轮 tip**：见 `TIP.txt`（本地 commit，未 push）

## 本轮主张（前端）

1. `createHttpRuntimeClient({ baseUrl, getToken })`：真实 fetch 对齐合同路径  
   `GET/PATCH /v1/biz/agents*`、`GET/POST /v1/biz/rooms*`、`GET /v1/stream`、`POST /v1/biz/sessions/:id/stop`。
2. `subscribeView`：fetch 流 + cursor / `Last-Event-ID`；认 `runtimeInstanceId`；`gap` → 调用方 refetch（App invalidate）。
3. Electron：`main/runtime-bridge.ts` 持 Bearer（读 profile `local-auth.json`）+ `EXODUS_RUNTIME_BASE_URL` / `EXODUS_PROFILE_DIR`；preload 只暴露 `getConnection` / `request` / `subscribeView` 调用面（**无** raw credential 字段）。`createBridgeHttpRuntimeClient` 走 IPC，renderer 不持密钥。
4. 无注入 / 无 bridge 连接时：**默认仍 mock**，MockBanner 明显标「假数据」；HTTP 模式横幅诚实标 **Pi deliveryDeps 未接 → 无真实模型回答**。
5. Chat/Agent 产品路径在 `mode==="http"` 时不再依赖 DemoStatePicker 假状态轴；停止回复走 `stopSession`（session cancel），**不**写进程急停文件。
6. 设置：Agent 模型走 `/v1/biz/agents`；密钥约定仍只 `/v1/settings` + `/v1/integrations`（本页不持钥）。
7. 针对性测：`pnpm --filter @exodus/desktop test` → 25/25；`typecheck` 通过。原始输出：`desktop/test-raw-desktop.txt`、`desktop/typecheck-raw.txt`。

## 明确非主张

- Pi host / `deliveryDeps` 未在 lifecycle 接线 → **无**真实模型回答端到端（post/list/SSE/agents/stop 客户端已接）。
- Electron 完整拉起 runtime 子进程 / 实机窗口未在本轮验收（可用 env 注入 baseUrl+profile 复现）。
- IME 实机、MERGEABLE/可合 main：否。
- 未 push；未开 PR。

## 复现（干净 profile → HTTP 客户端）

1. `exodus-runtime-cli init --profile <dir>`（或仓库等价 init）。
2. `EXODUS_RUNTIME_PORT=0 exodus-runtime --profile <dir>`，记下 ready URL。
3. 注入：`window.__EXODUS_RUNTIME__ = { baseUrl, getToken: () => <token from profile local-auth> }` 后刷新；或 Electron：`EXODUS_RUNTIME_BASE_URL` + `EXODUS_PROFILE_DIR` 启 desktop（preload bridge）。
4. 列表 agents/rooms → post message → SSE `message.appended` / gap 回流 → stop session。  
   期望：落库可见；**无**模型回复（deliveryDeps 未接）。

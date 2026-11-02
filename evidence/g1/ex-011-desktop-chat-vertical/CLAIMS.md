# CLAIMS｜桌面聊天纵链（前端摸底 + adapter 准备）

- **基线**：见 `BASELINE`（`4c9a94787f94c13e23baa7725c61fc6f1b3e2449`）
- **契约**：`DESKTOP-CONTRACT.md` v0（领域冻结消费面）
- **证据包**：`evidence/g1/ex-011-desktop-chat-vertical/`
- **范围**：前端摸底 + `runtimeClient` 接口/默认 mock；**不**声称纵链完成；**不**声称 IME 实机已过；**不**声称可合 main。

## 本轮主张（仅这些）

1. `FRONTEND-GAP.md`：对照墨线的已有 UI / 仍 mock / 缺 HTTP 短表属实（相对 BASELINE 树）。
2. `CONSUMER-NEEDS.md` + `DESKTOP-CONTRACT.md`：消费面路径已对齐；前端未发明 `/v1/rooms*` / `/v1/agents*`。
3. `apps/desktop/renderer/src/cache/runtimeClient.ts`：接口对齐契约 §6；默认 mock；`App` / `ChatPage` / `AgentDetailPage` / `SettingsPage` 经接口而非直 import 产品路径 mock 发送。
4. 无视觉大改（048 token/壳沿用）；无 push；真实 HTTP 等 bootstrap 挂载 tip。

## 明确非主张

- 未完成真实输入→回答→重开见记录。
- 未接 SSE / stop / `/v1/biz/*` HTTP。
- 048 IME 实机核验未做。
- MERGEABLE ≠ 可合。
- `createHttpRuntimeClientPlaceholder` 仅占位，调用即抛。

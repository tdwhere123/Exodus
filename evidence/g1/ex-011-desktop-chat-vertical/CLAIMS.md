# CLAIMS｜桌面聊天纵链（前端 bridge 打回修 + 领域 Pi wire）

- **基线**：见 `BASELINE`（`4c9a94787f94c13e23baa7725c61fc6f1b3e2449`）
- **契约**：`DESKTOP-CONTRACT.md` v0
- **证据包**：`evidence/g1/ex-011-desktop-chat-vertical/`
- **本轮 tip**：见 `TIP.txt`（本地 commit，未 push）
- **rebase**：本分支已 rebase 到 `origin/main` tip `569e552d…`（EX-053 CodingProfile 已合）

## 本轮主张（前端 · 阿墨打回修）

1. `createBridgeHttpRuntimeClient.getToken` 返回 `""`（**不再** throw）。`requestJson` → `authHeaders` 对空 token 跳过 Authorization；产品 Bearer **仅**由 main `authorizedFetch` 注入。
2. main `authorizedFetch`：剥离客户端传入的 `Authorization` 后再强制 `Bearer ${token}`，renderer/client **不可覆盖**。
3. 测盖 **bridge request**：`BRIDGE_LIST` 路径（`listAgents` 经 mock bridge.request）修前因 getToken throw 失败、修后 `BRIDGE_LIST_OK`；另有源断言 getToken=`""`、Bearer 不可被 spread 覆盖。
4. App：`snapshotQuery.isError` 显式错误面（文案 + detail + 重试）；**不**把失败静默成空列表/永远 loading。
5. 针对性测：`pnpm --filter @exodus/desktop test` → **28/28**；`typecheck` 通过。原始输出：`desktop/test-raw-desktop.txt`、`desktop/typecheck-raw.txt`。

## 同分支已有主张（领域 · 不在本前端 tip 重申为新交付）

- Pi wire tip `2ad7414`：writable 时 `attachPiWire` + `deliveryDeps`；stop↔generation cancel；无 vault 密钥显式 `blocked`（非假成功）。见同包 `test-raw-biz-routes.txt` / `test-raw-runtime.txt`。

## 明确非主张

- **卡级 E2E（干净 profile → 真实模型回复可见）未通**：领域 deliveryDeps 已接线，但有密钥的真人模型回合未在本 tip 验收。
- 中文 **IME 实机未核**。
- Electron 完整拉起 runtime 子进程 / 实机窗口未在本轮验收。
- MERGEABLE / 可合 main：否；**未 push**；未并入 PR#17；本 tip **未夹带** `apps/runtime/**` 改动。

# CLAIMS｜桌面聊天纵链（领域 Pi wire · 有条件通过）

- **基线**：见 `BASELINE`（`569e552d75e25ebda5edc9253e5beee0cb77d724`，含已合 EX-053）
- **契约**：`DESKTOP-CONTRACT.md` v0
- **证据包**：`evidence/g1/ex-011-desktop-chat-vertical/`
- **审 tip（领域）**：`2ad7414424285685f03346bd5e82e1d50832bd7a`（见 `TIP.txt`；本地，未 push）
- **rebase**：分支已 rebase 到上述基线

## 本轮主张（领域）

1. lifecycle `attachPiWire`：writable 时挂 `pi.sqlite` + `piDeliveryDepsFromHarness` + generation cancel register。
2. post + deliveries：ensure session_map → outbox → Pi submit；无 vault 密钥 → `blocked` / `missing-provider-secret`（勿假成功；不写 global-stop）。
3. `EXODUS_PI_FAUX=hang` 下 HTTP session stop → `cancelled:true`（generation cancel）。
4. 自测：`test-raw-biz-routes.txt` 7/7；`test-raw-runtime.txt` 149/149；import-boundaries 9/9。

## 同分支前端（另 tip，不计入本审 tip）

- bridge 打回修（getToken→`""`、Bearer 不可覆盖、App `isError`）在同线另 tip；**卡级送验等前端 tip 修绿**。
- 本领域 tip **未夹带** 以前端为交付主张的桌面改动进审 tip `2ad7414`。

## 明确非主张

- **卡级 E2E（干净 profile → 真实模型回复可见）未通**。
- 有密钥真人模型回合 / 流式投影未钉；`delivered` = Pi 已接受 submission。
- 中文 IME 实机未核；Electron 实机窗口未验收。
- MERGEABLE / 可合 main：否；**未 push**；PR#17 **勿合**；更新 PR 前等前端绿或 PR 正文钉死领域 tip。

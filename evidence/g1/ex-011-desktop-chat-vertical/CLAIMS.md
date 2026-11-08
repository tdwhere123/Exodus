# CLAIMS｜桌面聊天纵链（领域 Pi wire · 有条件通过）

- **基线**：见 `BASELINE`（`d5deae8a2029fe6991805b5ba1bac9e8736e58fe` = 当前 main，含已合 EX-014；由 `569e552d` 起本地 rebase 至此）
- **契约**：`DESKTOP-CONTRACT.md` v0
- **证据包**：`evidence/g1/ex-011-desktop-chat-vertical/`
- **审 tip（领域功能，rebase 后）**：`98fab709a9371b48bbcd803a02b13fa6b5dadbc4`
- **审 tip（前端，rebase 后）**：`dcb585937dc9b9ab2dff001bd724c791a938107e`
- **本轮 tip（typecheck TS2375 修复，rebase 后）**：`058ba9285f9a156ac640d43ef275c9943b52d4cb`
- **rebase**：本地已 rebase onto `d5deae8a2029fe6991805b5ba1bac9e8736e58fe`；**未 push**；push 须 force-with-lease 另经 review

## 本轮主张（领域）

1. lifecycle `attachPiWire`：writable 时挂 `pi.sqlite` + `piDeliveryDepsFromHarness` + generation cancel register。
2. post + deliveries：ensure session_map → outbox → Pi submit；无 vault 密钥 → `blocked` / `missing-provider-secret`（勿假成功；不写 global-stop）。
3. `EXODUS_PI_FAUX=hang` 下 HTTP session stop → `cancelled:true`（generation cancel）。
4. `profile-wire` vault 包装：`exactOptionalPropertyTypes` 下 omit absent `abort`（修 CI TS2375）；不放宽 tsconfig、无类型断言。
5. rebase 后自测 raw（`*-after-rebase-d5deae8a.log`）：runtime/repo typecheck PASS；根 `pnpm build` EXIT 0；biz-routes 7/7；runtime test **136/136**（含 main 并入的 work-items）；显式顶层 Pi 5 文件 **24/24**；desktop 28/28；boundaries 9/9。

## 同分支前端（另 tip；阿墨复审已绿）

- bridge 打回修 tip（rebase 后）`dcb585937dc9b9ab2dff001bd724c791a938107e`；desktop 28/28。
- **卡级真实模型 E2E 未通 / 未送验**；用户暂缓真人链；**勿合**直至验证组通过且另授权。

## 明确非主张

- **卡级 E2E（干净 profile → 真实模型回复可见）未通 / 未抬**。
- 有密钥真人模型回合 / 流式投影未钉。
- 默认 `pnpm --filter @exodus/runtime test` 在无 globstar 环境下仍可能漏顶层 `src/pi/*.test.ts`；本轮以**显式路径 24/24**补证，未改 package.json 脚本。
- **未 push**；远端 PR#17 仍旧 tip 直至 force-with-lease。

# CLAIMS｜桌面聊天纵链（领域 Pi wire · 有条件通过）

- **基线**：见 `BASELINE`（`569e552d75e25ebda5edc9253e5beee0cb77d724`，含已合 EX-053）
- **契约**：`DESKTOP-CONTRACT.md` v0
- **证据包**：`evidence/g1/ex-011-desktop-chat-vertical/`
- **审 tip（领域功能）**：`2ad7414424285685f03346bd5e82e1d50832bd7a`
- **本轮 tip（typecheck TS2375 修复，本地未 push）**：`69a2156e12c406ad1932af7fddd7b0aebd0936d8`（见 TIP.txt）
- **rebase 状态**：相对冻结基线 `569e552d` 已对齐；**未**包含 main `d5deae8a…`（EX-014）；**禁止称已 rebase 到当前 main**

## 本轮主张（领域）

1. lifecycle `attachPiWire`：writable 时挂 `pi.sqlite` + `piDeliveryDepsFromHarness` + generation cancel register。
2. post + deliveries：ensure session_map → outbox → Pi submit；无 vault 密钥 → `blocked` / `missing-provider-secret`（勿假成功；不写 global-stop）。
3. `EXODUS_PI_FAUX=hang` 下 HTTP session stop → `cancelled:true`（generation cancel）。
4. `profile-wire` vault 包装 `getConversation`：`exactOptionalPropertyTypes` 下 **omit** absent `abort`，存在时再赋值（修 CI TS2375）；不放宽 tsconfig、不用类型断言掩盖。
5. 自测（本轮 raw）：`raw/typecheck-before-profile-wire.log` 复现 TS2375；`raw/typecheck-after-profile-wire.log` / `raw/repo-typecheck-after-profile-wire.log` 通过；`raw/build-after-profile-wire.log`（仅 runtime）通过；**`raw/repo-build-after-profile-wire.log` 根 `pnpm build` 通过（EXIT 0）**；`raw/test-biz-routes-after-profile-wire.log` 7/7；`raw/test-runtime-after-profile-wire.log` **125/125**（当前 `pnpm --filter @exodus/runtime test` 实测）；desktop typecheck+test 28/28；import-boundaries 9/9。
6. **125 vs 旧 raw 149（只读）**：`package.json` test 脚本字符串与 tip `2ad74144` 相同；差 24 条均属 `src/pi/*.test.ts` 顶层（contract-suite/harness-lifecycle/secure-env/dto-map/snapshot-inject 等）。本环境 bash **未** `globstar` 时 `src/pi/**/*.test.ts` 只扩到 `src/pi/*/*.test.ts`（coding 子目录），顶层未进 argv——属脚本 glob 展开差异，**非**本轮漏跑后写绿；未为凑数改脚本/补跑。旧 149 不当作本轮覆盖主张。

## 同分支前端（另 tip；阿墨复审已绿）

- bridge 打回修 tip `a44706502078fe0582bbb9914ff13f7c83e3b567`：getToken→`""`、Bearer 不可覆盖、App `isError`；desktop 28/28；**阿墨复审通过**。
- 领域功能 tip 仍为 `2ad7414`；本轮仅加 typecheck 修复 tip；PR#17 **勿合**（未 push 本 tip）；**卡级真实模型 E2E 未通 / 未送验**。

## 明确非主张

- **卡级 E2E（干净 profile → 真实模型回复可见）未通 / 未抬**。
- 有密钥真人模型回合 / 流式投影未钉；`delivered` = Pi 已接受 submission。
- 无 key → `delivered=0` **仅证明不假成功**，不能证明现环境缺 key。
- 中文 IME 实机未核；Electron 实机窗口未验收。
- 未 rebase 到 main `d5deae8a…`；未 push；PR#17 **勿合**。

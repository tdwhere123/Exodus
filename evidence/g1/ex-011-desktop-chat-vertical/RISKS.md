# RISKS｜桌面聊天纵链（bridge 打回修后）

1. **真实模型 E2E**：领域 deliveryDeps 已挂；无 vault 密钥时 outbox 显式 `blocked`。有密钥后的模型回答 / ViewEvent 投影仍待端到端钉证；勿宣称卡级 E2E 已通。
2. **IME**：TextArea composition 仍在代码路径；**实机未核**（打回项诚实保留）。
3. **partial token**：合同允许中间 token 不经 ViewEvent；仅已提交 `message.appended` 保证不丢。
4. **hostActor 固定**：`desktop-local` user；尚无 per-login 身份映射。
5. **SSE ring**：cursor 过旧会 `gap`；客户端须 refetch snapshot + messages 页。
6. **Bearer 边界**：main 现忽略客户端 Authorization；若日后有非 bridge 直连 fetch 误把密钥放进 renderer，仍属违规——本修不解除「密钥禁进 renderer」约束。
7. **无 baseUrl/token**：bridge 返回 503/401；App isError 面依赖 Query 抛错/失败态，需产品路径把非 2xx 转成 query error（HTTP client 已 throw on !ok）。
8. **EXODUS_PI_FAUX**：仅可测路径；生产勿设。
9. **未 push / 未合**：本地 tip；与 remote 已 diverge，合入须另授权。
10. **CI typecheck（已本地修，未 push）**：`profile-wire` 曾对 optional `abort` 赋 `T|undefined` 触发 TS2375；修复为条件赋值。远端 PR checks 仍可能红直至 push。
11. **未含 main EX-014**：分支相对 `d5deae8a…` 落后；rebase/force-with-lease 需另授权。
12. **runtime test 计数**：本环境 `pnpm --filter @exodus/runtime test` 为 125；旧 evidence 149 含顶层 `src/pi/*.test.ts`，差在 shell globstar 展开，不抬为已跑那 24 条。
13. **顶层 Pi 覆盖**：globstar 缺口仍在默认脚本；本轮已用显式 5 文件补跑 24/24 留 raw，不改 package.json。
14. **本地已 rebase onto d5deae8a（未 push）**：历史重写；远端更新须 `push --force-with-lease`；旧 CI/旧 PR head 不代表本 tip。

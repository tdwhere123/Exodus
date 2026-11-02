# RISKS｜桌面聊天纵链（前端 HTTP 接线后）

1. **Pi 未接线**：`deliveryDeps` / Pi host 未在 lifecycle 打开。带 `deliveries` 的 post 会落 pending outbox，不会自动 submit 到模型。停止回复仅取消已 `register` 的 generation；无活跃句柄时 `cancelled: false`（仍不写进程急停文件）。
2. **partial token**：合同允许中间 token 不经 ViewEvent；仅已提交 `message.appended` 保证不丢。
3. **hostActor 固定**：`desktop-local` user；尚无 per-login 身份映射。
4. **SSE ring**：cursor 过旧会 `gap`；客户端须 refetch snapshot + messages 页（App 已 invalidate `["server"]`）。
5. **注入路径 getToken**：测试/手动 `window.__EXODUS_RUNTIME__` 会让 renderer 短暂持 Bearer；产品 Electron 路径应走 IPC bridge（token 留 main）。勿把 token 写进源码/fixture。
6. **IME**：048 composition 避让在源码；**实机未核**，勿声称已过。
7. **Electron 起程**：main 未自动 spawn runtime；依赖 env `EXODUS_RUNTIME_BASE_URL` + `EXODUS_PROFILE_DIR`（或 URL 文件）。缺省仍 mock，避免静默假成真源。
8. **分支相对 origin**：本线可能含 main 053 合入后的 rebase 祖先；与远端 tip 可能暂时 diverge——合入前须与领域 tip 对齐。

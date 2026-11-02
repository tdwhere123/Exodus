# RISKS｜桌面聊天纵链（领域挂载后）

1. **Pi 未接线**：`deliveryDeps` / Pi host 未在 lifecycle 打开。带 `deliveries` 的 post 会落 pending outbox，不会自动 submit 到模型。停止回复仅取消已 `register` 的 generation；无活跃句柄时返回 `cancelled: false`（仍不写 global-stop）。
2. **partial token**：合同允许中间 token 不经 ViewEvent；仅已提交 `message.appended` 保证不丢。
3. **hostActor 固定**：`desktop-local` user；尚无 per-login 身份映射（与 local-auth token 通道一致但非用户账户体系）。
4. **SSE ring**：cursor 过旧会 `gap`；客户端须 refetch snapshot + messages 页。
5. **前端默认 mock**：产品路径须在挂载 tip 后切 `createHttp…`；密钥仍禁进 renderer。
6. **stop 与 Pi abort**：registry 与 conversation.abort 的完整接线待 TODO(pi-wire)；对照 `pi/contract-suite`。

# RISKS｜桌面聊天纵链（Pi deliveryDeps 接线后）

1. **真实模型 E2E**：无 vault 密钥时 outbox 显式 `blocked`（missing-provider-secret）。有密钥后的模型回答 / ViewEvent 投影仍待端到端钉证；勿宣称卡级 E2E 已通。
2. **partial token**：合同允许中间 token 不经 ViewEvent；仅已提交 `message.appended` 保证不丢。Pi 流式增量未挂桌面投影。
3. **hostActor 固定**：`desktop-local` user；尚无 per-login 身份映射（与 local-auth token 通道一致但非用户账户体系）。
4. **SSE ring**：cursor 过旧会 `gap`；客户端须 refetch snapshot + messages 页。
5. **前端默认 mock**：产品路径须在挂载 tip 后切 HTTP/bridge client；密钥仍禁进 renderer。同 wt 前端 WIP 未纳入本 tip。
6. **stop 与 Pi abort**：已接 registry←outbox register←`conversation.abort`；hang/faux 探针已证 HTTP `cancelled:true`。真人长生成与 ownerless 边界仍对照 `pi/contract-suite`。
7. **EXODUS_PI_FAUX**：仅可测路径；生产勿设。faux≠真实供应商。
8. **delivered 语义**：outbox `delivered` = Pi 已接受 submission（非工具/模型最终完成）。密钥门闩在 submit 前，避免无密钥假成功。

# FRONTEND-GAP｜桌面聊天纵链（前端侧 · bridge 打回修后）

对照墨线：Agent 列表、聊天输入、流式输出、模型配置、断线重连、停止回复。

| 墨线项 | 现状（打回修后） | 仍缺 |
| --- | --- | --- |
| Agent 列表 | bridge/`listAgents` 不再因 getToken throw 死链；HTTP 合同路径 | 实机窗口验收 |
| 聊天输入 | HTTP：`POST/GET .../messages`；host-bound | 卡级真实模型答未验收 |
| 流式输出 | `subscribeView` → `/v1/stream`；gap→refetch | 中间 token 可丢（合同允许） |
| 模型配置 | HTTP：`PATCH /v1/biz/agents/:id` modelRef | 密钥 UI 完整写表单 |
| 断线重连 | cursor / instanceId / gap 处理 | 实机长断未压测 |
| 停止回复 | `stopSession` → sessions stop | 真人长生成边界 |
| 快照失败 | App `isError` 显式错误面 + 重试 | — |
| 重开见原记录 | 依赖同一 profile biz.sqlite | 需干净 profile 手测 |
| 中文 IME | TextArea composition 仍在 | **实机未核** |
| deliveryDeps | 领域 tip 已接线 | **卡级 E2E 未通** |

壳：preload 调用面；main bridge 持 Bearer（不可被 renderer 覆盖）。无注入时 MockBanner 标假数据。

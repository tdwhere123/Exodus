# FRONTEND-GAP｜桌面聊天纵链（前端侧 · HTTP 接线后）

对照墨线：Agent 列表、聊天输入、流式输出、模型配置、断线重连、停止回复。

| 墨线项 | 现状（接线后） | 仍缺 |
| --- | --- | --- |
| Agent 列表 | HTTP：`GET /v1/biz/agents`；mock 保留无注入时 | — |
| 聊天输入 | HTTP：`POST/GET .../messages`；host-bound | 无真实模型答（deliveryDeps） |
| 流式输出 | `subscribeView` → `/v1/stream`；gap→refetch | 中间 token 可丢（合同允许） |
| 模型配置 | HTTP：`PATCH /v1/biz/agents/:id` modelRef | 密钥 UI 未做完整写表单（走 integrations 约定） |
| 断线重连 | cursor / instanceId / gap 处理 | 实机长断未压测 |
| 停止回复 | `stopSession` → sessions stop | Pi cancel 句柄未 register 时 cancelled=false |
| 重开见原记录 | 依赖同一 profile biz.sqlite | 需干净 profile 手测 |
| 中文 IME | TextArea composition 仍在 | **实机未核** |

壳：preload 调用面；main bridge 持 Bearer。无注入时 MockBanner 标假数据。

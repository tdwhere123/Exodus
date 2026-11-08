# FRONTEND-GAP｜桌面聊天纵链

对照墨线：Agent 列表、聊天输入、流式输出、模型配置、断线重连、停止回复。

| 墨线项 | 现状 | 仍缺 |
| --- | --- | --- |
| Agent 列表 | HTTP `/v1/biz/agents*`；bridge 修后不再因 getToken throw 死链 | 实机窗口验收；前端 tip `a4470650` 已审绿 |
| 聊天输入 | HTTP：`POST/GET .../messages`；host-bound | 卡级真实模型答未验收 |
| 流式输出 | `subscribeView` → `/v1/stream`；gap→refetch | 中间 token 可丢（合同允许）；真人流式投影未钉 |
| 模型配置 | HTTP：`PATCH /v1/biz/agents/:id` modelRef | 密钥 UI 完整写表单 |
| 断线重连 | cursor / instanceId / gap 处理 | 实机长断未压测 |
| 停止回复 | **领域已接**：session stop ↔ generation cancel（faux hang 可测） | 真人长生成边界；前端 tip 修绿后联调 |
| deliveryDeps | **领域已接**：outbox→Pi submit；无密钥 → blocked | 有密钥真人回合未钉；**卡级 E2E 未通** |
| 快照失败 | App `isError` 显式错误面（打回修主张） | 前端 tip `a4470650` 已审绿 |
| 重开见原记录 | 依赖同一 profile biz.sqlite | 需干净 profile 手测 |
| 中文 IME | TextArea composition 仍在 | **实机未核** |

壳：preload 调用面；main bridge 持 Bearer（不可被 renderer 覆盖）。无注入时 MockBanner 标假数据。
领域审 tip=`2ad7414`；基线=`569e552d`。PR#17 正文钉领域 `2ad7414` + 前端 `a4470650`；**勿合**；卡级 E2E 未送验。

# STATES｜§18.3 状态 → 原型表面

全部为假数据 / review-only。通过左侧导航进入页面，页内「状态演示」下拉可过滤到对应态。

| 页面 | 所需状态 | 原型位置 |
| --- | --- | --- |
| 首次设置 | Linux deps missing | 首次设置 → `linux-deps-missing` / 步骤「环境检查」 |
| 首次设置 | Node incompatible | 首次设置 → `node-incompatible` / 步骤「Node 版本」 |
| 首次设置 | invalid key | 首次设置 → `invalid-key` / 步骤「鉴权」 |
| 首次设置 | sandbox unavailable | 首次设置 → `sandbox-unavailable` / 步骤「试运行」 |
| 首次设置 | env / dirs / model / auth / trial 流程 | 首次设置默认视图列出全部步骤 |
| Agent detail | unconfigured | 代理 → `unconfigured` |
| Agent detail | archived | 代理 → `archived` |
| Agent detail | pending apply | 代理 → `pending-apply` |
| Agent detail | in-flight config drift | 代理 → `in-flight-drift` |
| Agent detail | instructions · model · tools · workspace · budget · history | 代理详情字段 |
| 私聊/群聊 | queued | 会话 → `queued` |
| 私聊/群聊 | generating | 会话 → `generating`（亦有群聊默认） |
| 私聊/群聊 | disconnected | 会话 → `disconnected` |
| 私聊/群聊 | reconnecting | 会话 → `reconnecting` |
| 私聊/群聊 | send failed | 会话 → `send-failed` |
| 私聊/群聊 | no permission | 会话 → `no-permission` |
| 私聊/群聊 | messages/recipients/quotes/attachments/status | 会话主区消息卡片 |
| 工作项 | waiting approval/peer/resource | 工作项 → 对应 `waiting-*` |
| 工作项 | unknown side effect | 工作项 → `unknown-side-effect` |
| 工作项 | failed | 工作项 → `failed` |
| 工作项 | goal/owner/attempts/workers/artifacts/verification | 工作项详情 |
| 批准中心 | pending + precise scope | 批准中心默认/`pending` |
| 批准中心 | handled / expired / revoked / target changed | 批准中心对应下拉 |
| 产物 | markdown/diff/logs/attachments/screenshots | 产物列表 kind 字段 |
| 产物 | missing / too large / unverified / cannot preview | 产物状态演示 |
| 自动化 | paused / missed / coalesced / rate-limited / needs reauth | 自动化状态演示 |
| 自动化 | rules / next run / recent runs | 自动化详情 |
| 设置/诊断 | offline-manageable / data conflict / upgrade incompatible | 设置状态演示 |
| 设置/诊断 | models/tools/resources/data/service/version | 设置 Tabs |
| §18.5 分轴 | agent / chat generating / work-item / worker / service | 右侧检查器 + 顶栏 StatusChip |
| §18.9 记忆 | 仅「长期记忆：未连接…」 | 检查器「记忆」与设置页脚 |

# E08 — 个人中心四视图、Alaya 记忆网络图谱、模型连接与前端阶段收口

**状态：前端管理与阶段收口已验收归档（2026-11-21；全部前端卡 `E05`–`E08` 前端阶段已完成，全产品去 Mock 与最终验收移交 [`E04`](../E04-alaya-integration-acl-and-import-pipeline.md)、[`E09`](../E09-live-session-streaming-workspace-and-ide-wiring.md)、[`E11`](../E11-end-to-end-zero-mock-closeout-and-ux-signoff.md) 及归档快照 [`E08-frontend-closeout-handover.md`](E08-frontend-closeout-handover.md)）。**

## 权威规范与 UI 区域索引

| 职责域 | 权威文档与精确章节 | 拥有关系 |
| --- | --- | --- |
| 个人中心、图谱、设置与生命周期 UI | [`Zone 06`](../../ui-ux/zones/06-profile-memory-and-settings.md)（[`§2 个人中心/用量/模型连接`](../../ui-ux/zones/06-profile-memory-and-settings.md#2-个人中心用量分析与模型连接) · [`§3 Alaya 记忆网络与治理`](../../ui-ux/zones/06-profile-memory-and-settings.md#3-alaya-记忆网络与治理) · [`§4 设置、权限与生命周期`](../../ui-ux/zones/06-profile-memory-and-settings.md#4-设置权限与-bot-生命周期) · [`§5 可靠状态与后置 Rewind`](../../ui-ux/zones/06-profile-memory-and-settings.md#5-可靠状态恢复与后置-rewind) · [`§7 实现参考与端口地图`](../../ui-ux/zones/06-profile-memory-and-settings.md#7-实现参考与代码上下文附录供子代理一步到位阅读)） | **本卡 UI 最高规范权威**（含 MIT 候选与代码/RPC 地图） |
| 记忆浮层与 Room 墓碑联动 | [`Zone 02 §2`](../../ui-ux/zones/02-center-chat-and-identity.md#2-身份块迁移与-记忆-浮层) · [`Zone 05 §5`](../../ui-ux/zones/05-room-collaboration.md#5-room-共享记忆与撤权边界) | 记忆入口跳图谱保范围、永久删除后 Room 共享消息「已删除」墓碑 |
| 权限、生命周期与 Alaya 所有权 | [`core-architecture.md §9–10`](../../specs/core-architecture.md#9-权限归档与数据安全) · [`alaya-memory-and-source-contract.md §2–5`](../../specs/alaya-memory-and-source-contract.md#2-botroom-与委派的访问边界) · [`README.md`](../README.md) | 消费 `E01` 生命周期/清理进度、`E02` 工作租约、`E03` 角色/墓碑、`E04` grants/治理/清理回执 |

- **不后置核心语义：** `E01`–`E03` 已随核心模型实现归档/恢复/删除屏障与迟到结果处理；`E04` 的 Alaya/grants 效果在晚期接入时随模型交付（启用前先应用已有墓碑/撤销屏障）。**本卡不新建后端生命周期执行器，只做管理 UI 与前端阶段组合回归。**`8.1`/`8.2` 在基础端口就绪后、`8.3`/`8.4` 在对应领域接口固定后即可并行开发，不必等 `E07` 全完。

---

## 1. 目标、范围与防走偏红线

- **目标与拥有路径：** 完善 `packages/native-client/src/client/` 的 `shell/workspace-views.tsx`（及按领域拆分的个人中心/图谱/连接/生命周期子模块）、`data/{surfaces,unwired-surfaces,provenance-ribbon}` 与 `preview/`，交付个人中心四 Tab、全局设置与 Bot Skill 筛选、归档交接与永久删除墓碑管理 UI，并完成前端阶段组合回归与晚期 `E04` 交接清单。
- **用户资料与主 `Bot` 严格分离，不做开机 Dashboard：** 左栏底部用户入口打开个人中心并保留左栏、自动保存返回上下文（原路由/滚动锚点/草稿/右栏），返回不新建 `Session`。
- **用量统计 100% 源自真实请求账本：** 按真实请求/重试/`Worker` 归因，绝不把字数当 Token、绝不重复累加、绝不填演示假数字或把 `unknown` 归零为 `0`；**首版不做**费用预算上限、阈值提醒/暂停、公开费率账单估算、CPA 多账号调度台或静默跨 Provider 故障切换。
- **模型连接 Provider 优先 + 真实能力检测：** 先列真实注册供应商再按 DSH 实际能力呈现 OAuth/设备码/API Key（绝不给仅 Key 厂商画假网页登录）；Key 只写不回传明文；区分「凭据已配置」「账号已登录」「模型可用/不可用/尚未验证」；自定义接口/CPA 收在低干扰「高级连接」，复用 DSH 原生字段不另建凭据库。
- **图谱有界诚实、管理视角绝不越权扩散：** 个人中心「记忆」按**用户管理主体**查询，切换顶部 `Bot`/共享范围不授予任何 `Bot` 跨库 Recall 权；从浮层/Room/Context 跳入必须保持原范围与目标节点；一跳展开有界邻域、刷新不随机洗牌、仅画 Alaya 真实结构（**严禁把文本相似性画成因果边或把搜索排名当边权**），无关系时平滑切可检索列表。
- **真实治理与按所有权清理：** 纠错走幂等请求交 Alaya 异步回执（严禁前端改字假装已纠正）；三项成本评估治理按钮待 `E04` 锁版评估后才开放；普通删除 = 可恢复归档（主 Bot/Coordinator/在途工作强制前置交接，恢复不自动夺回旧职责或旧 `grants`）；永久删除 = 独立二次确认（仅清独占私人数据，保留用户导入源/原 `.jsonl`、其他 Bot 认知与 Room 共享消息「已删除」墓碑）。

---

## 2. 分步可执行切片（Deliverables）

具体界面呈现、自然语言分组与 MIT 参考候选遵循 [`Zone 06 §2–§7`](../../ui-ux/zones/06-profile-memory-and-settings.md#2-个人中心用量分析与模型连接)：

1. **切片 8.1 — 个人中心壳层、「总览」与「用量分析」真实账本视图：** 实现保留左栏与返回上下文的四 Tab（`总览 / 用量分析 / 记忆 / 模型连接`）；对接 `E01`/`E02` 真实请求与 `Attempt` Usage，落地 `28px tabular-nums` 累计数字、活动热力图、时间与多维（`Provider/连接/Model/Bot/Room/WorkItem/Main-Fork-Worker`）筛选及缺报/`unknown` 诚实标注。
2. **切片 8.2 — 「模型连接」（Provider 优先 + 高级自定义/CPA）与全局/Bot Skill 设置：** 对接 `DSH ui-settings-models / ui-settings-account / login flow`，实现 Provider 目录、切页不中断的 OAuth 异步会话、只写掩码 Key、可用性核验与高级自定义/CPA；落地全局设置（默认 `Workspace Write + ask`、历史导入批次入口、霞鹜文楷引用开关）与 `Bot` 资料页独立 Skill 筛选（真实报错缺失/不兼容 Skill，不影响公共 `Worker` 项目 Skill 发现）。
3. **切片 8.3 — 「记忆」有界网络 Graph Canvas、列表回退、安全来源查看器与纠错治理：** 有界邻域图谱（平移/缩放/搜索定位/一跳展开/详情抽屉/「仅看当前关联／复位视角／切换列表」与布局稳定）、自然语言分组筛选、跳回 Exodus 原消息或 Host 安全只读外部来源查看器（重核路径/版本/脱敏，原文件缺失仅展获授权摘录），以及幂等纠错表单与已核准治理动作。
4. **切片 8.4 — `Bot` 归档前置交接向导与永久删除墓碑闭环：** 消费 `E01`–`E03` 权威影响检查与生命周期接口（Alaya/grants 分项待晚期 `E04` 替真），展示主 Bot 换绑、Coordinator 继任/暂停、在途工作/队列处置与归档恢复；落地独立命名的永久删除二次确认、跨层分项清理进度/部分失败回执与 Room 共享消息「已删除」墓碑无残留渲染。
5. **切片 8.5 — 前端阶段组合回归与晚期 `E04` 接线交接：** 验证 `8.1`–`8.4` 与 `E05`–`E07` 前端路由、失败/恢复、无障碍与已就绪 DSH/Host 真实路径；记忆/来源/纠错/Alaya 清理缺口走同端口显式 `mock_unwired` 合成夹具且未接线生产动作不可用；输出需替真消费端与待验清单，交 [`E04 4.6 & §5`](../E04-alaya-integration-acl-and-import-pipeline.md#5-全产品最终关闭门禁原-e08-总验收46-执行) 执行全产品去 Mock 与最终总验收。

---

## 3. 未核上游接线点（`NOT_VERIFIED`）

- 详列于 [`Zone 06 §8`](../../ui-ux/zones/06-profile-memory-and-settings.md#8-未接通--待核边界-unwired--not_verified)：Alaya `user_seed`/`retire`/撤权接口实测、锁定版 DSH 各 Provider OAuth/设备码与 CPA 管理接口核验、跨 SQLite/DSH/Alaya 永久清理与唯一租约恢复竞态。

---

## 4. 验证门禁与前端阶段完成判据（Done means）

- `E05`–`E07` 已各自达到前端阶段判据；`8.1`–`8.5` 视图/交互、路由返回、刷新/失败/恢复及视觉/无障碍浏览器检查与全量 `pnpm build && TMPDIR=/tmp pnpm check` 全过。
- 非记忆 DSH/Host 能力按已就绪接口接真；所有记忆/Alaya 缺口走同一 `ExodusDataPort` 可替换适配器并持续显示 `mock_unwired`，未接线生产操作不可用。
- 图谱/来源查看/纠错治理、导入批次跳转、Alaya 分项清理合成状态覆盖成功、拒绝、未知、部分失败（仅证明前端合同，不证明实际权限、清理或 Alaya 处理完成）；允许命名临时替代绑定，移除门禁明确绑定晚期 `E04 4.6`（不构成依赖循环）。
- 原完整首版闭环、生命周期/对账组合回归及工程/合规门禁见 [`E04 §5`](../E04-alaya-integration-acl-and-import-pipeline.md#5-全产品最终关闭门禁原-e08-总验收46-执行)，全部保留为晚期必交，当前未满足；`E08` 前端阶段完成不关闭 v1。
- **管理视图异步防串态与附件清理回归（2026-11-19）：** 图谱/来源/详情请求与缓存页绑定 `(principal, scope, grantVersion, viewGeneration)`，切页或撤权后丢弃迟到私密响应；永久删除验收补测并发媒体衍生图与私密附件清理竞态。

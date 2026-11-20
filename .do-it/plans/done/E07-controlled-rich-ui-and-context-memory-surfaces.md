# E07 — 受控交互富组件（Native + PTC）、轻量记忆浮层与 Context 用量环

**状态：前端 + Host 协同阶段已验收归档（2026-11-21；Alaya 真实记忆与通用 ContextSnapshot 替真留至晚期 `E04`）。**

## 权威规范与 UI 区域索引

| 职责域 | 权威文档与精确章节 | 拥有关系 |
| --- | --- | --- |
| 记忆浮层与富表达 | [`Zone 02`](../../ui-ux/zones/02-center-chat-and-identity.md)（[`§2`](../../ui-ux/zones/02-center-chat-and-identity.md#2-身份块迁移与-记忆-浮层) · [`§3`](../../ui-ux/zones/02-center-chat-and-identity.md#3-富表达受控-ui-工具与块级操作) · [`§5`](../../ui-ux/zones/02-center-chat-and-identity.md#5-实现参考与代码上下文附录供子代理一步到位阅读)） | 记忆浮层与受控富组件 UI 权威 |
| Composer `Context` 环 | [`Zone 04 §1`](../../ui-ux/zones/04-composer-and-queue.md#1-context-用量环与真实快照明细) · [`§5`](../../ui-ux/zones/04-composer-and-queue.md#5-实现参考与代码上下文附录供子代理一步到位阅读) | `16px` 环、二级 Alaya 明细与 Room 多收件归属权威 |
| 上下文证据与受众 | [`架构 §6.1`](../../specs/core-architecture.md#61-请求上下文接口与证据) · [`Alaya §2–3`](../../specs/alaya-memory-and-source-contract.md#2-botroom-与委派的访问边界) · [`README`](../README.md) | 消费 `E04` `ContextDeliveryEvidence`/`ContextSnapshot`、`E03` 消费投影，动作经 `E01` 对账 |
| DSH 历史线索（待核） | [`参考 Renderer`](../../ui-ux/ui-components-and-api-reference.md#renderer工具事件与回放接口) · [`Context`](../../ui-ux/ui-components-and-api-reference.md#context原生接口与视觉候选) | `ContextMeter/token-meter`、Tool Executor 与回放线索（固定版须逐项核实） |

---

## 1. 目标、范围与防走偏红线

- **目标与拥有边界：** 复用 `DSH` Tool/Conversation/Renderer Slot 落地供应商无关的受控富组件白名单（Host 数据源安全解析分页、`Native`+`PTC` 完整调用门禁、`{{ui:key}}` 交错锚点、交互分级、原作者受限提交路由、持久回放与划词/块级「引用继续提问」）；落地身份块 `记忆` 浮层（`shell/memory-popover.tsx`）与 Composer `Context` 环（接 `MemorySurfacePort`）。
- **绝不建第二套 UI Runtime，绝不运行模型任意代码：** 模型只传稳定 `type`、短参数、受控数据源句柄与字段映射；严禁直出 JSX/HTML/CSS 或递归嵌套树，严禁 `bind` 执行表达式，严禁主权限环境运行模型 HTML/JS，普通 Markdown 够用时不滥发卡片。
- **`Preparing` 零副作用：** `tool-call-delta`/`PartialArguments` 与 `PTC` 流式写代码仅显低干扰 Preparing；必须完整 `tool/call` 抵达并通过 `DSH` Schema + Host 路径/身份/ACL/限额联合校验后才读数据、建实例并持久化。
- **Host 分页与交互分级：** 前端不凭模型绝对路径读盘；源失效/版本漂移/撤权立即降级不拿旧缓存硬顶。排序/筛选/缩放/滑块/选项切换默认为**纯本地视图变化**（零模型调用、零外部写）；仅显式提交/继续才带稳定 `actionId` 发送 `stateDelta+sourceVersion`（交回原作者调真实工具，提交≠已保存）。
- **提交 vs 引用路由分离：** 组件内提交创建时即绑定**原作者 `Bot` + 原会话 + `WorkItem` + `sourceVersion` + 受众约束**（换 `Coordinator`/右栏聚焦不改路由；受限提交不贴 Room 公开流；Worker 产物交回发起 Bot 带 `workItemId`）。划词/块级「引用继续提问」仅填 `messageId` 或 `viewId+itemId+sourceVersion` + 选中片段入 Composer 草稿（禁 DOM 下标/整 DOM/全表），发送时重核收件人 ACL。
- **Context 与记忆零臆测：** 不恢复顶部独立记忆按钮，不在回复旁堆 Context 按钮；浏览不唤醒模型/不重跑 Recall；Room 严禁算“全群总和百分比”；二级 Alaya 明细只读真实 `ContextSnapshot`，无法分类标「未分类/不可核实」，不倒推或将候选冒充已注入。

---

## 2. 上游 `DSH` 待核接线点（初始 `NOT_VERIFIED`）

1. **`Native` 与 `PTC` 统一工具注册及回放元数据落盘：** 核实锁定版 `DSH` 的 `tool-executor-native`、`tool-executor-ptc`（确认旧 `tools: { mode: ptc }` 废弃后的现行配置）与 `ui-chat` Conversation Node / `AssistantMarkdown` 扩展点，验证单受控工具在两执行器下产出一致的持久 `itemId / viewId` 并支持刷新/分页/重启零重放恢复（详见 [`Zone 02 §6`](../../ui-ux/zones/02-center-chat-and-identity.md#6-未接通--待核边界-unwired--not_verified)）。
2. **`ContextMeter / token-meter` 扩展 Slot：** 核实锁定版 `ContextMeter.tsx` 是否支持自定义二级浮层挂载按来源 `ContextSnapshot`（隐藏系统提示、密钥与私有思维绝不暴露，详见 [`Zone 04 §6`](../../ui-ux/zones/04-composer-and-queue.md#6-未接通--待核边界-unwired--not_verified)）。

---

## 3. 分步可执行切片（Deliverables）

1. **切片 7.1 — 受控富组件协议、数据源安全解析器与核心白名单组件集：** 定义平级有序 `items[]` Schema（支持按需 `list/describe` 省声明 Token）与首版核心组件（`table`、`line/bar/area/pie/scatter`、`metric/compare`、来源摘录卡、`choice/form/range/checklist/tabs`、大文档/长 Diff 预览卡跳右栏）；Host 侧完成路径规范化、分页限额、版本与 ACL 核验。
2. **切片 7.2 — `Preparing` 门禁、`{{ui:key}}` 正文交错锚点与持久回放：** 流式半截参数拦截与完整调用原子建卡（整体非法不产假卡；合法批次单项失败独立降级保原序）；Markdown 锚点解析在同消息/调用作用域内交错渲染（忽略用户消息、行内代码与代码围栏字面文本；重复 key 报错不覆盖；未引用合法项入「其他结果」）；刷新/重启纯元数据无副作用回放。
3. **切片 7.3 — 交互分级、原作者受限提交路由与块级「引用继续提问」：** 本地状态与显式 `actionId` 幂等提交分离（防双击、超时先查回执、源版本漂移/撤权拦截）；验证 Room 受限组件与 Worker 产物后续路由；落地普通文本划词「复制／引用」浮条与组件角标「放大／引用／更多」回填 Composer 草稿。
4. **切片 7.4 — 身份块轻量记忆浮层（`3–5` 条最近 + 受权全库搜索）：** 按 [`Zone 02 §2`](../../ui-ux/zones/02-center-chat-and-identity.md#2-身份块迁移与-记忆-浮层) 实现 `360px` 浮层（Worker 无入口；Main/Fork 查所属 Bot；Room 查共享范围、绝不默开 Coordinator 私库），支持全库受权分页搜索与带范围/节点上下文跳入个人中心（`E08`）。
5. **切片 7.5 — Composer `Context` 用量环与真实 `ContextSnapshot` 二级明细：** 按 [`Zone 04 §1`](../../ui-ux/zones/04-composer-and-queue.md#1-context-用量环与真实快照明细) 基于 `DSH ContextMeter` 落地 `16px` 环（无依据显暂无记录或隐藏，绝不编 `0%`），支持 Main/Fork 与 Room 单/多收件独立展开及真实 `ContextSnapshot` 溯源。

- **切片 7.3/7.5 接口约束：** `actionId` 映射稳定原生请求身份，经 `E01` submit/reconcile；原作者归档/删除或源撤权后 `claim` 拒绝，不暗改投他人。Snapshot 必须来自 DSH 最终提交证据并绑定正确成员/request/Turn/Step，区分下一请求估算与上一实际请求；Host `snapshotId`、原生请求 ID、Alaya `deliveryRef` 分开，部分交付按实际片段覆盖展示，不显整来源已注入；缺证据明确不可核实。

---

## 4. 验证门禁与真实边界验收（Done means）

**前端阶段完成（frontend phase complete）：** `7.1`–`7.5` 的组件/交互、刷新/失败/恢复与下方已就绪 DSH/Host 安全检查全过；`7.4` 记忆浮层、`7.5` `E04` 通用 Snapshot/Alaya 明细与相关受众场景走同端口显式 `mock_unwired` 合成数据，未接线生产查询/动作不可用，不将无证据显为真实空记录。真实记忆/通用 `ContextSnapshot`、`E03 3.4` 证据消费、跨主体受限提交与撤权联测由全部前端阶段完成后的 [`E04 4.3 / 4.6`](../E04-alaya-integration-acl-and-import-pipeline.md#3-分步可执行切片) 替真关闭。

- **安全与门禁负向测试：** ① 模拟流式 `tool-call-delta` 半截 JSON 与代码围栏内字面 `{{ui:chart}}`，验证零提前读盘、零误解析锚点；② 传入越界绝对路径 `/etc/passwd`、跨会话伪造 dataset 句柄或已撤权文件，Host 100% 拦截并渲染明确权限/失效降级态；③ 刷新与重启 Host 后历史富组件完整原位恢复且工具执行计数不增。
- **裁剪/未发送/丢回执回归：** 候选被拒绝、被 DSH 预算裁掉或请求未发送时不显已注入/消费；证据落盘中断不伪造空记录；动作已接纳但丢回执仅对账不重复 Turn；作者归档/删除竞态返回真实拒绝。
- **路由与受众隔离测试：** Room 换原 `Coordinator` 并聚焦另一成员头像后，点击早先组件「提交」仍精确路由回原作者 `Bot`，且受限提交不把私密字段写入 Room 公开时间线；切换 Room 不同 `@` 组合时，`Context` 环分别展示对应成员 Room Session 容量与真实 `ContextSnapshot`。
- **历史组件版本与异步防串态（2026-11-19）：** 持久化 `componentVersion` 与 `actionSchemaVersion`，对旧版本/未知类型兼容解码或只读降级（零工具重放）；记忆浮层/搜索响应绑定 `(principal, scope, grantVersion, viewGeneration)`，切页丢弃过期回包。

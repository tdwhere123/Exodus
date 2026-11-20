# E07 — 受控交互富组件（Native + PTC）、轻量记忆浮层与 Context 用量环

**状态：前端实现暂缓，须另行开放（依赖 `E00`、`E05`/`E06` 前端阶段产物；先接 `E01`/`E03`，记忆替真待晚期 `E04`）。**
本卡拥有聊天与记忆在会话界面上的深层表达闭环：复用 `DSH` Tool / Conversation / Renderer Slot 的供应商无关受控富组件白名单系统（含 Host 数据源路径/权限/限额校验、`Native` 与 `PTC` 双执行器完整调用门禁、`{{ui:key}}` 正文交错锚点、本地视图状态 vs 绑定原作者的表单提交与受限受众保持、持久回放，以及划词/组件块级「引用继续提问」）、身份块名称触发的轻量记忆浮层（最近 3–5 条 + 获授权全库搜索），以及 Composer 底部 `Context` 用量环与绑定真实 `ContextSnapshot` 的二级 Alaya 注入明细。

全局硬约束归 [`README.md`](README.md)；富组件与记忆/Context 交互权威归 [`../ui-ux/ux-ui-design.md`](../ui-ux/ux-ui-design.md) §6、§8；受众与快照合同归 [`../specs/alaya-memory-and-source-contract.md`](../specs/alaya-memory-and-source-contract.md) §2–3；`DSH` Renderer / `PTC` / `ContextMeter` 历史线索归 [`../ui-ux/ui-components-and-api-reference.md`](../ui-ux/ui-components-and-api-reference.md)。

## 按需阅读与接口定位

- [UX §6 Context](../ui-ux/ux-ui-design.md#6-记忆浮层与-context-用量)、[§8 富组件](../ui-ux/ux-ui-design.md#8-富表达ui-工具与块级操作)；[架构 §6.1](../specs/core-architecture.md#61-请求上下文接口与证据)、[Alaya §3](../specs/alaya-memory-and-source-contract.md#3-实时状态按需摘要与请求上下文)。消费 E04 `ContextDeliveryEvidence/ContextSnapshot`、E03 成员消费投影，动作经 E01 原生接纳/对账协议，不从候选推导真实输入。
- 原生 `ContextMeter/token-meter`、Tool Executor 与 Renderer 回放的历史入口见[参考「Renderer、工具事件与回放接口」](../ui-ux/ui-components-and-api-reference.md#renderer工具事件与回放接口)及[「Context：原生接口与视觉候选」](../ui-ux/ui-components-and-api-reference.md#context原生接口与视觉候选)。固定版符号仍须核对；按标题局部读取，不整读大文件。

## 1. 职责边界与防走偏红线

- **绝不建第二套 UI Runtime，绝不运行模型任意代码：**
  - 直接复用 `DSH` 工具注册、Tool Result、Conversation Node / Slot；Exodus 只补受控组件类型白名单、Host 数据绑定/分页校验与动作回投路由。
  - 模型只传稳定组件 `type`、精简配置、受控数据源句柄与字段名映射；**严禁**模型每轮直出 JSX / HTML / CSS / 任意递归嵌套布局树，**严禁** `bind` 接受可执行表达式，**严禁**在主应用权限环境执行模型生成的 HTML/JS，普通 Markdown 能说清时绝不滥发卡片。
- **流式半截参数（`Preparing`）零副作用铁律：**
  - `tool-call-delta` / `PartialArguments` 以及 `PTC` 流式写代码阶段**只允许显示低干扰 Preparing 进度**；必须在收到完整 `tool/call`（或 `PTC` 代码完整进入受控子调用）并通过 `DSH` 输入 Schema + Host 路径/身份/ACL/大小限额校验后，才读取数据、建组件实例并持久化视图元数据。
- **前端绝不凭路径直读宿主机，局部交互绝不乱唤醒模型：**
  - 工作区文件、Tool Result、Host dataset 均由可信 Host 按当前 `Bot + Session + Workspace + ACL` 解析分页（模型只看列名/类型/少量样本，避免把大文件塞爆 Prompt）；源删除、版本变更或撤权后组件立即失效降级，绝不拿旧缓存硬顶。
  - 表格排序/筛选、图表缩放、滑块拨动、选项卡切换默认**纯本地视图状态变化**（零模型调用、零外部文件/DB 写）；只有用户显式点击「提交表单」或「让 Bot 根据当前结果继续」才用稳定 `actionId` 发送精简 `stateDelta + sourceVersion`（且表单提交只交回原作者 `Bot` 在授权内调真实工具，**点击提交绝不直接写盘或假报已保存**）。
- **组件内「提交」与块级「引用继续提问」路由严格分清：**
  - 组件内部提交动作在创建时即绑定**原作者 `Bot` + 原发起会话 + `WorkItem` + `sourceVersion` + 受众约束**（后续换 `Coordinator` 或切头像聚焦不改此路由；受限组件提交继续走受限通道，未经目标 `Room` 全员授权绝不把表单值或派生结果贴上共享时间线；`Worker` 产物的后续动作交回发起 `Bot` 并带 `workItemId`）。
  - 划词浮条或组件角标的「引用继续提问」只是把 `messageId` / `viewId+itemId+sourceVersion` + 必要选中文本填入**当前 Composer 草稿**（绝不用 DOM 下标当标识、绝不塞整颗 DOM 或全量数据表），待用户发送时按当前目标收件人重新核验受众权限。
- **Context 环与记忆浮层零臆测铁律：**
  - 不恢复顶部独立记忆按钮，不在每条回复旁堆常驻 Context 按钮；浏览记忆或点开 Context 环绝不唤醒模型或重跑 Recall。
  - `Room` 不存在“全群总和 Context 百分比”，严格按 Composer 当前实际目标（无 `@` 查 Coordinator 的 Room Session、单 `@` 查指定 Bot、多 `@` 分列各 Bot）独立呈现；二级「Alaya 记忆」**只读最近一次已提交请求的真实 `ContextSnapshot`**，无法核实的分段如实标“未分类/不可核实”，严禁拿系统总 Token 倒推或把召回候选冒充已注入。

## 2. 上游 `DSH` 待核接线点（初始 `NOT_VERIFIED`）

1. **`Native` 与 `PTC` 统一工具注册及回放元数据落盘：** 核实锁定版 `DSH` 的 `tool-executor-native`、`tool-executor-ptc`（确认旧 `tools: { mode: ptc }` 已废弃后的现行配置）与 `ui-chat` Conversation Node / `AssistantMarkdown` 扩展点，验证单个受控 UI 工具如何在两种执行器下产生一致的持久 `itemId / viewId` 并在刷新、分页、重启后不重跑工具直接恢复渲染。
2. **`ContextMeter / token-meter` 扩展 Slot：** 核实 `DSH ContextMeter.tsx` 是否支持自定义二级浮层插槽以挂载 `E04` 产出的按来源 `ContextSnapshot`（Alaya 注入明细 + 跳转记忆详情），同时确保系统隐藏提示词、密钥与私有推理绝不暴露进面板。

## 3. 分步可执行切片

1. **切片 7.1 — 受控富组件协议、数据源安全解析器与核心白名单组件集：**
   定义平级有序 `items[]` Schema（禁止任意递归嵌套；支持按需 `list/describe` 少量稳定工具定义以省工具声明 Token）与首版核心组件集（数据表格 `table`、基础图表 `line/bar/area/pie/scatter`、指标与对比 `metric/compare`、来源摘录卡、选择与轻量表单 `choice/form/range/checklist/tabs`、大文档/长 Diff 简洁预览卡跳转右栏）；在 Host 侧实现路径规范化、大小/行数分页限额、版本与 ACL 核验。
2. **切片 7.2 — `Preparing` 门禁、`{{ui:key}}` 正文交错锚点与持久回放：**
   实现流式半截参数拦截与完整调用后原子建卡（整体参数非法报错不产假卡；合法批次内单项渲染失败仅该项优雅降级且保持原平级顺序）；扩展 Markdown 锚点解析使 `{{ui:key}}` 在同消息/调用作用域内原位交错渲染（严格忽略用户消息、行内代码与代码围栏内的字面文本；重复 key 报错不覆盖；未被正文引用的合法项归入可发现的「其他结果」区）；实现刷新与重启后的纯元数据无副作用回放。
3. **切片 7.3 — 交互分级、原作者受限提交路由与块级「引用继续提问」：**
   分离本地状态交互与显式 `actionId` 幂等提交（防双击、超时先查回执、源版本漂移或撤权时显式拦截）；验证 `Room` 受限组件与 `Worker` 产物后续动作的受众/发起人路由；实现普通文本划词「复制／引用」小浮条（参考 `Selection Actions`）与独立组件角标「放大／引用／更多」填入 Composer 草稿。
4. **切片 7.4 — 身份块轻量记忆浮层（`3–5` 条最近 + 受权全库搜索）：**
   实现点击身份块「记忆」展开 `360px` 浮层（`Worker` 视图不设长期记忆入口；`Main`/`Fork` 查所属 `Bot`；`Room` 查 `Room` 共享范围，**绝不默开 Coordinator 私库**）：默认展示 Alaya 真实排序的最近 `3–5` 条（缺更新时间时标明真实替代时间口径）、同浮层全库受权分页搜索（清空恢复最近列表）、空库/未连接/无权状态，以及底部「查看完整记忆网络」带范围与节点上下文跳入个人中心（`E08`）。
5. **切片 7.5 — Composer `Context` 用量环与真实 `ContextSnapshot` 二级明细：**
   基于 `DSH ContextMeter` 落地 `16px` 用量环（无依据时显示暂无记录或隐藏，绝不编 `0%`），支持 `Main`/`Fork` 及 `Room` 单/多收件独立展开：一级展示下一请求容量压力与可核查分段估算标识，二级读取 `E04` 真实 `ContextSnapshot` 展示最近一次请求实际注入的 Alaya 记忆条目、来源与范围并支持点击溯源。

**切片 7.3/7.5 的接口约束：**`actionId` 映射稳定原生请求身份，经 E01 submit/reconcile；原作者归档/删除或源撤权后 claim 拒绝，不暗改投他人。Snapshot 必须来自 DSH 最终提交证据并绑定正确成员/request/Turn/Step，区分下一请求估算与上一实际请求；Host snapshotId、原生请求 ID、Alaya deliveryRef 分开，部分交付按实际片段覆盖展示，不能显示整来源已注入；缺证据明确不可核实。

## 4. 完成与真实边界验收（Done means）

**前端阶段完成（frontend phase complete）：**7.1–7.5 的组件/交互、刷新/失败/恢复与下列已就绪 DSH/Host 安全检查通过；7.4 记忆浮层、7.5 中 E04 通用 Snapshot/Alaya 明细与相关受众场景仅使用同一 `ExodusDataPort` 的显式 `mock_unwired` 合成数据，未接线生产查询/动作不可用，不将无证据显示为真实空记录。此阶段不依赖真实 E04；真实记忆/通用 ContextSnapshot、E03 3.4 证据消费、跨主体受限提交与撤权联测由全部前端阶段完成后的 [E04 4.3/4.6](E04-alaya-integration-acl-and-import-pipeline.md#3-分步可执行切片) 替真关闭，下面相关 live 要求保留且未满足。

- **安全与门禁负向测试：** ① 模拟流式 `tool-call-delta` 半截 JSON 与代码围栏内的字面 `{{ui:chart}}`，验证零提前读盘、零误解析控制锚点；② 模型传入越界绝对路径 `/etc/passwd`、跨会话伪造 dataset 句柄或已撤权文件，Host 100% 拦截并渲染明确权限/失效降级态；③ 刷新页面与重启 Host 后，历史富组件完整原位恢复且工具执行计数不增加。
- **裁剪/未发送/丢回执回归：** 候选被拒绝、被 DSH 预算裁掉或请求未发送时不显示已注入/消费；证据落盘中断不伪造空记录。动作已接纳但回执丢失仅对账不重复 Turn；作者归档/删除竞态返回真实拒绝。
- **路由与受众隔离测试：** 在 `Room` 中换掉原 `Coordinator` 并聚焦另一成员头像后，点击早先某组件内的「提交」仍精确路由回原作者 `Bot`，且受限组件提交不会把私密字段写入 `Room` 公开时间线；切换 `Room` 内不同 `@` 组合时，`Context` 环准确分别展示对应成员的 Room Session 容量与真实 `ContextSnapshot` 明细。
- **历史组件版本与异步视图防串态（2026-11-19）：** 持久化 `componentVersion` 与 `actionSchemaVersion`，对旧版本或未知类型使用兼容解码或只读安全降级（零工具重放）；记忆浮层/搜索响应绑定 `(principal, scope, grantVersion, viewGeneration)`，切页后丢弃过期回包。

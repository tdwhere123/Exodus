# Exodus｜UI 组件与接口参考

> 本地 UI/UX 规范镜像（源自 Notion，最后编辑时间：2026-11-13T10:17:05.771Z）。本文件为仓库内完整原文权威副本。

本页是候选素材与既有接口证据索引。产品行为以 [Exodus｜前端 UX/UI 设计](ux-ui-design.md) 为准；对象、执行与事件合同见 [Exodus｜核心架构](../specs/core-architecture.md)，来源和记忆权限见 [Exodus｜Alaya 记忆与来源合同](../specs/alaya-memory-and-source-contract.md)。下文涉及已确认行为的文字仅为对应素材的使用背景，不另立一套需求。视觉实现统一遵循 [Exodus｜视觉规范](visual-spec.md)；前端基于 DSH Client UI 直接改造，候选素材按需借鉴交互或动效，不要求再次统一挑选整套组件。

**本次整理范围：**保留此前收录的链接、逐项点击观察、源码核查与限制，并增加规范导航、格式清理和证据归类。本页中的“本轮实点”“本轮核查”均指各记录所注明日期的既有观察；本次未重新访问组件或复验外部源码。收录、代码可见、局部桌面演示可用与 Exodus 实际接通分别判断。DSH 接口链接供技术核对，不是视觉组件；`master/main` 动态链接不是锁定部署版本的证明。

## 使用导航

| 需要设计或实现的部分 | 对应规范 | 本页检索位置 |
| --- | --- | --- |
| 首次创建、主 Bot 与新增 Bot | UX §2 | 首次创建、主 Bot 身份与启动 |
| 历史导入与来源选择 | UX §3 | 创建与引导参考；候选使用边界中的导入 |
| 左栏、搜索与身份导航 | UX §4 | 左侧 Bot / Room 导航 |
| 连续聊天、Fork / Worker 与 Context | UX §5–6 | 聊天、Fork、Worker 的中央视图 |
| 输入、模型、Effort、附件与 Queue | UX §7 | Composer；Room 的队列素材 |
| 富表达、引用与局部操作 | UX §8 | 中央视图的富表达素材与 Renderer / Tool 接口 |
| 右栏、文件、预览与更改 | UX §9 | 右侧多功能面板与文件工作流 |
| 工作轨道、结果与待处理 | UX §10 | Bot 工作轨道；设置、提醒与授权 |
| Room 成员、协调与多人消息 | UX §11 | Room 协作 |
| 个人中心、连接、记忆与生命周期 | UX §12–15 | 设置、提醒、授权与生命周期；既有 DSH 接口读码摘录 |

**范围约束：**参考素材附带的功能不自动进入 Exodus。成员邀请控件只借列表与展开方式，不据此新增外部人员邀请、链接分享或 Owner/Editor/Viewer 角色体系；验证码仅在实际连接流程需要时使用；转账演示只借处理状态反馈。源代码、许可证和具体改造仍按下文逐项限制处理。

所有 UI-Vault 素材均为可替换候选，不等于最终采用或已接通。DSH 链接是能力依据，不等于当前部署版本；历史读码点为 fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159（2026-11-04）；文件交互的新补注单独标明 e8f7b93a344964de3dca1ace9e72b6e4d6de87cb，不把两次核查混为同一部署版本。现行 UX 和视觉方向已确定。开发中按具体组件需要参考 UI-Vault，并对拟采用的源码/依赖逐项核对版本、许可和版权/修改说明；不把全库复查作为前端开工门槛。组件不能反向增加执行能力。

UI-Vault：[在线图鉴](https://tdwhere123.github.io/UI-Vault/) · [源码](https://github.com/tdwhere123/UI-Vault) · [许可索引](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/LICENSES.md)。

## 整体参考

### Leibox 补录与核验（2026-11-12）

本轮逐条对照本页，用户提供的 15 个 Leibox 链接原先均未登记，现按下方功能类别补入一次。用户认为这些都可用并有参考代码，全部保留为**可参考代码的 UI 候选**，具体采用位置只是实施候选，外观以现行视觉规范重绘；是否接入按 DSH 原有组件/Slot 可复用程度与许可决定。

**核验范围：**15 个文档页均可访问，逐项查看页面演示与实际加载的代码；各项另写本轮观察。页面提供六框架入口与代码包，但本轮只核对所列源码和有限桌面交互，未逐框架编译、接入 Exodus，亦未完成移动端、触屏、读屏、性能或完整无障碍验收。源码可见与本地模拟成功不代表真实业务完成。

**来源与许可：**已阅读 Leibox [来源与使用说明](https://leibox.pantoria.cn/copyright)（页面标注更新于 2026-10-28）：它是个人学习与实验项目，不授予第三方设计、代码、素材的复制、分发或商用权。故本轮可确认“有参考代码”，**不能确认所有内容已获可直接用于 Exodus 的授权**。实际采用前须按具体组件、固定版本及其依赖核对许可和版权/修改说明，替换无权使用的图片、字体、Logo 等；必要时取得原权利人授权。下列候选均适用此边界，不把整站统称 MIT。既有 UI-Vault 候选、头像组＋按需展开列表、DSH 文件树及文件引用决定保持不变。

### 本轮实点新增候选（2026-11-12）

本轮以“简洁、美观、灵动”为筛选方向，新增 9 项 UI-Vault 可交互参考，另保留 1 项低优先动效对照和 4 类成熟产品参照，分列在下方原有类别。**全部仍为候选，未由用户选定。** 不把收录、源码存在或本地模拟等同于 Exodus 已接通。

以下“本轮实点”仅指桌面浏览器中的点击、输入与可见结果核对；未完成触屏、移动布局、全键盘、读屏或性能验收。素材页原有“待视觉验收”提示仍保留，本次局部观察不代表整套组件全面验收。成熟产品另标“官方公开资料”，不混称完整产品实测。旧候选和已确认行为不变。

- [UI-Vault 在线图鉴](https://tdwhere123.github.io/UI-Vault/)
- [UI-Vault 源码](https://github.com/tdwhere123/UI-Vault)

## 首次创建、主 Bot 身份与启动

### 多个新 Bot 的结果展示（行为已确认，素材待选，2026-11-12）

用户先前对多个新 Bot 逐张卡片占用空间有顾虑，后续已对「一条消息显示已创建 N 个 Bot 与头像组，按需展开，每行显示名称/模型并能点击进入」答复“可行的”。**头像组 + 可展开列表的交互方向已确认；以下两项具体素材与最终视觉仍待选择**，不是直接采用原组件的决定。

- [assistant-ui Tool Group](https://tdwhere123.github.io/UI-Vault/#/item/assistant-elements%3Atool-group)：参考紧凑折叠列表。原例展示的是**工具状态**，不是 Bot 创建结果；若采用，需要另行接入真实 Bot 身份、创建回执和对应操作，不能把演示状态当作已创建。
- [Astryx Core Avatar](https://tdwhere123.github.io/UI-Vault/#/item/astryx-core%3Aavatar)：参考**重叠头像**与紧凑群组的视觉。原例**点击溢出标记没有展开**，不能宣称它已提供展开列表或 Bot 管理能力。

两项素材可分开取用或组合研究，不要求同时采用；已确认的单条消息、头像组与按需展开列表需保留。具体控件样式、动效、头像数量与溢出、修改/开始聊天入口细节仍待选择，不将素材演示当作 Bot 创建链路已完成。

### 既有创建与引导参考

- [官方交互预览](https://astryx.atmeta.com/playground?template=form-wizard)
- [官方交互预览](https://astryx.atmeta.com/playground?template=file-explorer)
- [UI-Vault 内源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/astryx-next-01/file-explorer/page.tsx)
- [官方交互预览](https://astryx.atmeta.com/playground?template=table-tree)
- [UI-Vault 内源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/astryx-next-01/table-tree/page.tsx)
- [官方交互预览](https://astryx.atmeta.com/playground?template=table-filter)
- [UI-Vault 内源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/astryx-next-01/table-filter/page.tsx)
- [短流程预览](https://astryx.atmeta.com/playground?template=form-wizard-dialog)
- [设置弹窗预览](https://astryx.atmeta.com/playground?template=settings-dialog)
- [UI-Vault 设置弹窗源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/astryx-next-01/settings-dialog/page.tsx)
- [Cult UI Onboarding（库内 HTML）](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/cult-next-01/onboarding.html)
- [assistant-ui Elements Onboarding](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-03/onboarding.html)
- [Animata Integration Pills](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/animata-01/integration-pills.tsx)
- [Tailark Dusk Integrations](https://tdwhere123.github.io/UI-Vault/#/item/tailark%3Adusk-integrations-one)
- [AI Elements File Tree](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Afile-tree)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/ai-elements-01/file-tree.tsx)
- [Kibo Tree](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kibo-direct-01/tree.html)
- [Looseleaf File Explorer](https://tdwhere123.github.io/UI-Vault/#/item/looseleaf%3Afile-explorer)
- [HyperUI Checkboxes](https://tdwhere123.github.io/UI-Vault/#/item/hyperui%3Aapplication-checkboxes)
- [assistant-ui Option List](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-01/option-list.html)
- [assistant-ui Job Progress](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-03/job-progress.html)
- [AI Elements Queue](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Aqueue)
- [Uppy Dashboard](https://github.com/tdwhere123/UI-Vault/tree/main/apps/atlas-sample/batches/uppy-01)

## 左侧 Bot / Room 导航

### Leibox 新增候选：紧凑导航与集合视图

- [**Leibox Fluid Tooltip｜流体提示气泡**](https://leibox.pantoria.cn/docs/animations/fluid-tooltip)。黑色胶囊沿图标栏移动并随标签变宽，适合折叠侧栏或右侧工具入口的文字提示。本轮点击 Calendar，提示与选中入口对应；已看到 FluidTooltipEngine.js，包含 GSAP，页面标注 gsap@3.12.7。**边界：**当前只演示选择，不切换真实页面；重要导航仍需可发现名称和触屏替代方式，不照搬背景画与 LeiBox Logo，不把依赖统称 MIT。
- [**Leibox Collection Layout Morph｜列表卡片堆叠切换**](https://leibox.pantoria.cn/docs/animations/collection-layout-morph)。同一组三项在列表、并排卡片、叠放之间连续重排，适合 Bot 集合浏览或成果集合的可选密度切换。本轮依次点 Card view 与 Pack view，三张图的布局及标签同步改变；已看到 CollectionLayoutMorphEngine.js，页面含 gsap@3.12.7。**边界：**示例只含 Claude/Codex/Grok 三张 SVG，不证明真实列表、搜索、动态数量或路由可用；不得替代已确认的多 Bot 创建结果“头像组＋按需展开列表”，也不据此默认铺大卡片。

### 新增候选：常用项与轻量动效

- [**SmoothUI Pinned List｜可固定任务与对话列表**](https://tdwhere123.github.io/UI-Vault/#/item/smoothui%3Apinned-list)。参考常用 Bot／Room 的紧凑行、固定分组与位置变化反馈。本轮实点 Hiro 的固定和取消，计数 3/4 → 4/4 → 3/4，满额时其他固定控件禁用；列表重排有明确状态变化。可取少量色点、轻描边和重排手感，不采用每项厚卡片。**边界：**示例是本地合成数据；4 项上限、跨类别混排、点击整行即固定都不是 Exodus 已定行为，导航与固定操作应分清。
- **低优先动效对照：**[**Motion Core Underlay Navigation｜底层展开导航**](https://tdwhere123.github.io/UI-Vault/#/item/motioncore%3Aunderlay-navigation)。实点 Menu 后内容缩移，露出底层导航，空间关系明显。更适合低频全局入口的动效研究，**不建议直接作为高频 Bot／Room 切换**：位移大、菜单字号大，在当前嵌入画布有裁切。链接只是本地占位，无真实路由；依赖包含 GSAP Standard，不能统称全包 MIT。
- [交互预览](https://tdwhere123.github.io/UI-Vault/#/item/bencho%3Aseek)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/bencho-04/seek.tsx)
- [交互预览](https://tdwhere123.github.io/UI-Vault/#/item/animata%3Aspeed-dial)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/animata-04/speed-dial.tsx)
- [Bencho Liquid Create](https://tdwhere123.github.io/UI-Vault/#/item/bencho%3Aliq-create)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/bencho-03/liq-create.tsx)
- [Motion Primitives Expandable Toolbar](https://tdwhere123.github.io/UI-Vault/#/item/motion-primitives%3Atoolbar-expandable)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/motion-source/toolbar-expandable.tsx)
- [Motion Primitives Morphing Popover](https://tdwhere123.github.io/UI-Vault/#/item/motion-primitives%3Amorphing-popover)
- [Solid Glass Agent Workspace](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/solidglass-workspace/agent-workspace.tsx)
- [Lucide Icons](https://tdwhere123.github.io/UI-Vault/#/item/icons%3Alucide)

## 聊天、Fork、Worker 的中央视图

### 新增候选：两种聊天气质与长内容导航

- [**SmoothUI Chat Template｜完整本地聊天与工具流程**](https://tdwhere123.github.io/UI-Vault/#/item/smoothui%3Achat-template)。参考轻灰侧栏、圆润输入区、紧凑工具状态行，以及正文、来源、计划和审批在同一会话内的层级。本轮实点展开 query_sales，看到参数与结果；切换 Stage the price change，看到计划、Diff 和明确决策区。适合做主会话的清爽基底参考，Room 身份和工作轨道仍按 Exodus 规范另行适配。**边界：**固定脚本，不连接模型；附件只有预置文件名，来源为 fixture，token 为 UI 估算，新消息不持久保存，不能当业务接线。
- [**Looseleaf Chat App｜手绘聊天工作台**](https://tdwhere123.github.io/UI-Vault/#/item/looseleaf%3Achat-app)。与上一项形成不同气质：圆头像、浅色选中区、纸张与轻微不规则边缘使会话更亲和。本轮从 Stubby 切到 Nell，消息与标题同步切换，未读总数 3 → 1。优先借留白、身份感与未读层级；**纸纹、胶带、手写字和装饰不宜整套搬入高密度中文工作台**。这是本地聊天示例与固定回复，不是 Room 协作实现。
- [**Kokonut Scroll Index｜滚动章节索引**](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Ascroll-index)。参考长报告、记忆来源长文的细刻度导航，弱化常驻目录的占地。本轮点击 Accessibility 后正文滚动到对应标题，右侧刻度呈现定位提示。**边界：**原件依据文章 h2/h3；不能直接称为聊天消息时间线，流式内容、虚拟列表、定位稳定性和触屏需另验。

### Context：原生接口与视觉候选

- [DSH ContextMeter 源码](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-conversation/src/client/skeleton/ContextMeter.tsx)
- [DSH token-meter 文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/token-meter/README.md)
- [Solid Glass Context Ring](https://tdwhere123.github.io/UI-Vault/#/item/solidglass%3Acontext-ring)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/solidglass-01/context-ring.tsx)
- [AI Elements Context](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Acontext)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/ai-elements-03/context.tsx)
- [Bencho Context Meter](https://tdwhere123.github.io/UI-Vault/#/item/bencho%3Acontext-meter)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/bencho-01/context-meter.tsx)
- [AI Elements Inline Citation](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Ainline-citation)
- [AI Elements Sources](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Asources)

### 聊天过程：原生接口与展示候选

- [ui-chat](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-chat/README.md)
- [具体显示模式](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-chat/src/client/conversation-nodes/README.md#display-modes)
- [ui-tool](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-tool/README.md)
- [AI Elements Tool](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Atool)
- [assistant-ui Tool Group](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-02/tool-group.html)
- [Tool Call](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-02/tool-call.html)
- [Tool Error](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-02/tool-error.html)
- [AI Elements Terminal](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Aterminal)
- [Kokonut Agent Lanes](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-02/ai-agent-lanes.tsx)

### 富表达：内容素材与基础渲染

- [ui-primitives MarkdownText/CodeBlock](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-primitives/README.md)
- [assistant-ui Research Report](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-03/research-report.html)
- [assistant-ui Chart](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-04/chart.html)
- [Diagram](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-04/diagram.html)
- [Math Block](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-04/math-block.html)
- [AI Elements Test Results](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Atest-results)
- [assistant-ui Comparison Card](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-01/comparison-card.html)
- [Data Table](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-01/data-table.html)
- [AI Elements Question](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Aquestion)
- [AI Elements Artifact](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Aartifact)
- [Code Block / Stack Trace](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Astack-trace)
- [assistant-ui Document Reference](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-01/document-reference.html)
- [Image Gallery](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-01/image-gallery.html)
- [AI Elements Plan](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Aplan)
- [assistant-ui Approval Card](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-01/approval-card.html)
- [GPT-6 Intelligent UI](https://openai.com/index/gpt-6-for-everyone/)
- [官方功能说明](https://help.openai.com/en/articles/20001598-intelligent-ui-in-chatgpt)

### Renderer、工具事件与回放接口

- [ui-conversation](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-conversation/README.md)
- [ui-schedule/schedule-turn.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-schedule/src/client/schedule-turn.ts)
- [MCP Apps UI 官方文档](https://developers.openai.com/plugins/build/chatgpt-ui)
- [Tool authoring reference](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cookbook/adding-a-tool.md)
- [原生执行器 Native](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tool-executor-native/README.md)
- [PTC 执行器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tool-executor-ptc/README.md)
- [PTC 事件类型](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tool-executor-ptc/src/types.ts)
- [流式 Tool Definition](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-chat/src/client/conversation-nodes/tool.ts)
- [PartialArguments 机制说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/architecture/2026-09-24-preparing-tool-arguments.md)
- [Chat/Tool Slots](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/slots.md)
- [ui-plan 持久化原生与 PTC 卡片](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-plan/README.md)
- [右侧文档预览](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar-documentpreview/README.md)
- [用户问题](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-user-questions/README.md)
- [文件交付](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-deliverables/README.md)
- [Jobs](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-jobs/README.md)
- [实验性 Action Cards](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/client-ui-action-cards/README.md)
- [dsh-llm-retry](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm-retry/README.md)
- [continuation projection](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/api/session-controller/src/continuation.ts)
- [Session Controller prompt](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/api/session-controller/src/commands.ts)
- [MessageIconActions](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-chat/src/client/chat/MessageIconActions.tsx)
- [TurnTailNodeView](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-chat/src/client/chat/TurnTailNodeView.tsx)
- [ui-chat/apply.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-chat/src/client/apply.ts)
- [Session Fork](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session.md#live-session-fork-api)
- [independent-session-forks upgrade](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/upgrade-guide/v0.2.1-rc.3/independent-session-forks/guide.md)

### 回复分支与 Rewind：后置参考

- [assistant-ui Message Branches（UI-Vault 收录）](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-02/message-branches.html)
- [上游组件源码](https://github.com/assistant-ui/assistant-ui/blob/main/packages/ui/src/components/react/assistant-ui/elements/message-branches.tsx)
- [上游分支指南](https://github.com/assistant-ui/assistant-ui/blob/main/apps/docs/content/docs/guides/branching.mdx)
- [assistant-ui Regenerate Menu（UI-Vault 收录）](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-03/regenerate-menu.html)
- [上游源码](https://github.com/assistant-ui/assistant-ui/blob/main/packages/ui/src/components/react/assistant-ui/elements/regenerate-menu.tsx)
- [Kokonut AI Branches（UI-Vault 演示）](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Aai-branches)
- [库内 TSX](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-03/ai-branches.tsx)
- [assistant-ui Checkpoint History](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-01/checkpoint-history.html)
- [上游组件](https://github.com/assistant-ui/assistant-ui/blob/main/packages/ui/src/components/react/assistant-ui/elements/checkpoint-history.tsx)
- [AI Elements Checkpoint](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Acheckpoint)
- [Beautiful UI Selection Actions](https://tdwhere123.github.io/UI-Vault/#/item/beautiful-ui%3Aselection-actions)
- [assistant-ui Quote Reply](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/assistant-elements-02/quote-reply.html)
- [Kokonut Inline Edit](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-03/ai-inline-edit.tsx)
- [Claude Code 官方 Checkpointing](https://code.claude.com/docs/en/checkpointing)
- [DSH Session Checkpoint Policy](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-checkpoint-policy/README.md)
- [DSH Workspace Changes](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/deliverables/workspace-changes/README.md)
- [index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/deliverables/workspace-changes/src/index.ts)
- [types.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/deliverables/workspace-changes/src/types.ts)
- [DSH Worktree restore](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/worktree/README.md)

### 其他 DSH 接口索引

- [DSH ConversationContext 类型](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-chat/src/client/model/conversation-context.ts)
- [AI Elements Confirmation](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Aconfirmation)
- [ui-model-selection](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-model-selection/README.md)
- [ui-reference](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-reference/README.md)
- [ui-attachment](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-attachment/README.md)
- [ui-approval](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-approval/README.md)
- [ui-permission-presets](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-permission-presets/README.md)
- [agent-loop](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/agent-loop/README.md)
- [session](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/session/README.md)
- [ui-workspace](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-workspace/README.md)
- [subagent](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/subagent/subagent/README.md)
- [ui-subagent](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-subagent/README.md)
- [ui-trajectory](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-trajectory/README.md)
- [agent-team](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/agent-team/README.md)
- [ui-sidebar-files](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar-files/README.md)
- [ui-sidebar-right](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar-right/README.md)
- [AI Elements Conversation](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Aconversation)
- [Kokonut AI Message Queue](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Aai-message-queue)
- [Solid Glass Composer](https://tdwhere123.github.io/UI-Vault/#/item/solidglass%3Acomposer)
- [AI Elements Model Selector](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Amodel-selector)
- [Kokonut Tool Approval](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Aai-tool-approval)
- [Kokonut AI Diff Review](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Aai-diff-review)

## Composer：模型、Effort、附件与执行环境

### Leibox 新增候选：输入与强度选择

- [**Leibox Galaxy Effort Slider｜脑形滑块粒子增强**](https://leibox.pantoria.cn/docs/animations/galaxy-effort-slider)。脑形发光与紫蓝粒子轨道随档位变化，适合 Composer 的思考强度选择，借分档反馈与连续过渡。本轮聚焦滑块按 End，Low/0 → Galaxy/5；已实际查看 GalaxyEffortSlider.tsx 的挂载/更新/销毁代码，页面依赖为 react/react-dom。**边界：**六档是本地演示，不代表模型支持；须映射实际模型档位，保留明确文字与减少动态效果。
- [**Leibox Deep Agent Composer｜Agent 对话输入框**](https://leibox.pantoria.cn/docs/animations/deep-agent-composer)。可借主输入框、模型/Effort 胶囊、上下文容量及权限菜单的整体层级。本轮打开“deepseek-chat 中度”菜单并选“深度”，滑块 1 → 2、勾选同步；已实际查看 DeepAgentComposer.tsx，并看到迁入原版源码下载入口。**边界：**独立演示不连接模型，onSubmit 须由接入方连接 Agent API；模型参数、容量和权限均须映射真实数据。**实现例外：**六框架入口仍挂载同一套 React 组件，需要 React/ReactDOM；安装列表还含 GSAP 3.12.7、Base UI、Lucide、Font Awesome、Radix Slider、react-circular-progressbar、clsx、tailwind-merge，须逐依赖核对许可，不能当纯原生核心或整包 MIT。

### 新增候选：紧凑输入与按需命令

- [**Prompt Kit Composer｜拖放附件编辑器**](https://tdwhere123.github.io/UI-Vault/#/item/promptkit%3Acomposer)。参考大圆角、低边框输入区与角落的小型附件／发送入口。本轮输入示例文字并点 Simulate send，按钮进入禁用中的模拟状态，随后文本清空。**边界：**本轮未实际拖入文件；原例为页面内存和约 2 秒模拟，不上传、不连模型。附件功能与既有候选重叠，作为视觉变体保留，不新增文件树拖拽需求。
- [**Cult Prompt Library｜本地提示词搜索与创建**](https://tdwhere123.github.io/UI-Vault/#/item/cult%3Aprompt-library)。参考输入区旁的小入口，展开后以分组、短描述和搜索承载更多选择，避免把所有工具常驻铺开。本轮打开 Prompts，输入 test，筛出 Write Tests；选择后菜单关闭并显示所选模板文本。**边界：**可借菜单密度，不因此新增提示词产品或确定 Skill 选择语义；本轮未验创建，演示无持久化且剪贴板禁用，选择也不等于执行。

### 文件引用与临时附件：本轮候选（2026-11-12）

**状态：**以下四项已提供给用户查看，均为参考候选，**未选定、未定稿**。已确认的是“工作区用类似 @ 的引用、本地临时文件拖入聊天框”和目录显示/切换边界；案例用途不新增最终产品决定。

**后续范围确认（2026-11-12）：**用户认为现有文件树够用，当前沿用 DSH 文件树与预览，**不新增右侧文件树拖到聊天**。UI Layout Tree Code Viewer 仅保留为视觉参考，不据此另做文件树；工作区 @ 引用及本地临时文件拖入聊天仍保留。

| 案例 | 可借鉴的交互 | 限制 |
| --- | --- | --- |
| [Astryx AI Chat Landing](https://tdwhere123.github.io/UI-Vault/#/item/astryx%3Aai-chat-landing) | @ 菜单与选中后的标签呈现 | 示例选择的是人，不是文件；不能当作已有 Workspace 文件引用实现 |
| [Solid Glass Composer](https://tdwhere123.github.io/UI-Vault/#/item/solidglass%3Acomposer) | 输入区上下文标签的组织与呈现 | 只参考标签交互与视觉，不因此确认其数据绑定、授权或实际接线 |
| [UI Layout Tree Code Viewer](https://tdwhere123.github.io/UI-Vault/#/item/uilayout%3Atree-code-viewer) | 文件树与预览的联动视觉参考；当前实现沿用 DSH | 不以此另做文件树或新增树到聊天拖拽；演示不证明真实文件系统与权限已接通 |
| [AI Elements Attachments](https://tdwhere123.github.io/UI-Vault/#/item/ai-elements%3Aattachments) | 附件展示与移除 | 展示/移除控件不等于完整上传、解析或发送链路 |

**成熟产品参照：**[VS Code Chat Context](https://code.visualstudio.com/docs/chat/copilot-chat-context) 与 [Cursor Agent Prompting](https://prod.cursor.com/docs/agent/prompting) 用于对照上下文引用、输入区及文件交互。它们是体验参考，不代表整体照搬或自动具备相同功能。

**DSH 文件交互源码核查补注（非实测）：**固定版本 `e8f7b93a344964de3dca1ace9e72b6e4d6de87cb` 已有 Workspace、@ 文件/目录/会话引用、附件，以及右栏文件树和预览能力。本轮源码核查结论是：**该版本尚无从右侧文件树直接拖到聊天框的完整交互，但用户已明确不需要额外增加这项，不作为待补功能或交付缺口**；Desktop 的非图片拖入可能变成路径引用，图片走上传；Web 非图片走附件上传。不能把不同平台的路径引用与上传当作同一种行为，也不能据此宣称 Exodus 已完成这些接线。来源：[固定版本 ui-sidebar-files README](https://github.com/deepseek-ai/deepseek-harness/blob/e8f7b93a344964de3dca1ace9e72b6e4d6de87cb/packages/client/ui-sidebar-files/README.md)。

这些记录用于实现时核实与优先复用，**不是实机测试结果、最终交互决策或当前部署能力承诺**；实际采用版本、平台差异、附件与引用转换、权限及回执仍需验证。四个素材的具体取舍、样式与参数在整体视觉统一时再决定。

### 既有 Composer 与执行接口参考

- [AI Elements Prompt Input](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/ai-elements-05/prompt-input.tsx)
- [Solid Glass Composer](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/solidglass-01/composer.tsx)
- [SmoothUI Scrubber](https://tdwhere123.github.io/UI-Vault/#/item/smoothui%3Ascrubber)
- [Kokonut Detent Dial](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Adetent-dial)
- [assistant-ui Reasoning Effort](https://tdwhere123.github.io/UI-Vault/#/item/assistant-elements%3Areasoning-effort)
- [Kokonut Liquid Slider](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Aliquid-slider)
- [Beautiful UI Prompt Bar](https://tdwhere123.github.io/UI-Vault/#/item/beautiful-ui%3Aprompt-bar)
- [Agent Loop 发送原语](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/core/agent-loop/src/agent.ts#L170-L197)
- [Session Controller 队列 API](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/api/session-controller/src/commands.ts#L447-L540)
- [DSH Agent API](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/core/agent/README.md)
- [Agent Loop](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/core/agent-loop/README.md)
- [Subagent 工具](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/subagent/tool-subagent/README.md)
- [Session Fork](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/subsystems/session.md)

## 右侧多功能面板与文件工作流

### Leibox 新增候选：面板与快捷入口

- [**Leibox Soft Action Wheel｜柔光环形菜单展开**](https://leibox.pantoria.cn/docs/animations/soft-action-wheel)。黑白圆按钮以错峰、柔影形成六项环形入口，适合右侧面板或局部区域的低频快捷操作。本轮点 + 展开六项，再点 Photos 后收起并显示本地选择回执；已看到 SoftActionWheelEngine.js 的原生 DOM 实现。**边界：**不打开真实应用；原尺寸占地较大，需缩减并保留文字、键盘与触屏入口，不作为大量 Bot/Room 的高频导航。
- [**Leibox Staggered Radial Menu｜环形菜单交错展开**](https://leibox.pantoria.cn/docs/animations/staggered-radial-menu)。六个彩色圆形动作围成环，适合右侧或局部快捷入口的交错展开/收回，与 Soft Action Wheel 作为不同视觉候选并列。本轮点 Open actions，中心加号变关闭、六项出现；已实际查看 StaggeredRadialMenu.tsx。**边界：**仅本地状态，没有业务动作；原按钮和展开范围较大，需缩减并补可发现标签，不直接替代高频导航。
- [**Leibox Elastic Panel Resize｜弹性面板缩放**](https://leibox.pantoria.cn/docs/animations/elastic-panel-resize)。可借给聊天主区与右侧多功能面板之间的可调分隔线。本轮用键盘 End 将宽度从 61.4% 改到 50%，状态文本同步；已看到 ElasticPanelResizeEngine.js 的 DOM/SVG 把手及 separator ARIA 实现。**边界：**示例为空面板；本轮仅验证键盘缩放，未完整验拖拽越界回弹、触屏或宽度持久化，不据此重做 DSH 文件树。
- [**Leibox Glass Tab Menu｜玻璃标签栏展开菜单**](https://leibox.pantoria.cn/docs/animations/glass-tab-menu)。薄玻璃壳、滑动选中块与同壳形变，适合右侧少量功能标签及创建入口的视觉比较。本轮 Calendar → Files，选中块及本地状态同步；点 + 后外壳展开，已实际查看 GlassTabMenu.tsx。**展示待复查：**嵌入预览有横向裁切；另打开页面提供的[完整预览](https://leibox.pantoria.cn/assets/motion/glass-tab-menu-6725fe25cdb42538e446a928.html)，展开壳仍未显示文档所称六宫格菜单项。本轮只确认标签切换与外壳展开，不能写成完整菜单通过或真实导航已接通。

### 新增候选：同一面板内的连续层级

- [**Kokonut Stack Panel｜层叠信息面板**](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Astack-panel)。参考圆润、轻分隔的多层面板，点击详情后保留“从哪来”的空间关系。本轮进入 Appearance 看到 Theme／Density，再点 Settings 返回主列表。适合比较 Bot 设置、Room 成员详情或记忆详情的进入／返回手感，避免每层再开一个模态框。**边界：**原件是设置演示，不是文件树、权限系统或记忆治理；真实面板宽度、焦点返回、窄窗行为仍待验证，不替代已决定复用的 DSH 文件树。
- [Kokonut Marking Menu（手势径向菜单）](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Amarking-menu)
- [Kokonut Wheel Picker（惯性滚轮选择器）](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Awheel-picker)
- [HyperUI Application Vertical Menu](https://tdwhere123.github.io/UI-Vault/#/item/hyperui%3Aapplication-vertical-menu)
- [Animata Fluid Tabs](https://tdwhere123.github.io/UI-Vault/#/item/animata%3Afluid-tabs)
- [Animata Gooey Tabs](https://tdwhere123.github.io/UI-Vault/#/item/animata%3Agooey-tabs)
- [HyperUI Application Tabs](https://tdwhere123.github.io/UI-Vault/#/item/hyperui%3Aapplication-tabs)
- [Bencho Magnet Select](https://tdwhere123.github.io/UI-Vault/#/item/bencho%3Amagnet-select)
- [AI Elements Artifact](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/ai-elements-04/artifact.tsx)
- [Kokonut Diff Review](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-03/ai-diff-review.tsx)

## Bot 工作轨道、Worker 头像与结果

### Leibox 新增候选：紧凑元信息与等待状态

- [**Leibox Stacked Metadata｜标签叠放展开**](https://leibox.pantoria.cn/docs/animations/stacked-metadata)。优先级、日期、负责人在行尾叠放，展开时向左铺开，适合任务轨道或待处理列表的紧凑元信息。本轮点击首行，展开状态与三枚标签一致；已看到 StackedMetadataEngine.js 的弹簧和行状态实现，页面 React 依赖为 react/react-dom。**边界：**示例是本地三条任务；长中文标题会与标签争空间，需验证窄窗和焦点，不把示例优先级、日期或负责人当真实状态。
- [**Leibox Thinking Particles｜思考步骤粒子变形**](https://leibox.pantoria.cn/docs/animations/thinking-particles)。粒子图形与累计步骤呈现过程层级，适合聊天或 Worker 过程的可展开状态摘要。本轮看到放大镜粒子形态，点 Pause 后变 Resume、计时停住；已实际查看 ThinkingParticles.tsx 的挂载/更新/销毁代码。**边界：**五步骤、答案与邮箱搜索为本地演示，不代表真实思考内容或已访问邮箱；本轮未跑完整结束/回答流程。实际只映射可披露的真实任务阶段，控制面积与持续动效。
- [**Leibox AI Generating｜点阵加载**](https://leibox.pantoria.cn/docs/animations/ai-generating)。浅灰圆角区域中的点阵明暗/大小变化，适合图片生成、附件处理或交付物预览的局部等待占位。本轮已查看点阵展示及生成状态文案，并看到 AiImageGeneration.tsx。**边界：**演示不调用生图接口；不把装饰点阵当真实进度百分比或完成承诺，保留明确状态文字与减少动态效果方案。

### 新增候选：轻量折叠过程，不扩成大看板

- [**Agent Elements Research Workflow｜研究代理证据与子任务工作流**](https://tdwhere123.github.io/UI-Vault/#/item/agent-elements%3Aresearch-workflow)。参考证据、委派、验证三段的纵向秩序与子任务紧凑行。本轮展开 Inspect the retry policy，看见嵌套操作；Replay 后 Searching／Running 状态出现。适合工作轨道的“先看摘要，按需展开过程”，外层容器和技术文案可再减轻。**边界：**回放固定 fixture，不执行搜索、shell 或模型，不能拿示例 6s／4s 与完成状态当真实遥测；Worker、Bot 本人的工作分支和 Room 成员仍须清楚区分。
- **成熟产品参照：**[**Raycast Notes 官方展示**](https://www.raycast.com/core-features/notes)** · **[**操作手册**](https://manual.raycast.com/notes)。只核对公开资料，未安装运行。借其随手呼出、内容为主、按需出现工具的轻量感，帮助工作轨道不压过主会话；它是桌面浮窗，不证明网页的浮动、动效或跨屏适配已经可用。
- [AI Elements Tool](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/ai-elements-02/tool.tsx)
- [Magic UI Dock](https://tdwhere123.github.io/UI-Vault/#/item/magicui%3Adock)
- [Kokonut Card Stack](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Acard-stack)
- [Kokonut Shape Hero](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Ashape-hero)
- [Solid Glass Status Glyph](https://tdwhere123.github.io/UI-Vault/#/item/solidglass%3Astatus-glyph)

## Room 协作

### Leibox 新增候选：成员与邀请

- [**Leibox Share Invite｜分享邀请面板**](https://leibox.pantoria.cn/docs/components/share-invite)。成员角色、邀请输入与头像组胶囊之间连续展开/收起，适合 Room 成员和邀请入口，亦可比较文件分享弹层。本轮看到 Owner/Editor/Viewer 等角色并点 Collapse，面板收成三人头像组＋Share；已实际查看 ShareInvite.tsx，页面依赖含 gsap@3.12.7。**边界：**邀请只更新本地演示，不发邮件或改变真实权限；本轮未实点复制链接。须接真实 ACL、有效链接与邀请回执，角色选项以 Exodus 实际权限为准。

### 成熟产品参照：保留主流上下文

- [**Slack Threads**](https://slack.com/help/articles/115000769927-Use-threads-to-organize-discussions)** · **[**侧栏结构**](https://slack.com/help/articles/212596808-Adjust-your-sidebar-preferences)。本轮核对官方公开说明，未登录实测。可借主流与分支讨论的关系、消息旁渐进展开、少量分组和未读提示。**边界：**Slack 的线程并不等于 Exodus Worker／工作分支；不据此新增一套分支权限，也不复制大团队产品的多层导航密度。
- [官方线程说明 L55–L58](https://github.com/pingdotgg/t3code/blob/8d236998d074799a6e88a495ba3112e87d6ab696/docs/user/thread-sidebar.md#L55-L58)
- [Vault 本地源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-03/ai-message-queue.tsx)
- [Vault 本地源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/ai-elements-01/queue.tsx)
- [Vault 本地源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/motion-source/morphing-popover.tsx)
- [Vault 许可索引](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/LICENSES.md)

## 设置、提醒、授权与生命周期

### Leibox 新增候选：确认、验证码与访问申请

- [**Leibox Transfer Glow｜转账光雾确认**](https://leibox.pantoria.cn/docs/animations/transfer-glow)。可借圆润确认窗、处理态光雾及成功后恢复清晰信息的节奏，适合重要动作的确认后反馈。本轮仅在本地演示点击 Confirm & Send，看到处理中与 Money sent 状态；已看到 TransferGlowEngine.js 的 Canvas/阶段实现。**边界：**这是定时模拟，不执行付款；不能新增转账能力、替代授权步骤或在真实后端回执前宣布成功。实际使用须补齐失败、取消、超时，并保持关键明细和操作可读。
- [**Leibox OTP Verification｜验证码输入验证**](https://leibox.pantoria.cn/docs/components/otp-verification)。适合登录或连接设置中的验证码输入、提交与结果反馈。本轮展开胶囊并输入页面指定演示码，看到 Verifying code → Code verified；已实际查看 OtpVerification.tsx，页面依赖含 gsap@3.12.7。**边界：**这是本地校验，不具备真实认证能力；本轮未测错误码分支，接入需服务端验证、过期、重试限制及失败恢复。
- [**Leibox Bouncy Access｜访问申请展开**](https://leibox.pantoria.cn/docs/animations/bouncy-access)。黑色头像胶囊展开为紧凑人员列表，可借给待处理权限请求、Room 加入申请，也可研究已确认的多 Bot 结果头像组展开手感。本轮点 Toggle View，看到四人列表及 Approve/Reject；已实际查看 BouncyAccessRequest.tsx。**边界：**审批按钮为视觉演示，本轮未执行真实批准/拒绝；人数文案不可照搬。若用于 Bot 创建结果，须换成名称/模型与进入会话语义，不沿用审批动作。

### 新增候选：记忆来源阅读

- [**SmoothUI Rich Popover｜富链接阅读弹层**](https://tdwhere123.github.io/UI-Vault/#/item/smoothui%3Arich-popover)。本轮实点正文来源标记，看到标题、摘要、时间段与来源入口；Escape 收起并把焦点交回入口。适合记忆来源／聊天引用的短预览，保留阅读上下文。**边界：**原例是文章／视频 fixture，不播放视频或访问外站；不是记忆治理实现。必须映射真实来源、版本与权限，长来源另开可阅读详情，不把重要内容都塞进悬浮框。
- **成熟产品参照：**[**Craft Files and Links**](https://support.craft.do/en/write-and-edit/files-and-links)** · **[**Styling**](https://support.craft.do/en/write-and-edit/styling)** · **[**公开风格展示**](https://www.craft.do/customize)。仅核对公开资料，未实点风格切换。可参考 Small／Regular／Card 三种链接密度与内容优先的阅读质感：普通来源用紧凑行，关键来源再给摘要。将记忆正文放上方、来源片段放下方是 **Exodus 设计建议**，不是 Craft 已验证的 AI 记忆审计功能；Windows 的富链接行为另有差异。

### 成熟产品参照：高密度待处理

- [**Linear Inbox**](https://linear.app/docs/inbox)。只核对官方公开文档，未登录产品。参考优先级分层、列表内处理、稍后提醒和搜索，避免把大量待处理做成大卡片墙。[双栏预览说明](https://linear.app/changelog/2021-12-02-workspace-templates)为 2021 年历史设计，仅借“列表与详情同时保留上下文”的原则；当前文档配图未成功获取，不作为最新版逐像素依据。审批、消息未读和任务完成仍是不同状态，不能互相代替。
- [AI Elements Sources](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/ai-elements-02/sources.tsx)
- [Motion Primitives Toolbar](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/motion-source/toolbar-dynamic.tsx)
- [pqoqubbw Animated Icons](https://tdwhere123.github.io/UI-Vault/#/item/pqoqubbw%3Aanimated-icons)
- [Affect UI 待决策收件箱](https://tdwhere123.github.io/UI-Vault/#/item/affectui%3Adecision-inbox)。**本轮补充实点（不重复新增）：**选择 Move to Thursday 后出现所选回执，待处理数从 3 降为 2；可参考一项展开、其他项保持紧凑的节奏。只是本地演示，不发送邀请、不归档真实任务；具体是否自动展开下一项仍须结合焦点与真实处理回执验收。
- [Kokonut 形变弹出面板](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Amorph-popover)
- [assistant-ui 后台任务收件箱](https://tdwhere123.github.io/UI-Vault/#/item/assistant-elements%3Abackground-inbox)
- [Cult 多视图圆润抽屉](https://tdwhere123.github.io/UI-Vault/#/item/cult%3Afamily-drawer)
- [Affect UI 通知卡叠层](https://tdwhere123.github.io/UI-Vault/#/item/affectui%3Anotification-stack)
- [Looseleaf Profile Page](https://tdwhere123.github.io/UI-Vault/#/item/looseleaf%3Aprofile-page)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/looseleaf-03/profile-page.tsx)
- [Looseleaf Dashboard Analytics](https://tdwhere123.github.io/UI-Vault/#/item/looseleaf%3Adashboard-analytics)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/looseleaf-05/dashboard-analytics.tsx)
- [Kokonut Activity Terrain](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Aactivity-terrain)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-02/activity-terrain.tsx)
- [Provider Guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md)
- [Models Settings UI](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-settings-models/README.md)
- [DeepSeek Account UI](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-settings-account/README.md)
- [dsh-llm-pi-ai 的 Provider 授权实现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm-pi-ai/src/login.ts)
- [CLIProxyAPI Management API v8](https://github.com/router-for-me/CLIProxyAPI/blob/main/docs/management-api-v8.md)
- [Kokonut AI Memory](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Aai-memory)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-03/ai-memory.tsx)
- [Kokonut AI Citations](https://tdwhere123.github.io/UI-Vault/#/item/kokonut%3Aai-citations)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-03/ai-citations.tsx)
- [源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/ai-elements-02/inline-citation.tsx)
- [React Flow Floating Network](https://github.com/tdwhere123/UI-Vault/tree/main/apps/atlas-sample/batches/reactflow-01/floating-network)
- [Nested Groups](https://github.com/tdwhere123/UI-Vault/tree/main/apps/atlas-sample/batches/reactflow-01/nested-groups)
- [Mind Elixir](https://github.com/tdwhere123/UI-Vault/tree/main/apps/atlas-sample/batches/mind-elixir-01)
- [Markmap](https://github.com/tdwhere123/UI-Vault/tree/main/apps/atlas-sample/batches/markmap-01)
- [Codex CLI 历史格式记录](https://harnessnotes.com/session-transcripts?harness=codex)
- [Claude Code 会话格式说明](https://github.com/pleaseai/claude-code-docs/blob/main/docs/sessions.md)

## 补充候选源码索引（视觉未定稿）

- [AI Elements Conversation](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/ai-elements-05/conversation.tsx)
- [Thinking Orbs](https://tdwhere123.github.io/UI-Vault/#/item/thinking-orbs%3Astate-explorer)
- [Looseleaf Onboarding](https://tdwhere123.github.io/UI-Vault/#/item/looseleaf%3Aonboarding-01)
- [Scrubber 固定上游](https://github.com/educlopez/smoothui/blob/c45420a8523ec60a92f7724a2418ab83edaa1425/packages/smoothui/components/scrubber/index.tsx)
- [Detent Dial 库内源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-01/detent-dial.tsx)
- [assistant-ui Reasoning demo](https://github.com/assistant-ui/assistant-ui/blob/eb65bd4558b769550093003c95e5867ad0ec8eba/apps/docs/components/demo/elements/reasoning-effort.tsx)
- [Shape Hero 源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-07/shape-hero.tsx)
- [Magic UI Dock 源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/magicui-06/dock.tsx)
- [Card Stack 源码](https://github.com/tdwhere123/UI-Vault/blob/main/apps/atlas-sample/batches/kokonut-05/card-stack.tsx)

## 候选使用边界

- 导入：Astryx Form Wizard/Settings Dialog 是外壳；Tree Table 优先但未定，需真实项目/会话三态多选，不把文件树高亮当导入确认。File Explorer/Filterable Table、Cult/assistant-ui Onboarding、Kibo/AI Elements Tree 均保留。Uppy 只候选手动文件输入，现有演示不扫描目录、不上传；Job Progress/Queue 只显示实际阶段计数。Meta 模板适配不保证真实权限、Alaya 或无障碍。
- 左栏：Seek 借圆按钮形变搜索；Speed Dial 借少量清晰操作与焦点回收；Liquid Create/Expandable Toolbar/Morphing Popover 借展开手感。所有素材保留，不提前排他。Solid Glass 只参考密度，不继承业务导航/IP。
- 头像/轨道：AI Branches 借几何，不继承可编辑消息树；Agent Lanes/Tool 用于细节；Dock/Card Stack 用于堆叠层级；Shape Hero/Status Glyph/Thinking Orbs 只参考原创造型。Liquid Create 收录是重建演示，不能视为完整上游实现；液态效果不得模糊头像。
- Context：优先 DSH 原生；Solid Glass 为紧凑环，AI Elements 为分项，Bencho 为扩展组成/压缩反馈。Demo 固定 Token、模拟 Compact 按钮不是真实容量/压缩能力。
- 富表达：DSH Markdown/TeX/CodeBlock、附件、交付、文档预览、Plan/Jobs 优先；引用、图表、表格、比较、关系、交互由统一 Registry/Source/Replay 合同适配。Experimental Action Cards 当前每 Turn 尾最多一张且需最终完成答复，不能代替交错多组件。
- Queue：Kokonut ai-message-queue（MIT）借紧凑行、编辑/移除；其 Send now 停模拟执行不等于 DSH Steer。AI Elements Queue 是 Apache-2.0，借折叠数量/列表，不采用 Todo 分组取代 Room 轨道；Morphing Popover 是状态入口动效，不照搬 Add Note。拖拽、Clear、模拟进度与自动回复不是确认需求。
- 右栏：Marking Menu/Speed Dial/Wheel Picker/Vertical Menu/Fluid Tabs/Gooey Tabs/基础 Tabs/Magnet Select 都未定。轮盘需可发现点击、键盘/触摸；Wheel Picker 须改造才适合导航；避免叠加沉重液态特效。
- 待处理：Decision Inbox 借逐项展开；Morph Popover 原为反馈表单，只借动效；Background Inbox 收取按钮未接业务；Family Drawer 原为设置菜单；Notification Stack 仅适合逐张处理，不适合大量总览，关闭不等于审批通过。
- 个人中心：Profile 不照搬社交关注/贴纸，Analytics 和 Activity Terrain 必须用真实统计；Context 单轮容量不等于累计使用量。供应商页面按原生能力展示，不虚构网页登录。
- Alaya：AI Memory 是条目外观，不能替代治理 API；React Flow/Mind Elixir 用于自由网络，不虚构因果与关系强度。引用组件必须映射真实作者、版本、消息与 ACL。
- Rewind：Message Branches/Regenerate Menu/Checkpoint History 仅保留长期候选；组件 Runtime 的分支不等于 DSH Fork/回复版本，Checkpoint UI 不证明文件可回滚。
- 许可按组件固定版本分别核对 MIT、Apache-2.0、ISC/MIT 等；在线 Demo、源码存在、视觉实点都不等于完整 Exodus 接入。

## 既有 DSH 接口读码摘录（从 UX 汇入）

以下两段保留 2026-11-09 的既有查验记录，用于解释能力依据与局限。本次仅从 UX 集中整理，未重新访问或验证源码；所引 `master` 链接未锁定提交，段落中的 Provider 能力描述仅代表当次记录。实际开发须以选定版本复核；产品行为仍以 UX §6、§12 为准。

**DSH 原生能力优先（2026-11-09 查验）**：[DSH ContextMeter 源码](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-conversation/src/client/skeleton/ContextMeter.tsx) 已提供 Composer 用量环、百分比与点击面板，依赖 `contextPressure` 和 `contextBreakdown` 投影；[DSH token-meter 文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/token-meter/README.md) 说明后者大类只有 `systemTokens/toolsTokens/messageTokens`，分类为启发式估算，`projectedTokens` 也不是账单精确 Token。**直接复用此控件作为基础，只进行有实际扩展点支持的轻量样式改造；如需实现「仅环不显数字」或 Alaya 细目，需要验证 DSH Slot/可覆盖点，不能假定无需改代码。**Alaya 细目需由 Exodus 可信 Host 在请求装配边界保留按来源标记的 Context Snapshot，再安全投影到 UI。不能从 system/tool/message 的总量反向猜出哪些记忆被注入，也不能把隐藏系统提示、凭据或模型私有思维展示给用户。

**DSH 原生接口核对（2026-11-09）：**[Provider Guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md)与 [Models Settings UI](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-settings-models/README.md)提供 API Key、Provider 目录与自定义 API 配置（密钥只写，不回传明文）；[DeepSeek Account UI](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-settings-account/README.md)已有浏览器账号授权/登录展示；[dsh-llm-pi-ai 的 Provider 授权实现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm-pi-ai/src/login.ts)根据当前 Provider 实际声明的 OAuth 与交互式 Key 方法注册授权 Flow（其中 `openai` 原生 OAuth 当前未提供，不能擅自显示）。[模型选择 UI](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-model-selection/README.md)根据同一个 Provider/Model/Effort 目录驱动 Composer。**设计遵循能力检测而不是写死所有主流厂商都支持网页登录；实际能否从 Exodus UI 调起 Flow 须按锁定 DSH 版本验收。**

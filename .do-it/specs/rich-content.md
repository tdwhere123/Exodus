# Exodus 富内容合同

本文件定义一期富内容的三层分工、组件目录、动作与安全约束（D23，见 [product.md](product.md)）。组件外观由 F0 设计决定，本文件只定义行为与数据合同。

## 1. 三层分工

| 层                           | 用途                                         | 谁产生                                                                                   | 演进方向与内容                                                                                    |
| ---------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| L1 系统确定性卡片            | 绑定真实后端命令与回执的交互                 | Host 领域事件或业务工具结构化结果，统一经单一 L1 注册表分派（消除 `TimelineRow` 旁路）   | 审批与阻塞提问、批量创建 Bot 结果、带摘要续接确认、Worker 委派行、Fork 结果锚点、Automation 报告  |
| L2 生成式 UI Runtime（演进） | AI 自主组合、可保存/复用且走 Host 回执的界面 | 模型按紧凑生成式 UI 协议输出（当前 `exodus_ui` 10 类固定卡 → 演进为 12–16 个可组合原语） | 以少量统一设计系统原语 + 声明式局部状态 + 受权 Host 动作替代持续手写固定业务卡片；详见 §2 与 §2.1 |
| L3 `html_render`（加固）     | 只读的自由可视化与排版                       | 模型调用加固后的 `html_render`（收拢冗余包装层）                                         | 自由定制图示、流程图、架构图、长报告排版、纯本地交互试算与演示                                    |

L1 卡片的数据合同由产生它的业务卡定义：批量创建 Bot 结果归 B5，带摘要续接确认归 B6，Worker 委派行归 B8，Fork 锚点归 B9。

**通道选择规则**（写进两个工具的描述）：需要用户选择或方案比对、填表、查看标准数据图表（折线/面积/柱状/横向条形/环形）、查看键值规格表或阶段里程碑进度、触发后续操作一律用 `exodus_ui`；复杂自定义图示、架构沙盘、交互试算与版式展示用 `html_render`；普通列表与小表格直接用 Markdown。

一期不引入 Google A2UI：其 Web 核心绑定 Zod 3（T3 因安全告警已禁用），内置组件为 Lit Shadow DOM，生成成本 6K–11K 输入 token，且没有 React Native 渲染器。`exodus_ui` 的动作格式保留“本地动作 / 服务端动作”二分，二期接外部 A2UI agent 时可单独加适配层。

## 2. `exodus_ui` 组件目录

| 类型               | 用途                                                                                            | 交互                                                |
| ------------------ | ----------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `table`            | 仅接收有界的内联行数据                                                                          | 排序、筛选为纯本地视图                              |
| `chart`            | 标准结构化数据图表：`line` / `area` / `bar` / `horizontal_bar` / `donut`（省 token、零 iframe） | 悬停读数与序列图例显隐为纯本地视图                  |
| `metric_compare`   | 指标条与并排对比                                                                                | 只读                                                |
| `spec_sheet`       | 双列键值规格单（环境配置、发布参数、资源摘要，避免将少量键值硬塞入二维表格）                    | 只读（可选本地一键复制字段值）                      |
| `steps`            | 结构化里程碑与阶段进度卡（`done` / `active` / `waiting` / `failed`，区别于底层工具轨迹）        | 只读                                                |
| `excerpt`          | 来源引用片段，附作者、范围、版本，可回跳原位置                                                  | 撤权或来源变化后显示失效                            |
| `choice_checklist` | 单选/多选决定卡                                                                                 | “按此选择继续”提交精简选择与 `sourceVersion`        |
| `option_compare`   | 2–4 个候选方案优劣比对与单选拍板卡（含推荐角标、要点摘要与一键选定）                            | 复用选择动作信封提交单选方案与 `sourceVersion`      |
| `form`             | 轻量业务表单：`text` / `number` / `toggle` / `select` / `range`                                 | 提交走 Host 重验与幂等                              |
| `artifact_preview` | 文件/产物轻预览卡，含大型 CSV/JSON                                                              | 点击打开 T3 文件预览或 Diff，不改变 Composer 的 cwd |

- 每个组件有固定 Schema 与字节、行数、字段上限；不接受任意 JSX、HTML、CSS 或可执行表达式。
- 单个组件失败独立降级，不影响同一消息的其他内容与顺序。
- 排序、筛选、折叠、缩放只改本地视图，不调用模型、不写原文件。

### 2.1 生成式 UI Runtime 演进与真实 Token 经济账（架构重构专项）

**实测现状基线（`120fb1d2a`，105 个 MCP 工具总目录 = `78,007 B` / `~19,502 tok`）**：

- `exodus_ui` 单工具广告 Schema 高达 **`10,755 B`（~2,689 tok）**，占全仓 105 工具总预算的 **13.8%**（排名第 1，因 `advertisedJsonSchema.ts` 保留全部 10 类 `kind` 与 5 类 `fieldKind` 的 `anyOf` 分支）；`conversation_rich`（3 工具：`exodus_ui` + `html_render` 2,451 B + `html_preview` 1,344 B）合计 **`14,550 B`（~3,638 tok，占 18.7%）**。虽默认处于 `deferred` 档，但一旦经 `tool_search` 加载即在整段 provider session 内常驻 `tools/list`。
- **隐藏双倍 Token 税**：`apps/server/src/transport/mcp/exodus/handlers.ts:186-199` 在工具返回中把整份 `components` JSON 原样回显给模型（如 867 B 调用回显 1,102 B，相比 `html_render` 仅回 180 B 摘要），必须立即收敛为精简回执 `{ viewId, status, sourceVersion }`（~120 B）。
- **代码膨胀来源**：每新增一类固定业务卡片都要同时扩写 `contracts` + `server` + 专用 React 卡与 CSS（当前 Web `rich-content` + `html-frame` 合计 `11,276` 行，含 `2,296` 行分散 CSS、`786` 行手写 SVG 图表、`2,900` 行注册/回放样板）。

**演进目标（L2 从“人工堆砌固定业务卡”升级为“紧凑可组合生成式 UI Runtime”）**：

1. **少量正交基础原语（12–16 个，全部绑定 `--ex-*` 语义 Token 与 `ui/` 原语）**：布局（`Stack`、`Grid`、`Card`、`Tabs`、`Divider`）、信息展示（`Text`、`Badge`、`Metric`、`Table`、`Chart`、`Excerpt`）、声明式交互（`Form`、`Input`、`Select`、`Checkbox`、`Slider`、`Button`）。现有 10 类能力（对比、规格单、步骤、清单、表格、图表、表单等）均可由这些基础原语自由组合表达，零功能退化。
2. **声明式状态、受权动作与可保存/复用**：支持纯本地声明式状态变量（如 `$selected`、`@Set`、`@Reset`，不唤醒模型）与受控 Host 服务端动作（继续严守 §3 的 `actionId` 幂等键、`viewId`、`sourceVersion` 与实时权限重验，零任意脚本执行）；允许 AI 组合出的高价值视图保存为版本化视图/产物，可再次打开、固定到 Space 或复用模板。
3. **OpenUI Lang 协议实验门禁（待实验验证，不预设必引）**：评估 `@openuidev/lang-core`（行导向流式 DSL，输出 Token 相比 JSON 可省 52%–67%，支持渐进流式渲染与声明式 `$var`/`@Set`/`@ToAssistant`），但必须规避“54 组件全量进系统提示词导致 ~20k 输入 Token”的陷阱——**硬门禁**：① 延迟按需注入的语法/原语说明 `≤ 2,000–2,500 tok`；② 工具回执 `≤ 200 B`；③ 典型交互视图生成总 Token（输入增量 + 输出 + 回执 + 回传）较现行 `exodus_ui` JSON 明确下降且首帧更早；④ 解析容错、持久化回放与安全白名单不弱于现行合同。通过 A/B 实测后再锁定采用 OpenUI Lang 还是自研同构极简原语 DSL。

## 3. 动作信封与重验

- Host 持久化每个视图：`viewId → (authorBotId, originBindingId, conversationId, roomId?, workItemId?, sourceVersion)`。
- 服务端动作携带 `actionId`（幂等键）、`viewId`、`sourceVersion` 与精简载荷；不发送整个 DOM、全表或每一次滑动。
- 提交时实时重验：对 Bot 产出的 `exodus_ui` 视图校验作者 Bot 未删除、会话仍可访问、Room 成员关系有效、来源版本未漂移、同一 `actionId` 未以不同载荷提交过（L1 系统/环境卡片直接校验对应资源或环境订阅权限，不强绑虚构作者 Bot）。失败返回可区分的错误（已失效 / 无权限 / 版本冲突 / 重复）。
- 用户明确“按当前选择继续”时，才把选择作为新的用户输入发送；仅打开、浏览或关闭/卸载卡片与资源面板绝不唤醒模型，也不终止后台观察或工作。
- 刷新与重启后从持久化的工具结果与视图清单回放；涉及工作区数据时回放期重新校验权限与版本。

## 4. `html_render` 加固与边界

T3 现状（`apps/server/src/htmlRender/HtmlRender.ts`、`apps/web/src/components/chat/HtmlRenderFrame.tsx`）：模型调用 MCP 工具触发；在不含 `allow-same-origin` 的 sandbox iframe 中以不透明源运行，读不到应用 Cookie、DOM 与接口；落盘为附件，刷新零重跑回放；自动注入主题 CSS 变量；手机端有现成 WebView 渲染。

一期必须加固以下边界：

1. **禁止外联**：为渲染文档注入 CSP——`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`，同步修改工具描述，要求页面完全自包含、不引用 CDN。
2. **收紧本地图片内联**：传 HTML 字符串时 `inlineLocalImages` 会读取任意绝对路径图片并内联，且工具被标为只读而免审批（`apps/server/src/htmlRender/HtmlRender.ts:270`、`apps/server/src/mcp/toolkits/html/tools.ts:110`）。改为只允许当前 binding 有准入的项目目录或明确附件内的常规图片：校验真实路径位于授权根内，拒绝服务端内部路径，防符号链接与硬链接穿越；无项目会话禁止读磁盘路径。
3. **HTML 文件入口**：`html_render` 与 `html_preview` 共用的 `path` 读取入口（`apps/server/src/mcp/toolkits/html/handlers.ts:27`）按当前 binding 的项目准入校验。
4. **Room 附件读取**：`AssetAccess.resolveAsset`（`apps/server/src/assets/AssetAccess.ts:967`）按实时成员关系校验。成员被移除后，用此前签发的 URL 读取附件也被拒。

其他约束：

- iframe 与宿主之间不开放任何写后端状态的消息通道；只保留高度上报、需用户激活的外链与看图。
- 一期只用模型内联的 SVG/Canvas/JS；复杂图表力不从心时，再评估在本地内置离线库。
- 永久删除 Bot 时清理其私聊的 `html_render` 附件。
- T3 `McpAppTimelineRow` 依赖 `runtime.mcpApps`，Pi 未实现，不作为一期依赖。

## 5. 文件与产物引用

- 产物与文件引用保存 Project、执行目标、版本或摘要与来源；不凭绝对路径让前端直接读盘。
- 源文件变化、缺失或撤权时显示失效，不展示无权的旧缓存。
- 一期复用 T3 的 Markdown、工具结果、文件预览（代码、PDF、Office、图片）与 Diff。

# Exodus 富内容合同

本文件定义一期富内容的三层分工、组件目录、动作与安全约束（D23，见 [product.md](product.md)）。组件外观由 F0 设计决定，本文件只定义行为与数据合同。

## 1. 三层分工

| 层                       | 用途                             | 谁产生                                                                       | 一期内容                                                                                                                   |
| ------------------------ | -------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| L1 系统确定性卡片        | 绑定真实后端命令与回执的交互     | Host 领域事件或业务工具的结构化结果，前端固定组件渲染，不让模型拼 UI         | 审批与阻塞提问（复用 T3/Pi 原生审批协议）、批量创建 Bot 结果（失败项可重试）、带摘要续接确认、Worker 委派行、Fork 结果锚点 |
| L2 `exodus_ui`           | 结构化展示与会提交到后端的轻交互 | 模型调用一个 `exodus_ui` MCP 工具（`effect/Schema` 定义），Host 校验并持久化 | 10 类组件，见 §2                                                                                                           |
| L3 `html_render`（加固） | 只读的自由可视化                 | 模型调用 T3 原生 `html_render`                                               | 自由定制图示、流程图、架构图、长报告排版、纯本地交互的试算与演示                                                           |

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

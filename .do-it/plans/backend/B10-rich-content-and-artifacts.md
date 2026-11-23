# B10 — 富内容与产物

| 状态    | 依赖   | 实现                                          | 评审                   |
| ------- | ------ | --------------------------------------------- | ---------------------- |
| planned | B5, B7 | Grok 4.6 xhigh + GPT-6.2 Sol high → Grok 收口 | 双评审（Astra + Neon） |

**规范**：[rich-content.md](../../specs/rich-content.md)；产品决定 D23。

## 目标

`exodus_ui` 的 6 类组件可被模型调用并安全提交，`html_render` 的外联被阻断，HTML 文件、图片与附件读取均执行授权校验。

## 范围内

- **`exodus_ui` 工具**：一个 `effect/Schema` MCP 工具，支持 `table`、`metric_compare`、`excerpt`、`choice_checklist`、`form`、`artifact_preview`；固定 Schema 与字节、行数、字段上限；不接受任意 JSX/HTML/CSS 或表达式。
- **视图持久化**：`viewId → (authorBotId, originBindingId, conversationId, roomId?, workItemId?, sourceVersion)`；刷新与重启后回放；涉及工作区数据时回放期重新校验。
- **动作提交**：服务端动作 RPC 携带 `actionId`、`viewId`、`sourceVersion` 与精简载荷；实时重验作者未删除、会话可访问、Room 成员关系有效、来源版本未漂移、`actionId` 未以不同载荷提交过；返回可区分错误。“按此选择继续”把选择作为新的用户输入发送。
- **`table`**：只接收有界内联行数据。大型 CSV/JSON 等文件经 `artifact_preview` 打开 T3 文件预览。
- **`html_render` 加固**：
  - 注入零外联 CSP（规范 §4 原文），HTTP 附件响应头同步收紧（`apps/server/src/http.ts:67`、`:109–135`）；
  - `inlineLocalImages` 只允许当前 binding 有准入的项目目录或明确附件内的常规图片，校验真实路径、拒绝服务端内部路径、防链接穿越，无项目会话禁止读盘（`apps/server/src/htmlRender/HtmlRender.ts:270–357`、`:441–499`，`apps/server/src/mcp/toolkits/html/handlers.ts:27–48`）；
  - `html_render` 与 `html_preview` 共用的 HTML 文件 `path` 入口按当前 binding 的项目准入校验（`apps/server/src/mcp/toolkits/html/handlers.ts:27`）；
  - `AssetAccess.resolveAsset` 读取 Room 附件时校验实时成员关系，成员移除后此前签发的 URL 也被拒（`apps/server/src/assets/AssetAccess.ts:967`）；
  - 修改工具描述（`apps/server/src/mcp/toolkits/html/tools.ts:28`）：页面必须自包含、不引用 CDN；写入通道选择规则；
  - 确认 iframe 消息桥不含任何写后端状态的通道（`apps/web/src/components/files/BrowserDocumentFrame.tsx:409–457`）。
- **通道选择规则**写入 `exodus_ui` 与 `html_render` 两个工具的描述。
- **产物引用**：保存 Project、执行目标、版本或摘要、来源；源文件变化、缺失或撤权时引用失效。
- **清理接口**：按 Bot 或会话列出并删除 `html_render` 附件与 `exodus_ui` 视图，供 B11 调用。

## 范围外

- 所有渲染组件与界面（F1）。
- 本地离线图表库、A2UI 适配（[backlog](../backlog.md)）。
- L1 系统卡片的业务命令与数据合同（B5、B6、B8、B9）。

## 写入范围

`apps/server/src/exodus/rich-content/`、`apps/server/src/htmlRender/`、`apps/server/src/mcp/toolkits/html/`、`apps/server/src/assets/`、`apps/server/src/http.ts`（附件响应头）、Exodus MCP toolkit 索引、Exodus 合同中富内容的 Schema 与命令、相关迁移、`packages/client-runtime/src/exodus/` 下的富内容与产物目录。共享文件串行修改。

## 分片与并行计划

| 波次           | 切片   | 模型             | 独占写入范围                                                                                                                            | 负责内容与交接                                                                                                                                                                 |
| -------------- | ------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wave 1（并行） | `B10a` | Grok 4.6 xhigh   | `apps/server/src/exodus/rich-content/`、相关迁移、Exodus 富内容合同、`packages/client-runtime/src/exodus/rich-content/`                 | `exodus_ui` 6 类固定 Schema 与上限、视图持久化与刷新回放、动作提交实时重验 RPC、产物引用与清理接口（供 B11 调用）                                                              |
| Wave 1（并行） | `B10b` | GPT-6.2 Sol high | `apps/server/src/htmlRender/`、`apps/server/src/mcp/toolkits/html/`、`apps/server/src/assets/`、`apps/server/src/http.ts`（附件响应头） | 零外联 CSP 与附件响应头、`inlineLocalImages` 与 HTML `path` 项目准入/防穿越、`AssetAccess.resolveAsset` Room 实时成员校验、`BrowserDocumentFrame` 无写通道审计（S28 安全部分） |
| Wave 2（合流） | `B10c` | Grok 4.6 xhigh   | 基于 `B10a`+`B10b` 合流分支：Exodus MCP toolkit 索引与工具描述通道选择规则                                                              | 注册 `exodus_ui` 到 MCP toolkit、对齐 `exodus_ui` 与 `html_render` 通道选择规则描述，完成 S28 全量验收                                                                         |

## 验收

- S28：`exodus_ui` 动作在作者删除、来源漂移、重复 `actionId` 异载荷时分别返回对应错误，刷新后视图回放。`html_render` 页面中的外部 `fetch`、外链脚本与图片被 CSP 阻断（浏览器测试），引用项目外绝对路径图片被拒。验证 `html_render` / `html_preview` 的 HTML 文件 `path` 只在有准入时可读，Room 附件 URL 在成员移除前可用，移除后被拒。
- 本地交互（排序、筛选）不产生任何模型请求。

## 完成记录

（待填写）

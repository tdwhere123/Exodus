# B10 — 富内容、产物与三层能力解耦（一）

| 状态 | 依赖   | 实现                                               | 评审                              |
| ---- | ------ | -------------------------------------------------- | --------------------------------- |
| done | B5, B7 | Sol + AGY1 Hydrogen + Grok（四片 + 10 项红线修复） | Astra 单评审一轮 + 10 P1 实测收口 |

**规范**：[rich-content.md](../../specs/rich-content.md)、[architecture §3–§4](../../specs/architecture.md#3-领域对象与身份)、[architecture §9–§10](../../specs/architecture.md#9-工具上限能力解耦渐进披露与发送屏障)；产品决定 D23、D26、D27、D28。

## 目标

落地富内容三层体系与正式资产来源扩展，作为 **Resource（资源）/ Operation（受控操作）/ Presentation（展示）** 解耦及 **本地交互零唤醒** 的第一个完整生产样本：结构化交互走 `exodus_ui` 幂等重验，自由可视化走零外联加固的 `html_render`，文件、图片与附件读取全部受统一来源授权保护。

## 范围内（功能与局部架构重整）

- **正式来源受众、环境事件定位与媒体/资源元数据唯一所有者（D26–D28）**：
  - 由本卡统一在 `@exodus/contracts/exodus`（`sources.ts`）、`exodus_source_refs` 迁移、`SourceReader` 与 `SourceAuthorization` 上一次性完成最窄扩展：① 新增无项目个人来源受众 `user_private`（默认仅用户本人可读，绝不落入宽松 native fallback）与正式环境事件定位 `environment_event`（供 `B12` 与二期 Alaya 直接复用同一 `SourceRef` 权威，避免两卡争抢来源表与 SQL `CHECK` 约束）；② 扩展可选有界的资源与媒体元数据（类别、MIME、字节规模与受管/项目定位，绝不在视图表另造第二套孤立来源字段）。验证一次写入、按 `sourceRef + revision` 读回、跨受众/撤权拒读与删除墓碑。
- **`exodus_ui` 工具、视图持久化与幂等动作信封（Resource / Operation / Presentation）**：
  - 6 类固定 Schema 组件（`table`、`metric_compare`、`excerpt`、`choice_checklist`、`form`、`artifact_preview`），严格字节/行数/字段上限，拒绝任意 JSX/HTML/CSS/表达式，单组件失败独立降级。
  - 持久化 `viewId → (authorBotId, originBindingId, conversationId, roomId?, workItemId?, sourceVersion)`，刷新与重启零重跑回放（涉及工作区数据时回放重验权限）。
  - 动作提交携带 `actionId`、`viewId`、`sourceVersion` 与精简载荷，实时经 `SourceAuthorization` 重验作者未删、会话可达、Room 成员有效、版本未漂移、同键无异载荷冲突；浏览、本地排序筛选、打开 `artifact_preview` 一律**零模型请求、不改当前会话 cwd**，仅“按此选择继续”产生新回合输入。
- **`html_render` / `html_preview` 与 `AssetAccess` 深度安全重整（局部重整）**：
  - 注入零外联 CSP（[rich-content §4](../../specs/rich-content.md#4-html_render-加固与边界)）并同步收紧 HTTP 附件响应头；
  - 统一重整 `html_render`、`html_preview` 的 HTML `path` 读取与 `inlineLocalImages` 本地图片读取边界：全部服从 `SourceAuthorization` 与当前 binding 项目准入（解析真实路径、防符号链接/硬链接穿越、拒绝服务端内部路径，**无项目会话一律拒绝任何本地磁盘路径读取**，仅允许纯内联数据/受管附件）；
  - 重整 `AssetAccess.resolveAsset`：Room 附件读取实时校验当前成员资格，移除成员后此前签发的旧附件 URL 立即拒访；
  - 确认 iframe 消息桥无写后端状态通道；写入 `exodus_ui` 与 `html_render` 通道选择规则描述；提供供 `B11` 调用的按 Bot/会话清理附件与视图接口。

## 范围外（零兼容与旧壳边界）

- **本卡直接替换删除（零兼容）**：替换所有绕过 `SourceAuthorization` 的备选磁盘路径/本地图片/附件读取分支，删除重复来源归属字段（不保留宽松 fallback）。（原 `mcpApps` 已在 `B4R4` 彻底删除。）
- **暂不动 / 归属他卡**：新前端富内容界面样式（`F1`）、离线图表库/A2UI（`backlog`）、跨能力域公共辅助提取（待 `B12` 第二个真实消费者对齐后按需提炼）。

## 写入范围

`packages/contracts/src/exodus/{sources,authorization,richContent}.ts`、`apps/server/src/exodus/{sources,authorization,rich-content}/`、`apps/server/src/htmlRender/`、`apps/server/src/mcp/toolkits/html/`、`apps/server/src/assets/AssetAccess.ts`、`apps/server/src/http/http.ts`、`apps/server/src/attachments/`、声明式 MCP toolkit 清单（`apps/server/src/exodus/mcp/`）、富内容与 `source_refs` 元数据迁移（跨卡共享 `apps/server/src/persistence/Migrations.ts` 单写者领取）、`packages/client-runtime/src/exodus/rich-content/`。**可与 `B12` Wave 1 并行推进，`B10a1` 合入后解锁 `B12` Wave 2；路径已按 `B4R2`/`B4R3` 刷新，开工前执行 Pre-flight 模块重审。**

## 分片与并行计划（单切片 15–25 分钟自绿预算）

| 波次                 | 切片              | 模型                                            | 独占写入范围                                                                                                                                                                                      | 负责内容与独立自绿检查                                                                                                                                                                                                                                    |
| -------------------- | ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行顺序组） | `B10a`（`a1→a2`） | `a1` GPT-6.2 Sol high；`a2` AGY2 Hydrogen xhigh | `packages/contracts/src/exodus/{sources,authorization}.ts` 与富内容合同、迁移、`apps/server/src/exodus/{sources,authorization,rich-content}/`、`packages/client-runtime/src/exodus/rich-content/` | `a1` 先交付 `SourceRef`/`SourceReader`/`SourceAuthorization` 的 `user_private` 受众、`environment_event` 定位及媒体资源元数据读写与撤权拒读（合入后即可解锁 `B12a/b`）；`a2` 再交付 `exodus_ui` 6 类 Schema/上限、视图回放、动作幂等重验与 `B11` 清理接口 |
| Wave 1（并行）       | `B10b`            | GPT-6.2 Sol high                                | `apps/server/src/htmlRender/`、`apps/server/src/mcp/toolkits/html/`、`apps/server/src/assets/`、HTTP 附件响应头模块                                                                               | 零外联 CSP 与响应头、统一收口 `html_render`/`html_preview` `path` 与 `inlineLocalImages` 准入/防穿越/无项目禁读盘、`AssetAccess` Room 实时撤权                                                                                                            |
| Wave 2（合流）       | `B10c`            | Grok 4.6 xhigh                                  | 基于 `B10a`+`B10b` 合流分支：声明式 MCP toolkit 清单与通道选择描述                                                                                                                                | 挂载 `exodus_ui`、对齐双工具通道选择描述，完成 S28 与本地交互零模型请求实测（合入后通知 `B12e` 做真实双消费者核对）                                                                                                                                       |

## 关键事实与落点

- 文件与图片读取边界必须在 `B10b` 同一切片内同时覆盖 `html_render`、`html_preview` 与 `inlineLocalImages`，杜绝只锁渲染不锁预览的漏口。

## 验收

- **评审聚焦与分层快门禁（3–5 分钟，不跑全仓旧测试）**：单评审一轮红线快检聚焦 `html_render`/`html_preview`/`inlineLocalImages`/HTTP 附件统一权限收口、无项目禁读盘、Room 撤权后旧附件 URL 立即失效、零外联 CSP、动作重放/版本冲突与浏览零唤醒，并确保 `B10a1` 先于 `B12` 消费方落地；合并前跑通静态快检 + 富内容/来源/资产定向测试 + 核心 Pi 安全红线烟测。
- **S28**：`exodus_ui` 动作重验（作者删除、Room 移除、版本漂移、异载荷冲突）、刷新/重启回放、`SourceRef` 媒体元数据读写与撤权、`html_render` 外联 CSP 阻断、越权路径/链接穿越/无项目读盘拒绝、HTML `path` 准入校验、Room 成员移除后旧附件 URL 失效全部通过。
- 浏览回放、本地排序筛选、打开预览时本地测试端点收到 0 次模型请求。

## 完成记录

- **合流与收口提交**：`0f8ad03b`（含 `B10b` `07a4d893`+`2f689a13`、`B10a1` `49264e45`、`B10a2` `b897cff3`、`B10c` `818e75ac` 及 Astra 单评审一轮红线快检全部 10 项 P1 + 1 项 P2 实测收口）。
- **核心落地**：
  - `009_ExodusSourceExtensions.ts` + `sourceStore.ts` + `SourceReader.ts` + `SourceAuthorization.ts`：新增 `user_private` 受众（对所有 4 类 Bot 严格拒读）、`environment_event` 正式定位与有界 `SourceResourceMetadata`，不可逆墓碑与 FK 完整升级。
  - `011_ExodusRichContent.ts` + `packages/contracts/src/exodus/rich-content/` + `apps/server/src/exodus/rich-content/` + `packages/client-runtime/src/exodus/rich-content/`：6 类固定 Schema 组件与上限、写期 `SafeRichNonEmptyText` 标题校验与 `SourceRef` 实时核验、重启零请求回放与全组件 Room 成员/项目准入实时重验、`submitAction` 单 SQLite 事务内完整实时授权+全操作摘要（`viewId`/`componentId`/`sourceVersion`/`kind`/`payload`）幂等冲突保护、无误伤 Room/他 Bot 的断点/崩溃孤儿私聊 HTML 附件清理（供 `B11` 调用）。
  - `apps/server/src/exodus/mcp/` + `apps/server/src/mcp/toolkits/html/tools.ts` + `toolExposurePolicy.ts` + `mcpExtensionSource.ts` + `runtimeLayer.ts`：声明式挂载 `exodus_ui` MCP 工具并对齐双工具通道选择描述。
  - `documentPolicy.ts` + `HtmlRender.ts` + `BrowserDocumentFrame.tsx` + `AssetAccess.ts` + `threadAssetAuthorization.ts`：零外联 CSP + 禁自导航（移除 `<meta http-equiv="refresh">` / 导航守卫 / 无 `allow-top-navigation`）+ 移除 `terminal.toggle` 与 `preview.toggle` 写后端快捷键桥 + `html_render`/`html_preview`/`inlineLocalImages` 统一真实路径/防链接穿越/无项目禁读盘 + Room 签发 URL 绑定观看者成员并在移除非创建者成员时即时失效。
- **协调者分层快门禁验证（`0f8ad03b`，空 `HOME` 隔离 + 固定 Pi `1.6.0` + 真实 Headless Chromium）**：
  - 12 个服务端/合同/客户端套件 **171 passed, 1 skipped (Windows-only)**（含真实 Pi `richContentEndToEnd.integration.test.ts` **7/7**、真实 Chromium `HtmlRender.test.ts` **18/18**、`AssetAccess.test.ts` **45/45**、`richContent.test.ts` **7/7**、`McpHttpServer.test.ts` **44/44**）+ 真实 Chromium `BrowserDocumentFrame.browser.test.tsx` **11/11**。
  - `pnpm typecheck` **28/28** 通过；`pnpm lint` **0 errors**（6,970 文件）；`pnpm check:structure` **PASS**（6,979 文件 / 28 包，`errors=0 staleRatchets=0`）；`pnpm run knip:check` **3/3**（0 issues）。
  - 关闭 **S28**。

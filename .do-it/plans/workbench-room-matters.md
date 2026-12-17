# 工作台文档、Room 用量与事项

基线 d2118b2ee。依据产品 §3.1–3.3、会话 §2.1、§3、§7、§10 及扩展平台卡。前端线负责界面。集成保留迁移 10 WorkbenchDocuments、11 Matters 的顺序，按最终基线检查编号。

| 归属   | 后端验收                                                                                                                                                                                        | 边界                                                                                                                                                                                   |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工作台 | 数据根 documents 下按稳定 Bot 身份首次建目录。普通文件持有正文，SQLite 保存引用、历史版本、未完成保存和共享关系。实测改名同名、冲突、故障恢复、单文件撤权、删除 Bot 保留、异根备份恢复。        | projectEnvironment.workbenchDocuments 按 botId 过滤 list/read/reveal，省略时为用户视角。另存须指定已授权项目。系统文件管理器已验启动参数，未实开。备份不跟随外链，不复制外部项目目录。 |
| 位置   | workbenchFolder 按会话和真实父目录身份预览再确认，登记或创建普通目录。回读失败查正式登记，无法核实时返回 registration_unknown。Main 切换复核目录、绑定和授权版本。                              | 登记、项目授权、切换分别确认，保存不切换。拒绝会被规范化改写的尾空格。跨设备界面未验。                                                                                                 |
| Room   | 修前固定端点 3/4/5 次请求报 30/15、40/20、50/25，账本为 20/10、20/10、30/15。修后按 Pi assistant 各轮累计，逐投递和 Run 对账，未知保持未知。D15、撤权、独立停止、恢复、失败重试和去重均有回归。 | 固定每请求 10/5，不能估算真实节省。现有硬预算窗口在准入事务按全组检查，在途投递占用至结算或确认未启动。无精确费用预测。默认角色、邀请、汇总、公开范围、设置交互留待确认。              |
| 事项   | getExodusEnvironmentStreams 的 matterQuery 预览、列表、打开和 matterChange 确认、编辑、状态、共享、撤销。复用命令回执，来源失效保留用户正文。已测归档接续、按 Bot 摘要、成果撤权和 RPC 权限。   | 绑定 botId 的人类视角只给批准摘要和仍可读的成果，未自动投递模型。列表提供 questions 和 outputs。Bot 自主维护、跨聊天自动接续和正式页面未验。                                           |
| 扩展   | 原有声明式 SDK、隔离发布源、逐次选区、三种包来源的标题处理与真实本地 Pi，9 项集成通过。                                                                                                         | 未在本批复跑正式 Web、桌面打包或 SEA。外部任意代码、公网发布、真实账号、移动端及 Alaya 不在范围。                                                                                      |

## 事项与伙伴跟进

迁移 22 MatterReceipts 保留对话里的整理记录，23 MatterSuggestions 给每份分享加上独立标识和一条待审建议。事项默认私有。右栏按伙伴预览和确认标题、目标及下一步，分享不启动模型，不附带原始消息、文件或后续修改。

仅获准的 Main 可调用 `exodus_matters` 查看自己的分享，建议补充进展或替换下一步。用户通过 `matterChange` 的 `review` 按当前版本采纳或忽略，采纳只改私人正文。替换、撤回及处理建议都会使旧标识失效。撤回阻止再次读取，无法收回先前已进入对话的内容。

本地复跑使用 `node_modules/.bin/vp test run --maxWorkers 1 apps/server/test/work/matter/matters.test.ts apps/server/test/testkit/pi/piSharedMatters.integration.test.ts apps/web/test/domains/work/matter/Matter.browser.test.tsx`。真实 Pi 接本地预设模型，浏览器单独模拟 RPC。未验真实账号、跨设备推送和桌面端联调。

## 工作台增量（基线 5ab431de1）

沿用 `projectEnvironment.workbenchDocuments` 和 `makeMainSendEnvelope`。普通文件持有当前正文，迁移 17 WorkbenchHistory 保存内容版本和来源，18 DocumentReplyEdits 保存 Run 前后版本。合入时核对迁移编号和发布清单。

1. `delivery(source)` 按正式来源版本读取消息或文本成果，返回原位置、摘要和已关联的 documentId。明确保存才用 `create` 携带 source 和原文，已有同文文件用 `link`。原件失败不替换成工作稿。用 `history` 查关联和修改，用 `version` 取历史正文，`read` 取当前文件。
2. Main 的 `editorDisclosure` 指定 documentId、ownerBotId、revision、selection、includeName 和 diagnostics=false。选区为换行归一后的 UTF-16 半开区间，`locate` 校验版本后返回从 1 开始的行号。仅限个人文档所属 Bot。共享、列表过滤和 Room 不授予模型访问。
3. 仅明确要求改写时设 `replaceSelection: true`，请求只返回替换正文。Run 完成后由编辑端提交 `applyReply(runId)`。普通讨论、其他 Bot、未完成回复不能写入。新建可用无工具的 `documentDraft` 和已提交回复的 `create`。文档操作不切换项目。
4. `revise`、`applyReply`、`undo` 均带 expectedDigest、expectedMtimeNs 和 protectedLines。预览用 mode.kind=preview 和 draft，不写盘。提交前客户端核对本地编辑代次，mode.kind=commit 仅 editor=clean 可写，dirty 或 taken_over 暂停。同处冲突跳过并返回行号。跨行增删时仅对未变正文整体替换或撤销。重复请求冲突先查 history 和 read。
5. `preflight` / `export` 接收显式正文、相对资源和静态数值视图，返回缺失、降级和缺少的依赖。Markdown 连同资源按文件返回，HTML 静态输出，PDF 依赖 Chrome，DOCX 依赖 Pandoc。package 输出 JSON，`unpack` 只解析数据。扩展可把已授权可见结果投影到 views，不携带程序、监听、路径或授权。示例为 `{"version":1,"markdown":"# 周报","resources":[],"views":[{"kind":"bars","values":[2,5,3]}]}`。

待前端接线与验证编辑代次、接管和下载。未验证真实 PDF、DOCX、共享模型编辑、跨设备并发及文件写入与 SQLite 提交之间崩溃恢复。资源由调用方显式提供，不扫描本地目录。

## 复跑

Node 26.13.1、pnpm 12.14.0，临时 HOME，本地可编程模型，串行。下面各组有重叠，不累计。独立静态复核发现的保存中断、恢复路径、预算组内互阻、重试自阻、路径改写及登记回读问题已修复再审。

```bash
export HOME="$(mktemp -d)" TMPDIR=/tmp
cd apps/server
pnpm exec vp test run --maxWorkers 1 test/work/document/workbenchDocuments.test.ts test/testkit/pi/piEditorDisclosure.integration.test.ts test/composition/runtime/CommandDispatch.test.ts test/content/conversion/{documentTransfer,formatConversion}.test.ts test/composition/connectors/observationCollectors.test.ts
pnpm exec vp test run --maxWorkers 1 test/work/document/workbenchDocuments.test.ts test/platform/backup/{documentBackup,backupRestore,snapshot}.test.ts test/work/matter/matters.test.ts test/transport/ws/handlers/handlers.test.ts test/access/session/RpcAuthorization.test.ts test/workspace/project/store/ProjectService.test.ts test/access/project-grants/mainSwitchTarget.test.ts test/execution/usage/roomReservations.test.ts test/testkit/conversation/roomInvitation.integration.test.ts
pnpm exec vp test run --maxWorkers 1 test/integration/{roomInvitationRevocation,roomCollaboration}.e2e.test.ts test/testkit/conversation/roomCollaboration.integration.test.ts test/conversation/room/recovery/roomCrashRecovery.integration.test.ts test/conversation/room/delivery/roomMemberQueueControl.test.ts test/automation/delivery/observationExecution.test.ts
pnpm exec vp test run --maxWorkers 1 test/testkit/pi/piEditorDisclosure.integration.test.ts test/observation/{extensionSdk,extensionObservation}.integration.test.ts test/workspace/files/observation/workspaceFileAutomation.integration.test.ts
pnpm exec vp test run --maxWorkers 1 test/workspace/project/store/ProjectService.test.ts test/composition/runtime/{documentPackage,documentProgram,documentServices,sourceExtensions}.test.ts test/observation/{documentRegistry,extensionCatalog.integration}.test.ts test/platform/process/documentWorker.test.ts test/workspace/files/observation/{workspaceFileControls,workspaceFileWatch}.test.ts
cd ../../packages/providers/pi
pnpm exec vp test run --maxWorkers 1 test/server/piRuntime.test.ts test/server/execution/usage.test.ts
```

以上依次通过 117、32、9、94、21 项。分包类型检查（server、web、contracts、client-runtime、Pi）、`pnpm lint`、`pnpm check:structure`、`pnpm run knip:check:files`、`pnpm run knip:check:exports`、`pnpm build`、server 的 `pnpm run build:bundle` 已过，仍有仓库告警。未跑全仓测试。Sol 复审为静态检查，运行结果由本分支实测。

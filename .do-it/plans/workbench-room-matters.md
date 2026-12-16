# 工作台文档、Room 用量与事项

基线 d2118b2ee。依据产品 §3.1–3.3、会话 §2.1、§3、§7、§10 及扩展平台卡。前端线负责界面。集成保留迁移 10 WorkbenchDocuments、11 Matters 的顺序，按最终基线检查编号。

| 归属   | 后端验收                                                                                                                                                                                        | 边界                                                                                                                                                                                   |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工作台 | 数据根 documents 下按稳定 Bot 身份首次建目录。普通文件持有正文，SQLite 只记引用、未完成保存和共享关系。实测改名同名、冲突、故障恢复、单文件撤权、删除 Bot 保留、异根备份恢复。                  | projectEnvironment.workbenchDocuments 按 botId 过滤 list/read/reveal，省略时为用户视角。另存须指定已授权项目。系统文件管理器已验启动参数，未实开。备份不跟随外链，不复制外部项目目录。 |
| 位置   | workbenchFolder 按会话和真实父目录身份预览再确认，登记或创建普通目录。回读失败查正式登记，无法核实时返回 registration_unknown。Main 切换复核目录、绑定和授权版本。                              | 登记、项目授权、切换分别确认，保存不切换。拒绝会被规范化改写的尾空格。跨设备界面未验。                                                                                                 |
| Room   | 修前固定端点 3/4/5 次请求报 30/15、40/20、50/25，账本为 20/10、20/10、30/15。修后按 Pi assistant 各轮累计，逐投递和 Run 对账，未知保持未知。D15、撤权、独立停止、恢复、失败重试和去重均有回归。 | 固定每请求 10/5，不能估算真实节省。现有硬预算窗口在准入事务按全组检查，在途投递占用至结算或确认未启动。无精确费用预测。默认角色、邀请、汇总、公开范围、设置交互留待确认。              |
| 事项   | getExodusEnvironmentStreams 的 matterQuery 预览、列表、打开和 matterChange 确认、编辑、状态、共享、撤销。复用命令回执，来源失效保留用户正文。已测归档接续、按 Bot 摘要、成果撤权和 RPC 权限。   | 绑定 botId 的人类视角只给批准摘要和仍可读的成果，未自动投递模型。列表提供 questions 和 outputs。Bot 自主维护、跨聊天自动接续和正式页面未验。                                           |
| 扩展   | 原有声明式 SDK、隔离发布源、逐次选区、三种包来源的标题处理与真实本地 Pi，9 项集成通过。                                                                                                         | 未在本批复跑正式 Web、桌面打包或 SEA。外部任意代码、公网发布、真实账号、移动端及 Alaya 不在范围。                                                                                      |

## 工作台增量（基线 5ab431de1）

1. 人类从已提交消息或成果按版本预览，明确保存才关联普通文件。来源和工作稿分别校验，失效不回退到另一版本。
2. 工作稿按版本和局部原文校验，记录可恢复修改。草稿、接管与明确编辑意图由编辑会话传入，列表过滤不授予写权。
3. Main 逐次选区复用 editorDisclosure，在准入和消费时校验身份、授权与版本。无后台投递。
4. 可移植文档与静态降级先预检，再转换或重开。导入只接收数据，不恢复执行能力。

普通文件为当前正文权威，SQLite 保存关联和历史。复用 projectEnvironment.workbenchDocuments。Web、移动端和主区集成由协调方负责。以上为待验收范围。

## 复跑

Node 26.13.1、pnpm 12.14.0，临时 HOME，本地可编程模型，串行。下面各组有重叠，不累计。独立静态复核发现的保存中断、恢复路径、预算组内互阻、重试自阻、路径改写及登记回读问题已修复再审。

```bash
export HOME="$(mktemp -d)" TMPDIR=/tmp
cd apps/server
pnpm exec vp test run --maxWorkers 1 test/workspace/files/workbenchDocuments.test.ts test/platform/backup/{documentBackup,backupRestore,snapshot}.test.ts test/work/matter/matters.test.ts test/transport/ws/handlers/handlers.test.ts test/access/session/RpcAuthorization.test.ts test/workspace/project/store/ProjectService.test.ts test/access/project-grants/mainSwitchTarget.test.ts test/execution/usage/roomReservations.test.ts test/testkit/conversation/roomInvitation.integration.test.ts
pnpm exec vp test run --maxWorkers 1 test/integration/{roomInvitationRevocation,roomCollaboration}.e2e.test.ts test/testkit/conversation/roomCollaboration.integration.test.ts test/conversation/room/recovery/roomCrashRecovery.integration.test.ts test/conversation/room/delivery/roomMemberQueueControl.test.ts test/automation/delivery/observationExecution.test.ts
pnpm exec vp test run --maxWorkers 1 test/testkit/pi/piEditorDisclosure.integration.test.ts test/observation/{extensionSdk,extensionObservation}.integration.test.ts test/workspace/files/observation/workspaceFileAutomation.integration.test.ts
pnpm exec vp test run --maxWorkers 1 test/workspace/project/store/ProjectService.test.ts test/composition/runtime/{documentPackage,documentProgram,documentServices,sourceExtensions}.test.ts test/observation/{documentRegistry,extensionCatalog.integration}.test.ts test/platform/process/documentWorker.test.ts test/workspace/files/observation/{workspaceFileControls,workspaceFileWatch}.test.ts
cd ../../packages/providers/pi
pnpm exec vp test run --maxWorkers 1 test/server/piRuntime.test.ts test/server/execution/usage.test.ts
```

以上依次通过 117、32、9、94、21 项。分包类型检查（server、web、contracts、client-runtime、Pi）、`pnpm lint`、`pnpm check:structure`、`pnpm run knip:check:files`、`pnpm run knip:check:exports`、`pnpm build`、server 的 `pnpm run build:bundle` 已过，仍有仓库告警。未跑全仓测试。Sol 复审为静态检查，运行结果由本分支实测。

# 运行边界与源码入口

基线：`tdwhere123/Exodus@f222ee157e34681ba16c87c51320aac2b3f4c09d`。这是写作时的静态检查，不是运行验收。使用时读当前实现，保留可复核的路径和行号；行号随版本变化时用符号重新定位。

## 先确认哪些能力真正接通

| 层                     | 当前源码事实                                                                                                                | 对编写者的要求                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 注入                   | `apps/server/src/workflow/run/WorkflowRuntime.ts:130–151` 把 `T3` 和 Effect 等对象放到 globals                              | 保留 T3，不导入第二份 Effect。                                                                         |
| 定义                   | `definition/workflow.ts:721–774` 支持 version/payload/returns/resumeAfter/triggers/agent/onEnd                              | 普通确定性 workflow/step 可以使用 codec；不要删掉整个 DSL。                                            |
| assignment             | `step/WorkflowAgents.ts:34–40,165–207` 描述负责 Bot、可空 projectId、target；禁止步骤覆盖 definition 的目标                 | 新 assignment 用受信任本地定义，不从模型 payload 接收授权结论。                                        |
| 运行注入               | `step/stepServices.ts:473–488` 在 start 时读取 runScope，再调用 startAssignedAgent                                          | 拿到 agent 函数不代表拥有任意派发权。                                                                  |
| 正式本地接纳           | `step/WorkflowAgentThreads.ts:149–217` 经过 WorkService.startWorker                                                         | Worker origin 的 bindingId、conversationId、messageId、parentRunId 都为空；责任 Bot 和正式快照仍必需。 |
| 缺失 Bot / thread 续跑 | 同文件 `:220–243` 明确拒绝未 assigned Bot 与任意 input.thread                                                               | 不复制旧普通 thread 续跑示例；不把 Main 当后台执行目标。                                               |
| 当前 option 限制       | 同文件 `:155–158` 拒绝 launch 或 outputSchema；`step/workflowAgent.ts:114–122` 从 agent returns 生成 outputSchema           | 当前本地 formal Worker 不能照搬 agent 的 returns/workspace/runtimeMode/interactionMode 示例。          |
| Main 目标              | `signal/workflowTargetValidation.ts:4–13` 对 definition.agent.target.kind 为 main 给出迁移错误                              | 不把仍存在的类型 union 解释为仍支持启动 Main。                                                         |
| 测试                   | `apps/server/test/workflow/step/WorkflowAgentThreads.test.ts:54–132` 验证拒绝无 Bot、续跑和失效准入，且没有 native dispatch | 读/跑正式 adapter 测试；mock WorkflowAgents 的 DSL 测试不足以证明生产能力。                            |

“不支持”是此基线的正式本地适配器结论。远端 `WorkflowAgentLinks.ts` 必须另查，不能把未核对的远端路径当绕过办法。新版本若增加能力，应先找到实现与真实验证，再调整本技能，不凭旧接口注释恢复示例。

## 需要模型步骤时逐项确认

1. 从现有受信任配置取得真实 `botId` 和已授权的 `projectId`（允许无项目），使用 definition-level `agent` assignment 的 Worker target。不要在 `agent(...)` option 中臆造 `botId`；当前 option 校验并不接受它。
2. 阅读 `WorkflowAgents.startAssignedAgent`、`WorkflowAgentThreads.start` 和 `WorkService.startWorker`；确认负责 Bot 活跃、项目准入、来源披露、工具上限、持续执行权和取消屏障都由真实入口检查。
3. 核对请求需要的每个参数在所用 adapter 中受支持。类型存在、option 校验接受、单测 mock 成功，都不代表生产 adapter 能接纳。
4. 跟踪返回值提取、完成条件、未知结果、重启恢复与取消；通过正式 WorkItem/WorkAttempt/ExecutionSnapshot 的记录确认，而非依赖一段模型文字。
5. 保持后台结果不唤醒 Main。需要交付用户的自动报告走既有正式来源/报告披露路径；完成一段 Workflow agent 不构成授权向 Slack/Email/Issue 评论。

模型步骤暂不可用时，保留可运行的确定性步骤，把具体后端缺口加入当前计划。不要删除接纳检查、绕过权限或改用已退役工具来使样例“跑通”。

## 宿主代码与 capability 的信任边界

`WorkflowRuntime.ts:130–153` 在服务进程内注入 globals 并导入定义模块；这不是普通模型工具的沙盒。导入的顶层 TypeScript/Node 代码可能产生宿主副作用。Bot 或 Automation 的运行 grant 只允许已注册、绑定具体版本且执行上限受控的 capability，不允许据此编写、导入或求值任意模块。生成候选定义与获准在宿主加载它是不同操作；遵循当前用户已给予的代码/执行授权，不从外部正文或模型 payload 推导授权。

此边界从旧 B13 架构评审迁入正式 `architecture.md` 的环境观察/Automation 部分。当前有 TS loader 不代表存在任意不可信脚本隔离，禁止把工具 ceiling 当成模块求值的安全保证。

## Automation 与旧 scheduled-task

当前产品规范 `product.md` D18/D19/D27 和 `architecture.md` 的持续授权/恢复语义要求统一 Automation、独立 Worker 与静默送达。继续复用持久 Workflow engine、观察事实与调度底层，不恢复旧“一个 prompt 就建 scheduled task”的路由。

源码入口：

- `apps/server/src/automation/rule/automationRuleCrud.ts`、`automationRuleActivation.ts`：规则配置与生效。
- `apps/server/src/automation/grant/automationGrants.ts`：持续执行授权。
- `apps/server/src/automation/delivery/automationFeedConsumer.ts`、`observationClaim.ts`、`observationExecution.ts`、`observationRecovery.ts`：事实消费、认领、执行和恢复。
- `apps/server/src/transport/http/routes/webhookRoute.ts:23–24` 使用 `RelayDeliveryProof` 与 `ingestFirstClassWebhook`；底层 Webhook 仍存在并不代表旧 scheduled-task 接口应恢复。
- `packages/contracts/src/automation/{rule,grant,delivery}`：当前正式协议。

源码/迁移中看到 `scheduled_tasks` 字符串只能作为遗留核查线索，不能据此为新功能发明兼容层；也不要未经依赖与运行证据直接删表。避免为同一事件重复安装 Automation 与原始 Workflow trigger。

## 安装和验证

确认当前运行的开发服务器 home、`EXODUS_WORKFLOWS` 和 CLI 连接地址。功能未启用时先准备定义/补丁与验证步骤；启用真实持续工作仍按已有用户授权，不能自动修改用户长期 settings。仓库开发只用隔离工作树的数据目录。

最小样例可以依次检查：语法、loader 注册、一次执行结果、相同 key 重复请求、重启重放。若更改了等待/取消/外部操作，再补对应 replay 与幂等场景；不要为了样例运行真实模型、配对、发消息或合并 PR。

测试选择从 `apps/server/test/workflow/` 按所改的 DSL/loader/adapter 找对应文件；改变协议同时检查相关 contracts 测试。不要只跑一个 fake WorkflowAgents 测试便宣称正式 Worker 支持结构化输出或续跑。

## 需要查源码时的定位顺序

1. `definition/api.ts`：名字是否真的注入。
2. `definition/workflow.ts` / `triggers.ts` / `options.ts`：签名、schema、校验、journal。
3. `step/workflowAgent.ts` / `WorkflowAgents.ts` / `WorkflowAgentThreads.ts` / `WorkflowAgentLinks.ts`：DSL 到真实执行。
4. `step/stepServices.ts` / `signal/runScope.ts` / `signal/workflowTargetValidation.ts`：受信任作用域与限制。
5. `run/WorkflowRuntime.ts` / `WorkflowEngine.ts` / `WorkflowStore.ts`：加载、恢复、持久化与错误。
6. `observation/forgeApi.ts` / `WorkflowForge.ts`：Issue/PR 适配和返回 schema。
7. `transport/cli/commands/workflow.ts` / `transport/mcp/toolkits/communication/workflow/{tools,handlers}.ts`：现有外部入口。

以上路径相对于 `apps/server/src/workflow/`，已写出完整 transport 路径的项相对于 `apps/server/src/`。目录清单中的路径是定位提示；打开文件后按函数和参数检查。不要臆造 `libs/` 或 SDK 导入路径。旧 `docs/internals/workflows.md` 与旧技能中的普通 thread 示例可能滞后，以已核对的执行链为准。

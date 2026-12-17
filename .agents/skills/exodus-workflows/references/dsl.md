# DSL 参考

基线：`f222ee157e34681ba16c87c51320aac2b3f4c09d`。先核对当前 HEAD。以下是已存在的接口和作用域，不代表所有后端 adapter 的每个选项已受支持。

目录：注入与加载；定义与持久步骤；等待与信号；存储；触发器；Issue/PR；agent；运行检查。

## 注入与加载

`apps/server/src/workflow/run/WorkflowRuntime.ts:130–151` 向定义模块注入六个全局对象。`definition/api.ts` 组成 `Exodus`：

| 类别          | 从 `Exodus` 取出的名字                                                                 |
| ------------- | -------------------------------------------------------------------------------------- |
| 定义/步骤     | `workflow`, `step`, `title`, `stop`, `skip`, `sleep`, `wait`, `invoke`                 |
| 人与模型步骤  | `ask`, `agent`                                                                         |
| 步骤服务      | `store`, `signal`, `signalAll`, `start`, `runs`, `cancel`                              |
| 触发器与来源  | `every`, `daily`, `webhook`, `issues`, `pullRequests`                                  |
| 预定义 schema | `Tick`, `WebhookRequest`, `Issue`, `IssueDetail`, `PullRequest`, `PullRequestStanding` |

定义模块不导入 `effect` 或臆造的 Exodus SDK；内置 Node 模块可以正常导入。在模块顶层调用 `workflow(...)` 注册，不能异步结束加载后再注册。`.ts` 文件只用 Node 能擦除的类型语法，避免 enum、namespace、参数属性。使用简单文件名，例如 `release-check.ts`；不要把执行定义放在隐藏文件中。

加载目录由隔离服务器配置和 `EXODUS_WORKFLOWS` 决定。读取 loader 的文件监视/失败报告，不根据修改时间声称新版已经运行；错误定义可能保留上一份可用定义。更改导入的 helper 后要核对是否需要重启隔离服务器。

## 定义与持久步骤

真实签名见 `definition/workflow.ts:721–774`：

```ts
workflow(
  name,
  {
    version,
    payload,
    // optional: returns, resumeAfter, triggers, agent, onEnd
  },
  Effect.fn(function* (payload, run) {
    // run.id is stable for this run.
  }),
);
```

`agent` 是定义级的受信任 assignment，不能从不可信 payload 自证授权。其当前边界见主指南链接的运行参考。确定性 workflow 不需要 agent assignment。

| 调用                                          | 使用位置与结果                                                                               |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `step(name, { returns, retry? }, effect)`     | body；成功结果写入 journal，失败使该步/运行暂停。普通 step 的 `returns` 必填。               |
| `step.try(name, { returns, retry? }, effect)` | body；给出 `{outcome:"done", value}` 或 `{outcome:"failed", reason}`，用于显式失败分支。     |
| `title(text)`                                 | body；无步骤名参数。                                                                         |
| `stop(reason)` / `skip(reason)`               | body；结束运行。不要在 step 内当成普通返回。                                                 |
| `sleep(name, duration)`                       | body；持久等待，例 `"1 hour"`。                                                              |
| `invoke(name, definition, payload, {key?})`   | body；必须传 `workflow(...)` 返回的 definition，不是字符串；等待子 run 结果。                |
| `onEnd(payload, end)`                         | definition option；直接执行 cleanup Effect，可使用步骤服务；不是再次包装 body steps 的位置。 |

给 `retry` 传 `{times, schedule?}`，`times` 是额外尝试次数；只对能够安全重复的动作加重试。`Schedule.exponential("2 seconds")` 是现有 API。不要用 body 层 catch 代替 `step.try` 的失败分支。

步骤名在整个 run 内跨类型唯一。`onEnd` 为保留名；`invoke("x",...)` 还使用 `x/start`；避免与 title 的内部名字冲突。改变未结束 run 的步骤语义时升版本，保留旧 definition 至其 run 结束。`onEnd` 也须可重复，运行取消并不撤销已发生的外部副作用。

### Schema 与结果

使用仓库当前 Effect v4 的 `Schema.Struct`、`Schema.Array`、`Schema.Literals([…])`、`Schema.NullOr`、`Schema.optional`。`Schema.Record` 是两参数形式，例如 `Schema.Record(Schema.String, Schema.String)`。不要直接复制 Effect v3 示例。

所有持久 payload/result 通过 JSON codec 编码。优先选普通 JSON 数据；不要把 `Date`、`Map`、`Set`、`BigInt`、function、循环引用或 `NaN/Infinity` 塞入持久结果。若确需变换 schema，核对编码态/解码态和当前 codec，补实际 round-trip 证据。不能用类型断言或 `Schema.Unknown` 掩盖不兼容数据。

`workflow.returns` 与普通 `step.returns` 可用；当前本地正式 `agent.returns` 会生成被 adapter 拒绝的 `outputSchema`。这三个字段不能混为一个能力。

## 等待与信号

| 调用                                           | 作用域与注意事项                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `wait(name, {returns, timeout?, channel?})`    | body，返回 `Option<A>`，先判断 None。                                                           |
| `ask(name, {title, choices, data?, timeout?})` | body，返回 `Option<{choice, reason?}>`；处理超时。它是工作流问题，不代替权限/持续执行授权入口。 |
| `signal({runId, wait}, value, {id?, ttl?})`    | step/onEnd；也可地址 `{workflow, channel}`，两种地址不可混用。                                  |
| `signalAll({channel, workflow?}, value)`       | step/onEnd；只唤醒当前等待者，不为将来等待者留消息。                                            |
| `start(definition, payload, {key})`            | step/onEnd；启动但不等待。传 definition handle；key 幂等。                                      |
| `runs({workflow?, status?, keyPrefix?})`       | step/onEnd；读当前运行列表。                                                                    |
| `cancel(runId, reason)`                        | step/onEnd；执行已有取消语义。                                                                  |

参考 `definition/workflow.ts`、`step/workflowAgent.ts:408+`、`step/stepServices.ts:687–788`。把 `Option` 拆成具体 JSON 值后再交给其他接口，不把 Option 对象当业务结果输出。信号内容仍须符合目标 wait 的 schema。

## 存储

`store` 是服务器所有工作流共享的持久空间，**只在 step/onEnd 读写**。给业务 key 加 workflow/资源前缀；不要把 credential 或用户 secret 存进普通 workflow store。

- `store.entry(key, schema).get` 是 Effect 属性，返回 `Option<A>`，不是 `get()`。
- `.set(value)`、`.delete`（Effect 属性）写入/删除。
- `.update(current => next)` 在事务内读改写；`current` 是 Option，返回 `undefined` 表示删除。
- `store.entries(prefix, schema)` 返回有序 `{key,value}` 列表。
- `store.transaction(effect)` 原子包裹相关 store 操作，不使外部网络调用成为同一事务。

参考 `step/stepServices.ts:617–684`。重复执行一个“计数加一”的事务仍会加两次；外部重试需要业务幂等设计，不能仅依靠事务。

## 触发器

DSL 触发器存在，但新增持续工作必须先符合 Automation 的来源与持续执行授权；不要用 DSL 绕过暂停、撤权或预算。

| 调用                                        | payload / 约束                                                             |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| `every(interval)`                           | `Tick`；至少一分钟。                                                       |
| `daily("09:00", {weekdays?})`               | `Tick`；服务器时钟，weekday 0–6，0 为周日。确认部署时区。                  |
| `webhook(name, {key?})`                     | `WebhookRequest`；headers 小写，query/body 是文本。把 key 函数写成确定性。 |
| `issues.opened({project, labels?, query?})` | `Issue`；来源范围必须获授权。                                              |
| `pullRequests.opened({project, query?})`    | `PullRequest`；来源范围必须获授权。                                        |

引用 `definition/triggers.ts` 与运行中的 trigger accounting。不要自行构造 `WebhookRequest` schema；不要输出包含 secret 的 hook URL。触发器启动、恢复覆盖与漏事件策略以当前 engine/Automation 实现为准，不默认追补所有停机期间的副作用。

## Issue / PR

`observation/forgeApi.ts` 提供以下现有接口。除了 `opened`（定义阶段）和 `pullRequests.wait`（body），其他调用放在 step/onEnd：

| 对象           | 方法                                                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issues`       | `list({project,state?,labels?,query?,assignee?,sort?,limit?})`, `read(ref)`, `comment(ref,body)`, `setState(ref,state)`, `create({project,title,body?,labels?,assignees?})` |
| `pullRequests` | `list({project,state?,query?,limit?})`, `read(ref)`, `comment(ref,body)`, `act(ref,action,{mergeMethod?})`                                                                  |
| PR 等待        | `pullRequests.wait(name, ref, {until,timeout?})` 返回 `Option<PullRequestStanding>`；until 为当前 schema 支持的 checks / merged / closed。                                  |

引用用已有列表/trigger 返回值，或当前 `WorkflowForge` 接受的 `{project,url}`。操作值、返回 schema、宿主支持和授权都查 `observation/WorkflowForge.ts`；不要把“方法存在”当所有平台都支持该写入。写 comment、合并、发消息等遵循当前任务明确授权；一个幂等 step 也可能重试，避免重复评论/提交。

## Agent：先做生产能力检查

`agent` 和 `agent.try` 在 DSL 中仍导出，旧 option 类型也仍存在。**不要从本文件生成 agent 可运行示例。** 先按运行参考核对定义级 Bot/Worker assignment、实际本地/远端 adapter、正式 admission、结果提取和取消路径。不能使用 Main 续跑，也不能降级调用旧 thread-launch 工具绕过正式接纳。

若当前需求依赖结构化输出、独立 worktree、继续同一 thread 或远端 agent，先把缺失能力作为具体代码任务；没有真实 adapter/测试证据时，交付确定性部分和准确缺口，不声称功能可用。

## 运行检查

现有 CLI：`exodus workflow start/list/show/resume/cancel/questions/signal/hooks/store`。先检查当前 `--help` 和隔离服务器目标。`start` 必须给稳定 `--key`；`show --json` 用于确认 run/steps，不凭代理回复判断完成。

`signal` 用 `--run <id> --wait <name>` 或 `--workflow <name> --channel <name>`。同一信号的重试复用 `--id`。resume/cancel/store 写入和 hooks 输出会产生效果或暴露信息，按实际任务选用，不作为无条件诊断步骤。

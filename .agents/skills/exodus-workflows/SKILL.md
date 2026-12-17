---
name: exodus-workflows
description: 维护 Exodus 的持久工作流定义、步骤、等待、信号和运行恢复，并检查 Workflow 与 Automation、独立 Worker 的接线。用于编写或调试服务器 workflows 目录中的 DSL、定位 workflow agent 兼容问题，以及迁移旧工作流示例；普通开发计划和代码审查继续使用 do-it。
---

# Exodus 工作流

先读当前仓库 `AGENTS.md`、任务计划及 `.do-it/specs/product.md` 的工作流与自动化产品决策。使用当前源码确认 API；本技能的源码核对基线为 `f222ee157e34681ba16c87c51320aac2b3f4c09d`，不能把基线能力当作以后版本的保证。

## 路由与边界

- 把持续性定时、Webhook、Issue/PR 事件工作纳入当前 Automation 的来源、授权、暂停和预算语义。Workflow 提供持久步骤与恢复内核；不要另建调度器，也不要推荐旧 scheduled-task MCP 入口或直接写旧表。
- 把模型执行交给明确授权、明确负责 Bot 的独立 Worker。后台 Worker 不挂 Main 的父 Run、不伪造用户消息，完成不自动唤醒 Bot。负责 Bot 提供权限上限和责任归属，不给 Worker 一个 Bot 身份。
- 运行时注入 `Exodus`、`Effect`、`Schema`、`Option`、`Duration`、`Schedule`。从 `Exodus` 解构所用原语，或直接调用 `Exodus.workflow`。不要导入第二份 Effect 或假造包入口。
- Workflow TS 在服务进程中求值，是宿主信任代码。Bot/Automation grant 只授权已注册且版本绑定的受限 capability，不授权任意源码写入、导入或 module evaluation；加载定义须在当前宿主代码授权范围内，不能由模型正文或运行 grant 自证授权。
- 区分 DSL 声明与生产 adapter 支持。当前本地正式 Worker adapter 拒绝 `thread` 续跑及 `outputSchema` / launch 参数；旧 `agent(... { returns, workspace, runtimeMode, interactionMode })` 示例不能直接使用。先读 [运行边界](references/runtime-boundaries.md)，不要靠旧类型或 mock 测试判断功能已接通。

## 处理任务

1. 确定是确定性步骤、现有工作流恢复，还是要增加模型执行/持续触发。先把已有授权范围内的定义、补丁和验证准备好；真实持续执行和外部写入遵循会话授权及仓库规则。
2. 定位当前 loader、DSL 与实际 adapter。按 [DSL 参考](references/dsl.md) 选择 API；新增 agent 能力先完成运行边界中的源码检查。查明缺口后在当前计划记录实际工作，不通过改文档宣称已支持。
3. 让 body 只依赖 payload 和已记录结果。把 I/O、时间、随机数、共享 store 读写与外部调用放进 `step` / `onEnd`。给步骤稳定且唯一的名字，给外部写入稳定幂等键。
4. 修改未结束运行使用的步骤名称、顺序或存储 schema 时升 `version`，保留仍被运行引用的旧定义。重试可能重复执行副作用；journal 不提供外部系统的恰好一次保证。
5. 只在本地 checkout 的隔离 Exodus home / 测试夹具验证。使用正在开发的服务器与明确的隔离配置；不要读取、迁移或写入真实 `~/.exodus` / `~/.t3` 用户数据。
6. 交付时给出定义或补丁、所用源码能力、运行/测试结果及未验证项。分别写明“语法可解析”“定义可加载”“真实 adapter 已执行”；任何一项都不能代替另一项。

## 最小确定性样例

使用 [normalize-note.ts](assets/normalize-note.ts) 验证定义加载、JSON 结果与重复 request key。它没有 schedule、模型调用或外部副作用，使用真实的 `workflow` / `step` 签名。它的 `returns` 属于 workflow 和普通 step，仍受支持；不要类推为当前 agent adapter 支持结构化输出。

将样例复制到**隔离开发服务器**实际配置的 workflows 目录后，先确认 CLI 指向该服务器，再执行：

```sh
exodus workflow start normalize-note --input '{"text":"  review note  "}' --key normalize-note-local-1
exodus workflow list
exodus workflow show <run-id> --json
```

检查结果为 `{"normalized":"review note"}`；重复同一 key 应指向同一 run。样例本身只完成静态 API 核对；本地 agent 要在接收时的实际 HEAD 上执行验证。不要在尚未核对的真实服务器上运行本段命令。

## 按需参考

- 写定义、step、wait/ask、store、signal、trigger、Issue/PR 操作时，读 [DSL 参考](references/dsl.md)。
- 使用 agent、迁移旧 scheduled-task / 普通 thread 示例、诊断 loader/授权或规划后端补齐时，读 [运行边界与源码入口](references/runtime-boundaries.md)。

复用 do-it 的计划、实现、review 与交接过程；本技能只提供工作流专项知识。

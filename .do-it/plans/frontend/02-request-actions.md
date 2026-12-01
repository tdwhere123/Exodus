# FE-02 Web Secret 与 Link 请求闭环

目的：让 Web 主会话能处理后端已经产生的 Secret 与 Link 请求。两者分别做 Issue，复用各自专用协议；不是把所有请求强塞进 `runtime-request.respond`。

依赖 FE-01 的请求行为边界确定。基线 `f222ee157e34681ba16c87c51320aac2b3f4c09d`；规范：[architecture 权限/来源/发送边界](../../specs/architecture.md)、[conversations](../../specs/conversations.md)、[space-architecture](../../ui-ux/space-architecture.md)。

## 缺口证据

`packages/contracts/src/execution/engine/v2/v2TurnItems.ts:136–201,399–405` 定义 Secret/Link；`apps/web/src/domains/conversation/timeline/TimelineRow.tsx:336–362` 和 `TimelineRuntimeRequestCard.tsx:413–437` 仅对 approval/user_input 提供专门操作。新 Web 的这条主路径缺少 Secret/Link 操作入口；不能由此声称后端能力不存在或所有请求已经坏掉。

## Issue A：Secret

实现领域请求卡与最小 Web adapter，沿用 `packages/client-runtime/src/access/secrets/secretRequest.ts:137–159,259–305` 的 inherited/original-thread、专用 answer 输入和脱敏失败信息；对照 mobile `SecretRequestCard.tsx:83–126` 的命令与清理语义，不复制整个移动 UI。

支持现行合同中的有效输入/引用方式、提交或拒绝以及 `pending/saved/declined/cancelled`。请求失败/断线是客户端操作结果，不能伪造合同中不存在的 Secret 终态。继承记录按合同只读或回原 thread 操作。敏感值仅在短生命周期内存中保留，完成/离开后清理；不能落普通持久化会话 draft、日志、analytics、URL 或截图 fixture。

## Issue B：Link

实现连接选择/已有连接/配对和明确权限选择，复用 `packages/client-runtime/src/host/connection/peer/peerLinks.ts:124–147` 的专用 command、per-request singleFlight 和不缓存 pairing credential。参考 mobile `LinkRequestCard.tsx:249–290` 的行为约束，按 Web 现有 UI primitive 呈现。

回答绑定原请求、原环境及真实用户选择，不自动提高访问范围；按 `pending/linked/declined/cancelled/failed` 收敛，重复点击、凭证过期、离线和晚到响应有明确结果。Pairing code 与 Secret 一样不进入普通 draft。

## 共享写边界

两个 Issue 会修改 `TimelineRow`/request 分发入口时串行接线，或由一个先行接线提交提供明确槽位；领域卡和对应测试可独立。新增 adapter 仅填 Web 缺口，业务事实与远程状态沿用 client-runtime，不另建 cache。需要新后端合同才向 backend 提独立 Issue，不能顺手绕过权限或更改协议。

## 验收

分别覆盖 local/inherited/synthetic（以当前合同允许的组合为准）、活动/终态、重复点击、断连/未知结果、环境或会话切换、晚到响应不抢焦点或污染新会话。Secret 值与配对码使用假数据；验证短生命周期与脱敏路径，不做真实账号配对。

Gallery/fixture 覆盖组件状态后，必须从生产时间线入口走到真实 adapter 命令与 projection 更新，不能用静态样例代替接线完成。验证键盘、标签、焦点、提交中/失败恢复和宽窄视口；运行受影响测试、Compiler coverage 与类型/结构检查。各 Issue 的源码接线和浏览器结果分别留证，全部通过 review 与本地验收后删卡。

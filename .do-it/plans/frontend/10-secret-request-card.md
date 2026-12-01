# FE-10 — Web 主会话 Secret 请求卡与安全输入闭环

| 阶段                   | 依赖                      | 单写者共享文件                                              |
| ---------------------- | ------------------------- | ----------------------------------------------------------- |
| Stage 3 · 核心功能闭环 | `FE-01`、`FE-04`、`FE-07` | `TimelineRow.tsx` 请求分发入口（与 `FE-11` 同期时顺序接入） |

**规范与依据**：[architecture 权限/来源/发送边界](../../specs/architecture.md)、[conversations](../../specs/conversations.md)、[space-architecture §8–9](../../ui-ux/space-architecture.md)、[DESIGN.md](../../ui-ux/DESIGN.md)。

## 目标

基于 Stage 1 理顺的时间线请求槽位与正式状态权威，以及 Stage 2 升级后的 `ui/` 原语底座，一次性实现 Web 会话时间线 `secret_request` 专用交互卡片与短生命周期安全输入闭环。

## 范围内

- **专用协议与命令接线**：复用 `@exodus/client-runtime/access` 的 `secretRequest.ts`（`SecretRequestItem`、`secretRequestInputs`、`secretRequestPrivacyNote`、`secretRequestLink`、专用 answer 构造与脱敏错误映射）及 `apps/web/src/state/auth.ts`，通过 `createEnvironmentRpcCommand` 接入，不混入 `runtime-request.respond`，不另建客户端缓存。
- **Secret 领域请求卡（`domains/conversation/timeline/`）**：
  - 直接采用 `FE-07` 升级后的 `ui/` 表单与卡片原语呈现，如实区分普通 `secretRef` 与 24 小时命令可读临时文件（`delivery: "file"`）的隐私边界（`secretRequestPrivacyNote`）；
  - 支持单字段与多字段（`fields`，含显式非密文字段与掩码切换）、Secret Provider 引用格式校验、仅允许合法 `http(s)` 的获取链接（`secretRequestLink`）；
  - 准确呈现 `pending` / `saved` / `declined` / `cancelled` 终态，继承历史（inherited thread）只读或回原会话处理；断线/提交失败作为可重试操作反馈，不伪造业务终态。
- **待处理（Attention）同步与零明文残留**：确保卡在用户处的 `secret_request` 在收件匣 `等你处理` 中同源可见、处理即消；明文仅驻留组件短生命周期局部内存，提交/拒绝/切换会话/卸载即清空，绝不落持久化草稿、日志、URL 或快照。

## 范围外

- `link_request` 配对卡（归 `FE-11`）；后端 Secret 存储合同改动。

## 写入范围

`apps/web/src/domains/conversation/timeline/`、`apps/web/src/state/auth.ts`、`apps/web/src/domains/work/attention/`（待处理同步）、`apps/web/src/gallery/` 样板及对应单测/浏览器测试。

## 验收门禁

- 假数据实测覆盖单/多字段、`secretRef` vs `file`、local vs inherited、重复点击、断线重试、会话切换清理明文与晚到响应不抢焦点。
- `/_gallery` 补齐卡片状态且符合新北极星质感，经 `test-exodus-app` 走通生产时间线真实提交与收件匣联动闭环；通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

# FE-11 — Web 主会话 Link 跨环境配对与显式权限闭环

| 阶段                   | 依赖                      | 单写者共享文件                                        |
| ---------------------- | ------------------------- | ----------------------------------------------------- |
| Stage 3 · 核心功能闭环 | `FE-01`、`FE-04`、`FE-07` | `TimelineRow.tsx` 请求分发入口（与 `FE-10` 顺序接入） |

**规范与依据**：[architecture 权限与环境连接](../../specs/architecture.md)、[conversations](../../specs/conversations.md)、[space-architecture §8–9](../../ui-ux/space-architecture.md)、[DESIGN.md](../../ui-ux/DESIGN.md)。

## 目标

基于 Stage 1 收敛的连接/状态边界与 Stage 2 升级后的 `ui/` 原语底座，为 Web 会话时间线补齐 `link_request` 跨环境连接与配对请求卡，完成已知设备选择、一次性配对码绑定及显式访问权限确认闭环。

## 范围内

- **专用协议与机器发现接线**：复用 `@exodus/client-runtime/host/connection` 的 `linkRequest.ts`（`offersLinkedEnvironments`、`linkableMachines`、`linkRequestDefaultAccess`、`linkRequestTargetName`）与 `peerLinks.ts`（专用命令、per-request `singleFlight`、不缓存配对凭证），对接 Web 环境与 Relay 状态。
- **Link 领域请求卡（`domains/conversation/timeline/`）**：
  - 使用升级后的 `ui/` 控件清晰呈现请求目标地址（`linkRequestTargetName` 防伪装）、功能未启用引导（`offersLinkedEnvironments`）、已知/Relay 可达机器选择（排除本机与纯 loopback）以及手动地址+配对码输入；
  - 显式由用户选择并确认 `AuthMcpClientAccess` 权限级别（默认保守受控级别，严禁自动提权）；
  - 完整处理 `pending` / `linked` / `declined` / `cancelled` / `failed`、凭证过期、目标离线与重复点击保护。
- **待处理联动与凭证清理**：核对收件匣 `等你处理` 同源联动；一次性配对码绝不写入持久化会话草稿、日志或 URL。

## 范围外

- 远端 Connect 新部署协议或移动端配对体验（留存 [backlog.md](../backlog.md)）。

## 写入范围

`apps/web/src/domains/conversation/timeline/`、必要的 peer-link Web 命令薄封装、`apps/web/src/domains/work/attention/`、`apps/web/src/gallery/` 样板及对应测试。

## 验收门禁

- 本地模拟环境与假配对码实测覆盖：未开启提示、选择已知机器、手动地址+配对码、显式权限选择、拒绝、过期/断线恢复、单飞保护、切换会话清理配对码与晚到响应焦点安全。
- `/_gallery` 样板符合新北极星规范，经 `test-exodus-app` 验证生产时间线到投影终态全链路；通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

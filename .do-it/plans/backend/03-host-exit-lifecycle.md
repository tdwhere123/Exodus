# BE-03 — 宿主 Relay 退出信号与进程生命周期核查

| 类型             | 依赖 | 单写者共享文件                         |
| ---------------- | ---- | -------------------------------------- |
| 后端宿主生命周期 | —    | 若触及宿主总启动入口则按单写者顺序合入 |

**规范与依据**：[architecture §4、§11](../../specs/architecture.md)、[research §3](../../research.md#3-后端检查结果)。

## 目标

核查 `ManagedEndpointRuntime` 直接注册 `SIGINT` / `SIGTERM` 信号监听器与宿主顶层生命周期之间的所有权关系，确认是否存在多重信号 owner、提前退出或子进程排空竞态；仅在证实竞态缺陷时收敛生命周期注入边界。

## 范围内

- 对照服务端启动/关闭总入口与 Effect Scope 释放链，追踪 `apps/server/src/host/connection/relay/ManagedEndpointRuntime.ts:246–261` 直接挂载 `process.on("SIGINT" | "SIGTERM")` 的触发时序及同进程组子进程退出行为。
- 在隔离环境下验证正常关闭、`SIGINT`、`SIGTERM`、重复信号及子进程仍在运行时的退出顺序与对账结果。
- 若证实多重监听器导致提前中断排空、监听器泄漏或状态对账不一致，将其收敛到统一的 Effect Scope / finalizer 边界并保持「子进程先可控退出/记录状态、宿主后收口」；若当前同进程组设计经实测无竞态且监听器正常释放，记录证据直接关闭。

## 范围外

- 扩建通用生命周期管理框架或拆分已收敛的进程管理小服务。
- 改动 Connect / Relay 远端配对协议。

## 写入范围

`apps/server/src/host/connection/relay/ManagedEndpointRuntime.ts`、必要的宿主注入接线与 `apps/server/test/host/` 生命周期测试。

## 关键源码事实

- `ManagedEndpointRuntime.ts:246–261` 含同进程组信号传播说明；不能仅凭存在 `SIGINT/SIGTERM` 监听就机械删除而破坏子进程清理。
- 任何进程测试严禁使用 `pkill -f` 或按名称杀进程，只能操作测试自身派生的受控子进程 PID。

## 验收门禁

- 给出信号传播时序、Scope 释放顺序与监听器注册/移除验证结果。
- 若有修改：正常退出、信号退出、异常重启清理与已有 relay runtime 测试全部通过，零残留孤儿进程、零监听器泄漏。
- 通过 `vp run typecheck`、定向测试与 `pnpm check:changed`；未覆盖平台（如 Windows/macOS 桌面宿主信号语义）标明 `NOT_VERIFIED`。验收通过后删卡。

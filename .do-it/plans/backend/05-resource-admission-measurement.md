# BE-05 — 宿主物理资源准入测量与单点瓶颈收敛

| 类型               | 依赖 | 单写者共享文件 |
| ------------------ | ---- | -------------- |
| 后端性能测量与验证 | —    | —              |

**规范与依据**：[architecture §4、§11](../../specs/architecture.md)、[product D25–D27](../../specs/product.md)、[research §3](../../research.md#3-后端检查结果)。

## 目标

在约定的 Linux/WSL2 隔离环境下实测现有 `resourceAdmission` 在并行重型负载、取消、子进程延迟排空与双实例竞争下的等待开销、内存表现与保守安全边界；仅当数据证实存在具体瓶颈时做单点优化并同条件复测。

## 范围内

- 复用现有 `physicalResourceAdmission` 场景与 `apps/server/test/host/admission/resourceAdmission.test.ts`，在固定硬件、Node/Pi 版本与隔离 `HOME` 下实测以下场景：空闲基线、单重型任务、多重型排队（FIFO）、排队中取消、运行中终止、子进程延迟排空（`cleanup_unknown`）、旧 owner 重启接管、同机双 server 竞争，以及重型排队期间轻量会话/查询操作不被全局阻塞。
- 采集等待时长分布（P50/P95/Max）、峰值 RSS、每秒采样与放行循环开销（`L554–564`、`L685–691`）、队列长度、许可/子进程生命周期及 `unknown` 恢复对账证据。
- 若实测暴露出明确瓶颈（如不必要的固定轮询延迟或刷新抖动），在保持保守准入语义的前提下实施最小修复，并给出同条件前后对比数据；若各项指标合理，直接凭实测报告收口。

## 范围外

- 建设跨 GPU、磁盘 I/O、模型限流或 API 预算的万能调度器（留存 [backlog.md](../backlog.md)）。
- 将每秒资源遥测写入 SQLite 或 Alaya。

## 写入范围

`apps/server/test/host/admission/` 测量/边界用例与报告记录；仅在证实瓶颈时修改 `apps/server/src/host/admission/resourceAdmission.ts`。

## 关键源码事实

- `resourceAdmission.ts:300–333` 已有共享 guard 与预约计费，`375–403` 无法排空保留 `cleanup_unknown`，`472–508` 校验样本与 epoch，`554–598` 执行 guard 外最多 1 秒刷新与保守队列限制。
- 资源排队等待绝不持有 SQLite 事务、命令锁或工作区写租约，也不改变 Bot/binding 的用户暂停态与权限。

## 验收门禁

- 报告完整列出硬件/WSL2 内存配置、SHA、复现命令与各场景实测分布数据。
- 验证 `stale/unknown` 余量、`epoch` 失配、祖先限制、`outstanding reservation`、`cleanup_unknown` 均维持保守处理（绝不把未知容量当空闲，重启绝不重放不确定 shell）。
- 诚实区分宿主管理、已证实 cgroup 硬强制、PTY 仅可观测与未实测平台（Windows/macOS 记 `NOT_VERIFIED`，不用 mock 冒充硬强制证据）。验收通过后删卡。

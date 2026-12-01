# BE-03 资源准入的测量与边界验证

目的：验证已经存在的宿主资源准入在日常并行开发下的实际成本与可靠性，只优化测到的问题。GPU、磁盘、模型/API 预算是后置独立需求，不在此卡建设万能调度器。

基线：`f222ee157e34681ba16c87c51320aac2b3f4c09d`。执行环境使用约定 Linux/WSL、隔离 HOME、本地可编程模型端点。规范：[architecture §4、§11](../../specs/architecture.md)、[product D25–D27](../../specs/product.md)。缺少真实宿主能力时标 `NOT_VERIFIED`，不把 mock 结果当硬强制证据。

## 源码起点

`apps/server/src/host/admission/resourceAdmission.ts:300–333` 已有共享 guard 与预约计费；375–403 的无法排空分支保留 `cleanup_unknown`；472–508 校验样本和预约；554–564 先在 guard 外做最多 1 秒刷新；578–598 限制队列并采用保守预约；685–691 每秒处理待放行者。`test/host/admission/resourceAdmission.test.ts:40–72,75–116` 已有样本/祖先/所有者/FIFO 相关用例。不得再把“实现资源准入”当新任务。

## 一个可派发的测量 Issue

固定版本、硬件、Node/Pi、数据集和命令，记录空闲、单重型、多个排队、取消等待、运行中终止、子进程延迟排空、旧 owner 重启及两个 server 竞争等场景。收集等待时间分布、峰值 RSS、采样开销、队列长度、许可/子进程生命周期、unknown 状态产生和恢复证据；同时验证轻量操作不会被全局暂停。

以已存在的 physicalResourceAdmission scenarios 和 HostResources 测试扩展真实边界，避免再造测试框架。首次测量后才设可复验的优化目标；出现瓶颈时另开一个明确写范围的小修 Issue，给相同条件下前后结果。没有瓶颈也可依据数据关闭。

## 验收与边界

- stale/unknown headroom、epoch 失配、祖先限制、outstanding reservation、cleanup_unknown 均保持保守处理，不能把未知容量视为空闲。
- 单物理域 owner、FIFO/取消、Scope 与派生子进程排空、重启对账都具备相应证据；重启不重放不确定 shell。
- 资源等待不持有 SQLite 事务、命令锁或工作区写租约，不改变 Bot/binding 的用户暂停与权限。
- 区分宿主管理、已证实 cgroup 硬强制、PTY 仅可观测、外部不可控；报告不宣称未实测平台能力。
- 只保留有意义跃迁和有界诊断，不把每秒遥测写入 SQLite/Alaya；关闭诊断视图不关闭服务端准入。

记录真实测量、修复提交与未验证平台，review 与用户本地验收后删卡。跨 worktree 索引共享、GPU/磁盘与可视化预算面板保留 [backlog](../backlog.md)，不得借此卡扩范围。

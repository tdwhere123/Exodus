# B13 — 后端整体验收与调试检查条

| 状态 | 依赖 | 实现 | 评审 |
| --- | --- | --- | --- |
| planned | B0–B12 | Grok 4.6 xhigh | 协调者检查 |

**规范**：[architecture §6](../../specs/architecture.md#6-投影与重连)、[acceptance.md](../acceptance.md)。

## 目标

不依赖新的 personal agent 前端，所有后端正式 RPC 与投影都能走通并留下证据；WSL2 服务端可以独立运行，作为 F1 的稳定后端。

## 范围内

- **调试检查条**：在保留的 T3 前端上加一个极薄的开发期检查入口，零自定义样式投入：切换 Bot/Room/Project、触发 Worker/Fork/重新开始、查看当前 `bindingId`、`runId`、`deliveryId`、交接内容、人格版本与只读人格正文。只调用正式 RPC，不提供直接改库或伪造主体的能力；生产构建中可关闭。
- **端到端测试套件**：真实 Pi + 本地测试端点，按用户旅程串起 S01–S32、S34 中的跨卡链路：创建 Bot → Main 聊天 → 切项目 → Room 点名 → 发起 Worker 并回答提问 → Fork 与失败续接 → 停止与恢复 → 归档与永久删除。
- **WSL2 服务端运行形态**：Exodus 标识的启动脚本或服务单元，使用独立数据目录与端口，可与用户本机 T3 Code 并存。
- **证据收口**：补齐 [acceptance.md](../acceptance.md) 每个场景的证据列；核对 `docs/handbook/fork-baseline.md` 改动台账覆盖 B0–B12 的全部 T3/Pi 核心改动；列出全部 `NOT_VERIFIED` 项。
- **最终全量门禁**：集成后执行 B0 在 `docs/handbook/README.md` 定义的命令。

## 范围外

- personal agent 产品界面（F1）。
- 修复前序卡的缺陷：发现问题时回报协调者，由协调者开修复任务，不在本卡顺手改业务代码。

## 写入范围

调试检查条所在的前端目录、端到端测试目录、服务端启动脚本、`.do-it/plans/acceptance.md`、`docs/handbook/`。

## 验收

- S33：调试检查条与测试驱动能走通全部正式 RPC 与投影。
- S01–S32、S34 的必验场景均通过并填写证据。`NOT_VERIFIED` 仅允许出现在明确标为可选且经用户接受的项，例如真实商业模型端点。
- 最终全量门禁通过。

## 完成记录

（待填写）

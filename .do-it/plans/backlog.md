# Exodus 一期之后的事项

这里登记已确认要做、但不在一期关键路径上的工作。进入实施前要先拆成卡片并写进 [README.md](README.md) 总表。

## 1. T3 继承功能登记表

T3 自带功能全部保留（D24）。一期后端由 [B12](backend/B12-inherited-features-bot-ownership.md) 先完成 Bot 化所需的归属与约束；下表的“后续改造”是 B12 之后的完整 Bot 化体验。

| 功能 | T3 主要位置 | 一期呈现 | 后续 Bot 化含义 | 优先级 |
| --- | --- | --- | --- | --- |
| 定时任务与 Webhook | `apps/server/src/scheduledTasks/`、`apps/web/src/routes/_chat.settings.scheduled-tasks.tsx` | 设置次级入口；B12 区分执行责任 Bot 与发布位置 | 任务由指定 Bot 执行，结果可发至 Main 或 Room，例如“每天 8 点让情报 Bot 在它的 Main 发早报” | P1 |
| 手机端、远程连接、配对、跨环境 | `apps/mobile/`、`apps/server/src/peer/`、`apps/server/src/cloud/`、`apps/web/src/routes/pair.tsx` | 设置“连接与访问”；模块完整保留，只关闭官方云默认连接与部署工作流 | **Exodus Connect**（前后端改造完成后）：自有 Relay 部署、身份系统、移动端接入；手机端改成 Bot/Room 优先的随身聊天，可收 Worker 通知、点审批；远程环境变成“让 Bot 去另一台机器干活” | P1 |
| 浏览器预览与自动化 | `apps/server/src/preview/`、`apps/web/src/components/preview/` | 右栏可选页签 | 用户与 Bot 共享的浏览器工作台，标签按 Bot/Worker 归属 | P1 |
| Pull Requests 与 Review Guide | `apps/server/src/pullRequest/`、`apps/web/src/routes/_chat.pull-requests.tsx` | 次级“工作区与工具”入口 | 把 PR 交给某个 Bot 审查或盯盘，以 WorkItem 回报到 Main 或 Room | P2 |
| Issues（Linear / Forge） | `apps/server/src/issue/`、`apps/web/src/routes/_chat.issues.tsx` | 次级入口 | 一键交给某个 Bot/Room，映射为 WorkItem 并同步状态 | P2 |
| 用量统计 | `apps/server/src/usage/`、`apps/web/src/routes/_chat.usage.tsx` | 左栏底部入口；清理非 Pi 统计 | 按 Bot / Room / Worker 维度展示 | P2 |
| 语音输入 | `apps/server/src/speech/`、`ComposerSpeechButton.tsx` | 保留 | 每个 Bot 可有独立声线 | P2 |
| 终端、Git、Worktree | `apps/server/src/terminal/`、`apps/server/src/vcs/` | 仅在有项目的对话与设置中可见 | 保持现状，服务 Bot/Worker 的项目工作 | P2 |
| Workflows | `apps/server/src/workflows/`、`apps/web/src/routes/_chat.workflows.tsx` | 次级入口 | 可复用的多 Bot 协作剧本，节点绑定具体 Bot 或 Worker | P3 |
| 设备模拟器 | `apps/server/src/device/`、`apps/web/src/components/device/` | 右栏可选页签 | 移动开发向 Bot/Worker 的外设面板 | P3 |
| MCP Apps | `apps/server/src/mcpApps/`、`McpAppFrame.tsx` | 保留代码；Pi 未实现 `runtime.mcpApps` | 在 provider-pi 补齐后支持第三方内嵌应用 | P3 |
| Side Chat、Guest Share、Snapshots、Triage、AgentSessionImporter | `apps/web/src/lib/sideChatPane.ts`、`apps/server/src/guest/`、`apps/server/src/triage/`、`apps/server/src/project/AgentSessionImporter.ts` | 保留代码，界面隐藏或放次级设置 | Side Chat 不作为概念回归；AgentSessionImporter 可服务 Alaya 历史导入；Guest Share 可演进为只读分享某段对话 | P3 |

## 2. Alaya 二期

前提：一期稳定来源身份、来源授权入口与上下文装配已就位（见 [architecture §12](../specs/architecture.md#12-alaya-二期合同)）。

| 包 | 内容 | 依赖 |
| --- | --- | --- |
| A1 | 锁定实测的 Alaya 版本与 transport；确认支持多作者归因的捕获入口，不足时补小接口 | 一期完成 |
| A2 | adapter、同步 ledger、幂等捕获、从现存正式数据回补、未知结果对账 | A1 |
| A3 | 召回与来源打开、预算、上下文证据与回执 | A2 |
| A4 | Room、Project、Fork 的受众、撤权、删除与恢复联调 | A2、A3 |
| A5 | 外部历史导入、记忆治理、记忆面板与图谱（需要先做前端设计） | A4 |

## 3. ui-craft 候选（F2）

在 F1 功能稳定后进行，具体范围由 F0 确定：油画质感的天象光球（WebGL/Canvas，可选渲染器）、打包 OFL 中文字体（思源黑体、霞鹜文楷，约 9 MB，需评估发行体积）、液态毛玻璃 Composer、FLIP 共享元素过渡、悬停与磁吸微动效。旧实现素材可在 git tag `dsh-v1-final` 查阅，许可证需逐项核对后才能入库。

## 4. 其他后置

- 备份与恢复到空 profile：一致备份覆盖业务 SQLite、仍被引用的人格版本、Pi session、受管附件与配置引用，不含凭据与外部项目。恢复后先应用屏障，未决 effect 先对账，再恢复可安全继续的工作。
- 远程环境失联后的恢复与对账。
- T3 进程回收与 Pi 并发上限评估。
- 跨会话搜索。F0 若需要，先补后端合同。
- `html_render` 本地离线图表库（Chart.js、Mermaid 等），仅在内联 SVG/Canvas 明显不够用时评估。
- 外部 A2UI 1.0 agent 的适配渲染层（等待 `@a2ui/web_core` 迁移到 Zod 4 后评估）。
- 新 OS 沙盒或容器隔离。
- Bot 之间的私下会话、Worker 自动唤醒父 Bot：当前决定不做，如需开放要重新设计可见性、防循环与费用归属。
- 桌面安装包、自动更新、Windows 原生与 macOS 支持（需实测后才列为支持环境）。

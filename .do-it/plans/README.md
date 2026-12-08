# Exodus 实施计划

这里看当前该收什么、怎么验。逐版本证据留在[验收记录](acceptance.md)，这轮后置的工作只进[遗留问题卡](legacy-issues.md)。[Connect + Mobile 与 Alaya](backlog.md) 是另两个独立专项，不因桌面收尾自动启动。

## 1. PR #43 正在收口

[PR #43](https://github.com/tdwhere123/Exodus/pull/43)只收当前合并门槛，独立改进另开 PR。状态以 2026-12-08 核对的公开头 [`16e7f12`](https://github.com/tdwhere123/Exodus/commit/16e7f12abde3e896eff491cb83ade3ff68b38507) 和同期试包记录为准，不表示已合入 `main`。

| 当前门槛 | 已有证据 | 合并前还要验什么 |
| --- | --- | --- |
| Windows 双后端安装包（S56/S57） | [`de8d91e`](https://github.com/tdwhere123/Exodus/commit/de8d91edc64fa279bf6a96fd6f18153964b4bbe0) 的原生专用预览不带 WSL2；用户明确选择 Windows 后收到回复。其「自动」可能选中缺失的 WSL2 载荷，`16e7f12` 已修正，定向 61 项通过。 | **同一提交、同一正式候选包**都带两个后端；可用 WSL2 时自动优先，否则走 Windows，尊重手选。在 Windows 实机分别手选两边，从页面收首条回复，完全退出重开后原会话再发；另验自动与显式选择、无 WSL 载荷的明确提示。记系统、包 SHA 和各结果。原生预览与离线验包不代签。 |
| Room 协调与实际对话（S18–S22/S57） | 单跳隔离候选有真实本地 Pi、受控模型、只读名单、首次邀请批准和撤权后拒绝迟到内容证据；未据此给当前公开候选或完整双向互动签收。 | 在云机用隔离数据启动实际应用，建 Room 并发送真实用户消息。按已确认的 Coordinator 授权路径，至少两位 Bot 在同一 Room 直接来回，用户不用逐跳转述。核对身份、引用、顺序、队列和界面；未授权角色/目标不发，普通文字中的 `@` 不赋权，重试/撤权/回放不补派或发布迟到结果。明确记录单跳、多跳各自证据。 |
| 最终候选复核（S57） | 历史局部验证分属不同 SHA，不可相加成当前候选通过。 | 最终提交复跑以上和受影响链路，记录 SHA、入口、环境及通过/失败/`NOT_VERIFIED`。暂不跟跑 GitHub CI，也不以 GitHub 可合并代替验收。 |

真实远端 Worker 双 Host、macOS 独有适配、Windows 原生项目隔离与重工具、视觉精修及后续 P1–P3 另开后续，不从历史记录划为通过。

## 2. 现有能力与分工索引

以下是既有合同和独立写范围，不是「全部待开发」。签收看 [S38–S58](acceptance.md#4-桌面端完整化与后端最终收口验收场景s38s58)。一期底座 `B0–B17`、`F0–F2`、`FE-01–FE-18`、`BE-01–BE-07`、Pi 1.8.0、Bot History 与 Review v2 `R01–R15` 的 `main` 基线截至 `b4e41ff0a`，不等于 #43。

| 主题 | 合同及验收入口 |
| --- | --- |
| 既有入口、常驻质量、来源合同 | [BE-08](backend/BE-08.md) · [BE-09](backend/BE-09.md) · [BE-10](backend/BE-10.md) · [FE-19](frontend/FE-19.md)；S38–S40/S58 |
| SSH、Peer、Worker 与宿主工作台 | [BE-12](backend/BE-12.md) · [BE-13](backend/BE-13.md) · [FE-22](frontend/FE-22.md)；S41–S42 |
| 环境观察与连接器 | [BE-14](backend/BE-14.md) · [BE-15–18 连接器合同](backend/observation-connectors.md) · [FE-23](frontend/FE-23.md)；S43–S47 |
| Space、Composer、桌面多窗口、资源接管 | [BE-11](backend/BE-11.md) · [FE-24](frontend/FE-24.md) · [FE-25](frontend/FE-25.md) · [FE-26](frontend/FE-26.md) · [FE-27](frontend/FE-27.md)；S48–S51 |
| 语音、用量与资源 | [BE-19](backend/BE-19.md) · [FE-20](frontend/FE-20.md) · [FE-21](frontend/FE-21.md)；S52–S53 |
| 资源编辑、格式转换、备份和发行 | [BE-20](backend/BE-20.md) · [BE-21](backend/BE-21.md) · [FE-28](frontend/FE-28.md) · [FE-29](frontend/FE-29.md)；S54–S56 |

## 3. 并行波次、依赖拓扑与资源纪律

不再把开发初期的四个波次当作当前排程。依赖仍在独立合同；桌面实机稳定仍是启动独立专项的前置，不由 #43 局部结果代签。

- **独立 worktree、2–3 路保守并行**：按互斥写范围和证据切片，独立评审，合入 `main` 后清理临时工作树/分支。维持 Pi-only、不新建 OS 沙盒、不无端加重依赖。
- **共享文件单写者**：迁移注册、契约子路径导出、服务器装配和 WS/MCP 注册、观察源注册表、结构政策与基线手册错峰修改。Space manifests、设置入口/连接层、应用壳、桌面 IPC、各包 `package.json` / `pnpm-lock.yaml` 同样单写。
- **WSL2 单槽重任务**：~11 GB RAM 的 WSL2 子任务只做源码和静态审阅；主会话串行构建、类型和测试，沿用 `flock /tmp/wsl-heavy-job.lock env NODE_OPTIONS="--max-old-space-size=2048" …`、可用内存 ≥ 2.5 GiB、`--maxWorkers 1`，单次持锁 ≤ 60 s。只用隔离数据与测试端点，不读取用户运行目录或凭据，不用 `pkill -f`。
- **先证据后签收**：候选、已合入 `main`、本地自动化通过、真实目标环境通过是四件事。保留旧证据和各版本 `NOT_VERIFIED`；独有设计不能随旧卡一起删，替代或归并时要回查入链。

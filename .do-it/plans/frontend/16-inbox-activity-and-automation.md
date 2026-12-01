# FE-16 — 收件匣（待处理/动态）、后台工作与自动化管理旅程收口

| 阶段                             | 依赖                               | 单写者共享文件 |
| -------------------------------- | ---------------------------------- | -------------- |
| Stage 4 · 核心页面与旅程对标收口 | `FE-05`、`FE-08`、`FE-10`、`FE-11` | —              |

**规范与依据**：[product D18–D19、D27–D28、D31](../../specs/product.md)、[architecture 环境观察与受控 Automation](../../specs/architecture.md)、[space-architecture §9](../../ui-ux/space-architecture.md)、升级后的 [DESIGN.md](../../ui-ux/DESIGN.md)。

## 目标

对标升级后的新北极星（`FE-08`），在真实事件与受控任务流下收口右上角收件匣浮卡（`等你处理 N | 动态`）、后台工作视图与自动化创建/管理体验，确保阻塞在用户处的事项就地高效闭环，后台静默动态清晰可读、零红点焦虑。

## 范围内

- **收件匣与待处理/动态生产收口（`domains/work/{inbox,attention,activity,background}/`）**：
  - 验证无待处理静息态、后台运行微环、有待处理暖点及悬停短文案；
  - 验证 `等你处理` 覆盖审批、升级提问、`Secret`（`FE-10`）、`Link`（`FE-11`）、`waiting` WorkItem、`awaiting_approval` Automation 与项目准入，与会话内卡片同源同步、处理即消；
  - 验证 `动态` 列表清晰呈现后台成果、Automation 仅送达报告（零 Main 回合唤醒）与观察离线缺口（gap），严守零计数、零红点。
- **自动化管理旅程收口（`domains/work/automation/`）**：验证伴侣卡内 Bot 自动化与全局「自动化与订阅」视图的创建/编辑浮窗、暂停/恢复开关、待批准授权与错误恢复交互。

## 范围外

- 新增外部连接器或后端 Automation 引擎改动（留存 [backlog.md](../backlog.md)）。

## 写入范围

`apps/web/src/domains/work/{inbox,attention,activity,background,automation}/` 及对应浏览器测试。

## 验收门禁

- 隔离真实运行环境下走通多类待处理就地闭环、原会话同步更新、Automation 报告静默送达动态与自动化启停配置，全程浏览零模型唤醒（D27、D31），视觉与新北极星一致。
- 通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

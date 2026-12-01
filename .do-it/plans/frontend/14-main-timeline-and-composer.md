# FE-14 — Main 会话时间线、智能分支轨道、富内容与液态 Composer 旅程收口

| 阶段                             | 依赖                               | 单写者共享文件 |
| -------------------------------- | ---------------------------------- | -------------- |
| Stage 4 · 核心页面与旅程对标收口 | `FE-05`、`FE-08`、`FE-10`、`FE-11` | —              |

**规范与依据**：[product D08–D10、D22、D25、D30、D32](../../specs/product.md)、[conversations §§3–6](../../specs/conversations.md)、[rich-content.md](../../specs/rich-content.md)、升级后的 [DESIGN.md](../../ui-ux/DESIGN.md)。

## 目标

对标升级后的新北极星（`FE-08`），在真实连接与流式执行下收口 Main 对话核心旅程：统一消息文档流、无框工具轨迹、分段交接细线、四类时间线请求卡（Approval / UserInput / Secret / Link）、三层富内容、智能分支轨道与液态毛玻璃 Composer 的端到端细节与交互手感。

## 范围内

- **时间线、轨迹、请求卡与富内容生产收口（`domains/conversation/{header,timeline,trace,handoff,markdown,rich-content,html-frame}/`）**：
  - 核验并收口真实流式输出下的正文排版、代码块/文件链接、无框 `WorkLog` 工具轨迹、并行 Worker 叠合行、代码变更胶囊、分段/压缩交接细线及标准状态反馈（彻底清零残余裸 `<p>` 提示）；
  - 统一四类时间线请求卡（含 Stage 3 落地的 `Secret` / `Link`）与 L1/L2/L3 富内容在真实应答、失败重试、单组件降级下的视觉节奏与焦点行为。
- **分支轨道与历史跳读收口（`domains/conversation/{branch-rail,history}/`）**：核验真实多段/多章节/多 Fork 数据下的贝塞尔轨道鱼眼交互、预览浮卡、`⌘/Ctrl+F` 跨段历史检索命中跳转、「回到最新」及阅读游标推进不变量（D32）。
- **液态 Composer 与队列暂停条收口（`domains/interaction/**`）**：核验无项目零 ADE 洁净度（D25）、原生回执发送状态机、绑定级 `Stop` 与 `ComposerBanner` 暂停队列处置、结构化提及与中文 IME。

## 范围外

- Room 专属组件、Fork 临时层外壳与 Worker 只读层（归 `FE-15`）。

## 写入范围

`apps/web/src/domains/conversation/{header,timeline,trace,handoff,branch-rail,history,markdown,rich-content,html-frame}/`、`apps/web/src/domains/interaction/**` 及对应测试。

## 验收门禁

- 在隔离生产入口完整验证无项目对话、切换项目、长流式回复、四类请求卡应答、停止与排队恢复、轨道跳读与历史搜索，与新北极星视觉完全一致。
- 对照 `FE-05` 复验输入延迟与 1000+ 消息流式滚动无退化；通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。

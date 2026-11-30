# F1d — 三层富内容渲染

| 状态 | 依赖 | 实现                  | 评审                                                               |
| ---- | ---- | --------------------- | ------------------------------------------------------------------ |
| done | F1b  | AGY2/1 Hydrogen xhigh | 轻量交叉看图 + 语义 `AGY1 Opus 5.5 high`（额度紧回退 `Neon high`） |

**规范**：[rich-content.md](../../specs/rich-content.md)（全文）；[product](../../specs/product.md) D23；[space-architecture §4–§5](../../ui-ux/space-architecture.md)；[DESIGN.md §4](../../ui-ux/DESIGN.md)。

## 目标

时间线内按三层渲染富内容，视觉克制去厚重卡片框：

- **L1 系统确定性卡片**：由各业务域注册；
- **L2 `exodus_ui`**：6 类结构化组件；
- **L3 `html_render`**：加固只读框。
  单组件失败独立降级；本地视图操作零模型请求；服务端动作四类失败可区分；刷新与重启后完整回放。

## 范围内

- **富内容注册表与宿主**（`domains/conversation/rich-content/registry/`）：L1 业务域卡片登记（批量创建结果 `F1a`、带摘要续接确认 `F1b`、Fork 锚点 `F1e`、委派卡/审批卡/Automation 报告卡 `F1f`）、单组件独立失败降级卡、无可用视图时的通用资源卡（`F0R1`）。
- **`exodus_ui` 只读类**（`display/`）：`table`（本地排序/筛选）、`metric_compare`、`excerpt`（作者/范围/版本，可回跳原位置，撤权或变化显失效）、`artifact_preview`（打开文件预览或 Diff，不改变 Composer 工作目录）。
- **`exodus_ui` 交互类**（`actions/`）：`choice_checklist`、`form`；动作信封带 `actionId`、`viewId`、`sourceVersion`；四类错误（已失效/无权限/版本冲突/重复）清晰区分；「按此选择继续」作为用户输入发送。
- **`html_render` 框**（`html/`）：接入 `F0R2` 抽出的加固框，高度上报、需用户激活外链与看图，主题变量取自 `ui/tokens.css` 当前语义 Token（浅色 `Ember` 默认 / `Grove` / `Ocean` + 纯黑松绿）。

## 范围外

- 服务端校验与 CSP 加固（`B10` 已完成）；新增组件类型（按未来真实消费者再加）。

## 写入范围

`apps/web/src/domains/conversation/rich-content/`（各业务域 L1 卡片实现在各自能力域，本卡只提供注册与宿主）。

## 分片与并行计划

| 波次           | 切片   | 模型                    | 独占写入范围             | 内容与自绿检查               |
| -------------- | ------ | ----------------------- | ------------------------ | ---------------------------- |
| Wave 1         | `F1d1` | AGY2/1 Hydrogen `xhigh` | `rich-content/registry/` | 注册表、宿主、独立失败降级   |
| Wave 2（并行） | `F1d2` | AGY2/1 Hydrogen `xhigh` | `rich-content/display/`  | 4 类只读组件                 |
| Wave 2（并行） | `F1d3` | AGY2/1 Hydrogen `xhigh` | `rich-content/actions/`  | 2 类交互组件与四类动作错误态 |
| Wave 2（并行） | `F1d4` | AGY2/1 Hydrogen `xhigh` | `rich-content/html/`     | `html_render` 框接入与回放   |

## 关键事实与落点

- 按 `B13R2` 从 `@exodus/client-runtime/content` 消费：`makeChoiceSubmitEnvelope`、`makeFormSubmitEnvelope`、`makeContinueWithSelectionEnvelope`、`makeOpenArtifactPreviewEnvelope`、`routeRichViewAction`、`applyRichViewLocalAction`、`selectTableDisplayRows`、`selectVisibleRichComponents`。

## 验收

- 同消息中单组件失败不影响其他内容与顺序；本地排序/筛选/折叠零模型请求；四类动作失败可区分；刷新重启回放一致。
- 打开 `artifact_preview` 不改变目标与工作目录；**看图审美验收**：`AGY1 Opus 5.5 high`（额度紧回退 `Neon`）审阅 6 类组件与降级态在浅色与纯黑暗黑下的画廊截图。
- 分层快门禁 + 画廊五态 + 隔离浏览器测试。

## 完成记录

- 2026-11-30：完成三层富内容注册表与逐组件错误隔离宿主（`rich-content/registry/`）、`--ex-*` 动态主题加固 `html_render` 框（`rich-content/html/`）、4 类只读组件（`table`/`metric_compare`/`excerpt`/`artifact_preview`）与 2 类交互组件（`choice_checklist`/`form` + 4 类动作失败区分）。
- 验证：`check-repository-structure`、`typecheck`、`knip`、38/38 单元测试与 `pnpm --filter @exodus/web build` 全绿。
- `NOT_VERIFIED`：真实 iframe 浏览器交互与全主题视觉精修归 `F2`。

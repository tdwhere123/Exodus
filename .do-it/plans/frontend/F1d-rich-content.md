# F1d — 三层富内容渲染

| 状态    | 依赖                    | 实现                  | 评审                     |
| ------- | ----------------------- | --------------------- | ------------------------ |
| planned | F1b；设计门 议题 B（富内容呈现） | AGY2/AGY1 Hydrogen    | Neon 单评审一轮 |

**规范**：[rich-content.md](../../specs/rich-content.md)（全文）；[product](../../specs/product.md) D23；[space-architecture §4–§5](../../ui-ux/space-architecture.md)。

## 目标

时间线内按三层渲染富内容：
- **L1 系统确定性卡片**：由业务域注册；
- **L2 `exodus_ui`**：6 类组件；
- **L3 `html_render`**：加固后的只读框。

单个组件失败独立降级；本地视图操作不调用模型；服务端动作的四类失败可区分；刷新与重启后可以回放。

## 范围内

- **富内容注册表与宿主**：L1 卡片按业务域登记，包括：
  - 批量创建结果（`F1a`）、带摘要续接确认（`F1b`）、委派卡与审批卡（`F1f`）、Fork 锚点（`F1e`）；
  - 失败降级卡；
  - 资源没有可用视图时的通用资源卡（`F0R`）。
- **`exodus_ui` 只读类**：`table`（本地排序、筛选）、`metric_compare`、`excerpt`（作者、范围、版本，可回跳原位置，失效时显示失效）、`artifact_preview`（打开文件预览或 Diff，不改变 Composer 工作目录）。
- **`exodus_ui` 交互类**：`choice_checklist`、`form`。
  - 动作信封带 `actionId`、`viewId`、`sourceVersion`；
  - 错误显示为已失效、无权限、版本冲突、重复四种；
  - "按此选择继续"作为用户输入发送。
- **`html_render` 框**：接入 `F0R` 抽出的框，提供高度上报、需用户激活的外链与看图。主题变量来自语义 Token。

## 范围外

- 服务端校验与 CSP 加固（`B10` 已完成）；新增组件类型（后续按真实消费者）。

## 写入范围

`apps/web/src/exodus/conversation/rich-content/`；各业务域的 L1 卡片实现在各自能力域，本卡只提供注册与宿主。

## 分片与并行计划

| 波次 | 切片 | 模型 | 独占写入范围 | 内容与自绿检查 |
| --- | --- | --- | --- | --- |
| Wave 1 | `F1d1` | AGY2 Hydrogen | `rich-content/registry/` | 注册表、宿主、降级 |
| Wave 2（并行） | `F1d2` | AGY2 Hydrogen | `rich-content/display/` | 4 个只读类组件 |
| Wave 2（并行） | `F1d3` | AGY1 Hydrogen | `rich-content/actions/` | 2 个交互类组件与动作错误态 |
| Wave 2（并行） | `F1d4` | AGY1 Hydrogen | `rich-content/html/` | `html_render` 框接入与回放 |

## 关键事实与落点

- 命令：`makeChoiceSubmitEnvelope`、`makeFormSubmitEnvelope`、`makeContinueWithSelectionEnvelope`、`makeOpenArtifactPreviewEnvelope`、`routeRichViewAction`。
- 本地视图操作：`applyRichViewLocalAction`、`selectTableDisplayRows`、`selectVisibleRichComponents`。
- 现有 `McpAppTimelineRow` 依赖 `runtime.mcpApps`，不作为依赖。

## 验收

- 同一消息中一个组件失败，不影响其他内容与顺序。
- 排序、筛选、折叠、缩放零模型请求；四类动作失败可区分显示；刷新后从持久视图清单回放。
- 打开 `artifact_preview` 不改变目标与工作目录。
- 分层快门禁，加画廊五态与浏览器测试。

## 完成记录

（待填写）

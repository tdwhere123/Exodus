# FE-06 — 北极星样板与全站设计缺陷诊断及高标准重塑探索

| 阶段                           | 依赖                        | 单写者共享文件                                                                         |
| ------------------------------ | --------------------------- | -------------------------------------------------------------------------------------- |
| Stage 2 · 北极星与设计底座重塑 | `FE-04`（纯组件契约理顺后） | `.do-it/ui-ux/DESIGN.md`、`.do-it/ui-ux/space-architecture.md`（用户拍板后单写者更新） |

**规范与依据**：[DESIGN.md](../../ui-ux/DESIGN.md)、[前端准则 §§1、3、4](../../ui-ux/README.md)、[space-architecture.md](../../ui-ux/space-architecture.md)、`frontend-design`（`Diagnose` + `Explore` 模式）与 `test-exodus-app` skill。

## 目标

不再把现有 `/_gallery` 北极星样板当作已完美的终点，而是对**现有北极星样板（`apps/web/src/gallery/specimen/*`）与真实生产界面**同时做严格的全屏审美与交互诊断，找出当前样板自身及设计契约还不够精致的根因，在 `/_gallery` 针对核心签名场景完成高标准设计重塑探索并经用户真机全屏拍板，确立升级版视觉与交互权威。

## 范围内

- **北极星样板与真实渲染双重诊断（`Diagnose`）**：
  - 在隔离浏览器下全屏审视 `/_gallery` 六大北极星场景（`SceneStudyChat`、`SceneCompanionCard`、`SceneEmptyOptionC`、`SceneNeighborBench`、`ScenePrecisionWorkbench`、`SceneSettings` 及 `UiCrateExhibit`）与真实运行页面（涵盖 `Ember` / `Grove` / `Ocean` 浅色与纯黑暗黑松绿、宽窄视口、真实长中英文与多状态数据）；
  - 逐项拆出当前样板与契约不够到位的具体症结：空间留白与视觉呼吸感、中英混排字重/行高/字号阶梯对比、表面层级与 `1px` 边界光学细腻度、毛玻璃浮岛（Composer / 伴侣小卡 / 收件匣 / `BotConfigModal`）的通透感与阴影克制度、顶栏/凹弧页签/通讯录三层状态的几何精致度、去 AI 味的控件比例与微交互阻尼。
- **关键签名表面高标准重塑对照（`Explore`）**：
  - 针对诊断确认还不够好的北极星核心表面（主书房对话+Composer+分支轨道、左栏通讯录+顶栏+伴侣/收件匣浮卡、精密工作台凹弧页签+Git/Diff、**以及当前体验极差的「模型提供商登录/API Key/自定义端点配置」与设置/配置浮窗**），在 `/_gallery` 按明确的功能与美学差异轴给出高完成度全尺寸候选方案（同内容、同状态、同视口可直接切换对照，绝不只换颜色凑数）；
  - 保持已锁定的产品铁律（D01–D33：三种切换分离、零唤醒浏览、三层注意力不打焦虑红点、Worker 身份分离、无项目零 ADE 仪式）。
- **用户全屏拍板与唯一契约收敛**：
  - 交用户全屏审阅并拍板选定方向；将确认的新字阶/间距/光学 Token/组件工艺规则写回唯一的 `DESIGN.md`（若涉容器几何微调则同步 `space-architecture.md`），并将具体落地项分解更新至 `FE-07`（底座）、`FE-08`（真组件北极星）、`FE-09`（模型连接体验）及 `FE-13`–`FE-18`（各页面收口）。

## 范围外

- 在用户拍板新方向前盲目铺开全站 480 个业务域文件的样式修改。
- 引入第二套设计文档、外部重型 UI 框架或违背本地桌面工具定位的营销页花哨装饰。

## 写入范围

`apps/web/src/gallery/`（探索对照候选）、`.do-it/ui-ux/{DESIGN.md,space-architecture.md}`（拍板后更新唯一权威）及 `.do-it/plans/frontend/` 下游卡片精修清单。

## 关键源码事实

- 当前 `apps/web/src/gallery/` 共 47 文件 / 10,736 行，其中 `specimen/*` 既有审美细节仍待拔高的问题，又存在手写平行 mock CSS（`specimen.css`、`specimen/composer/composer.css`、`specimen/workbench/workbench.css`）与生产组件脱节的问题（后者在拍板后由 `FE-07` + `FE-08` 彻底同源化）。

## 验收门禁

- 交付清晰的诊断分析、可在 `/_gallery` 全尺寸交互切换的高完成度升级样板与真实渲染截图对照。
- 经用户明确审阅拍板后，升级规则完整落入 `DESIGN.md`，淘汰的临时探索分支标记待 `FE-08` 收敛清理；文档链接与 `git diff` 校验无误后删卡。

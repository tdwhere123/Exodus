# UI 视觉与版式首轮基线精修（Waves 1–3）

**状态：静态版式与视觉层级基线已验收归档（2026-11-21；主线提交 `488daa8`、`070141f`、`90288d7`，91 文件 / 510 测试通过）。**

## 1. 已收口基线范围

- **Wave 1 + 2 主工作区静态结构精修（`488daa8`）**：Mint Mist 五级留白与柔和对比、缩小为 `15px` 的 `Exodus` 字标、无框英雄光球、`bencho:seek` 内联搜索与 `bencho:liq-create` 创建面板、Dots 悬浮顶栏与无分割线伴侣栏双态、纸质高光 SolidGlass Composer、去框富组件与 Google A2UI 1.0 目录映射、T3 Code 风格五页签右侧工作台壳层（含 `>=440px` 中栏防挤压上限与最大化覆盖）。
- **Opus 5.5 轨道 / 预览 / 平级液态光球 / 整数排版精修（`070141f`）**：静息态仅显示当前前台主干（`18px` 防粘连节距）、左挂 Fork 切点与右侧并行虚线后台 Worker 车道（仅在确认 `completed` 时汇回）、单栏轻盈画布预览与内联卡片联动折叠、伴侣栏与悬浮顶栏共享的 `LiquidPeerStage` 阶梯液态光球展开（`56px → 38px → 28px` + SVG metaball 桥）、全量离线字体校验与 6 级整数排版阶梯（`15px / 1.78`）。
- **Wave 3 静态路由全画布与个人中心 / 设置 / 导入版式精修（`90288d7`）**：静态路由自动收起右侧 IDE 面板释放完整画布、个人中心四页签（自适应 KPI、12 月份沉凹热力图、去框财务账单与真实占比微条、确定性 `640×420` 一跳记忆图谱与悬停纸签关系标签、雕塑感服务商卡片）、Apple/Linear 风格 `820px` 设置页（三步水平导入流与霞鹜文楷滑动开关）以及窄屏五页签 IDE 顶栏自适应。

## 2. 未覆盖缺口（移交 Phase 2 活动卡闭环）

本轮基线主要解决了静态版式、字体与 `#mode=mock` 预览态视觉一致性；以下决定真实产品成色的两大核心维度移交 Phase 2 活动卡并行攻坚：

1. **前后端全链路真接线缺口（移交 [`E09`](../E09-live-session-streaming-workspace-and-ide-wiring.md) 与 [`E04`](../E04-alaya-integration-acl-and-import-pipeline.md)）**：
   - 根路径 `/` 自动进入正式工作台与本地持久化运行入口（`pnpm dev`）；
   - `#mode=live` 下 `exodusTranscript` 的实时流式文本增量、`TurnProcessRow` 真实工具/审批折叠过程、Worker/Fork 实时步骤与伴侣栏 `ConnectorDock` 活跃遥测；
   - `#mode=live` 下右侧五页签工作台（`文件 / 预览 / 更改 / 终端 / PR`）与 Composer `@file` 候选的真实受控路径工作区 RPC；
   - `skillFilterPolicy` 会话运行时过滤生效；
   - `Do-SOUL-Alaya` 真实进程边界桥接、主体/受众交集 ACL、撤权防重放、`Codex CLI` / `Claude Code` 增量脱敏导入以及 `memoryPort` / `importPort` / `UNWIRED_LIFECYCLE_CONSUMERS` 彻底去 Mock。
2. **动态交互物理与有机动效系统缺口（移交 [`E10`](../E10-organic-motion-choreography-and-spatial-craft.md)）**：
   - 伴侣栏开合时的 Bot 光球与身份跨容器 WAAPI FLIP 共享元素飞行，以及定宽 `名称 ⇅ 记忆` 垂直交叉淡换；
   - 长对话右侧比例刻度条（高斯波浪靠近放大 + 拖拽吸附定位）；
   - Composer 发送/空闲/停止同槽弹性形变、等待队列向上弹簧抽屉与数字翻滚、未读角标翻滚、`TurnProcessRow` 弹簧高度折叠与完成勾号描边绘制；
   - 右栏五页签与时间分段的滑动指示块、收起态 `64px` 左栏流体跟随提示胶囊、Room 成员聚焦液态聚簇与 Worker 分裂吸附、浮层/抽屉/路由双向退场编排、薄荷雾微光骨架屏与确认回执柔光。

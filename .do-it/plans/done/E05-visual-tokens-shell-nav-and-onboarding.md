# E05 — 视觉底座（薄荷雾 Token / 光球 / 字体）、三栏壳层、左栏导航与创建/导入引导 UI

**状态：前端阶段已验收归档（2026-11-21；Alaya 真实导入与记忆替真留至晚期 `E04`）。**

## 权威规范与 UI 区域索引

| 职责域 | 权威文档与精确章节 | 拥有关系 |
| --- | --- | --- |
| 壳层、三层权威、创建与左栏 | [`Zone 01`](../../ui-ux/zones/01-shell-and-left-rail.md)（[`§1 骨架`](../../ui-ux/zones/01-shell-and-left-rail.md#1-范围三层事实权威与实体边界) · [`§2 首次与批量创建`](../../ui-ux/zones/01-shell-and-left-rail.md#2-首次创建主-bot-规则与批量创建结果) · [`§3 左栏导航与三徽标`](../../ui-ux/zones/01-shell-and-left-rail.md#3-左栏导航提醒语义与搜索) · [`§4 视觉与油画光球`](../../ui-ux/zones/01-shell-and-left-rail.md#4-视觉与参考组件映射-visual--mit-reference-mapping) · [`§5 实现参考与代码地图`](../../ui-ux/zones/01-shell-and-left-rail.md#5-实现参考与代码上下文附录供子代理一步到位阅读)） | **本卡 UI 最高规范权威**（含 MIT 参考源码、仓库模块地图与 Playwright 契约） |
| 历史导入向导 UI | [`Zone 06 §1`](../../ui-ux/zones/06-profile-memory-and-settings.md#1-历史会话导入与来源管理) · [`§7 实现参考`](../../ui-ux/zones/06-profile-memory-and-settings.md#7-实现参考与代码上下文附录供子代理一步到位阅读) | 三态树表、敏感片段审查与后台批次 UI 合同 |
| 视觉参数与状态外观 | [`visual-spec.md`](../../ui-ux/visual-spec.md)（[`§2 色板`](../../ui-ux/visual-spec.md#2-色彩) · [`§3.2–3.4 油画微缩天象光球`](../../ui-ux/visual-spec.md#32-光球结构2026-11-20-确认修订无卡通眼睛改用球内微缩天象) · [`§3.3 光球状态`](../../ui-ux/visual-spec.md#33-光球状态微缩天象映射) · [`§4 字体`](../../ui-ux/visual-spec.md#4-字体) · [`§8 状态外观`](../../ui-ux/visual-spec.md#8-状态外观)） | 视觉落地最高权威（`e05-staging` `e2932fa` 锁定造型） |
| 分域状态与执行总纲 | [`core-architecture.md §3.1`](../../specs/core-architecture.md#31-分域状态合同) · [`README.md`](../README.md) | 消费 `E00` `ExodusDataPort`/`DataSource`、`E01` 创建回执/`ModelReadiness`/`BotLifecycle`、`E04` `MemoryProcessing`/`MemoryFormationResult` |

---

## 1. 目标、范围与防走偏红线

- **目标与拥有路径：** 在 `DSH Client UI`（`packages/native-client/src/client/` 的 `theme/`、`orb/`、`rail/`、`onboarding/`、`import/`、`shell/{app-shell,route-state,panel-resize}`、`data/` 与 `preview/`）落地薄荷雾语义 Token、OFL 打包字体、油画微缩天象光球、无 Dashboard 三栏响应式壳层与路由恢复、左栏导航、首次/日常/批量创建流及历史会话导入向导 UI。
- **严禁越界（Out-of-Scope）：**
  - 不另起平行前端栈，不恢复旧「纸与光」视觉稿、手写纸纹胶带或独立开机 Dashboard。
  - **MIT 忠实移植 / Leibox 零复制：** `UI-Vault` MIT 组件保留几何比例与动效物理、重绘为 Mint Mist 并入 `NOTICE`；**Leibox 无分发授权，严禁复制代码/素材/GSAP**；OFL 四套字体与 Lucide `1.5px` 图标完整登记 `NOTICE`。
  - **创建与就绪诚实分离：** 首次创建仅要名称/头像（严禁索要 System Prompt/职业模板）；无可用模型时允许保存未就绪配置并引导连接，**严禁显示可聊态、伪造回复或因连接失败重复建 Bot**。
  - **导入向导仅存草稿：** 扫描默认勾选不自动提交 Alaya，筛选/折叠不篡改已选集合，关闭向导≠取消后台批次。
  - **三类徽标与分域状态分离：** 未读正式消息、待处理、工作待查看各自消费独立真实投影；工具进度/流式 token/自发消息不增未读、不触发左栏乱跳；光球与状态外观为多域事实组合投影（不是单一运行枚举）。

---

## 2. 分步可执行切片（Deliverables）

详细视觉数值、光球 7 态微缩天象、三栏尺寸与参考代码地图均直接遵循 [`Zone 01 §4–5`](../../ui-ux/zones/01-shell-and-left-rail.md#4-视觉与参考组件映射-visual--mit-reference-mapping) 与 [`Zone 06 §1, §7`](../../ui-ux/zones/06-profile-memory-and-settings.md#1-历史会话导入与来源管理)：

1. **切片 5.1 — 语义 Token、OFL 字体子集与无障碍动效基线：** 注入 Mint Mist `--ex-*` 变量（浅色唯一主题、零裸色值）、圆角/间距/唯一浮层阴影、焦点环、`tabular-nums` 与 `prefers-reduced-motion` 全局钩子；核验并写入字体/图标 `NOTICE`。
2. **切片 5.2 — `BotOrb`、`WorkerOrb` 与 `RoomOrbCluster` 及多尺寸校准：** 落地 `e2932fa` 锁定油画微缩天象光球（10 避绿身份色、确定性种子、尺寸断点、7 种微缩天象投影、零卡通眼、圆形照片裁切器、不可见自动停帧）及 `preview/state-gallery.tsx` 校准页。
3. **切片 5.3 — 三栏响应式壳层与左栏身份导航：** 实现顶部固定 `40px` 主 `Bot`、`Room`/`Bot` 分区（原文截断无模型摘要）、三类独立徽标、悬停冻结 FLIP 重排、`64px` 窄栏折叠与旁侧浮层、底部个人中心与设置入口、跨会话搜索（Esc 回收焦点与检索上下文保持）及刷新路由/锚点/草稿恢复。
4. **切片 5.4 — 首次创建引导、日常新增与主 `Bot` 批量创建结果卡：** 复用 `DSH` 现有 Provider 连接流完成首 `Bot` 创建及可跳过首次导入引导；日常新增自动选最大色相距离并明示继承模型；单条正式消息内多 `Bot` 创建结果卡（重叠头像组展开 + 单项失败独立重试）。
5. **切片 5.5 — 历史会话导入向导与后台批次进度视图：** `Codex CLI`/`Claude Code` 只读目录授权与手动文件选择、项目分组三态树表（筛选/折叠保选中、区分「已导入·无变化」与「需确认」）、敏感片段遮盖预览与冻结受权 `Bot` 确认页，以及设置内可离开续看的后台批次详情（并列解析数/提交数/形成数与合法 `0` 记忆）。

---

## 3. 未核上游接线点（`NOT_VERIFIED`）

- 详列于 [`Zone 01 §6`](../../ui-ux/zones/01-shell-and-left-rail.md#6-未接通--待核边界-unwired--not_verified)（主 Bot 直接创建 RPC 联调、按 `(messageId, contentVersion)` 已读水位同步、锁定版 DSH Client UI 左栏 Slot 覆盖点）与 [`Zone 06 §8`](../../ui-ux/zones/06-profile-memory-and-settings.md#8-未接通--待核边界-unwired--not_verified)（真实 Alaya 导入批次与撤权闭环）。

---

## 4. 验证门禁与完成判据（Done means）

**前端阶段完成（frontend phase complete）：** `5.1`–`5.5` 的视图/交互、刷新/失败/恢复与下方检查全过；已就绪 `E01`/DSH 接口接真，导入/记忆缺口仅走同一 `ExodusDataPort` 的显式 `mock_unwired` 合成夹具（未连接时不可执行扫描/提交，不读真实用户数据，不把模拟零记忆当 Alaya 已完成）。`5.5` 真实导入/脱敏/批次恢复替真留至全部前端阶段完成后的 [`E04 4.4 / 4.6`](../E04-alaya-integration-acl-and-import-pipeline.md#3-分步可执行切片)，当前不标已满足。

- **适配器纪律：** 组件零私有硬编码假业务状态，界面醒目展示 `mock_unwired`；真实接口就绪按同端口逐项替真并验证真实边界，不以 Mock 证明集成正确。
- **视觉与无障碍门禁（`packages/native-chain/tests/workspace-shell.spec.ts` + `pnpm build && TMPDIR=/tmp pnpm check`）：** 对比度、仅 `400/500/600` 字重、零中文斜体、字号 `≥12px`、热区（桌面 `≥32×32` / 触控 `≥44×44`）、全键盘 Tab/Esc 焦点环回收、`prefers-reduced-motion`（`≤150ms` 透明度、光球静止）、零外部请求与零横向溢出（`1440×900` / `860×700` / `390×844`）全过。
- **分域与恢复回归：** 处理完成+零记忆、已提交形成结果未知、模型不可用+历史已完成、Mock+模拟 running 均正确组合；创建回执丢失不重复建 Bot；归档/删除后旧路由恢复重新核权并提供合法返回入口。
- **关键交互回归：** ① 悬停左栏某行时后台新消息到达不导致指针下行跳走；② 无可用模型时新建 `Bot` 落未就绪态且不可伪发消息；③ 导入向导筛选/折叠不串改已勾选集合，关闭弹窗不取消已提交批次。
- **前端阶段盲区与 T3 Code（MIT）约束（2026-11-19）：** 多窗口/断线重连按草稿修订绑定稳定 `requestId`，重连先对账再解锁不确定按钮；参考 T3 Code 交互严格限于 DSH Slot 内（禁止引入项目/分支/worktree 任务化工作流），若实质复用代码须锁定来源并在 `NOTICE` 保留 `Copyright (c) 2026 T3 Tools Inc.` 与 MIT 文本。

# Exodus 一期实施计划与编排规则

本文件是执行总表：路线图、卡片状态、依赖、编排规则与卡片模板。产品与技术合同见 [`../specs/`](../specs/)，验收场景见 [acceptance.md](acceptance.md)，一期之后的事项见 [backlog.md](backlog.md)。

## 1. 路线图

1. **后端阶段（`B0–B4 → B4R1 → B4R2 → B4R3 → B14 → B4R4 → B5–B13 → B13R1 → B13R2 → B15–B17`）**：
   - **基座与安全边界（`B0–B4`）**：导入并本机隔离 → Pi-only 收敛 → 领域骨架、事务接纳与投影 → Pi 执行与安全边界 → 人格存储与唯一公共上下文装配。
   - **三步集中减负、核心解耦与全仓包边界重整（`B4R1 → B4R2 → B4R3`）**：分成三张边界清晰、各自独立门禁验证的架构卡——`B4R1` 清空 `marketing`、`triage`、PostHog `telemetry`、`feedback`、企业 `policy`、`LegacyV1` 导入链、`UsageLimitSources` 与退役协议残余；`B4R2` 切断服务端 3 条运行时环依赖，按 ≤800 行短片拆解 `Orchestrator`、`ProjectionStore`、`provider-pi/adapter`、`mcp`、`ws`，建立 12 级无环 `orchestration-v2/` 目录与服务端顶层归拢，落地 AST 级 `pnpm check:structure` 守卫与棘轮，并并行推进无冲突的上游文档/技能/CI 改造清扫；`B4R3` 在 `B4R2` 稳定后切断 `source-control-*`/`onepassword` 对 `provider-core` 的跨包泄漏，物理重整 `packages/contracts` 与 `packages/shared` 目录并切开 `orchestrationV2`/`rpc` 高冲突接缝，完成剩余上游发布/社区杂项清扫与棘轮收紧，随后按最终真实路径刷新 `B5–B14`。
   - **静默窗口 Exodus 品牌与命名统一（`B14`，已完成）**：在 `B4R3` 后零并行分支窗口一次性完成全仓包名切换为 `@exodus/*`、`@exodus/server`/`@exodus/relay`、MCP Server/前缀/38 项暴露工具名、Prompt 标签与内部运行时环境变量收口为 `EXODUS_*`、工作区固定 Pi `1.6.0`（零 `~/.pi` 依赖）与四受保护宿主目录防护，并在 `pnpm check:structure` 锁死防回流（仅依法保留 MIT `LICENSE`/`NOTICE`、`t3ThreadId`、原生桥接类名与 Connect 线协议白名单）。
   - **历史包袱彻底清零（`B4R4`，前置轻装上阵）**：预发布阶段**零历史兼容负担**——在 `B5` 开工前一次性将 113 个历史 SQLite 迁移前置压平为 2–3 份按域划分的基线建表文件并删除僵尸表与 V2 预览升级垫片、清零残留非 Pi/多 provider/Composer 兼容分支、清理无活消费者的旧升级器/历史启动器垫片、彻底删除原冻结参考模块 `guest`/`mcpApps`/`AgentSessionScanner`，同时完好保留 [backlog.md §1.1](backlog.md#11-核心保留并演进的能力域) 的有用外围能力包。
   - **业务实现、核心算法主动重构与零兼容替代（`B5–B12`）**：在纯净轻装基线上实现 Bot/Main（无项目彻底去 ADE 化）、执行段与 Pi 空闲压缩、Room、Worker、严格 Fork、三层富内容与正式来源受众扩展、独立于 Bot 的通用环境观察解耦与受控执行/工具渐进披露（`B12`）、生命周期与恢复（`B11`）。**重构重组期原则**：每张卡动工前先审视所涉核心算法与旧依赖，能直接简化重写的不在 T3 旧壳上打补丁，直接删除被替代的旧分支与旧测试，并顺手清扫触及模块残留 T3 文案。
   - **全局架构审计、核心算法收尾优化与后端终验封板（`B13`，已完成）**：等后端核心骨架全部跑通后，执行一次跨模块全局架构/简洁度双评审审计、回看并优化需要二次精炼的核心算法与零 T3 回流复审，再在**同一最终候选 SHA** 上完成调试检查条、隔离并存启动、真实 Pi 全旅程 E2E 与全仓串行终验门禁，封板后端阶段（历史封板代码 `1d8bf10d`）。
   - **规范协议重整、三段式环境真相架构、统一拓扑与扩展基座（`B13R1`、`B13R2` 已完成）**：在 `B15`/`B16`/`F0R` 之前执行两张顺序架构卡，不背历史兼容包袱——`B13R1` 落地全类型化命令目录与单入口人类写边界、领域 RPC 分组（清除 249-RPC 总合并与前缀切割）、§5 `ResourceRef`、细腰端口包 `packages/observation-core` 与外部连接器（`packages/connectors/*`）/本机传感（`host/perception/`）/纯环境事实层（`observation/`）三段解耦、三条反向依赖切断与二期 Alaya/MCP/Provider 扩展接缝；`B13R2` 撤掉三层 `apps/web/src/{ui,shell,space,domains,gallery}/` 产品壳并按 12+2 个统一领域前缀重整 `contracts`/`client-runtime`/`server` 及 `test/` 镜像、拆解核心多权威单体与 113 文件 `client-runtime/src/state/`、清理驱动归属，并升级 `check-repository-structure.mjs` 以全覆盖 11 级服务端 DAG 与递归允许前缀锁死架构。
   - **前端设计引出的后端回补（`B15–B17`）**：`B15` 落地 Worker 与 Bot 身份分离后的派发、完成回报、提问路由、准入阻塞审批与 Automation 报告送达；`B16` 新增会话阅读游标；`B17` 在 `F1i` 移除前端使用方后退役原生编程线程遗留路径。
2. **前端阶段（`F0 → F0R1 → F0R2 → F0R3 → F1a–F1i → F2`）**：F0 定稿以 Space 为基础的产品架构、信息架构、议题 B–E 与 [DESIGN.md](../ui-ux/DESIGN.md)（浅色默认 `Ember` 暖纸 + 可选 `Grove / Ocean` + 纯黑暗黑松绿强调、Phosphor 图标、T3 液态毛玻璃 Composer 与悬浮毛玻璃伴侣小卡、`kokonut:ai-branches` 进化版分支轨道、Open Vetta 外展凹弧连接右栏、空态方案 C、12 位邻居双构图，[ui-ux](../ui-ux/README.md)、[space-architecture](../ui-ux/space-architecture.md)）；`F0R1` 先搭纯净工程骨架、装 `motion`/`@phosphor-icons/react`、落盘 12 邻居去边 WebP 与中文字体切片、建独立 `ui/tokens.css` 与五态画廊并清删纯包袱（保旧 T3 页面可拉起）；`F0R2` 全面拆洗 T3 四大积木箱入 `apps/web/src/{ui,shell,space,domains,gallery}/`、立住 `InteractionTarget`/草稿权威并落地前端结构守卫（保旧 T3 页面与测试不破）；`F0R3` 由 `Opus 5.5` 在零读旧巨石代码的干净舞台上统一 `ui/` 皮肤、精雕四大招牌件并在真实 Vite 路由产出高保真北极星样板由用户实机拍板；随后 `F1a–F1h` 按能力域乐高组装、`F1i` 切换默认外壳并整包删除 6 大 T3 巨石与旧 `components/ui/`、`B17` 退役后端原生编程线程、`F2` 完成全站视觉精修与全局审计封板。
3. **二期及远期**：Alaya 多模态关联记忆、Exodus Connect 自有部署与移动端重塑、外部程序化资源/设备/世界接口，见 [backlog.md](backlog.md)。

## 2. 卡片总表

状态取值：`planned` / `in_progress` / `in_review` / `done` / `blocked`。完成时在卡片“完成记录”写提交与验证结果，并更新本表。

| 卡                                                                         | 名称                                                                                           | 状态        | 依赖                               | 实现（分片配比）                                                                             | 评审                                            |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------- | ---------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [B0](backend/B0-repo-import-and-isolation.md)                              | 仓库导入与本机隔离                                                                             | done        | —                                  | Grok + Sol 收尾                                                                              | 协调者检查                                      |
| [B1](backend/B1-pi-only-runtime.md)                                        | 只保留 Pi                                                                                      | done        | B0                                 | 3×Grok + Sol → Grok 收口                                                                     | Neon                                            |
| [B2](backend/B2-domain-skeleton-and-admission.md)                          | 领域骨架、接纳与投影                                                                           | done        | B0                                 | Sol 基座 → Sol + Grok                                                                        | 双评审                                          |
| [B3](backend/B3-execution-boundary.md)                                     | Pi 执行边界：冻结、工具上限、发送屏障、准入                                                    | done        | B1, B2                             | 2×Sol + Grok → Sol 收口                                                                      | 双评审                                          |
| [B4](backend/B4-persona.md)                                                | 人格与上下文装配                                                                               | done        | B2, B3                             | Grok + Sol → Grok 收口                                                                       | Astra                                           |
| [B4R1](backend/B4R1-dead-module-and-legacy-purge.md)                       | 无价值外围模块清除、历史兼容退役与边缘隔离                                                     | done        | B1, B2, B3, B4                     | Grok + Sol（单能力自绿短片）                                                                 | 双评审                                          |
| [B4R2](backend/B4R2-core-decomposition-and-layout.md)                      | 服务端五大宿主拆解、12 级无环目录拓扑与 AST 结构守卫                                           | done        | B4R1                               | Sol + AGY1/2 Hydrogen + Grok（多车道并行短片 → WS → 纯移动 → 守卫）                          | 双评审                                          |
| [B4R3](backend/B4R3-monorepo-packages-and-root-cleanup.md)                 | `contracts`/`shared` 分域重整、跨包泄漏修复与全仓清扫                                          | done        | B4R2                               | AGY1 Hydrogen + Grok + Sol（包边界切缝 + 物理分域 + 上游收口）                               | 双评审                                          |
| [B14](backend/B14-exodus-naming-unification.md)                            | Exodus 引擎包名、运行时、MCP 与环境变量命名统一                                                | done        | B4R3                               | Grok（Codemod/外围）+ AGY2→AGY1 Hydrogen + Sol（协议族串行/修复）→ Grok 收口                 | 双评审                                          |
| [B4R4](backend/B4R4-legacy-baggage-purge-and-migration-squash.md)          | 历史包袱清零、SQLite 迁移前置压平与冻结边缘清理                                                | done        | B14                                | Sol（DDL 压平）+ Grok（非 Pi/升级垫片）+ AGY2 Hydrogen（三片清理）                           | 协调者核验 + Astra DDL 定点快检 APPROVE         |
| [B5](backend/B5-bot-and-main.md)                                           | Bot、无项目去 ADE 化与 Main 发送/队列/停止                                                     | done        | B3, B4, B4R2, B4R3, B14, B4R4      | Sol（核心队列/屏障/MCP）+ AGY2/AGY1 Hydrogen（Bot/Main/去 ADE）                              | Astra 单评审一轮 + 8 P1 实测收口                |
| [B6](backend/B6-segments-and-continuity.md)                                | 执行段、Pi 空闲压缩、交接与轨道投影                                                            | done        | B5                                 | Sol + AGY1 Hydrogen（五片 + 2 项红线修复）                                                   | Neon 单评审一轮 + 2 P0/P1 实测收口              |
| [B7](backend/B7-room.md)                                                   | Room 协作、路由与正式历史装配                                                                  | done        | B6, B8                             | AGY1 Hydrogen + Sol（六片 + 12 项红线修复）                                                  | Astra 单评审一轮 + 12 P1 实测收口               |
| [B8](backend/B8-worker.md)                                                 | Worker、子执行解耦与完成零唤醒                                                                 | done        | B5                                 | AGY1 Hydrogen + Sol（四片 + 9 项红线修复）                                                   | Astra 单评审一轮 + 9 P0/P1 实测收口             |
| [B9](backend/B9-fork.md)                                                   | 严格原生 Fork 与带摘要续接                                                                     | done        | B6, B8                             | Sol + AGY1 Hydrogen（三片 + 4 项红线修复）                                                   | Neon 单评审一轮 + 4 P0/P1 实测收口              |
| [B10](backend/B10-rich-content-and-artifacts.md)                           | 富内容、产物与三层能力解耦（一）                                                               | done        | B5, B7                             | Sol + AGY1 Hydrogen + Grok（四片 + 10 项红线修复）                                           | Astra 单评审一轮 + 10 P1 实测收口               |
| [B11](backend/B11-lifecycle-and-recovery.md)                               | 生命周期、屏障与恢复收敛                                                                       | done        | B5–B10, B12                        | AGY1 Hydrogen + Sol（五片 + 6 项红线修复）                                                   | Astra 单评审一轮 + 6 P1 实测收口                |
| [B12](backend/B12-inherited-features-bot-ownership.md)                     | 环境观察解耦、继承能力收口与工具渐进披露                                                       | done        | B5, B7, B8（`a/b/e` 依赖 `B10a1`） | Sol + AGY1 Hydrogen + Grok（九片 + 4 项红线修复）                                            | Neon 单评审一轮 + 4 P1 实测收口                 |
| [B13](backend/B13-backend-acceptance.md)                                   | 全局架构审计、算法收尾优化与后端整体验收                                                       | done        | B0–B4, B4R1–4, B14, B5–B12         | 双评审总审 → Sol/AGY2→AGY1 Hydrogen/Grok 收敛 → 同一最终 SHA 全旅程终验                      | 双评审（Astra + Neon）+ 协调者 + 全量门禁       |
| [B13R1](backend/B13R1-protocol-environment-and-extension-seams.md)         | 规范协议重整、环境感知吸收与可扩展接缝                                                         | done        | B13                                | AGY2 Hydrogen（优先）+ Sol（四波顺序推进）                                                   | Astra 单评审一轮                                |
| [B13R2](backend/B13R2-domain-topology-decomposition-and-structure-lock.md) | 三层统一领域拓扑、核心单体拆解与全仓结构守卫锁死                                               | done        | B13R1                              | Grok（纯搬迁）+ Sol + AGY2/AGY1 Hydrogen（拆解与守卫）                                       | 双评审（Astra + Neon）+ 串行终验                |
| [B15](backend/B15-worker-dispatch-semantics.md)                            | Worker 派发、回报、提问路由、准入审批与报告送达                                                | done        | B13R2                              | AGY2 Hydrogen + Sol + AGY1 Hydrogen + Grok（`d4e219ec`）                                     | Astra 单评审一轮 + 17 P0/P1 实测收口            |
| [B16](backend/B16-conversation-read-cursor.md)                             | 会话阅读游标                                                                                   | done        | B13R2                              | AGY2 Hydrogen（两片 + 评审收口）                                                             | Neon 单评审一轮 + 4 P0/P1 实测收口              |
| [B17](backend/B17-native-coding-thread-retirement.md)                      | 原生编程线程临时遗留路径退役                                                                   | planned     | F1i                                | Grok                                                                                         | 协调者自检 + Neon 定点快检                      |
| [F0](frontend/F0-frontend-design.md)                                       | 前端产品架构、信息架构与设计契约                                                               | done        | —                                  | 协调者 + 用户                                                                                | Neon 单评审一轮 + 4 P1 / 5 P2 收口              |
| [F0R1](frontend/F0R1-space-and-visual-foundation.md)                       | 空间骨架、依赖/素材/字体底座、五态画廊与包袱清理                                               | done        | F0, B13R2                          | Sol（布局验证 + 14 项评审修复）+ AGY2/1 Hydrogen xhigh/high（`3a1a179a`）                    | Astra high 单评审一轮 + 2 P0 / 9 P1 / 3 P2 收口 |
| [F0R2](frontend/F0R2-interaction-and-core-extraction.md)                   | 4 组好积木全面拆洗、交互目标权威与前端结构守卫                                                 | done        | F0R1                               | Sol + AGY1 Hydrogen xhigh（6 片 + 2 P0 / 8 P1 两段收口，`30425d0f`）                         | Astra high 单评审一轮 + 2 P0 / 8 P1 收口        |
| [F0R3](frontend/F0R3-visual-north-star-and-ui-primitives.md)               | `ui/` 皮肤定标、可复用精雕组件下沉（字标/吸附空间/Git·Diff/伴侣卡/设置与个人中心）与北极星样板 | in_progress | F0R2                               | **AGY1 Opus 5.5 high** + Sol/Hydrogen（Wave 1–2 完成 `a865ac03`；Wave 3–4 `F0R3c/d` 执行中） | Neon high（真机看图）+ **用户全屏拍板**         |
| [F1a](frontend/F1a-relations-and-identity.md)                              | 关系与身份：通讯录、Presence、头像、伴侣卡（含自动化接线）、首次启动                           | planned     | F0R3, B16                          | Sol + AGY1 Opus 5.5 high（通讯录/伴侣卡接线）+ AGY2/1 Hydrogen xhigh                         | Neon high（语义 + 交叉看图）                    |
| [F1b](frontend/F1b-conversation-timeline.md)                               | 会话时间线、进化版智能分支轨道与长历史导航                                                     | planned     | F0R3, F1a, B16                     | Sol + AGY1 Opus 5.5 high（分支轨道/阅读节奏）+ AGY2/1 Hydrogen xhigh                         | Neon high（语义 + 交叉看图）                    |
| [F1c](frontend/F1c-composer-and-target.md)                                 | 液态毛玻璃 Composer：独立交互能力、发送、队列与停止                                            | planned     | F0R3                               | Sol + AGY2/1 Hydrogen xhigh                                                                  | Astra high + AGY1 Opus 5.5 high（轻看图）       |
| [F1d](frontend/F1d-rich-content.md)                                        | 三层富内容渲染                                                                                 | planned     | F1b                                | AGY2/1 Hydrogen xhigh                                                                        | AGY1 Opus 5.5 high（轻看图，回退 Neon）         |
| [F1e](frontend/F1e-room-and-fork.md)                                       | Room 与 Fork                                                                                   | planned     | F1b, F1c                           | Sol + AGY2/1 Hydrogen xhigh                                                                  | Astra high + AGY1 Opus 5.5 high（轻看图）       |
| [F1f](frontend/F1f-work-and-attention.md)                                  | 待处理、右上统一收件匣、后台工作、动态与全局自动化/订阅                                        | planned     | F1b, F1c, F1d, B15                 | Sol + AGY2/1 Hydrogen xhigh                                                                  | Astra high + Neon high（看图）                  |
| [F1g](frontend/F1g-professional-workbench.md)                              | 专业工作台：凹弧连接右栏、文件、Cursor Diff、Open Vetta 模式 Git、终端与编辑                   | planned     | F0R3, F1c                          | Sol + AGY2/1 Hydrogen xhigh                                                                  | Neon high（宽窄屏看图 + 语义）                  |
| [F1h](frontend/F1h-settings-spaces-and-secondary.md)                       | 去 AI 味设置覆盖层、真实空间与液体吸附管理、命令面板与 D24 次级入口                            | planned     | F0R3, F1a                          | AGY2/1 Hydrogen xhigh + Hydrogen high（常规设置迁移）                                        | Neon high（语义 + 看图）                        |
| [F1i](frontend/F1i-shell-cutover-and-legacy-removal.md)                    | 默认外壳切换与旧 ADE 外壳及 `components/ui/` 整包删除                                          | planned     | F1a–F1h                            | AGY2/1 Hydrogen xhigh（切换）+ Hydrogen high（纯删除与门禁）                                 | Neon high（删净核对）                           |
| [F2](frontend/F2-polish-and-frontend-audit.md)                             | 视觉精修、素材终校与前端全局审计封板                                                           | planned     | F1i, B17, `DESIGN.md` 与素材终稿   | AGY1 Opus 5.5 high（精修）→ 双评审 → AGY2/1 Hydrogen high 串行全量门禁                       | 双评审（Astra xhigh + Neon high 看图）          |

## 3. 依赖、并行车道与单切片粒度预算

```text
B0 ─────────────────┬─→ B1 ─┬─→ B3 ─┬─→ B4 ─→ B4R1 ─→ B4R2 ─→ B4R3 ─→ B14 ─→ B4R4 ─→ B5 ─┬─→ B6 ─┬─→ B7
                    └─→ B2 ─┴───────┘                                                    └─→ B8 ─┴─→ B9
                                                                                         B5 + B7 ──────→ B10（`a1` 先解锁 `B12a/b`）─┐
                                                                                         B5 + B7 + B8 ─→ B12c/d ──→ B12a/b ──────────┴─→ B12e
                                                                                         B5–B10 + B12 ──────────────→ B11
                                                                                         B0–B12 + B14 + B4R4 ───────→ B13 → B13R1 → B13R2
                                                                                         B13R2 ─┬─→ B15 ────────────────────────────┐
                                                                                                └─→ B16（F1a 未读）                  │
F0（定稿）+ B13R2 ─→ F0R1（骨架/底座）─→ F0R2（4组拆积木+守卫）─→ F0R3（Opus 5.5 风格立标 + 用户拍板）─┬─→ F1a ─┬─→ F1b ─┬─→ F1d ─┐
                                                                                                           │        └─→ F1h  └────────┼─→ F1f ←── B15
                                                                                                           ├─→ F1c ─────────┬─→ F1e   │
                                                                                                           │                └─→ F1g   │
                                                                                                           └─────── F1a–F1h ──────────┴─→ F1i ─→ B17 ─→ F2
```

- **前端“先拆积木保旧页 → 再由 Opus 零读旧码立风格”纪律**：`F0` 已完成议题 B–E 与 [DESIGN.md](../ui-ux/DESIGN.md)（`Ember` 暖纸默认 / `Grove` / `Ocean` + 纯黑松绿、Phosphor 图标、T3 毛玻璃 Composer 与悬浮伴侣小卡、`kokonut:ai-branches` 进化版分支轨道、Open Vetta 外展凹弧连接右栏、空态方案 C）；`F0R1` + `F0R2` 由工程模型（Sol + Hydrogen）搭建纯净隔离舞台、装好依赖/字体/WebP 并系统拆洗 4 组好积木入 `apps/web/src/{ui,shell,space,domains,gallery}/`（全程确保旧 T3 页面照常拉起）；随后 **`F0R3` 由 `Opus 5.5` 零读旧巨石代码，专注统一 `ui/` 皮肤并精雕高保真北极星样板，经用户真机全屏拍板**后再放开 `F1a–F1h` 乐高拼装与每卡看图验收。

- **单切片时长与变更预算（防长跑失控与评审返工）**：
  - 单个语义实现切片按 **15–25 分钟编码、≤30 分钟拿到定向检查结果**规划；需人工理解的有效语义增删目标 **≤800 行，超过 1,200 行或同时横跨两个复杂子系统必须在卡前再切薄**。
  - **独立自绿铁律**：每个切片必须在自身 worktree 内独立通过受影响包的 `typecheck`、局部 `lint` 与定向测试后才算完成；严禁规划“A 片删模块导致不编译、等合流片去修”的半成品任务。纯目录搬迁、纯清理删减或确定性脚本 codemod 不受行数限制，但必须**单独纯机械提交**、零语义改动混杂。
- **表与合同先行规则**：若同一张卡的业务实现切片依赖新 SQLite 表与新合同 Schema（如 `B7`），必须将“迁移 + 合同 + 基础存储”作为轻快的先行基座波次先合流，再并行展开各业务切片，禁止同波次切片盲猜未落地的表结构。
- **并行度、高并发扇出与跨卡共享文件单写者**：
  - 编码阶段不设固定 4 个并行上限：只要各 worktree 切片的**完整变更集（含测试与调用方改写）严格互斥**且不争抢共享单写者文件，即可扇出 5–8+ 切片并发推进。
  - 跨卡/跨车道并行推进时，以下**共享注册文件**在同一时刻只能由协调者指定**唯一单写者**（或在各自合流到 `main` 时顺序领取编号/注册，绝不两个分支同时改）：SQLite `Migrations.ts` 迁移编号注册、Exodus 合同根与联合体文件、服务端 `runtimeLayer.ts`/`server.ts`、WS 总路由挂载入口、MCP 声明式 toolkit 总表入口、`apps/web/src/space/` 视图注册表、`apps/web/src/routes/routeTree.gen.ts`、`apps/web/src/ui/tokens.css`、根与各包 `package.json`/`pnpm-lock.yaml`、各包 `exports` 映射、`scripts/ci/check-changed.ts`、`scripts/ci/repository-structure-policy.json` 与 `docs/handbook/fork-baseline.md`。
- **本机内存纪律（WSL2 ~11 GB，共享 1 个重型执行槽位）**：5–8 个编码 worktree 可并发改码，但**同一时刻最多只允许 1 个重型 `effect-tsgo` / 集成测试 / 构建 / Knip 槽位**，严禁在多个 worktree 同时跑根全量 `pnpm test` / `pnpm typecheck` / `pnpm build` / `knip:check`；每个并行切片只跑本切片受影响包/文件的定向测试（`vp test run <files>` 或 `--maxWorkers 1/2`）与局部检查。
- **前置 `B14` + `B4R4` 纯净轻装基线**：`B14` 已完成全仓 `@exodus/*`、MCP 与 `EXODUS_*` 命名统一并锁死防回流，`B4R4` 在 `B5` 前进一步清空 113 历史迁移、非 Pi/旧升级兼容与冻结边缘模块；后续 `B5–B12` 顺手清扫触及模块的残留 T3 文案，同时保留有用外围包编译通过而不拖累日常迭代节奏。

## 4. 编排规则

### 4.1 角色与模型

| 角色           | 模型与调用                                                                                                                                                                                 | 职责                                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 协调者         | 由用户指定                                                                                                                                                                                 | 每卡开工前执行 Pre-flight 拆解（含核心算法与旧依赖处置确认）、拓扑与粒度把关，扇出互斥自绿切片，管控共享单写者与内存槽位，**拥有评审严重度定级、去重、延期与常规修复收口权**，维护卡片、总表与台账。 |
| 复杂核心实现   | `codex` · `gpt-6.2-sol` · `reasoningEffort: high`                                                                                                                                          | **最复杂与高难度推理任务**：并发竞态、锁顺序、SQLite 单事务/outbox/崩溃对账、安全与隔离边界、Pi 协议/压缩/严格 Fork 核心状态机，以及涉及深层不变量的复杂缺陷修复                                     |
| 常规/结构实现  | **优先 `antigravity_2`（`AGY2`）**· `gemini-4-hydrogen` · `thought_level: xhigh`；`AGY2` 额度耗尽/受限时自动回退 **`antigravity`（`AGY1`）**· `gemini-4-hydrogen` · `thought_level: xhigh` | **中等到复杂的结构化业务实现与多文件修复**：Exodus 领域服务/迁移/合同、跨层业务接线、客户端投影联动、常规评审多文件修复、AST/结构拆解与 `F0R–F2` 前端组件/槽位开发                                   |
| 机械与测试执行 | `grok` · `grok-4.6` · `reasoningEffort: xhigh`                                                                                                                                             | **简单、机械性、确定性或偏等待/跑测试取结果的任务**：确定性 Codemod、纯目录搬迁与死代码/旧兼容清扫、启动脚本/夹具/简单挂载接线，以及 `B13` 里程碑独立全量门禁跑批                                    |
| 评审 A         | `codex` · `gpt-6.2-astra` · `reasoningEffort: high`（`B13` 全局审计 `xhigh`；轻量定点快检 `medium`）                                                                                       | 架构清晰度、算法简洁性、状态单一权威、事务/并发/恢复与安全隔离红线                                                                                                                                   |
| 评审 B         | `antigravity` · `gemini-4-neon` · `thought_level: high`                                                                                                                                    | 产品语义一致性；**Pi/Alaya 式简洁与零兼容反膨胀审查**（揪出多余抽象层、未删净的旧兼容分支、透传微文件与重复逻辑）；合同与投影完备性；真实边界测试有效性                                              |
| 门禁执行       | 常规卡（`B4R4`、`B5–B12`、`F0R1–F1i`）：协调者或切片跑 **3–5 分钟分层快门禁**；里程碑（`B13` / `F2`）：后端独立 `grok` `xhigh`、前端 **`AGY2/1 Hydrogen high`** 串行全量门禁               | 见 `docs/handbook/README.md` 分层门禁定义：日常卡只跑静态快检 + 定向/影响面测试 + 核心红线烟测；全仓测试留里程碑终验执行                                                                             |

**前端阶段（`F0R1–F2`）专用五轨 + 素材分工（因前端含审美与看图验收，且 `grok` 额度紧张、`cursor` 不可自动编排）**：

| 前端轨道                   | 模型与调用                                                                                                                                                                                                                                                | 职责与硬约束                                                                                                                                                                                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **① 审美主笔**             | **`antigravity`（`AGY1`）· `claude-opus-5-5` · `thought_level: high`**；额度耗尽自动回退 **`antigravity_2` / `antigravity` · `gemini-4-neon` · `thought_level: high`**                                                                                    | **`F0R3` 独立 `ui/` 皮肤定标、四大招牌件与高保真北极星样板（零读旧巨石代码，最大化审美产出）**、通讯录/悬浮伴侣卡、进化版智能分支轨道与 `F2` 精修。**硬约束：`cursor` 当前无法由 T3 Code 拉起，严禁排入自动 `delegate_task` 编排**；高价值极小视觉片保持自包含，按需留给用户手动复核。 |
| **② 前端硬状态机**         | **`codex` · `gpt-6.2-sol` · `reasoningEffort: high`**                                                                                                                                                                                                     | 布局引擎 spike 与适配器、InteractionTarget/草稿、Presence/注意力汇总、跨段虚拟滚动与阅读游标、队列暂停竞态、Room 逐收件人终态、文件编辑冲突。                                                                                                                                          |
| **③ 拆积木与业务拼装**     | **优先 `antigravity_2`（`AGY2`）**· `gemini-4-hydrogen` · `thought_level: xhigh`（回退 `AGY1`）                                                                                                                                                           | `F0R1` 骨架/字体/WebP、`F0R2` 4 组好积木系统拆洗（剪断巨石耦合、转为纯 props）、严守 `F0R3` 原语的 `F1` 业务视图/设置/D24 次级视图拼装。                                                                                                                                               |
| **④ 机械删除、守卫与门禁** | **优先 `antigravity_2`（`AGY2`）**· `gemini-4-hydrogen` · `thought_level: high`（回退 `AGY1`）                                                                                                                                                            | 替代 `grok` 承担删包袱、`F1i` 整包删 6 大旧巨石与 `components/ui/`、结构白名单、i18n/knip 收缩与 `F2` 串行全量门禁。                                                                                                                                                                   |
| **⑤ 视觉与代码双轨评审**   | 代码红线：**`codex` · `gpt-6.2-astra` · `reasoningEffort: high`**（`F2` `xhigh`）<br>看图审美 + 语义：**小任务量且非 Opus 主笔优先 `AGY1` · `claude-opus-5-5` (`high`)**；**大任务量 / 多视图 / Opus 主笔交叉回避用 `AGY2/1` · `gemini-4-neon` (`high`)** | **前端评审绝不只看 diff**：须在开发期五态画廊 + 隔离浏览器导出浅色（`Ember` 默认 / `Grove` / `Ocean`）+ 纯黑暗黑（松绿）× 宽/窄屏真实渲染截图做看图挑刺，并与主笔交叉回避自审。                                                                                                        |
| **⑥ 视觉素材制作**         | 协调者维护 `.do-it/tmp/asset-inbox/prompts.md`，用户用网页端 GPT 生成后放入 `asset-inbox/`，共同看图定调再落盘                                                                                                                                            | 透明底 Bot 头像库与空态/欢迎页视觉，设计期产制、运行时零生成。                                                                                                                                                                                                                         |

### 4.2 重构重组期流程：卡前算法/清旧拆解 → 自绿分片 → 单评审一轮红线快检 → 分层快门禁

本阶段本质是**预发布大重构重组**，而非成熟线上系统的保守维护。流程原则是：**高信号、低摩擦、零兼容、绝不陷入多轮评审泥潭**。

1. **卡前算法与清旧拆解（Pre-flight Review，必做）**：
   - 派发前，协调者对照最新 `main` 源码，给所触及的每条继承 T3 路径打上明确三选一标签：**① 本卡替换/直接删除**、**② 保留为有效依赖**、**③ 暂不动/归属明确后续卡或 backlog**。
   - **核心算法前置审视**：凡触及继承 T3 核心引擎/算法的卡（`B5` 队列/插话、`B6` 压缩/长历史窗口、`B8` 子执行汇合、`B9` Fork 切点规划、`B11` 恢复与进程池、`B12` 调度/PR 同步/Workflow/工具暴露），开工前先给用户出 **1 页极简拆解**：明确哪些旧依赖/兼容分支直接砍掉、哪些核心算法当场简化重写、哪些先按最简形态跑通留待后置统一优化。
   - 核实单切片满足 **≤25 分钟目标、≤800–1,200 行语义编辑、独立自绿**。
2. **按波次派发与自绿交付（含同族调用方自扫）**：
   - 用 `delegate_task`（`isolation: "worktree"`）派发互斥切片，写明独占写域、**必须同步删除的旧分支/导出/旧测试**、必读规范章节与独立自绿命令。
   - **提交前同族自扫（实现方负责，协调者合流复核）**：每改一处契约、导出签名、环境变量或权限守卫，必须枚举其全部活调用方（含 `apps/server/dist` 打包入口与 `.github/workflows/*.yml` 内联脚本），跑通“正对照 + 拒访/恢复/隔离”最窄真实边界测试，绝不靠单测 mock 代替真实消费者校验。
3. **波次合流与分层快门禁（3–5 分钟，不跑全仓旧测试）**：
   - 协调者合流后，先在集成候选上跑通 **分层快门禁**（[docs/handbook/README.md](../../docs/handbook/README.md)）：
     - 全局静态快检：`pnpm typecheck`、`pnpm lint`、`pnpm check:structure`、`pnpm run knip:check:files && pnpm run knip:check:exports`（仅当改到包导出、依赖或 `dist/` 入口时加跑 `pnpm build`）；
     - 精准动态实测：本卡定向与受影响调用方测试 + 固定 **Exodus/Pi 核心红线烟测**（`CommandAdmission`、`SourceAuthorization`、`piToolCeiling`、`piNodeTransportGuard`、`executionMcp`、`personaMcp`、`personaInjection`，约 60–90 秒）。
4. **单评审一轮红线快检与明确止损规则（彻底告别多轮死循环）**：
   - **严重度与阻塞裁定标准（只看违约后果，不看文件类型）**：

| 级别 / 状态        | 裁定标准                                                                                                                                                  | 处置                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **P0（阻塞）**     | 可达路径穿透权限/隔离边界、泄露受保护数据或凭据、造成破坏性丢失，或跨用户/项目/Bot/Attempt 破坏/重复持久化权威                                            | 必须修复后再合流                                                                                  |
| **P1（阻塞）**     | 支持路径违反本卡核心不变量、破坏必需构建/启动/CI、放行未授权副作用、丢/重提交工作、核心算法方向明显错误、必验核心场景失败，或本卡声明替换的旧路径未删干净 | 必须修复（写清触发路径、违背契约与可观察后果）                                                    |
| **P2（不阻塞）**   | 有界小缺陷、边角加固或可延后维护成本，无 P0/P1 后果且未破坏必验条件                                                                                       | **绝不阻塞、绝不触发下一轮评审**；协调者按性价比决定顺手小修，或在卡片完成记录登记一行备忘/责任卡 |
| **P3（建议）**     | 文案、风格、推测性防御加固或可选微调，无当前具体故障                                                                                                      | 直接关闭，无需跟进或建单                                                                          |
| **`NOT_VERIFIED`** | 某项必验真实边界检查未执行                                                                                                                                | 补跑对应检查；非必验外围项如实标注即可                                                            |

- **常规业务卡（`B5–B12`）——单评审一轮制**：
  - 合流并通过快门禁后，按卡片主风险**只派 1 位评审**（事务/隔离/恢复重卡派 Astra `high`，语义/多包切换/简洁度卡派 Neon `high` 或 Astra `high`）；纯机械清理或低风险卡（如 `B4R4` 大部分切片）由协调者自检 + 快门禁收口，仅对高危子项（如 SQLite 基线 DDL）做单人定点快检。
  - **提供客观结构地图，不做无上下文全仓猜谜**：Brief 给出 `base..HEAD`、卡片与规范链接、以及客观事实地图（① 本卡删除/替换了哪些旧路径 ② 新主链结构 ③ 必守的 3–5 条硬红线 ④ 明确暂不动的范围外旧壳；**不写自夸或自测结论引导**）。评审只聚焦：① 算法与实现是否简洁无旧包袱；② 硬红线是否全部守住；③ 该删的旧路径是否删净。
  - **零 P0/P1 直接通过合入 `main`**（带 P2/P3 备忘视为 `APPROVE`）。
  - **命中 P0/P1 后的默认收口（无自动 Round 2）**：修复后由协调者跑对应定向实测 + 快门禁直接验证合入；**仅当修复本身重构了安全/事务/Pi 启动设计**时，才派 1 位单人做**唯一一次**定点抽查（主审面限于 `prevReviewed..candidate` + 原始阻塞项，新 P2/P3 不得延续评审）。若定点抽查仍残留 P0/P1，直接标为 `blocked` 升级给用户裁决——**全项目严禁出现 Round 3+ 循环评审**。
- **里程碑总审与全量终验（仅 `B13` / `F2`）**：
  - `B13` 保留 **Astra `xhigh` + Neon `high` 双评审全局审计**与独立 **Grok 4.6 `xhigh` 全仓串行终验门禁**，在后端全部骨架跑通并完成核心算法收尾优化后集中收网封板。
  - `F2` 保留 **Astra `xhigh`（架构/边界）+ Neon `high`（全站真图审美/简洁度）双评审全局审计**与 **`AGY2/1 Hydrogen high` 串行全量门禁**。

### 4.3 纪律

- **零兼容、删代修、不精修淘汰旧壳（Zero-Compat / Delete-Over-Patch）**：Exodus 处于预发布阶段，**不背任何 T3 历史兼容义务**（不保留旧数据升级、旧启动器/AppImage 兼容、多 provider 回退或 `isExodus ? 新逻辑 : T3旧逻辑` 双轨）。当某张卡接管替换一条 T3 旧能力时，在同一切片内迁移活调用方并**彻底删除被替代的旧分支、适配器、导出与旧测试**；对范围外且不影响当前活契约的旧壳一律不花时间修补打磨（评审若要求改动范围外旧壳，必须指明具体活 Exodus 调用方、必过门禁或本卡明确义务，否则视为非阻塞）。
- **测试保护有效能力，不为废弃行为续命**：Pi 连接本地可编程测试端点，零付费调用、零真实用户数据（不读 `~/.t3`、`~/.pi`、`~/.codex`、`~/.claude`、`.env`）。删除废弃模块或旧兼容路径时同步删除其专属旧测试，绝不靠删有效断言或 mock 掉真实边界来凑时长。
- **彻底去 T3 品牌化（随卡清扫 + 法律/桥接白名单）**：`B14` 已完成全仓包名、MCP、Prompt 标签与环境变量统一并锁死防回流，后续每张卡（`B4R4`、`B5–B13`、`F0R–F2`）严禁新增任何旧命名或文案，并顺手清扫触及模块中残留的 T3 文案、注释、错误提示与展示标识；仅严格保留 MIT `LICENSE`/`NOTICE`、原生 Swift/Kotlin/C++ 桥接类名、底层定位字段（如 `t3ThreadId`）与 Connect 线协议白名单。
- **不触碰用户本机正在使用的 T3 Code**：并存验证一律沿用 `B0` 隔离临时 `HOME` 与模拟端口/目录方案，严禁探测或连接用户本机真实 T3 实例。
- **远程操作需授权**：未经用户明确授权，不 `git push`、不建 PR、不发布。
- **命名**：源码、文件名、类型、表名、测试名不出现卡号（`B3`、`B4R1`、`D10` 等），只用领域职责命名；卡号只在 `.do-it/` 与提交信息中出现。
- **证据分级**：设计目标 / 代码已实现 / 真实边界实测通过 / `NOT_VERIFIED`，不得混用。

## 5. 卡片模板

```markdown
# Bxx — 名称

| 状态    | 依赖 | 实现 | 评审                                  |
| ------- | ---- | ---- | ------------------------------------- |
| planned | …    | …    | 单评审一轮（Astra 或 Neon，红线快检） |

**规范**：指向 specs 的具体章节（不复制正文）。

## 目标

一句可观察的结果（含功能结果与模块清晰度目标）。

## 范围内（功能、算法简化与零兼容替换）

- …（明确本卡要彻底删除的旧分支/旧测试，以及开工前需过一眼的核心算法）

## 范围外（含旧壳处置边界）

- …（明确保留的有效依赖、暂不动/归属后续卡或 backlog 的旧壳，不精修范围外旧代码）

## 写入范围

允许修改的目录与文件；跨卡共享单写者文件。

## 分片与并行计划

按波次列出各紧凑自绿切片（目标 15–25 分钟、≤800–1,200 行语义变更、独立可编译可测）、分配模型、独占写域与交接物。

## 关键事实与落点

模块现状、核心算法审视点、旧依赖删减落点与已知陷阱（开工前经 Pre-flight 核准）。

## 验收

- 核心红线与评审聚焦（含受影响调用方/正对照与拒访/恢复边界）。
- 分层快门禁（3–5 分钟：静态快检 + 定向/影响面测试 + 60–90 秒 Exodus/Pi 核心红线烟测）。
- 对应 acceptance 场景编号。

## 完成记录

提交、版本、删旧与算法简化摘要、评审 P0/P1 处置与 P2 备忘、实际测试结果、`NOT_VERIFIED` 与已知限制。
```

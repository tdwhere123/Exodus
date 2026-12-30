# Exodus 实施规划

## 整批审查

从跨平台工具第 2 批起，每批功能、测试与入口整合完成后，固定同一基线和候选提交，安排 GPT-6.3 Astra Medium 与 agy_1 Neon High 分别独立审查整批。前端由 Astra 负责。批内持续运行定向测试，等完整的用户操作链路可用后再统一评审。

两份意见都要给出触发条件、代码位置和用户影响。整合者逐条核对，意见冲突时以实际代码和可复现用例裁定。确认的问题交回对应模块修复，记录复验结果与未验证项。只收到一份意见时，保留另一份待审状态。

## 进行中 · 事项与自主推进

**按 v0.2 分六批实施。** 前五批已进入[实施与验证记录](matter-continuity.md)，第六批聚焦同一 Bot 的自主上下文管理。优先复用已有权限和当前对话，减少重复操作。

- **已验证的行为。** 本人把同一条动态关联到 A、B，只解除 A，B 仍可回看。全程不新增采集、执行或模型请求。见[第 1 批验证记录](matter-evidence.md#验证记录)。重新打开数据库后，A 的结果只归 A，核对不改变私稿。见[第 2 批首段验证](matter-continuity.md#第-2-批首段验证)。[第 2 批联调](matter-continuity.md#第-2-批共同维护联调)已接入文档版本、按字段持续协作、独立撤权和在途工作控制。
- **当前进度。** [显式接续](matter-continuity.md#显式接续)、[自动工作归属](matter-continuity.md#第-4-批统一审查)与[依据结果继续](matter-continuity.md#第-5-批整批审查)已有验证记录。[第六批自动接续与切回](matter-continuity.md#第-6-批自动接续与切回)已完成整批审查，修复了目标段不可用时的反馈、临时失败恢复、按主题查阅与多个旧段的定位。
- **继续实施。** 已聚合工具入口与 Main 目标定位，动态关联已取消重复确认。查阅与切段的区别见[前五批复盘](matter-continuity.md#前五批复盘)。

## 进行中 · 跨平台 Bot 工具与 Pi 复用

[实施计划](cross-platform-bot-tools.md)覆盖原生 Windows、macOS、Linux 和可选的 WSL2。先用真实 Main 准入复现工具缺失，恢复历史、设备、事项、环境和 UI，再补齐文件、Shell、Git、Skills 与 Worker。优先复用 Pi 1.12.0，保留 Exodus 对授权、审批、资源及回执的控制。[首批验证](cross-platform-bot-tools.md#第-01-批验证记录)记录了 Linux 随包 Pi、模拟平台分支及独立渲染证据，原生 Windows、macOS、WSL2 和制品仍待实测。

第 0、1 批共用[首个合并点](cross-platform-bot-tools.md#首个合并点)。原始 11 次失败按[故障回归表](cross-platform-bot-tools.md#故障回归表)分别验收。第 2 批[本地文件与搜索](cross-platform-bot-tools.md#2--本地文件与搜索)已由 Astra 和 Neon 在 `06a1c9e97` 上独立复审通过。第 3 批[受管 Shell、Git 与进程收尾](cross-platform-bot-tools.md#3--受管-shellgit-与进程收尾)和第 4 批[技能和 MCP 客户端对照](cross-platform-bot-tools.md#4--skills扩展与-mcp-精简)在 `e3c0c31c7` 集成并提交双人整批评审。原生桌面只把获准的工作目录挂入本机 Linux 容器，Windows 使用 PowerShell 7，macOS 使用 Bash，均使用 Linux Git。见[运行时准备与验收](../../native/managed-tools/README.md)。

第 5 批[协作与恢复](cross-platform-bot-tools.md#5--协作后台任务与恢复)已覆盖 Room 卸载与成员权限变化、Fork 远端工作焦点、Worker 派发与迟到结果。撤销 Host 授权后原 Bot 不再看到待答问题，Room 卸载项目后旧绑定不能再读取远端补丁。Astra 与 Neon 在 `39972537f` 上均指出本人无法答复新审批。`33f2ad5a4` 已修复，Colab 复验通过。

[原生 CI 用例](cross-platform-bot-tools.md#原生-ci-用例)在 Windows、macOS 与 Linux 使用同一条无项目 Main 输入和安装后重开断言。整合完成后推送同一候选，分别记录安装包、Linux 引擎、原生 Docker Desktop 和显式选择 WSL2 的结果。

## 已交付 · 环境观察与宿主资源管理

**后端架构调整 `e1d604ce3` 已通过 Neon high 与 Astra xhigh 联合复审。** 基于 `c56742607` 的 37 文件变更修复了订阅重复创建、项目删除后仍采集或触发工作流、驱动替换绕过授权与通知、准入退出后持续采样及租约滞留。变更检查通过 274 项测试，详见[复现、验证与未验范围](environment-observation-history.md#后端架构复核)。

前一批已完成下表各卡的主体实现。区域观察、Bot 提案和跨轮游标修复后通过联合复核。该批变更检查通过 839 项，React 编译检查通过 23 项。全仓首跑有失败，Colab 的 Git UTF-16 合并超时在原基线也能复现。详见[该批验证与未验范围](environment-observation-delivery.md#全仓与变更验证)。

### 后端架构检查结论

继续沿[现有职责](environment-observation.md#211-后端审查顺序)维护。新增来源时先用原配置和驱动验证接入与退出，复现跨层问题再调整公共路径。

1. **来源与写入。** 来源声明能否按配置复用。创建和编辑共用订阅事务内的匹配规则，暂停状态、不同过滤和独立调度分别处理。
2. **采集与消费。** 连接器、定时器、Webhook 和工作流触发器共用项目与 Bot 存续判断。新闻、账号和 Forge 采集保留受管路径，禁止直接提交事实的扩展接管。
3. **宿主资源。** 准入退出时先停止等待循环，清理预约，再撤回自身的采样需求。服务重建后确认旧进程组排空才释放工作区。内存提醒与空闲回收独立判断。

[扩展边界与候选条件](environment-observation.md#212-扩展边界)集中说明何时再考虑动态页面、第三方采集器、Bot 自动修复和更多硬件指标。候选项没有排期。真实账号、外部模型、目标平台和发行物的[未验范围](environment-observation-delivery.md#7-补验与发行检查)单独保留，涉及相应交付时补验。

### 已有能力与验收入口

| 范围       | 实施卡与验收                                                                                                                                                                                                                                                           | 已验证的关键行为                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 来源和配置 | [A 公开网址](environment-observation-delivery.md#a-公开网址关注与首次更新)、[B Forge](environment-observation-delivery.md#b-forge-配置与采集)、[D Gmail](environment-observation-delivery.md#d-gmail-授权与关注)                                                       | 静默首采、项目绑定、账号隔离与重授权              |
| 对话和网页 | [C 对话配置](environment-observation-delivery.md#c-对话配置与可选自动工作)、[J 静态网页](environment-observation-delivery.md#网页范围与提案)                                                                                                                           | 受限委托、样例提案、本人选定区域与保存前复核      |
| 采集和恢复 | [E 文件](environment-observation-delivery.md#e-文件监听恢复)、[F 同步](environment-observation-delivery.md#f-同步状态与恢复语义)、[G 读取复用](environment-observation-delivery.md#g-空闲开销与读取复用)、[I 临时等候](environment-observation-delivery.md#i-临时等候) | 监听缺口、跨轮游标、共享读取与单独取消            |
| 执行宿主   | [H1 资源保护](environment-observation-host.md#h1-受管进程实测)、[H2 电脑关注](environment-observation-host.md#h2-持久关注电脑状态)                                                                                                                                     | WSL2 受管进程限额与释放、共享采样、内存提醒与恢复 |

## 合入与交接

**分支与工作树。** 日常开发沿本地 `main` 推进。并行任务需要隔离时才开临时分支和工作树。每项任务结束后，协调者及时核对全部提交及暂存、未暂存和未跟踪文件，将有效改动合回 `main` 并在主线上验证。已被替代或重复的改动说明取舍。有待接入的成果先保留并记录去向。确认没有遗漏且无人使用后，立即移除该工作树和本地临时分支。整批审查以集成后的同一提交为准。

**本轮整批验证。** Colab Linux x64 以 `3337029fe` 为起点。事项第 2 批和跨平台第 0、1 批在同一候选集中审查，见[事项修复](matter-continuity.md#第-2-批整批复审与修复)与[工具修复](cross-platform-bot-tools.md#第-01-批整批复审)。修复后在 `17a6ec547` 运行 `pnpm check:changed 3337029fe --concurrency 2`，格式、lint、两项 Knip、结构及 34 包类型检查通过，39 文件 465 项测试和 8 项 React Compiler 检查通过。已有测试夹具的 `react(globals)` 警告保留。随后加强 WebSocket 用例，`pnpm check:changed 17a6ec547 --concurrency 2` 通过，含 2 文件 4 项测试。各组数字不累加。Colab 同步排除所有 `.env*`，因此检查还将排除的环境样例计作变化。

`pnpm build` 的 6 个任务全部通过，保留 CSS 源码映射、分块体积和 `gt-i18n` 的 CommonJS `import.meta` 警告。尚未验证完整 CI、桌面打包和真实宿主矩阵。

两条计划均须逐批落实。开发期间按需复现故障、跑回归和处理集成问题。每批范围齐备后，基于同一候选集中复审完整用户路径、跨域职责、权限、恢复和成本。第 0、1 批共用合并点时一起复审。结论及修复验证回写原计划，未验证的宿主或条件分支单列。

从 [AGENTS.md](../../AGENTS.md) 和[职责边界](environment-observation.md#22-后端的权威边界)核对最新工作树。每段记录实际差异、审查结论、[验证命令](environment-observation-delivery.md#5-验证矩阵)与结果、未验项和下一步。涉及性能或依赖替换，先对照[成本基线](environment-observation-delivery.md#6-成本基线)。

并行时，observationCollectors.ts、runtimeLayer.ts、Migrations.ts、契约导出、清单、锁文件、结构策略及视图目录由整合者单写。提交、推送和 PR 以当次授权为准。

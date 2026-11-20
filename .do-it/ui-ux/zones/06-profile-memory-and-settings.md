# Zone 06｜历史导入、个人中心、Alaya 记忆网络与设置

> **单区作战规范**：本文件自包含历史会话导入向导与敏感脱敏、个人中心四 Tab（总览/用量/记忆/模型连接）、Alaya 有界图谱与治理、权限/Skills 与 Bot 归档/永久删除、以及全局可靠状态、故障恢复与后置 Rewind 边界。
> **权威来源**：[ux-ui-design.md](../ux-ui-design.md) §3、§12、§13、§14、§15；[visual-spec.md](../visual-spec.md) §2.2、§4、§8；[ui-components-and-api-reference.md](../ui-components-and-api-reference.md)（引导导入、个人中心与治理章节）；来源与恢复合同见 [alaya-memory-and-source-contract.md](../../specs/alaya-memory-and-source-contract.md) 与 [core-architecture.md](../../specs/core-architecture.md) §8–§9。

---

## 1. 历史会话导入与来源管理

### 1.1 已确认产品决策 (Confirmed)

- **统一向导入口**：首次连好模型后的可跳过引导（`稍后再说`）与全局设置「导入历史会话」复用同一向导。
  - 先呈现 **Codex CLI / Claude Code** 来源入口，用户主动点击「扫描本机」并授权对应目录，始终允许手动选目录或受支持导出文件。**严格只读扫描**，不修改原工具记录，不遍历无关个人目录；分别呈现未授权、扫描中、解析失败与无记录状态。
- **中央「选择历史会话」与增量扫描**：
  - 按项目分组呈现会话数、时间范围与展开后的会话名/首条用户消息片段，支持搜索与时间/来源筛选（`Tree Table` 优先候选）；项目复选框支持全选/未选/部分选三态，**搜索、过滤与折叠绝不隐式改动已选集合**。
  - 首次授权扫描得到的可解析且未导入有效会话默认勾选，但**仅生成导入草稿**；确认页明示会话范围、敏感片段处理与受权 Bot，点击 **`开始导入`** 才提交 Host/Alaya。
  - **增量重扫**：已成功导入且无变化标示 **`已导入·无变化`** 并默认跳过，仅默认勾选可确认的新增或变更；优先按外部会话 ID、消息/事件身份、原始顺序与源版本/摘要判重（不因整个 JSONL 文件哈希变化而重导全量）。身份无法可靠判断时标 **`需确认`**；已撤回或删除的来源**绝不因重扫自动复活**。无增量时明示无需导入，不演假进度。
- **疑似敏感片段默认排除/脱敏**：本机解析检测 API Key、密码、令牌、环境变量凭据与终端秘密；**不因单一片段敏感就取消整会话勾选**。确认页展示有据疑似数与受影响会话数，支持按会话检查位置/类型/脱敏上下文（敏感值默认遮盖，不入普通日志与明文 UI）；诚实提示检测存在误报/漏报，不宣称“已清理全部秘密”；被排除段保留位置/脱敏标记，**严禁把截断两侧拼成虚假连续原话**。
- **作者与版本化适配器**：保留用户/外部助手/工具/系统作者区分，**外部模型判断不晋升为用户已确认事实**。Codex（`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`）与 Claude Code（`~/.claude/projects/<project>/<session-id>.jsonl`）路径规则隔离在版本化适配器中，容忍异常行并提供导出文件后备。

### 1.2 工程默认：归属、引用保存与后台批次 (Engineering Default)

- **归属与默认授权**：外部历史归**用户**管理；提交时默认冻结授权给**当前主 Bot**读取并形成独立记忆，**此后换主 Bot 不迁移已接受批次的授权**，其他 Bot/Room/Worker 不自动获权；归档或永久删除某 Bot 不自动删除用户拥有的导入源。
- **引用优先保存策略**：默认引用本机原文件，**Exodus 不复制或长期备份整份脱敏会话快照**，Host 仅存增量与跳转所需的最小元数据（原路径、来源身份、顺序、批次、版本/摘要、脱敏/撤回标记）；原文件被移动或删除时标示 **`原始文件不可用/路径已改变`**，Alaya 既有记忆与获授权证据摘录按规则存续，绝不静默全盘寻址或仅凭文件名重绑。
- **独立后台批次**：由 Host 维护，可离开向导后在设置页恢复查看，**不混同 `Worker` 或 `WorkItem`**。严格区分扫描、解析、来源已提交、Alaya 处理中、形成结束、部分失败与服务不可用；已解析数/已提交数/形成记忆数互不替代，**`形成 0 条记忆`** 仅能来自 Alaya 真实终态回执；Alaya 暂无可查终态时显示 **`已提交／处理状态暂不可得`**。关闭向导≠取消；显式取消仅停未提交部分，已提交与已形成保留真实回执；重试仅处理失败段。

---

## 2. 个人中心、用量分析与模型连接

### 2.1 已确认产品决策 (Confirmed)

- **入口与页面定位**：左栏底部**用户头像/名称**进入个人中心（代表应用使用者，绝不与顶部主 Bot 混同），旁设独立齿轮进入全局设置。个人中心保留左栏，在中央以完整可阅读页打开，**自动保存原聊天路由、滚动位置、草稿与右栏状态**，返回不新建 Session；**不作为开机默认 Dashboard**。
- **四 Tab 结构（工程默认）**：`880px` 居中静谧容器 + `36px` 滑动下划线四 Tab（`总览 / 用量分析 / 记忆 / 模型连接`，默认进入 **`总览`**，支持键盘方向键与 `Home/End` 切换）。
- **总览与用量分析（严禁假零与演示数据）**：
  - `总览` 展示 `56px` 使用者头像与身份头、统一边框 4 格 KPI 条（`28px tabular-nums`）、`53×7` 真实事件驱动活动热力图与活跃 Bot 概览；无真实数据时显示「暂无记录」/空态，不填假零；仅在显式 `mock_unwired` 预览模式展示带来源标识的样例。
  - `用量分析` 支持日/周/月/全部时间分段器与按 Provider、连接、Model、Bot、Room、WorkItem、`Main/Fork/Worker` 筛选；表格式分项展示输入、输出、缓存读/写及 Provider 实报类别；重试与 Worker 归入真实请求且不重复统计；缺报或部分上报标示「统计不完整」与 `—`，**绝不把未知归一化为 `0`**，Token 不等同账单。
  - **明确不做费用控制**：当前仅提示「模型暂不可调用」；**预算上限、费用阈值提醒/暂停暂不引入**。
- **Provider 优先的模型连接**：
  - 按 DSH 实时 Provider Directory 先列 **DeepSeek、OpenAI、Anthropic、Google** 等可用供应商，再展现各自**真实注册支持**的认证方式（OAuth / 设备码 / 安全 API Key / 本机凭据诊断），不让用户先面对直连/CPA/代理等技术分类，也不对仅支持 Key 的厂商画假网页登录。
  - API Key 只写不回传明文，界面仅显掩码与配置状态；授权中切页不中断独立授权会话，超时不自动重复发起。
  - 严格区分状态：**`凭据已配置`** / **`账号已登录`** / **`模型可用`** / **`不可用`** / **`尚未验证`**；连接失败不重复建 Bot，**模型不可调用时绝不静默切换其他 Provider**。
  - **高级入口**：提供低干扰的「自定义模型接口 / 高级连接」承接自定义 API 与 CLIProxyAPI（CPA），复用 DSH 字段，不提前做成多账号路由或自动故障切换台。

---

## 3. Alaya 记忆网络与治理

### 3.1 已确认产品决策 (Confirmed)

- **有界自由探索 Graph Canvas**：个人中心 `记忆` 默认展示当前主 Bot 的有界图谱（按需一跳展开邻域，**不一次画全库蜘蛛网**），顶部可显式切换其他持久 Bot、获授权共享范围或用户全局管理视角（**管理视角可读 ≠ 扩大任一 Bot 的 Recall 权**）。从 Bot `记忆` 浮层、Room 入口或 Context 明细跳入时，**必须保留原显式范围与目标节点**。
- **真实结构与列表后备**：支持平移、缩放、搜索定位、节点详情抽屉、关系点击与列表视图切换（无关系数据时提供独立可检索列表及「关系暂不可用」）；刷新保持布局稳定。**绝不因两段话相似就画因果线，绝不把搜索排序当边权**，探索性建议必须显式标记。可使用「我明确说过的」「Bot 对经历的理解」「共享资料与项目知识」作为自然语言辅助分组。
- **来源层与只读来源查看器**：区分来源层（`SourceRecord/EvidenceCapsule`）、认知层（`MemoryEntry/SynthesisCapsule/ClaimForm`）与持久/投影关系（`RelationAssertion` vs `PathRelation`）。点击来源可跳回 Exodus 原消息锚点，或经 Host 安全打开外部只读来源查看器（重核路径、版本、脱敏与实时 ACL）；原文件缺失时仅呈现 Alaya 保留且获授权的证据摘录，绝不侧漏无权条目。
- **已确认治理：核对与纠正**：点开记忆核对内容、所属范围与来源；发现不准确时提交纠错说明与正确内容，由 **Alaya 异步/真实处理并回传状态**（稳定 Request ID 防重复）。**前端绝不直接改字、不改原始来源、不关闭表单即假装已纠正**；提交中/已受理/处理完/失败/需重试严格区分。
- **待按成本评估的候选治理**：手动记住、软移除（`retire` → `tombstoned`）、撤回来源授权须在真实 API、主体认证与服务端 ACL 联调后才启用按钮——**隐藏卡片 ≠ 删除索引，撤回某 Bot 读取权 ≠ 永久擦除用户来源**。
- **诚实四段状态口径**：全程严格区分 **`来源已录入`** → **`可能可召回`** → **`请求实际注入`** → **`模型确实采用`**，以及 Alaya 未连接、空库、处理中、`zero_memory_formed`、权限拒绝与来源不可用。

---

## 4. 设置、权限与 Bot 生命周期

### 4.1 已确认产品决策 (Confirmed)

- **权限与 Skills 边界**：
  - 复用 DSH 全局设置、执行权限与审批，默认 **`Workspace Write + ask`**，Read Only / Full access 由用户显式选择；Auto Review 实验项默认关闭。
  - **Bot Skills vs 公共 Worker Skills**：每个持久 Bot 维护自身 Skill 筛选；公共临时 `Worker` 每次新建独立 Session，**使用全局 + 当前真实 `cwd` 项目 Skills**（不受发起 Bot 筛选限制，也不凭此获得额外文件/账号/工具权限），且**默认不装载 Alaya 与长期记忆**。
  - **Alaya 封装边界**：通过专用封装工具向产品/模型暴露并由可信 Host 校验 `botId`/Room/principal/grant，**不作为所有执行者自动继承的普通全局 MCP 工具**。执行模式不等于跨 Bot/Alaya 权限；拒绝后不自动提权，记忆/Skill/同伴转述均不可提权。
- **归档（默认“删除 Bot”）**：
  - 可恢复归档，保留私聊与记忆。若涉及主 Bot、Room `Coordinator`、活动工作或待处理投递，**必须先展示真实影响并由用户显式处理继任职责与在途工作**，未完成前不得假报已归档。
  - 归档后移出日常导航与新派发候选，历史可查，Room 历史保留但不可再向其新投递。恢复后保留原 `botId` 与历史，**不自动抢回主 Bot 或 `Coordinator`**，不重启旧工作。
- **永久删除（独立命名与显式二次确认）**：
  - 清理该 Bot **独占私人数据**（DSH 私有 Session、私有附件、Alaya 独占认知/源）；**用户拥有的导入源、其他 Bot 独立认知与仍有合法用途的共同来源不随单 Bot 删除**。清理失败或备份尚存须如实报告。
  - 已正式发布的 Room / Workspace 共享消息与产物继续保留，作者替换为不可反向解析的最小墓碑 **`已删除`**（无原名、无原光球、中性素灰静盘，不归名于他人）；恢复旧备份绝不可复活已撤授权或已删来源。

---

## 5. 可靠状态、恢复与后置 Rewind

### 5.1 工程默认 (Engineering Default)

- **统一诚实状态口径**：目录/历史加载不冒充模型思考；无客观分母不画百分比；无数据不填 `0`；存储失败/磁盘满不报已保存；成果须带有效授权来源链接。
- **崩溃与重启恢复**：Host 重启先核查旧执行、唯一执行租约与外部/原生回执，再区分继续现有状态、创建新 `Attempt` 或标记 `unknown_pending_reconcile`（外部写结果未知先查文件/Git/远端/回执，无法核查进待处理）。
- **有界重试**：暂态失败在初次之外**最多 3 次**，带退避与持久化计数，**严禁在 SDK / 工具 / WorkItem 多层相乘重试**；用户 Stop、显式取消、权限拒绝与确定配置错误**绝不自动重试**。迟到旧回执不覆盖新终态；恢复时实时授权优先于旧快照。
- **首版边界 vs 后置 Rewind**：
  - **首版仅暴露真实接通能力**：Session Fork、Provider 原生失败重试、符合条件的失败续跑、append-only 历史、Workspace 修改列表与 Diff（无通用文件 rollback）。
  - **整体后置**：完整 Rewind、同位置回复多版本（1/n 切换）、通用重新生成与上下文/文件回退，**绝不提前画假「重新生成 / 恢复文件」按钮**。

---

## 6. 视觉与参考组件映射 (Visual & MIT Reference Mapping)

| 参考组件 | 许可 | 映射职责 | 采用边界 |
| --- | --- | --- | --- |
| `astryx:table-tree` / `form-wizard` / `settings-dialog` | MIT（`NOTICE`） | 导入向导外壳与三态树表 | 树高亮≠提交确认；三态不受筛选影响 |
| `looseleaf:profile-page` / `dashboard-analytics` / `kokonut:activity-terrain` | MIT（`NOTICE`） | 总览、用量图与热力图 | 不照搬社交贴纸；仅喂真实 Usage 事件 |
| `reactflow:floating-network` / `kokonut:ai-memory` / `ai-citations` / `smoothui:rich-popover` | MIT（`NOTICE`） | Alaya 图谱、条目与来源弹层 | 不伪造因果/边权；长来源切只读查看器 |
| DSH `ui-settings-models` / `ui-settings-account` / `llm-pi-ai` | DSH 原生 | Provider 目录、Key 与登录 Flow | 按能力检测展示，不写死全厂商网页登录 |
| **Leibox（Transfer Glow / OTP / Bouncy Access）** | **无开源授权**（[声明](https://leibox.pantoria.cn/copyright)） | 仅作确认光雾与列表展开观察 | **严禁复制代码/引擎/素材**；无回执不报成功 |

---

## 7. 实现参考与代码上下文附录（供子代理一步到位阅读）

### 7.1 本地 MIT 参考源码与 UI-Vault 候选（主检出 `.do-it/tmp/ui-ref/`）
- **交互浮层与背景列表（已入 `NOTICE`）**：`.do-it/tmp/ui-ref/morphing-popover.tsx`（MIT, ibelick）用于图谱节点/来源详情与纠错确认弹层；`.do-it/tmp/ui-ref/solidglass-workspace.tsx`（MIT, DeepLethe）用于后台导入批次/状态列表层级。
- **UI-Vault 个人中心 / 导入 / 图谱 MIT 候选**（许可记录见 `.do-it/tmp/ui-ref/LICENSES.md`，实质复用代码前须核实并补入 `NOTICE`）：`astryx:table-tree` / `form-wizard` / `settings-dialog`（导入三态树表与设置弹框）、`looseleaf:profile-page` / `dashboard-analytics`（总览与用量分析，去纸纹贴纸）、`kokonut:activity-terrain` / `ai-memory` / `ai-citations`（热力图、记忆条目与引用）、`reactflow:floating-network`（有界邻域图谱）、`smoothui:rich-popover`（来源预览）。
- **Leibox 严格禁令**：无开源授权，严禁复制 Transfer Glow / OTP / Bouncy Access 源码、样式或 GSAP。

### 7.2 当前仓库核心文件地图（`packages/native-client/src/client/`）与协议端口
- **个人中心与设置**：`profile/{profile-view,profile-overview,profile-usage,profile-memory,profile-connections}.tsx`、`profile/profile-preview-fixtures.ts`、`profile/{profile,profile-usage,profile-memory,profile-connections}.css`、`shell/workspace-views.tsx`（`SettingsView`）、`shell/app-shell.tsx`、`shell/route-state.ts`、`data/provenance-ribbon.tsx`、`data/surfaces.tsx`、`data/unwired-surfaces.ts`
- **历史导入向导**：`import/import-wizard.tsx`、`import/import-session-tree.tsx`、`import/import-selection.ts`、`import/import-redaction-review.tsx`、`import/import-batch-detail.tsx`、`import/import.css`、`preview/mock-import-surface.ts`
- **头像与创建辅助**：`onboarding/avatar-picker.tsx`、`onboarding/first-bot-flow.tsx`、`onboarding/bot-quick-create.tsx`、`onboarding/onboarding.css`
- **协议端口与 Host RPC**：`MemorySurfacePort`（`getGraph`/`getDetail`/`submitGovernance`，`packages/protocol/src/memory-surface.ts`、`memory-graph.ts`）、`ImportSurfacePort`（`packages/protocol/src/import-surface.ts`）；Host RPC `updateBotProfile`、`archive`、`restore`、`permanentlyDelete`、`settings`、`catalog`（`packages/protocol/src/host-command.ts`）。
- **硬护栏与 Playwright（`packages/native-chain/tests/workspace-shell.spec.ts`）**：全量 `--ex-*` Token、零裸色值（`theme/tokens.css` 外）、单文件 `<500` 行、零卡片号与 `.do-it/` 路径、Lucide `strokeWidth={1.5}`、零 emoji；保 `[data-import-wizard="true"]`、`[data-action="scan-codex_cli"]`、`[data-import-tree="true"]`、`[data-import-counts="true"]`（三态经筛选/折叠不丢）、`[data-redaction-review="true"]`、`[data-detector-state="partial"]`、`[data-batch-detail]`、`[data-zero-memory="true"]`、`[data-avatar-picker="true"]`、`[data-provenance="mock_unwired"]` 与零外部请求。

---

## 8. 未接通 / 待核边界 (Unwired / NOT_VERIFIED)

- **Alaya 治理与撤权 API (`NOT_VERIFIED`)**：历史读码（Alaya `6d148de`）中的 `user_seed`、`retire` 与撤权须在锁定版本实测；未接通按钮保持隐藏或标 `mock_unwired`。
- **DSH Provider OAuth 调起 (`NOT_VERIFIED`)**：各厂商 OAuth / 设备码 Flow 与 CPA 管理接口须按锁定 DSH 版本核验，不写死历史缺口。
- **永久清理与恢复竞态 (`NOT_VERIFIED`)**：跨 SQLite / DSH Session / Alaya 独占数据的永久删除与唯一租约恢复须经真实边界测试。
- **跨区衔接**：首启与左栏入口见 [Zone 01](01-shell-and-left-rail.md)；Bot `记忆` 浮层见 [Zone 02](02-center-chat-and-identity.md)；工作取消与待处理见 [Zone 03](03-right-panel-and-work-tracks.md)；Model 目录与快照见 [Zone 04](04-composer-and-queue.md)；Room 撤权与 `已删除` 墓碑见 [Zone 05](05-room-collaboration.md)。

# Zone 01｜应用骨架、首次创建与左栏导航

> **单区作战规范**：本文件自包含前端骨架、三层权威边界、首次/日常创建与左栏导航的全部交互合同、视觉比例与组件约束，供实现与审查单次通读。
> **权威来源**：[ux-ui-design.md](../ux-ui-design.md) §1、§2、§4；[visual-spec.md](../visual-spec.md) §1–§6、§7.3；[ui-components-and-api-reference.md](../ui-components-and-api-reference.md)（首次创建与左侧导航章节）；对象与运行合同见 [core-architecture.md](../../specs/core-architecture.md)。

---

## 1. 范围、三层事实权威与实体边界

### 1.1 已确认产品决策 (Confirmed)

- **产品基调**：Exodus 是本地优先、面向研究、写作、生活与编程的长期多 Bot 工作环境。默认是持续交流，不把每句话变成编程式任务、计划或审查流；**没有独立 Dashboard / 工作台首页**。
- **三层事实权威（单一语义权威）**：

| 权威层 | 负责内容 | 前端硬边界 |
| --- | --- | --- |
| **Exodus Host 扩展** | 持久 `Bot`、`Room` 成员与职责、`Room` 共享正式消息（`seq`）、跨 Session `WorkItem`/`Attempt` 关联、业务授权、必要投递回执 | 仅消费稳定投影；不另存完整 Main/Fork/Worker 聊天日志；不靠前端本地状态宣称已派发、已完成或已保存 |
| **DSH** | Agent Loop、Provider/Model/Tool、原生 Session 正文与事件、`Subagent`/`Fork`、执行权限、Gateway、Client UI | 直接改造 DSH Client UI、Conversation/Slot；不另建运行时、Session Store、凭据仓或审批引擎 |
| **Alaya** | 来源、长期记忆、关系、召回与治理 | 前端不重做语义索引、排序、画像或记忆形成算法 |

- **核心对象区分**：`Bot` 不等于模型、Session 或进程；`Bot Main` 是唯一连续私聊而非无界 Prompt；`Room` 不是单个 Lead Session；`WorkItem` 是持续工作目标，`Attempt` 是一次实际执行；同身份 `Bot Fork` 保持同一 `botId`，`Worker` 为临时执行者。
- **整页布局骨架**：三栏+浮卡双面结构——**左栏**（持久 Bot/Room 导航，可收起为窄轨）+ **中央主区**（`Bot Main`/`Bot Fork`/`Worker` 只读或 `Room` 对话，右上角可悬浮 `288px` 贴合高度的**会话与分支小卡**）+ **右侧全高 IDE 工作区面板**（按需展开 `文件`/`预览`/`更改`，`320px–60vw` 弹性调宽，与小卡按视口宽度共生或后开互斥）。文件树不形成永久第四列；个人中心保留左栏在中央完整打开。
- **并行开发与模拟适配器**：前后端基于共用 typed RPC / 事件投影并行开发；未接真实后端时允许通过可替换数据适配器提供 mock 数据，但必须显式标明 `mock_unwired` 状态，**禁止在组件内硬编码业务状态**，禁止把 mock 跑通当作集成、权限或恢复验收。
- **首版边界与后置项**：完整 Rewind、同位置回复多版本、完整移动端/全主题、浏览器自动化、外部渠道、复杂定时、跨设备、插件市场与 Windows/WSL 均后置，不因参考组件库存在 Demo 而纳入首版。

---

## 2. 首次创建、主 Bot 规则与批量创建结果

### 2.1 已确认产品决策 (Confirmed)

- **首启轻创建**：首次无 Bot 时仅要求名称、头像等直观配置，**不要求人格模板、职业、System Prompt 或固定行为提示词**。
- **头像上传边界**：上传照片支持选择、预览、圆形裁切/居中、替换和取消；**上传头像不等于授权执行工具读取该图片原始本地文件**。
- **首次创建 vs 日常新增**：首次创建复用个人中心的供应商连接组件并读取 DSH 已有连接（无连接时引导当前真实支持的 OAuth、设备码或 API Key，不另造认证流）；日常新增走轻量快捷路径，不重复完整首次引导。
- **唯一主 Bot 规则**：同一时间只有一个主 Bot，可随时改指定其他持久 Bot。换绑**仅更新全局默认入口与标识**，不迁移/合并聊天、Session、记忆或来源授权，不删除旧主 Bot，也不自动改动各 Room 已指定的 `Coordinator`。
- **主 Bot 直接创建**：用户明确要求创建，或处于已委托的创建工作上下文内时，主 Bot 可直接创建并允许用户事后修改，无需先弹出整套名称/头像/模型表单再次确认。普通闲聊、提到角色或模型联想不构成授权；创建权限由 Host 校验（提示词或“我是主 Bot”文字不是凭据）。仅在缺少可用模型、指定模型不可用等真正阻塞条件时就地询问。
- **单次创建结果呈现**：占一条正式消息。单个 Bot 显示紧凑结果卡；多个 Bot 显示**「已创建 N 个 Bot」+ 重叠头像组**，按需展开为紧凑列表（每行显示名称、实际模型、修改/开始聊天入口）。`N` 仅计真实成功数量；部分失败分别列出成功数与失败项，**重试只处理失败项**，不复制成功 Bot。
- **首连后历史导入引导**：首次创建并接通可用模型后展示一次可跳过的历史导入引导（详情见 [Zone 06](06-profile-memory-and-settings.md#1-历史会话导入与来源管理)），点「稍后再说」即可聊天；导入在后台运行，不阻塞聊天，导入授权也不等于模型已就绪。

### 2.2 工程默认 (Engineering Default)

- **创建默认模型**：优先用户显式选择；日常新增未指定时，继承当前主 Bot 已可调用的默认 Provider/Model/Effort 并在结果中明示实际采用值；首次无主 Bot 时必须从真实目录选择可用模型或完成连接。
- **无可用模型降级**：允许保存 Bot 的未就绪配置并继续引导连接/选模型，**不得显示可聊、不得伪造回复**，也不因连接失败重复创建身份。身份创建、凭据保存、模型就绪是三个独立状态。
- **请求幂等与草稿恢复**：创建请求携带稳定 Request ID；超时先查回执，不将超时等同于未创建。引导退出、返回或连接失败保留可恢复草稿，成功后按真实 `botId` 定位。
- **启动与恢复路由**：全新启动进入当前主 Bot `Main`；同一窗口刷新或渲染器恢复回到最后有效路由；窗口失焦再聚焦不强制跳回主 Bot；原目标不可用时回到最近可访问父级并明确提示。

---

## 3. 左栏导航、提醒语义与搜索

### 3.1 已确认产品决策 (Confirmed)

- **左栏结构（自上而下）**：
  1. **顶部工具带（`48px` 统一顶栏基线）**：左侧 `GFS Didot` 斜体艺术字标 `Exodus`（`20px` 高线性渐变 SVG，窄栏隐藏，搜索展开时淡出）+ 右侧搜索（`bencho:seek`）、新建（`bencho:liq-create`）与折叠按钮。
  2. **无框悬浮主 Bot 英雄位（`112px` 展态 / `60px` 窄栏）**：居中独立大光球（`48px`，窄栏 `36px`）配右下星标与名称，无外框卡片，仅 hover/选中呈现柔和光晕；**不在普通列表中重复，不参与活跃度排序**。
  3. **分区列表**：下方分 `Room` 与 `Bot` 两区（分区小标题 `11.5px ink-tertiary`），各区内按**可见正式消息活跃度**排序。`Bot Fork`、`Worker`、`Attempt` **不进入长期联系人列表**；工具日志、Worker 内部进度与状态变化不作为预览摘要，也不单独推动列表重排。
  4. **极简 2 项底栏（`46px` 高）**：左下角**个人中心入口**（应用使用者，切勿与顶部主 Bot 混同）+ 右下角独立**全局设置齿轮**；窄栏下竖排居中并均保持可达。
- **宽栏列表项**：`46px` 行高、`10px` 圆角、`26px` 光球/Room 组合头像 + 名称 + 右上轻元信息（时间或运行/待确认态）+ **最新一条正式消息的单行原文截断**（Bot 取 `Main`，Room 取共享正式消息，**绝不调用模型改写摘要**）。无文本附件显示可解释的类型/名称占位，不捏造内容。选中行用 `selected` 底色，**不加左侧竖条**。
- **完全收起为窄图标栏（`64px`）**：主 Bot 仍固定且明显，其余对象保持分区；hover 或键盘 focus 显示流体提示名称，选中态不只依赖颜色。收起不改变当前对象、不停止后台工作、不清空草稿；窄栏点搜索/新建在旁打开浮层，**不强制展开整栏或挤压中央区域**，关闭后保持原收起状态。
- **搜索边界**：左栏搜索覆盖跨 Bot、Room 及可访问的正式聊天；会话内搜索默认限定当前对话，可显式扩大范围。结果展示作者、时间、短原文，点击定位消息并高亮，返回保留关键词、筛选与滚动位置。**记忆、文件、工具日志不混入普通聊天搜索**，扩大范围不增加权限；未提交搜索/新建不唤醒模型或创建对象。
- **实体归属**：Bot 资料管头像/名称/默认模型/自身 Skill；个人中心管使用者用量/记忆/模型连接；全局设置管系统选项与历史导入。Bot 头像支持右键快捷菜单（见 [Zone 03](03-right-panel-and-work-tracks.md#2-顶部身份区重叠磁吸展开magnetic-overlap与右键菜单2026-11-20-修订)），不随入口变化改变实体归属。

### 3.2 工程默认 (Engineering Default)

- **三类提醒严格分离（数据语义永不混为一数）**：
  1. **未读正式消息**：柔和薄荷底数字胶囊（`--ex-badge-unread-bg` / `--ex-badge-unread-ink`，窄栏改头像右上 `6px` 提示点）。用户自己发送、细粒度进度、重复回放不计数；同一流式消息不按 token 累加。
  2. **待处理（审批/阻塞问题）**：`5px` 琥珀实心圆点（`#B7791F`）。仅在 Host 收到真实处理回执后移出，读过或看过结果不等于已处理。
  3. **工作待查看（UI-only 完成/失败）**：`5px` `accent` 空心圆点。保留原任务锚点并标记待查看，不伪造成未读聊天数、不为提醒唤醒 Bot，同一终态只提醒一次。
- **精确已读模型**：按 `(messageId, contentVersion/终态版本)` 记录已读；Room 提交 `seq` 仅用于排序定位，**严禁以 `max(readSeq)` 判定此前仍在流式生成的消息均已读**。Room 中后发先完的消息已读不清除先发后完的消息未读；仅进入页面未滚到新增内容不清空。
- **稳定排序与防跳动**：相同活跃序号保持稳定次序；列表重排使用 FLIP 平滑过渡；**用户正在 hover 或操作某行时冻结该区重排**，离开后再归位。

---

## 4. 视觉与参考组件映射 (Visual & MIT Reference Mapping)

### 4.1 Mint Mist（薄荷雾）色板与基础尺寸

| Token | 色值 | 用途 | Token | 色值 | 用途 |
| --- | --- | --- | --- | --- | --- |
| `canvas` | `#FAFCFB` | 中央与右栏底 | `ink` | `#26302B` | 正文、标题 |
| `sidebar` | `#F1F6F3` | 左栏、次表面 | `ink-secondary` | `#5F6C65` | 次字/元信息（全底 ≥4.5:1） |
| `surface-sunken` | `#F4F8F5` | 工具展开、代码块 | `ink-tertiary` | `#7C8A82` | 占位/禁用（禁放必读文字） |
| `surface-raised` | `#FFFFFF` | Composer/浮层/卡 | `accent` | `#3E9469` | 强调图标/徽标/焦点环（≥3:1） |
| `selected` | `#E4EFE8` | 选中行/选中块 | `accent-strong` | `#2F7A55` | 链接/强调字/白字按钮（5.2:1） |
| `bubble-user` | `#E2F0E7` | 用户轻气泡 | `accent-soft` | `#E2F0E7` | 引用条/浅强调底 |
| `border` | `#E1EAE4` | 分隔线/轻描边 | 浮层阴影 | `0 1px 2px rgba(30,50,40,.05), 0 8px 24px rgba(30,50,40,.08)` | 仅浮层与拖动元素 |

- **尺寸/字体/图标**：统一 `48px` 顶栏基线；左栏 `248px` / `64px`；中央正文最大 `760px`；面 A 小卡 `288px`；面 B IDE 面板默认 `380px`（`320px–60vw`）；点击热区桌面 `≥32×32`、触控 `≥44×44`，焦点环 `2px accent` + `2px` 间隔。打包 OFL 字体：`Source Han Sans SC`、`Inter`（`tabular-nums`）、`JetBrains Mono`、`LXGW WenKai`；仅 `400/500/600` 字重，最小 `12px`；图标统一 Lucide（`1.5` 线宽）。

### 4.2 Bot 身份色与油画微缩天象光球（`e05-staging` `e2932fa` 锁定）

- **10 枚避开品牌绿的身份色**：蓝紫 `#6E74F2`、海蓝 `#3F7FD9`、天蓝 `#4A9DF0`、青 `#2FB3A6`、紫罗兰 `#9B6CE0`、珊瑚 `#F08A6C`、橙 `#F2894A`、琥珀 `#E9A93B`、玫红 `#E0607E`、桃粉 `#D86AA8`。新建取与现有色相最远者，派生 `identity` / `identity-soft`（~12%）/ `identity-ink`（≥4.5:1），仅用于光球、`@Bot` 芯片、Room 发言名、工作轨道与 Context 分项，不用于按钮或状态色。
- **锁定造型（`e05-staging` `e2932fa`）**：斜向哑光印象派油画厚涂流云（diagonal matte Impressionist oil-paint cumulus with impasto relief）+ 柔和矿物色，**严禁卡通黑点眼睛或硬白高光弧**；外缘 `~1px` `6–8%` 描边，云波形由 `botId` 派生。`≤24px` 仅保留天色+底云；`≥28px` 呈现 7 种微缩天象（须配文字/图形状态）：空闲 `clear`（8–12s 晴云）· 工作中 `breeze`（~3s 流光）· 待处理 `sunbreak`（琥珀光束+标）· 失败 `rain`（细雨+红标）· 不可用 `mist`（静雾静止）· 已归档 `still`（静岚静止）· 已删除 `tombstone`（素灰静盘）。上传照片圆形裁切不叠天象，改用外圈细环；减少动效时静止。
- **Worker 与 Room 光球**：临时 `Worker` 用发起 Bot 浅色（或青瓷浅调）小光球 + **外圈虚线细描边**；`Room` 为成员光球重叠簇，`Coordinator` 居主位并带轻标识。

### 4.3 参考组件映射与版权边界

| 参考组件 | 许可 | 映射职责与采用边界 |
| --- | --- | --- |
| `bencho:seek` / `liq-create` | MIT（`NOTICE`） | 左栏顶部 32px 搜索原地弹簧展开（窄栏改旁侧浮层不撑宽）与同心圆角新建（无旋转，未提交不建实体） |
| `smoothui:pinned-list` | MIT（`NOTICE`） | 左栏 FLIP 排序与悬停冻结节奏；不照搬 4 项上限或整行点击固定 |
| `motion-primitives:morphing-popover` | MIT（`NOTICE`） | 窄栏浮层锚点形变展开、Esc/外点回收焦点 |
| `assistant-elements:tool-group` / `astryx-core:avatar` | MIT（`NOTICE`） | 多 Bot 批量创建「头像组 + 可展开列表」，须接真实 `botId`、回执与失败项独立重试 |
| **Leibox（Fluid Tooltip / Layout Morph）** | **无开源授权**（[声明](https://leibox.pantoria.cn/copyright)） | 仅作节奏观察；**严禁复制代码、设计稿、GSAP 或素材**，流体提示与密度切换独立实现 |

---

## 5. 实现参考与代码上下文附录（供子代理一步到位阅读）

### 5.1 本地 MIT 参考源码与物理参数（主检出 `.do-it/tmp/ui-ref/`，已入 `NOTICE`）
- `.do-it/tmp/ui-ref/bencho-seek.tsx`（MIT）：单盒宽态形变，放大镜固定左侧偏移，窄栏 `64px` 走旁侧浮层。
- `.do-it/tmp/ui-ref/bencho-liq-create.tsx`（MIT）：同心圆角展开与滤镜/文字双层分离。
- `.do-it/tmp/ui-ref/morphing-popover.tsx`（MIT, ibelick）：`spring(bounce:0.1, duration:0.4)` 锚点展开与 `Escape` 焦点回收；`.do-it/tmp/ui-ref/tool-group.html`（MIT）用于批量创建结果展开。
- **锁定光球（`e05-staging` `e2932fa`）**：`orb/*` 哑光油画厚涂微缩天象，零卡通眼。**Leibox 严禁复制代码/素材/GSAP。**

### 5.2 当前仓库核心文件地图（`packages/native-client/src/client/`）
- **壳层与左栏**：`index.tsx`、`shell/app-shell.tsx`、`shell/shell.css`、`shell/route-state.ts`、`shell/panel-resize.ts`；`rail/left-rail.tsx`、`rail/exodus-wordmark.tsx`、`rail/rail-hero.tsx`、`rail/rail-hero.css`、`rail/rail-footer.tsx`、`rail/rail-row.tsx`、`rail/rail-badges.tsx`、`rail/rail-create-menu.tsx`、`rail/rail-search-overlay.tsx`、`rail/rail-reorder.ts`、`rail/spring.ts`、`rail/rail.css`、`rail/rail-overlays.css`
- **锁定光球（`e2932fa`）**：`orb/bot-orb.tsx`、`orb/orb-appearance.ts`、`orb/orb-palette.ts`、`orb/orb-seed.ts`、`orb/orb-ambient.ts`、`orb/orb-shader.ts`、`orb/orb-shader-glsl.ts`、`orb/weather-canvas.ts`、`orb/worker-orb.tsx`、`orb/room-orb-cluster.tsx`、`orb/orb.css`
- **创建、主题与端口**：`onboarding/{first-bot-flow,bot-quick-create,avatar-picker,creation-result-card}.tsx`、`onboarding/onboarding.css`；`theme/{tokens,typography,motion,controls,dsh-alias-bridge}.css`、`theme/install-theme.ts`；`data/{host-rpc.ts,provenance-ribbon.tsx}`、`preview/state-gallery.tsx`
- **Host RPC**：`listBots`、`createBot`、`batchCreate`、`authorizeCreation`、`setPrimary`、`alerts`、`markRead`、`searchMain`、`searchRoom`（`packages/protocol/src/host-command.ts`）。
- **硬护栏与 Playwright（`packages/native-chain/tests/workspace-shell.spec.ts`）**：全量 `--ex-*`、零裸色值（`tokens.css` 外）、`<500` 行/文件、零卡片号与 `.do-it/` 路径、Lucide `strokeWidth={1.5}`、零 emoji；保 `[data-exodus-shell="true"]`、`data-exodus-theme="mint-mist"`、`./exodus/fonts/fonts.css`、`[data-provenance="mock_unwired"]`、`[data-badge="unread|action-required|work-pending"]`、`[data-reorder-frozen="true"]`、`[data-search-overlay="true"]`+`Esc` 焦点回收、`.ex-orb__weather-canvas`（零 `.ex-orb__eye`）、`WorkerOrb` `stroke-dasharray="2 2"`、`[data-onboarding="first-bot"]` 未就绪无 `start-chat`、零横向溢出（`1440×900`/`860×700`/`390×844`）与零外部请求。

---

## 6. 未接通 / 待核边界 (Unwired / NOT_VERIFIED)

- **主 Bot 直接创建工具接线 (`NOT_VERIFIED`)**：Host 创建权限校验、配置写入与部分失败幂等重试须与后端真实 RPC 联调；未接通前须显式标注 `mock_unwired`。
- **已读水位与未读推送 (`NOT_VERIFIED`)**：按 `(messageId, contentVersion)` 的已读持久化与跨窗口同步须通过真实 Host/SQLite 边界核验。
- **DSH 原生导航扩展点 (`NOT_VERIFIED`)**：左栏主 Bot 固定位、三类独立徽标与窄栏浮层在锁定 DSH Client UI 版本上的 Slot 覆盖点需逐项验证；未接通前视觉微调不可伪造真实未读或已连接状态。
- **跨区衔接**：中央会话与身份迁移见 [Zone 02](02-center-chat-and-identity.md)；右栏与工作轨道见 [Zone 03](03-right-panel-and-work-tracks.md)；Composer 见 [Zone 04](04-composer-and-queue.md)；Room 协作见 [Zone 05](05-room-collaboration.md)；导入/个人中心/设置见 [Zone 06](06-profile-memory-and-settings.md)。

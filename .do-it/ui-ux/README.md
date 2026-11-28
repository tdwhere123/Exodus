# Exodus 前端：约束、准则与设计状态

**状态：** [F0](../plans/frontend/F0-frontend-design.md) 架构、信息架构、议题 B–E、[DESIGN.md](DESIGN.md)（浅色默认 `Ember` 暖纸 + 可选 `Grove / Ocean` + 纯黑暗黑松绿强调、Phosphor 图标、T3 毛玻璃 Composer 与悬浮伴侣小卡、`kokonut:ai-branches` 进化版分支轨道、Open Vetta 外展凹弧连接右栏、空态方案 C、12 位邻居双构图）与「拆积木 + 新旧隔离」工程路线均已对齐定稿（2026-11-28）。执行顺序为 **`F0R1`（工程骨架、依赖/素材/字体底座与旧页保活）→ `F0R2`（4 组现成好积木全面拆洗入 `apps/web/src/{ui,shell,space,domains,gallery}/`、交互权威与结构守卫，保旧页可拉起）→ `F0R3`（`Opus 5.5` 零读旧巨石代码，统一 `ui/` 皮肤、精雕四大招牌件与高保真北极星样板，用户实机拍板）→ `F1a–F1i`（按能力域乐高组装与 `F1i` 切流整包删旧）→ `F2`（精修与全局审计）**。

| 文档                                           | 回答什么                                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 本文件                                         | 已确定的约束、前端工程准则、默认空间与核心交互（含议题 B–E 结论）、拆积木与视觉/依赖基线                            |
| [space-architecture.md](space-architecture.md) | Space、容器、视图、资源引用、交互目标、Presence、注意力、动效分层与结构守卫的契约                                   |
| [DESIGN.md](DESIGN.md)                         | 语义 Token（`Ember` 默认 / `Grove` / `Ocean` + 纯黑松绿）、离线字体与 Phosphor 图标、四大招牌件工艺、三层动效与素材 |

旧 DSH 时代的 UI/UX 规范保留在 git tag `dsh-v1-final`，只作历史参考素材。

## 1. 已确定的产品与语义约束

- **产品形态**：Exodus 是人与多个持久 Bot 共用的个人数字空间；对话只是一种接入形态。前端以 Space 组织（D29），三栏只是默认空间。日常保持书房感，进入项目按需平滑转入精密工具。
- **三种切换分离**（D30）：切换 Space、切换交流对象、切换 Project 互不绑定；交互能力显式绑定目标会话，查看资源不改变目标或工作目录。
- **会话**：每个 Bot 的 Main 是一条连续时间线（D08），支持切项目与恢复最近一段（D09、D10）；无项目会话零 ADE 仪式（D25）。
- **Worker**：与 Bot 身份分离，由 Bot 或 Automation 派发，用户不直接派发（D18）；权限审批只能用户批，任务细节提问先问派发 Bot（D19）。Worker 视图只读，可回答升级给用户的请求。
- **注意力**（D31）：壳层“待处理”只收卡在用户这里的事，无事完全隐身；“动态”与后台完成永不计数、不打红点；系统通知默认关闭；Bot 状态分维度呈现，不合并为忙/闲。未读来自后端阅读游标（D32，`B16` 已完成）。
- **组件启用独立于授权**（D33）：禁用即不加载、不订阅；关闭界面组件不改变 Bot 权限。
- **继承能力**：T3 继承功能按资源/操作/展示解耦，作为可选组件放在次级入口（D24、D26）；T3 Side Chat 不出现（D21）。
- **人格与关于我**：人格页只读，提供改动记录、回退、重置；“关于我”在设置中可编辑（D06、D07）。
- **零唤醒浏览**：普通浏览、切换空间、打开伴侣卡/待处理/动态/历史跳读都不唤醒模型（D27、D29）。
- **无障碍**：状态不只靠颜色，必须配图标或文字；遵循 `prefers-reduced-motion`。

**行为合同**：会话、章节、轨道投影、Room、Worker、Fork 见 [conversations.md](../specs/conversations.md)；富内容三层见 [rich-content.md](../specs/rich-content.md)。前端只呈现这些合同，不另立业务终态，不为展示虚构状态。

## 2. 前端工程准则（强制基线）

T3 存量前端的痛点集中在 **6 个巨石粘合层**（`ChatView.tsx` 179 KB、`ChatComposer.tsx` 169 KB、`composerDraftStore.ts` 198 KB、`Sidebar.tsx` 156 KB、`RightPanelTabs.tsx` + `rightPanelStore.ts` 123 KB、`index.css` 90 KB；`components/chat/` 约 390 个文件），而其中大量单个 UI 组件与底层引擎本身很扎实。因此本阶段遵循 **“先全面拆积木并物理隔离新旧壳，保旧页随时可拉起，再由审美主笔在干净积木箱上定风格，最后 `F1i` 整包删巨石”**：

1. **组件优先、空间组合**：组件与视图具备独立、显式的输入与事件契约，不依赖路由或外层页面即可挂载、预览、测试；Space 与路由只负责组合与接线。
2. **职责与状态分离**：展示、局部交互、领域投影订阅（`packages/client-runtime` 为唯一客户端业务状态源，禁建第二套业务状态库）、宿主命令（统一经 `createEnvironmentRpcCommand`，裸 RPC 限定在 `rpc/` 内）严格分开；同一业务状态全站唯一权威。
3. **容器与能力解耦**：容器只是挂载形态，不是能力边界；关闭任意或全部视图不终止后台观察或工作，重开从同一投影恢复。资源按引用跨容器一致承载。
4. **共享资源的协作表达（分阶段）**：一期如实呈现活跃写执行、停止入口、`worktree` 独立副本 Diff 与外部文件变更冲突提示，不伪造 OS 文件锁；多 Bot 共编受管资源按 [backlog §4](../plans/backlog.md#4-共享灵活工作空间与单写者人机协作后续设计方向) 后续扩展。
5. **新旧 UI 物理隔离、统一设计体系**：新外壳全部样式与基础原语归口 `apps/web/src/ui/` + `ui/tokens.css`（挂载 `[data-exodus-shell]`），彻底脱离 T3 品牌语言与 90 KB 旧 `index.css`；`components/ui/` 与旧 `index.css` 在 `F1i` 前保持原样以保障旧 T3 页面随时可拉起、旧测试不破，`F1i` 切流后整包删除。禁止业务视图硬编码色值或覆写原语。
6. **拆积木复用 + 替代式重构**：
   - **能拆洗复用的好积木**（`F0R2` 拆入 `apps/web/src/{ui,shell,space,domains,gallery}/` 四大积木箱）：T3 液态毛玻璃 `ComposerSurface`/`ComposerBanner`、`ThreadDetailsCard` 悬浮小卡、`ThreadFindBar`、Base UI 原语骨架、Markdown 全套/图库/Mermaid、过程行/审批卡、`HtmlRenderFrame`、`TimelineMinimap` 几何、Tiptap/附件/模型选择/语音、`@pierre/diffs` + `ChangedFilesTree`、Office/PDF/图片预览、Ghostty 终端、`preview/`/`device/` 与 D24 业务模块——拆洗剪断巨石耦合、转为纯 props 后供新旧共享或新壳独立消费；
   - **6 大烂巨石不修不包**：`ChatView`、`ChatComposer`、`composerDraftStore`、`Sidebar`、`RightPanelTabs`/`rightPanelStore`、旧 `index.css` 绝不迁就修补，`F1i` 一刀切删除。
7. **局部可理解性**：杜绝巨型组件、巨型 Store、Hook 金字塔、隐式 Context/URL 状态穿透、深层 prop drilling、循环引用与透传微文件（遵守 `<500 / 800` 行文件与 `10–12` 同级模块审查线）。
8. **按能力域组织、一处登记**：组件按能力域组织（[space-architecture §3](space-architecture.md#3-目录与能力域)）；新增视图只改本域模块与一处清单登记；由真实消费者驱动，不预建无消费者的插件框架。
9. **性能基线与五态画廊看图验收**：保留增量投影订阅、`@legendapp/list` 虚拟列表、长历史分页、React 19 + React Compiler 全覆盖（禁止手写 `useMemo` / `useCallback` 与无 hook 的 `use*` 函数，仅在虚拟列表与大子树边界按需显式稳定回调）；视图懒加载；所有核心积木与视图接入 `F0R1` 开发期五态画廊（支持 `Ember / Grove / Ocean` + 纯黑松绿、中/英文、宽/窄视口切换），经 `F0R3` 用户实机拍板高保真样板后，后续每张 `F1` 卡评审均基于真实浏览器渲染截图做看图审美验收。
10. **动效分层**：组件内、组件间、空间三层各自负责，共享语义 Token（`motion/react` + CSS `@starting-style`），统一包裹 `<MotionConfig reducedMotion="user">`（[space-architecture §10](space-architecture.md#10-动效分层)）。

## 3. 默认空间与核心交互（已全部确认，含议题 B–E 结论）

- **壳层（顶部极致清空）**：
  - 顶栏左上角放**手写钢笔连写 `Exodus` SVG 字标** + `10px` 留白 + 紧凑空间切换下拉（初始仅「默认空间」，新建空间靠自由拖拽液体吸附编排并直接持久化）；
  - 顶栏右上角放一枚安静克制的**收件匣小图标**（无事低对比静息，仅后台运行显微灰环，有待处理时角上亮暖点；悬停轻展开胶囊显简短文案，点击在**活动区右侧悬浮毛玻璃卡槽位**无缝切换呈现 `等你处理 N | 动态`，与伴侣小卡互斥不重叠）；
  - 命令面板走全局快捷键；左栏导航槽最底角**仅留唯一「设置」入口**，设置覆盖层盖住活动区与资源区，导航槽保持可见（真界面实时即预览）。
- **导航槽（默认为通讯录）**：Bot 与 Room 混排，主 Bot 置顶；Worker、Fork、执行段不进入列表；支持一键折叠为 `52–54px` 极窄图标轨；每行为头像、名字、一个主提示与计数，悬停看六维 Presence 明细；低频编辑/人格管理/归档删除收进右键菜单。
- **活动区与进化版智能分支轨道（议题 B）**：
  - 会话顶栏极简：只显示对象名（点击对象名轻开右侧悬浮毛玻璃伴侣卡/房间信息卡，不另堆顶栏图标）与当前项目胶囊（无项目时隐藏）；会话内搜索按 `⌘/Ctrl+F` 复用 `ThreadFindBar` 或从轨道触发；
  - **进化版智能分支轨道**：以 `kokonut:ai-branches` 地铁图式 SVG 三次贝塞尔分支树为基底，叠加边缘渐变淡隐、指针靠近时的磁吸鱼眼放大（吸收 T3 `TimelineMinimap` 视口跟踪与滚轮透传）与 `ex-dropdown-glass` 毛玻璃预览浮卡，承载全历史刻度、章节、段边界与 Fork 分支（永不混入 Worker）；点击直接 `windowAround` 跳读并出现「回到最新」；`<560px` 自动隐藏；
  - **阅读游标推进（`B16` 已完成）**：仅当会话在当前可见窗口、最新正式消息进入视口（停留约 1 秒或用户发送新消息）时自动推进阅读游标；翻看历史或锚点跳读绝不清除后续未读；另提供手动「全部已读」；
  - **消息流与工具轨迹**：用户消息为轻气泡，Bot 回复为文档流（Room 按 `seq` 排列并带作者身份）；工具调用默认单行折叠，展开仅用左 `1px` gutter 缩进，流式部分参数不报完成；三层富内容（L1 确定性卡片 / L2 6 类 `exodus_ui` / L3 加固 `html_render`）按单组件独立降级。
- **悬浮毛玻璃伴侣卡（含自动化）vs 低频右键管理（议题 C）**：
  - 点击会话顶栏对象名在**右侧悬浮毛玻璃卡槽位**轻开**高频伴侣小卡**（`280–320px` `ex-dropdown-glass rounded-2xl`，`height: auto`，与右上收件匣浮卡互斥替换，窄屏退化锚定 Popover）：按频次静息无框呈现——头像/名称/状态、默认模型（行尾上下文微环）、当前项目、活跃 Worker（有时才现）、**「自动化 · N」折叠分组**（类 Grok Bot 逻辑：按 `responsibleBotId` 过滤同一权威投影，支持就地暂停/恢复开关、待批准同源跳转与 `+ 新建` / 仅写入草稿）、Skills 折叠行与人格只读入口；
  - 改名、换头像、改默认模型、人格安全阀（完整只读/改动历史/回退/重置）、Skills 逐项开关、项目准入查看与撤销、四维用量明细、归档与永久删除收进**通讯录右键菜单或伴侣卡 `…`**；一期不建「长期记忆」空壳页签；
  - Room 同构：点顶栏成员名/叠放头像轻开**房间信息小卡**（成员、Coordinator、挂载项目与各成员状态），增删成员/换 Coordinator/挂载项目收进右键或 `…`。
- **待处理 / 动态 / 全局自动化与订阅收口（议题 C）**：
  - 待处理与静默动态/进行中统一收敛至右上角**收件匣小图标**（悬停轻展开短文案，点击于右侧悬浮毛玻璃卡槽位切换展示 `等你处理 N | 动态`，动态永不打点、不计数）；
  - Bot 维度 Automation 主入口位于各 Bot 伴侣卡内；跨 Bot 汇总、无负责 Bot 的确定性 Automation 与独立环境订阅（含 Workflow 与 D24 次级入口）归于设置中「自动化与订阅」与 `⌘K` 命令面板打开的全局视图。
- **Worker 与 Fork**：在活动区以临时层打开，顶部「返回原对话」。Worker 视图只读，显示派发者与 Bot 代答署名记录；Fork 顶部提供「带回结论」。原对话分别显示委派卡与分叉锚点。
- **Room**：成员头像叠放，Coordinator 有标识；Composer 收件人行常驻，默认指向 Coordinator，`@` 后显示所选成员；用户消息下方逐收件人状态；成员可单独停止。
- **液态毛玻璃 Composer、去 AI 味设置与个人中心（议题 E）**：
  - 继承 T3 `ComposerSurface` 悬浮液态毛玻璃浮岛与底栏节奏（左 `[📎]`，右 `[品牌] 模型 + 英文推理强度` + `[🎤]` + `[↑]`）；无项目时零分支/Git/模式下拉；切项目在会话顶栏；
  - 停止后的队列暂停条经 `ComposerBanner` 贴 Composer 上沿就地显示（`已停止 · N 条排队已暂停［继续］［清空］`），不刷进待处理，切走后可在通讯录悬停明细查看；
  - 设置覆盖层以 T3 Code 信息排布为最低基准再精炼（去 AI 味细线行 + 自动保存 + 零人造预览框），按通用、个人中心（关于我：类 ChatGPT 个人档案布局，含 Google 登录账号与头像、单行使用指标条、内联编辑自我介绍与主题色圆点活动热力图）、模型与连接、项目与准入、自动化与订阅、空间与组件、用量、设备与连接、语音/浏览器/快捷键、诊断维护、开源许可分组。
- **专业工作台、Open Vetta 模式 Git 与 Cursor 极简 Diff（议题 D）**：
  - 资源区可折叠，采用三层页签体系（L1 SVG 外展凹弧连接页签含溢出/`+` 视图池/按类型分组 + L2 24px 嵌槽分段控件 + L3 28px 扁平文件页签），并按 `widthHint` 自动拉宽至窗宽 `50–55%`（硬保底对话区 ≥`420px`）或收窄，窄屏退化底部 Sheet；无项目会话零编程页签；
  - Diff 采用统一 **Cursor 极简 `DiffSurface`**（彻底淘汰 T3 蓝红大点与臃肿顶部 `ChangedFilesCard`），同时复用于工作区/回合 Diff、Git 更改右栏与 Commit 详情；
  - Git 采用 **Open Vetta 模式**（只借结构不抄源码）：顶栏 `更改 N | 图谱` 分段切换；`更改` 宽度门控双栏（`≥560px` 左提交与三段列表 + 右单文件 Diff）；`图谱` 宽度门控主从双栏（`≥460px` 左 `本地 | 远程` + `全部分支` + Zed 泳道复用虚拟化提交图，右可关闭 `CommitDetailPane` 上详情下树/平铺文件与单文件 Diff）；
  - 项目文件编辑遇 Bot/Worker 活跃写入时，顶栏柔和提示并默认切只读（可一键解锁强编，`[停止执行]` 可达，L3 文件页签显 12px 写者头像角标）；保存遇外部变更冲突时提供三选一（对比 Diff / 重新加载 / 覆盖保存）。

## 4. 视觉、主题、图标、字体与依赖基线（已全部收口）

- **主题配色**：脱离 T3 品牌语言，在 `apps/web/src/ui/tokens.css` 统一治理——浅色默认 **`Ember`（暖纸书房）**，可选 **`Grove`（林间书房）**、**`Ocean`（海雾书房）**；暗黑模式统一采用 **纯黑暗黑 + 林雾松绿（Sage）主强调**（淘汰 `#346bf1` 电光蓝、紫调墨色、其余内置旧主题与 OpenVSX / VS Code 主题导入）。详值见 [DESIGN.md](DESIGN.md)。
- **图标体系**：全站新外壳统一采用 **`@phosphor-icons/react`（MIT，6 字重：`regular / duotone / fill / light`）**，通过 `ui/icons.tsx` 统一封装；代码文件图标沿用 `WorkspaceEntryIcon` / `@pierre/trees`；零 Emoji。
- **Bot 头像、空态与用户头像**：
  - `F0R1` 将 `.do-it/tmp/asset-inbox/` 的 **12 位暖水粉邻居（`headshot` + `half-body`）** 经 PNG + 内缩 `silhouette` 轮廓去边编译为透明 WebP 落盘至 `apps/web/src/assets/avatars/`（全套 `< 500 KB`），支持自定义上传；浅色裸透明、纯黑启用径向微亮后置柔盘；
  - **空态 / 欢迎页摆位已定案为方案 C**：居中精巧留白（`148–160px` `half-body` 立绘居上、问候与副标居中居下、底部悬浮毛玻璃 Composer）；Worker 用中性 Phosphor 图标；
  - 用户在消息流中不贴头像；设置「关于我」默认类 Google 账号的姓名首字圆形字标，支持上传与同步。
- **字体**：一期本地打包中文字体——`Inter Variable` + `Noto Sans SC` 可变字体 8105 字子集（`cn-font-split` 切片）+ `JetBrains Mono Variable`；引用与长文懒加载 `LXGW WenKai Lite`；零 CDN；Windows 低分屏在 `F0R1` 实机校准。
- **核心依赖决策**：
  - **保留顶配**：`@base-ui/react`、Tailwind v4、`@pierre/{diffs,trees,words}`、`@legendapp/list`、`@tiptap/*`、Ghostty WASM、Effect atoms、`gt-react`（仅中/英）；
  - **新增高杠杆依赖**：**`motion`（`motion/react`）**（凹弧连接页签 `layoutId`、进化版分支轨道、伴侣小卡与弹簧抽屉）、**`@phosphor-icons/react`**、布局引擎（`react-resizable-panels` 或 `dockview`，`F0R1` Spike 二选一）；
  - **明确不引入**：`radix-ui`、`jotai`、`gsap`、Module Federation、`xterm`、Bun 构建链。

## 5. 仅剩实现期验证项

| 项                 | 内容                                                                                                                              | 落点          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 布局引擎 Spike     | `F0R1` Wave 0 半天真 DOM 实测 Dockview vs `react-resizable-panels`，结论回填 `space-architecture.md` §6                           | `F0R1` Wave 0 |
| 实机高保真风格拍板 | `F0R3` 在真实 Vite 隔离路由 `/_gallery/specimen` 验货四大招牌件与 4 主题（`Ember` 默认 + `纯黑松绿`），用户确认后再放开 `F1a–F1h` | `F0R3`        |

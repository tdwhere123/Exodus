# Exodus 前端空间与组件架构契约

**状态**：F0 架构定稿（2026-11-26）并于 2026-12-04 演进至 **SpaceLayout v3 与桌面完整化契约**（覆盖自由递归分屏、窗内浮窗、悬浮 Composer、桌面多窗口、服务端布局持久化与统一 AI 观察/打断/接管协议）。产品决定见 [product.md](../specs/product.md) D25、D26、D29–D36；Worker、待处理与送达语义见 D14、D18、D19、D27 与 [conversations §8](../specs/conversations.md#8-worker)。视觉与四大招牌件工艺见 [DESIGN.md](DESIGN.md)，总览见 [ui-ux/README.md](README.md)。

## 1. 层次与概念

| 概念                 | 定义                                                                                                                                                                                                   | 拥有                                                                                  | 不拥有                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Shell 壳层           | 极致清空的最小桌面标题栏壳：左上角左栏折叠开关、拉丁小写手写字标与空间切换，右上角收件匣小图标插槽（点击替换右侧悬浮毛玻璃卡槽位）与桌面窗口控制预留槽，导航槽底角唯一设置入口、命令面板宿主、布局恢复 | 当前活动空间、壳层覆盖层（盖住活动+资源区且保留导航槽可见的设置层、右侧悬浮卡互斥槽） | 任何业务状态；不硬编码任何能力视图；不堆顶栏杂项图标 |
| Space 空间           | 前端的视图组合                                                                                                                                                                                         | 布局（只存资源引用）、视图实例、活动视图、必要定位                                    | 资源、Bot、会话、执行状态                            |
| Container 容器       | 挂载形态                                                                                                                                                                                               | 尺寸、可见性、折叠                                                                    | 视图内部状态                                         |
| View 视图            | 可独立挂载的功能视图：“种类”由清单声明，“实例”由资源引用加容器位置确定                                                                                                                                 | 局部交互状态                                                                          | 业务状态（只读 `client-runtime`）                    |
| Component 组件       | 构成视图的可复用部件，含 `ui/` 独立原语与拆洗后的通用积木                                                                                                                                              | 自身展示与组件内动效                                                                  | 路由、全局状态                                       |
| Resource 资源引用    | 真实对象的稳定引用 `ResourceRef`                                                                                                                                                                       | —                                                                                     | 载荷；不凭绝对路径读盘                               |
| Interaction 交互能力 | Composer、语音输入、选区指令、审批应答                                                                                                                                                                 | 目标会话绑定；按目标持久的草稿                                                        | 执行目标的隐式推断                                   |
| Target 交互目标      | 交互发往的会话（Main、Room、Fork）                                                                                                                                                                     | —                                                                                     | 只能由用户显式改变                                   |
| Context 工作上下文   | 会话当前执行段所在的 Project                                                                                                                                                                           | —                                                                                     | 只经“切换项目”命令改变                               |
| Presence 在场        | Bot 身份、参与关系与分维度真实状态的呈现                                                                                                                                                               | 呈现规则                                                                              | 状态本身（来自投影）                                 |

## 2. 依赖方向与五类前端状态所有权

- **严格单向依赖**：`Shell → Space → Container → View → Component`。View 只依赖 `client-runtime`（投影与命令）、`ui/` 原语与本能力域内部模块。
  - **严禁层倒置**：`space/`（含 `exodusViewManifests.ts` 与 `SpaceWorkspace.tsx`）不得导入 `shell/`；`ConnectedConversationWorkspace` / `ConnectedContactsWorkspace` 归位各自能力域。
  - **严禁平行状态壳**：彻底清退 `apps/web/src/state/`（当前 36 文件透传壳与独立设置合并器），业务状态与持久化设置统一收口到 `client-runtime`。
  - **域内清晰分层**：每个能力域内部显式分离「纯展示组件 / 域交互逻辑 / 第三方防腐层（ACL）」；领域专用部件（`code/`、`file-tree/`、`color-picker/`、源控图标等）归位对应能力域，`ui/` 仅保留纯设计系统原语与 Token。
- 视图之间不导入彼此的内部实现。跨视图协作只经三条通道：`ResourceRef`、`client-runtime` 的命令与投影、Shell 提供的“打开资源”请求。
- 只有 Shell 与 Space 知道布局。视图不知道自己挂在哪个容器，也不从路由读取会话或线程。
- 后端不知道布局、主题、组件挂载位置；前后端之间只有查询、命令、事件、投影与资源引用。

| 前端状态类别     | 唯一所有者                           | 持久化与生命周期                                                        | 严禁混用                             |
| ---------------- | ------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------ |
| **业务投影状态** | `packages/client-runtime`（单一流）  | 服务端驱动，按视图挂载/可见性订阅与释放                                 | 禁止在 `web/src/state` 或组件建副本  |
| **空间布局状态** | `space/spaceStore` + 服务端轻存储    | 仅存 `ResourceRef` 与几何布局（v3），按版本号同步                       | 禁止存消息正文、Diff 或执行状态      |
| **交互草稿状态** | `interaction/target`（按目标会话键） | 按目标会话持久保存，与视图卸载/保活无关，含崩溃恢复冻结提交             | 禁止与视图组件挂载生命周期耦合       |
| **局部交互状态** | 视图 / 组件自身局部状态              | 筛选、展开、光标、弹窗、选中态；卸载时可按需落有界轻量快照              | 禁止冒充后端已提交终态               |
| **视觉呈现状态** | 对话/列表渲染层（纯瞬态）            | 乐观“发送中”、Stream Smoothing 缓冲、Progressive Reveal、动效、滚动吸底 | 禁止阻断命令、改写回执或污染权威投影 |

## 3. 目录与能力域

前端彻底去掉 `exodus/` 外壳，按底座直挂 `apps/web/src/` + 业务能力域收敛在 `apps/web/src/domains/` 组织（不按左中右栏组织，旧 T3 壳与原语已在 `F1i` 退役，历史 `exodus/debug/` 随 `F0R2` 迁入 `observability/debug/` 并删除 `exodus/`）：

| 目录                    | 能力域              | 一期主要视图与组件                                                                                                                                                                     |
| ----------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui/`                   | 设计底座            | 按真实职责分仓：`ui/tokens.css`、`icons.tsx`、`primitives/`（输入与按钮控件）、`overlays/`（浮层/悬浮小卡/页内搜索）、`layout/`（布局与反馈原语）、`surfaces/`（毛玻璃浮岛与动画容器） |
| `shell/`                | 壳层                | 字标、空间切换、待处理指示、命令面板宿主、设置覆盖层宿主                                                                                                                               |
| `space/`                | 空间                | Space 模型与持久化、布局引擎适配器、容器宿主、视图注册表、临时层、通用资源卡                                                                                                           |
| `gallery/`              | 画廊（仅 dev/test） | 五态画廊宿主与 `F0R3` 高保真视觉北极星样板（不进生产主入口，挂载 `/_gallery`）                                                                                                         |
| `domains/relations/`    | 关系                | 通讯录、Presence 呈现、身份头像、Bot 资料、首次启动与创建 Bot                                                                                                                          |
| `domains/conversation/` | 交流                | 会话时间线（Main、Room、Fork，Worker 只读）、长历史导航、富内容渲染                                                                                                                    |
| `domains/interaction/`  | 交互                | Composer、交互目标与草稿、编辑器内核与提及、语音输入                                                                                                                                   |
| `domains/work/`         | 工作                | 后台工作、待处理、动态、Automation 管理                                                                                                                                                |
| `domains/files/`        | 文件                | 文件树、文件预览器                                                                                                                                                                     |
| `domains/editing/`      | 编辑                | 项目文件编辑、专注模式                                                                                                                                                                 |
| `domains/git/`          | Git                 | Diff 渲染、Git 工作台                                                                                                                                                                  |
| `domains/environment/`  | 环境                | 终端、浏览器预览、设备、环境订阅与观察空间                                                                                                                                             |
| `domains/settings/`     | 全局应用            | 设置分组、空间与组件管理、关于我、模型与连接、次级入口                                                                                                                                 |

- 认知域（记忆图谱等）随 Alaya 二期再建，一期不建空目录。
- 每个能力域对外只暴露视图清单、公开组件与类型，其余为内部实现。
- 从旧代码拆洗出的可复用积木迁入对应能力域；共享内核与 UI 原语已有正式归属，旧外壳已退役，不恢复反向依赖或双轨实现。
- 能力域内按真实子域与可追踪职责分目录，不为文件数量拆分；不建 `utils`、`helpers`、`common`。

## 4. 视图清单与注册

```ts
type ViewManifest<K extends ResourceKind> = {
  kind: K;
  domain: CapabilityDomain;
  title: (ref: RefOf<K>) => string;
  icon: IconComponent;
  containers: readonly ContainerKind[];
  identityKey: (ref: RefOf<K>) => string;
  persistenceKey: (ref: RefOf<K>) => string;
  singleton?: boolean;
  keepAlive?: boolean;
  load: () => Promise<{ default: ComponentType<ViewProps<K>> }>;
  defaultEnabled: boolean;
  disableable: boolean;
};

type ViewProps<K extends ResourceKind> = {
  resource: RefOf<K>;
  container: ContainerKind;
  visible: boolean;
};
```

- 清单是静态、轻量的；实现经 `load` 懒加载。`identityKey` 保证同一资源不重复打开；`keepAlive` 用于终端与长时间线，移动、隐藏或进出临时层时不重挂。
- 组件禁用即不加载实现代码、不建立订阅（D33）。禁用状态是前端偏好，与后端能力授权无关。
- 唯一登记点在 `space/` 的注册表，启动时汇总各能力域清单。新增视图只改本域模块与一处登记。
- 资源没有可用视图（未实现或已禁用）时，用通用资源卡呈现标题、类型、来源与“启用对应组件”提示。
- `visible = false` 时视图停止动画与快捷键，但不停止投影订阅；卸载时订阅按 `client-runtime` 的空闲 TTL 释放，绝不在清理逻辑里停止后台观察或工作。

## 5. 资源引用（一期种类）

| 种类                                | 关键字段                                               | 说明                                                                                                                                                                |
| ----------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation`                      | `conversationId`、`presentation: timeline \| composer` | Main、Room、Fork、Worker 视图；同一会话只允许一个时间线实例，附加呈现共享同一投影与草稿                                                                             |
| `contacts`                          | —                                                      | 通讯录，单例                                                                                                                                                        |
| `bot-profile`                       | `botId`                                                | 严格对齐 `BotProfileResourceRef`（不含展示态字段）；高频悬浮伴侣小卡（点击对象名轻开）与低频完整管理/人格安全阀（右键或 `…` 进入）作为同一资源的两种容器/视图呈现态 |
| `attention`                         | —                                                      | 待处理列表，单例                                                                                                                                                    |
| `activity-feed`                     | `filter`                                               | 动态                                                                                                                                                                |
| `background-work`                   | `filter`                                               | 后台工作列表                                                                                                                                                        |
| `automation`                        | `ruleId?`                                              | Automation 管理                                                                                                                                                     |
| `file`                              | `projectId`、`path`、`revealLine?`                     | 项目文件预览与编辑                                                                                                                                                  |
| `diff`                              | `projectId`、`scope`                                   | 工作区或回合范围的变更                                                                                                                                              |
| `git`                               | `projectId`                                            | Git 工作台                                                                                                                                                          |
| `terminal`                          | `terminalId`                                           | 终端                                                                                                                                                                |
| `preview`                           | `sessionId`                                            | 浏览器预览                                                                                                                                                          |
| `artifact`                          | `artifactId`                                           | `html_render` 与受管产物                                                                                                                                            |
| `pr`、`issue`、`workflow`、`device` | 各自稳定标识                                           | D24 次级能力                                                                                                                                                        |
| `observation`                       | `subscriptionId`                                       | 环境订阅与事件                                                                                                                                                      |

- `threadId` 不作为资源主键或凭据；布局里不存任何载荷。
- 打开资源只改变布局，不改变任何交互目标或其工作目录。

## 6. 布局、自由分屏、浮窗、多窗口与持久化（SpaceLayout v3）

- **容器体系**：导航槽、活动区、资源区（可折叠，内部支持**有界递归二叉分屏树**，默认上限 4–6 格防过密，支持任意水平/垂直分屏与重排）、**窗内浮窗层（`floating`）**、壳层覆盖层、右侧悬浮毛玻璃互斥卡槽（伴侣小卡 ↔ 收件匣）、临时层，以及 Electron 桌面端**多窗口与独立弹出窗（`WindowManager`）**。
- **全向液体吸附拖拽**：在已有 `dockZones` 28/44px 磁吸滞回与弹簧幽灵预览基础上，扩展支持四向边缘分割（上/下/左/右）、页签跨格拖放、拖出为窗内浮窗或独立桌面弹出窗、以及浮窗/独立窗拖回停靠，所有动作具备键盘与右键菜单对等入口。
- **`SpaceLayout` 版本化（v3，自动从 v2 迁徙）**：
  - `activity: { anchor: "interaction-target"; extras: ViewGroup }`：活动区主会话永远跟随当前交互目标，空间不保存具体会话（守住 D30）；
  - `resources: { root: SplitNode | ViewGroup; collapsed; preferredWidthPx }`（递归分屏节点含 `orientation`、`ratio` 与子节点，继续守住活动区硬底线 `≥ 420px`）；
  - `floating: ReadonlyArray<FloatingPane>`（`paneId`、`viewGroup`、`bounds { x, y, width, height }`、`zIndex`、`pinned`）；
  - `navigation: { expanded; view }`；
  - `composer: { mode: "docked" | "floating"; floatingBounds? }`（窗内悬浮 Composer 状态，继续共享同一目标会话草稿权威）。
  - 只存各容器视图实例（`ResourceRef` 与 `identityKey`）、页签顺序与活动项、几何与折叠状态、必要定位，绝不存业务载荷。
- **两层布局**：
  - **保存层**：用户自由排布布局，拖拽落位、分屏、浮窗与调宽直接去抖持久化；默认空间随时可「恢复系统默认」。
  - **临时层栈**：点开一次性临时查看（Worker、Fork、专注模式）压入临时层；返回或关闭即弹出并恢复保存层。
- **布局引擎与 `KeepAliveViewHost`**：继续复用 **`react-resizable-panels`**（零 Dockview 重依赖），以递归组件渲染 `SplitNode`；窗内浮窗与活动/资源格共用窗口级 `KeepAliveViewHost` 单一稳定 portal 目标，终端/预览/设备/编辑器在停靠格与浮窗间迁移**零重挂载、保留 PTY 与滚动位置**（兑现 `DeviceResourceView` 的 `onFloat` 语义）。
- **桌面端多窗口与常驻轻入口（`apps/desktop`）**：`ElectronWindow` 升级为 `WindowManager`，支持新建独立 Space 窗口、任意资源页签弹出为独立原生窗（共享同一本地服务端与 `client-runtime` 投影，按需独立订阅）、全局快捷键呼出独立置顶悬浮 Composer 窗、可选系统托盘（最小化驻留/待处理提醒/快速打开）与原生窗口控制 IPC。
- **服务端轻持久化 + 本地缓存**：Space 布局（v3）与组件启用状态增加服务端轻存储（客户端保留 `exodus:` 前缀本地离线缓存与损坏门闩），同时支撑多窗口一致性与数据备份恢复。
- **视图清单完整度**：补齐 `exodusViewManifests.ts` 中缺失的 `artifact` 与 `observation` 注册（告别退化为未实现通用资源卡）；`workflow` 与 `device` 按实测就绪状态提供清晰开关与按需加载。

## 7. 空间生命周期、切换与 5 态有界 View Lifecycle（杜绝无限 KeepAlive）

- **初始仅一个「默认空间」（不设预设模板）**：固定标识；以图标加文字表明默认，不只靠颜色；默认组合为导航槽（通讯录）、活动区（跟随当前交互目标）、资源区（折叠）。用户可自由拖拽调整并保持，不可删除，随时可「恢复系统默认」。
- **自定义空间**：本质上因用户自由拖拽编排不同视图组合而生——可新建（从当前或干净布局开始）、自由拖拽调整并直接保持拖拽后的样式、重命名、复制、删除。
- **切换入口**：窗口左上角手写字标右侧 `10px` 处的紧凑下拉，命令面板与快捷键同等可用；一期在同一窗口内切换。
- 切换只改变视图组合，不改变交互目标、执行、记忆或订阅，不发送任何命令，也不唤醒模型。
- **废除无限 KeepAlive 与全局后台详流常驻**：
  - 废除 `KeepAliveViewHost` 跨全空间无上限保留所有访问视图、每次切页执行同步 `document.createTreeWalker` 全 DOM 扫描（改为被动 scroll 监听增量记录）及 640×480 参与布局的隐藏停放盒；
  - 废除 Electron 全局无上限挂载全部运行中线程详流的 `RunningThreadKeepAlive`（后台运行态势只消费轻量壳层 Presence 增量）；
  - 为 `retainedTimelineWindows` 等模块级历史缓存施加严格 LRU 上限（例如最多 12 个会话）。

| 生命周期状态                  | 代码加载     | React 树与 DOM                                                                                                                                | 客户端订阅                                         | 服务端后台任务（Run/PTY/观察） |
| ----------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------ |
| **`disabled`（禁用）**        | **零加载**   | 仅渲染 `<GenericResourceCard>`                                                                                                                | **无**                                             | 完全不受影响                   |
| **`visible`（可见）**         | 已加载       | 挂载在活动槽位，正常绘制与交互                                                                                                                | 全量实时订阅                                       | 独立运行                       |
| **`hidden-warm`（有界保活）** | 已加载       | 受严格 **LRU 上限 + 空闲 TTL** 管控（如最多 2–3 会话、最多 2 终端，超限/超时驱逐）；零布局停放（`content-visibility: hidden`），禁全 DOM 扫描 | **挂起非必要 UI 订阅、自动刷新与重绘**，切回即恢复 | 独立运行                       |
| **`unmounted-snapshotted`**   | 模块缓存保留 | **彻底卸载 React 树与 DOM**，仅在有界快照表存轻量滚动位/筛选态                                                                                | **立即释放全部客户端订阅**（`Atom.setIdleTTL(0)`） | 独立运行                       |
| **`background-alive`**        | 视图已关闭   | 无前端实例                                                                                                                                    | **无详流订阅**（仅壳层统一 Presence 提示状态变化） | 持续运行直至自然结束或用户停止 |

## 8. 交互目标、悬浮 Composer、划词内联与 AI 操作接管

- 每个交互实例绑定 `InteractionTarget { conversationId }`，并在交互表面常显目标身份、执行主机（本地/远端）与当前项目。
- 目标只由用户显式改变（选择交流对象、聚焦某会话的 Composer、命令）；查看资源、切换空间、选中内容、打开浮窗都不改变目标或其工作目录。
- 草稿按目标会话持久保存在本地，与视图挂载形态无关；主时间线底栏 Composer、窗内悬浮 Composer 与桌面端全局呼出悬浮 Composer 共享同一草稿与发送恢复权威（绝不变成不同会话）。
- 发送状态以原生回执为准：回执前只显示“发送中”。
- **划词内联交互**：在文件预览、代码/富文本编辑器与对话消息中划选文本时，就地展示轻量浮动操作条（带入当前对话草稿含真实 `excerpt` 与行号范围 / 快捷提问），遵循 D30 只作用于当前显式目标会话。
- **AI 操作观察、打断与接管（D35）**：
  - **文件与受管文档**：以服务端每文件 `ResourceWriterLease` 替代项目级猜测，AI 写入时展示精确写者身份、`ActiveWriterVeil` 与实时进度，提供一键「打断并接管」（停 Run 并暂停该 binding 队列 D22 → 切换可写并载入最新修订）；保存走服务端原子 CAS，冲突展示 Diff 三选一；支持审阅/采纳/微调/驳回 Bot 提交的结构化草案提案。
  - **浏览器 Preview 与 Device**：贯通后端 `SessionControl` 单控权/多观察者契约（桌面与流式双模式），展示「AI 操作中」实时指示与一键「暂停并接管 / 交还 AI」。
  - **Terminal**：如实展示 AI 受管命令状态与输出流，提供一键中断并接管到交互终端，不伪造外部 PTY 独占锁。
  - **通用资源编辑器**：代码文件升级为轻量 `@codemirror/view` 编辑器（保留只读接管态），Markdown/富文复用已装 `@tiptap/*` 提供源码/所见即所得/分屏，CSV/JSON 提供轻量表格/树编辑，并补齐文件区缺失的 `video` 预览分派与按需「另存为/格式转换」入口。

## 9. Presence 与注意力

- Presence 维度：交流、后台工作、等你处理、新成果、未读、生命周期（D31）。汇总选择器在 `client-runtime`，视图只呈现。主提示优先级为：生命周期异常（未就绪/已归档，直接替换主提示） > 等你处理（暖色圆点+阻塞事由） > 失败 > 未读正式消息（提重对象名+最新消息预览+中性灰计数） > 仅后台运行（极轻旋转微环、零数字零红点） > 新成果；悬停显示六维分项，每项可跳转；任何地方不合并为忙/闲。
- **待处理**（壳层）：只收后端状态为“等用户”的项，包括审批通道请求、升级给用户的提问、`waiting` 的 WorkItem、`awaiting_approval` 的 Automation、项目准入审批。处理即消失；会话内卡片与待处理指向同一后端请求，任一处处理两处同步。
- **动态**（视图）：后台结果、Automation 记录、环境事件、缺口；不计数；提醒强度按来源设置，默认静默。系统通知默认关闭。
- 打开、浏览、跳转零模型唤醒；打开“新成果”即记录已查看。

## 10. 动效分层

- **组件内**：组件自行实现与管理，例如按钮反馈、头像状态、工具调用展开、Composer 伸缩。
- **组件间**：由直接组合这些组件的上层负责，例如卡片转为资源视图、Composer 在容器间迁移。
- **空间**：由容器负责，例如空间切换、面板展开、进出临时层、专注模式。
- 三层共享语义 Token（时长档、曲线、减少动效策略），全站包裹 `<MotionConfig reducedMotion="user">`。复杂组件间过渡（凹弧连接页签 `layoutId`、进化版分支轨道、伴侣小卡、暂停队列弹簧抽屉）使用 `motion/react` 树摇原语，简单微交互与高频热路径使用纯 CSS `transform`/`opacity`；流式输出、虚拟列表与拖拽期间不得掉帧；严格遵守 `prefers-reduced-motion`。

## 11. 结构守卫

由 `F0R2` 落地、`F0R3`/`F1i`/`F2` 收紧，写入 `scripts/ci/repository-structure-policy.json` 与 `oxlint-plugin-exodus`：

- `apps/web/src/{ui,shell,space,domains,gallery}/**`（含 `F0R2` 同步迁移的 `exodus/debug/`）不得导入任何旧 ADE 外壳或旧原语样式（`components/ChatView`、`components/Sidebar`、`components/chat/ChatComposer`、`components/ui/`、`composerDraftStore`、`rightPanelStore`、`index.css` 等）。
- 旧代码只能导入能力域的公开积木/组件；能力域之间只经公开清单、组件与类型；禁止循环依赖；`ui/**` 各子目录严格遵守 `siblingBudgets`（`≤ 12`）。
- 旧目录（`components/` 根、`components/chat/`、`components/ui/`、`src/` 根）禁止新增文件，白名单只减不增。
- 通过 `oxlint-plugin-exodus` 规则守卫新外壳（`ui/tokens.css` 定义处除外）不得写硬编码原始颜色字面量，只用 `DESIGN.md` 语义 Token 与 `ui/` 原语。

## 12. 反模式

1. 按线程键存面板状态，或让视图读路由线程。
2. 巨型 `switch` 分发面板内容、每种能力一个 `onAdd*`。
3. 壳层硬编码某个导航或能力视图。
4. 关闭视图即停止观察、终端或工作；或反过来让所有页签常驻挂载。
5. 挂载全部槽位再各自 `return null`。
6. 用 Jotai、Module Federation 或重型 DI 做注册表。
7. 布局里存文件内容、Diff、消息或其他载荷。
8. 把对话形态（时间线、浮动 Composer）做成不同会话。
9. 新能力散弹式修改多个视图与壳层。
10. 为未上线的第三方组件预建 SDK、市场或动态加载机制。

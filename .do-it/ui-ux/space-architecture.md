# Exodus 前端空间与组件架构契约

**状态**：F0 架构定稿（2026-11-26；2026-11-28 同步 `ui/` 独立原语域、全面拆积木边界与 `motion/react` 动效分层）。产品决定见 [product.md](../specs/product.md) D25、D26、D29–D33；Worker、待处理与送达语义见 D14、D18、D19、D27 与 [conversations §8](../specs/conversations.md#8-worker)。视觉与四大招牌件工艺见 [DESIGN.md](DESIGN.md)，总览见 [ui-ux/README.md](README.md)。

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

## 2. 依赖方向

- 单向：Shell → Space → Container → View → Component。View 只依赖 `client-runtime`（投影与命令）、`ui/` 原语与本能力域内部模块（严禁依赖旧 `components/ui/` 或旧 `index.css`）。
- 视图之间不导入彼此的内部实现。跨视图协作只经三条通道：`ResourceRef`、`client-runtime` 的命令与投影、Shell 提供的“打开资源”请求。
- 只有 Shell 与 Space 知道布局。视图不知道自己挂在哪个容器，也不从路由读取会话或线程。
- 后端不知道布局、主题、组件挂载位置；前后端之间只有查询、命令、事件、投影与资源引用。

## 3. 目录与能力域

前端彻底去掉 `exodus/` 外壳，按底座直挂 `apps/web/src/` + 业务能力域收敛在 `apps/web/src/domains/` 组织（不按左中右栏组织，旧 T3 遗产封存于 `components/` 至 `F1i` 整包删除，历史 `exodus/debug/` 随 `F0R2` 迁入 `observability/debug/` 并删除 `exodus/`）：

| 目录                    | 能力域              | 一期主要视图与组件                                                                                                                                                                          |
| ----------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui/`                   | 设计底座            | 按 ≤12 同级子域分仓：`ui/tokens.css`、`icons.tsx`、`primitives/`（输入与按钮控件）、`overlays/`（浮层/悬浮小卡/页内搜索）、`layout/`（布局与反馈原语）、`surfaces/`（毛玻璃浮岛与动画容器） |
| `shell/`                | 壳层                | 字标、空间切换、待处理指示、命令面板宿主、设置覆盖层宿主                                                                                                                                    |
| `space/`                | 空间                | Space 模型与持久化、布局引擎适配器、容器宿主、视图注册表、临时层、通用资源卡                                                                                                                |
| `gallery/`              | 画廊（仅 dev/test） | 五态画廊宿主与 `F0R3` 高保真视觉北极星样板（不进生产主入口，挂载 `/_gallery`）                                                                                                              |
| `domains/relations/`    | 关系                | 通讯录、Presence 呈现、身份头像、Bot 资料、首次启动与创建 Bot                                                                                                                               |
| `domains/conversation/` | 交流                | 会话时间线（Main、Room、Fork，Worker 只读）、长历史导航、富内容渲染                                                                                                                         |
| `domains/interaction/`  | 交互                | Composer、交互目标与草稿、编辑器内核与提及、语音输入                                                                                                                                        |
| `domains/work/`         | 工作                | 后台工作、待处理、动态、Automation 管理                                                                                                                                                     |
| `domains/files/`        | 文件                | 文件树、文件预览器                                                                                                                                                                          |
| `domains/editing/`      | 编辑                | 项目文件编辑、专注模式                                                                                                                                                                      |
| `domains/git/`          | Git                 | Diff 渲染、Git 工作台                                                                                                                                                                       |
| `domains/environment/`  | 环境                | 终端、浏览器预览、设备、环境订阅与观察空间                                                                                                                                                  |
| `domains/settings/`     | 全局应用            | 设置分组、空间与组件管理、关于我、模型与连接、次级入口                                                                                                                                      |

- 认知域（记忆图谱等）随 Alaya 二期再建，一期不建空目录。
- 每个能力域对外只暴露视图清单、公开组件与类型，其余为内部实现。
- 从旧代码拆洗出的可复用积木迁入对应能力域（共享型底层内核由旧外壳改指新位置，旧实现删除；UI 原语在 `ui/` 独立建仓，旧 `components/ui/` 保旧页至 `F1i` 整包删除）；旧外壳在退役前可导入能力域的公开积木，反向禁止。
- 能力域内同级模块超过 10–12 个时，按真实子域分目录；不建 `utils`、`helpers`、`common`。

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

## 6. 布局、液体吸附、临时层与持久化

- 一期容器：导航槽、活动区、资源区（可折叠，内部为页签组且支持资源区内最多 2 栏拆分）、壳层覆盖层、右侧悬浮毛玻璃互斥卡槽（伴侣小卡 ↔ 收件匣）、临时层。**一期即支持轻量液体吸附拖拽组合**（页签重排、活动区↔资源区移动、资源区内最多拆两栏，带 28/44px 磁吸滞回与弹簧幽灵预览，拖拽完成即直接持久保持用户排好的空间布局）；自由多格浮动与多窗口后置，且不得因一期实现而重写视图模块。
- `SpaceLayout` 版本化（v2）：
  - `activity: { anchor: "interaction-target"; extras: ViewGroup }`：活动区主会话永远跟随当前交互目标，空间不保存具体会话（彻底守住 D30）；
  - `resources: { panes: [ViewGroup] | [ViewGroup, ViewGroup]; split?: { orientation; ratio }; collapsed; preferredWidthPx }`；
  - `navigation: { expanded; view }`。
  - 只存各容器视图实例（`ResourceRef` 与 `identityKey`）、页签顺序与活动项、尺寸、折叠状态、必要定位（滚动锚点、选中项），绝不存业务载荷。
- 两层布局：
  - **保存层**：Space 的用户自由排布布局，拖拽落位、调宽或开关面板直接自动持久化（去抖），保持用户拖拽完毕后的样式；默认空间随时可「恢复系统默认」。
  - **临时层栈**：点开一次性临时查看（进入 Worker 或 Fork、专注模式）压入临时层；“返回”或关闭即弹出并恢复保存层。
- 布局引擎通过适配器接入：`LayoutEngine { mount(host, bindOutlet), apply(frame: LayoutFrame), read(): SpaceLayout, onChange(listener) }`。业务层只认版本化 `SpaceLayout`（含 `navigation` / `activity` / `resources` 与 `ViewRef`），不读写引擎自有格式。
  - **已定选型（`F0R1a` 真 DOM 验证结论，2026-11-28）**：采用 **`react-resizable-panels@4.24.3`**（`15.73 kB gzip`，零供应商样式表与默认 chrome 覆盖，原生支持 React 19 + React Compiler，且其 `Workspace` API 已验证可支撑二期窗内分屏/浮动/恢复；相较 `dockview-react@8.10.0` 的 `103.68 kB gzip` + 供应商 CSS 显著更轻）。
  - **关键实现约束**：① `keepAlive` 由窗口级注册表按 `identityKey` 维护单一稳定 portal 目标，跨容器或进出惰性停放区前捕获并在恢复可测量后还原滚动；② 导航槽置入 resize group 外（锁 `54px / 228px`），切窄屏 Sheet 断点时先移走 View 再卸载 split 组以避免 `ResizeObserver` 警告；③ 扣除分隔条宽度后再钳制右栏，保证对话中栏硬底线 `≥ 420px`（剩余不足 `420 + 280px` 时转 Sheet）；④ 拖拽缩放与液体吸附拖拽期间暂停凹弧页签 `layoutId` 投影，并从布局完成回调值持久化（不读取同步 DOM 宽度以兼容键盘缩放）。
- 一期按客户端本地持久化，键名统一使用 `exodus:` 前缀；跨设备同步后置。

## 7. 空间生命周期与切换

- **初始仅一个「默认空间」（不设预设模板）**：固定标识；以图标加文字表明默认，不只靠颜色；默认组合为导航槽（通讯录）、活动区（跟随当前交互目标）、资源区（折叠）。用户可自由拖拽调整并保持，不可删除，随时可「恢复系统默认」。
- **自定义空间**：本质上因用户自由拖拽编排不同视图组合而生——可新建（从当前或干净布局开始）、自由拖拽调整并直接保持拖拽后的样式、重命名、复制、删除。
- **切换入口**：窗口左上角手写字标右侧 `10px` 处的紧凑下拉，命令面板与快捷键同等可用；一期在同一窗口内切换。
- 切换只改变视图组合，不改变交互目标、执行、记忆或订阅，不发送任何命令，也不唤醒模型。

## 8. 交互目标与草稿

- 每个交互实例绑定 `InteractionTarget { conversationId }`，并在交互表面常显目标身份与当前项目。
- 目标只由用户显式改变（选择交流对象、聚焦某会话的 Composer、命令）；查看资源、切换空间、选中内容都不改变目标或其工作目录。
- 草稿按目标会话持久保存在本地，与视图挂载无关；同一目标多处呈现共享同一草稿权威。草稿只存未发送内容与附件引用；模型、项目、队列等领域状态只来自 `client-runtime` 投影。
- 发送状态以原生回执为准：回执前只显示“发送中”。
- 选区指令发往目标会话并附选区引用（后置功能，契约预留）。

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

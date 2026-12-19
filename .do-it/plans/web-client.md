# 专项 · 前端状态权威、启动体积与渲染

**目标。** 按[前端分层与状态归属](../../docs/internals/web-ui.md)收口：业务状态只由 client-runtime 推导，Web 只做绑定与呈现；启动只加载首屏需要的代码；投影更新只重渲染受影响的组件。保留现有行为、设计与可达性，不靠删功能或放宽守卫达标。

**完成标准。** 每张卡给出改前改后的同场景证据：组件与浏览器回归、启动分包 gzip 体积或渲染次数，以及正式应用的人工复核。按[前端评审](../../.agents/skills/frontend-review/SKILL.md)分别记录代码、视觉、交互与运行时证据。

## 现状（基线 `4d89d3387`）

视图已通过 `space/exodusViewManifests.ts` 全部懒加载，Git、终端、设备与画廊不在首屏包内，也没有平行的 `zustand` store。问题集中在以下几处：

| 问题                    | 证据                                                                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Composer 自算队列与插话 | 已由 W1 收口。原先 Web 与移动端各自推导，规则不同但在 Pi 下无可见差异：Pi 声明支持插话，`queuePosition` 与 `ordinal` 顺序一致。移动端多要求 provider 回合已就绪，而服务端会延后执行提前到达的插话                                                                  |
| 启动包偏重              | W2 前首屏 151 个 JS 分包 gzip 1460.1 KiB、CSS 131.7 KiB，最大的 `messages` 分包（Effect 与 contracts schema）290 KiB 不在本卡范围。KaTeX 与 `unbash` 已移出首屏；源码控制的 `export *` 总出口仍把约 215 KiB 源码带入首屏，`ChatMarkdown` 等 15 个 Web 文件从它导入 |
| 整份投影订阅            | 46 个文件调用 `useExodusDomainProjection`；只推进游标时 reducer 也返回新对象。实测（`hotspotRegressions` 浏览器用例，8 次与当前 Main 无关的更新）：Composer 与对话头部组件本就为 0，时间线容器每次都重渲染，连带全部可见行、消息与工具轨迹，共约 1120 次组件渲染   |
| 设置一次性取数          | `ConnectedSettingsOverlay.tsx` 不论当前分区都发起资源、用量、额度、访问变更、存储与备份等查询；`SettingsSurfaceProps` 约 100 个可选属性                                                                                                                            |
| 第二套客户端状态        | `environments/settings/clientSettings.ts` 自带监听、快照、水合与持久化队列，并保留旧版模型偏好迁移；29 处 RPC 或查询定义写在 Web，部分位于视图文件                                                                                                                 |
| 手写原语与压线文件      | Composer 模型选择、`DockContextMenu`、`SpaceSwitcher` 自写菜单与键盘处理；约 21 个文件卡在 800 行上限下，出现单字母命名和一行转发文件                                                                                                                              |

## 工作卡

| 卡                                 | 交付                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 验证                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| W1 · Composer 状态（已完成）       | client-runtime 的 `deriveThreadQueue` 按服务端规则统一推导：按 `ordinal` 投递顺序排列，运行中的 attempt 在 provider 回合就绪前即可插话，已知不支持插话的模型禁用插话，暂停时仍可发送插话但不能提升。Web 与移动端都从它映射，删除 Web 侧推导。思考指示仍是 Main 的呈现逻辑，留在 Web                                                                                                                                                                                                                                                          | client-runtime 与 Web 组件测试；正式应用的 Main 与 Room 发送和移动端真机 `NOT_VERIFIED`                   |
| W2 · 启动体积（代码已接入）        | KaTeX 由共享 Markdown 管线改为宿主注入，Web 在消息可能含公式时按需加载 KaTeX 与样式，加载前以 TeX 源文显示，加载失败时本次会话保持源文。`embeddedScripts`（含 `unbash`）只给移动端，移出 `work-log` 总出口、改为独立子路径。实测首屏 JS gzip 1460.1 → 1365.2 KiB，CSS 131.7 → 124.0 KiB。源码控制改用显式子路径，按能力拆开环境初始化。固定 Node 26.13.1 重新对照，首屏 JS gzip 1367.1 → 1353.6 KiB（151 → 152 块），CSS 均为 124.8 KiB。测量采用 `pnpm --dir apps/web build`，从 `src/main.tsx` 沿清单静态 imports 去重，逐文件 gzip 后求和 | 同一构建脚本前后对比；公式按需加载、MathML 与 KaTeX 字体的浏览器测试；正式应用首屏与长历史 `NOT_VERIFIED` |
| W3 · 投影订阅（Main、Room 已接入） | 已完成：`environments/exodus.ts` 的 `makeConversationDomainSlice` 按会话派生领域投影切片，字段为同一记录、同序记录或字段相同的视图对象时不通知读者；时间线容器与会话工作区改读切片，分叉与历史导航在执行时读取最新投影，分支轨道独立订阅。同一用例降到约 275 次，时间线行不再重渲染。对话头部按当前 Bot 订阅身份与就绪度，朗读按钮共享绑定所有者，分支轨道独立读切片。Room 时间线和投递条共享按房间比较的记录，保留成员、历史作者、跨房间父消息、授权和绑定变化。低频页面按需迁移。                                                          | `hotspotRegressions` 新用例从红变绿；长对话滚动与正式应用 `NOT_VERIFIED`                                  |
| W4 · 设置分区（代码已接入）        | 每个分区一个连接容器，只在进入该分区时挂载和取数，拆分 `SettingsSurfaceProps`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 打开设置只发当前分区请求；切换分区保持滚动、焦点与自动保存                                                |
| W5 · 状态权威（代码已接入）        | 客户端设置 store 移入 `client-runtime/host/settings` 并删除旧版迁移；Web 内的 RPC 与查询定义及事项分页移入 client-runtime 对应领域，Web 只留薄绑定                                                                                                                                                                                                                                                                                                                                                                                           | 刷新与多窗口读回一致；断线与未知态保持未知                                                                |
| W6 · 原语与文件切分（代码已接入）  | 三处手写菜单改用 `ui/overlays`；沿真实领域边界拆分设置类型、Composer 与时间线，删除一行转发文件                                                                                                                                                                                                                                                                                                                                                                                                                                              | 键盘、焦点返回、窄窗与减少动态效果                                                                        |

**顺序。** W1 → W2 → W3 → W4 与 W5 并行 → W6。W1 和 W3 把状态推导与订阅收进 client-runtime，[执行内核替换](execution-kernel.md)的 K7 届时只改 client-runtime 内部数据源。W3 与 W5 会改 client-runtime 的 `package.json` 导出，由协调者串行合入。

## 已保留的连接职责

- 连接层保留 PR 路由授权，Git 写操作仍在执行前复核权限。三包类型检查、结构检查、Web 42 项、移动包 114 项、client-runtime 14 项测试通过。移动设备原生联验 `NOT_VERIFIED`。

## 主区验证记录

在联机状态下收到已失效的会话绑定时，输入框显示失效提示，保留草稿且禁止发送。断线时继续显示连接状态。正式 Web 的 `worker-project` 验证了撤权、改用新段和重启不重放。运行 `pnpm --dir apps/web exec vp test run --maxWorkers 2 ConnectedExodusComposer.test composerInteraction.test composerRoomRecipients.test hotspotRegressions`，首轮 Room 性能用例未模拟连接状态，补齐夹具后 4 文件 48 项通过。

最近一次构建从 Vite 清单的 `src/main.tsx` 遍历静态导入，各文件分别 gzip 后求和。JS 153 块、1357.3 KiB，CSS 124.8 KiB。以下 Room 与 Worker 变更合计源码 +179/−99、测试 +47/−1。

Room 头部直接使用领域成员和项目。管理弹窗与内联伙伴卡复用上层数据，独立侧栏只订阅该环境内活跃成员各段绑定的线程，保留历史段仍在运行的状态。Main 的两个 Worker 卡片入口都按行传入派发锚点，跨轮只展示该行的事项，同轮多项仍叠放。

`pnpm --dir packages/client-runtime exec vp test run --maxWorkers 2 test/conversation/room/selectors.test.ts` 通过 3 项。Web 用同一参数在 `apps/web` 分别跑 `ConnectedRoomCompanionCard roomManagementController hotspotRegressions` 和 `ConnectedWorkerLayerView.test ConnectedConversationWorkspace.test`，通过 15、33 项。领域流尚缺 Main 消息和完整 Run、队列及审批信息，Web 与移动端仍需旧线程流。

在同一长对话中分别推进游标和修改另一位 Bot 的名称各 8 次。扩大计数范围后发现后一组仍触发对话头部 8 次渲染。按主体过滤后，Composer、两层头部、时间线、分支历史与轨道、朗读按钮、消息和行这 9 个组件在两组更新中都为 0。此数字只适用于上述组件。

设置按当前分区挂载，新增切换与卸载测试。客户端设置的水合、写队列与快照归 client-runtime，Web 负责宿主存储和 React 绑定。事项回执按 256 个来源分页。空间切换、停靠菜单与模型选择复用共享菜单。

仓库根执行 `pnpm --dir apps/web exec vp test run --maxWorkers 2 hotspotRegressions ConnectedSettingsOverlay SettingsRail.browser SettingsMotion.browser SpacesSettings.browser SettingsSurface.test settingsProjection.test googleSignInFeedback useProviderAuthController.test composerWritingSurface ConnectedExodusComposer exodus.test.ts useSettings.test.ts useSettings.favorites MessageReadAloudButton ConversationTimelineView Matter.browser textDirection.test ConversationHeader.test BackupSettingsSection`，22 文件 235 项通过，包含 Chromium 组件回归。正式整窗交互另见[验收记录](acceptance.md#本地正式-web-复跑)。

Room 记录与投递条、热点、日常文件视图在 `apps/web` 执行 `pnpm exec vp test run --maxWorkers 2 roomTimelineRecords ConnectedRoomDeliveryStrip RoomPendingApprovals hotspotRegressions DailyFilesView.browser`，6 文件 27 项通过。加入 Room 和身份分区后按同一构建清单统计入口静态依赖，153 块，JS gzip 1355.8 KiB，CSS gzip 124.8 KiB。长列表滚动和 Room 实际渲染次数仍待单独测量。

正式 Web 执行 `node .github/scripts/verify-conversation-journey.mjs . --browser settings` 通过。常规分区修改终端关闭确认并等待已保存，切换到备份分区后才发出存储请求，返回后保留滚动位置。Escape 返回设置入口焦点，刷新与同一浏览器上下文第二页读到相同值，480px 窄窗和减少动态效果下可操作。模型请求为零。

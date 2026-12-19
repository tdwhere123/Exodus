# 专项 · 前端状态权威、启动体积与渲染

**目标。** 按[前端分层与状态归属](../../docs/internals/web-ui.md)收口：业务状态只由 client-runtime 推导，Web 只做绑定与呈现；启动只加载首屏需要的代码；投影更新只重渲染受影响的组件。保留现有行为、设计与可达性，不靠删功能或放宽守卫达标。

**完成标准。** 每张卡给出改前改后的同场景证据：组件与浏览器回归、启动分包 gzip 体积或渲染次数，以及正式应用的人工复核。按[前端评审](../../.agents/skills/frontend-review/SKILL.md)分别记录代码、视觉、交互与运行时证据。

## 现状（基线 `4d89d3387`）

视图已通过 `space/exodusViewManifests.ts` 全部懒加载，Git、终端、设备与画廊不在首屏包内，也没有平行的 `zustand` store。问题集中在以下几处：

| 问题                    | 证据                                                                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Composer 自算队列与插话 | `domains/interaction/composer/composerProjection.ts` 的 `deriveConversationQueueStateFromThread` 自行推导 `canSteer` 与排序，未用 client-runtime 的 `deriveThreadQueueWorkflowState`；后者还检查模型是否支持插话、用户暂停和自动完成回报，移动端已采用 |
| 启动包偏重              | 首屏静态依赖约 4.4 MiB（未压缩）。KaTeX 约 586 KB 由 `markdownWebHast.ts` 无条件引入；`unbash` 约 238 KB 进入 Worker 投影分包；`connection/runtime.ts` 把 `PullRequestDiffLoader.layer` 装进核心运行时，并经 `export *` 带入约 35 个源码控制模块       |
| 整份投影订阅            | 46 个文件调用 `useExodusDomainProjection`，包括外壳根、时间线容器与 Composer；只推进游标时 reducer 也返回新对象。实际渲染次数未测                                                                                                                      |
| 设置一次性取数          | `ConnectedSettingsOverlay.tsx` 不论当前分区都发起资源、用量、额度、访问变更、存储与备份等查询；`SettingsSurfaceProps` 约 100 个可选属性                                                                                                                |
| 第二套客户端状态        | `environments/settings/clientSettings.ts` 自带监听、快照、水合与持久化队列，并保留旧版模型偏好迁移；29 处 RPC 或查询定义写在 Web，部分位于视图文件                                                                                                     |
| 手写原语与压线文件      | Composer 模型选择、`DockContextMenu`、`SpaceSwitcher` 自写菜单与键盘处理；约 21 个文件卡在 800 行上限下，出现单字母命名和一行转发文件                                                                                                                  |

## 工作卡

| 卡                  | 交付                                                                                                                                               | 验证                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| W1 · Composer 状态  | Composer 改用 client-runtime 推导的队列与插话状态，思考指示等 Web 需要的字段并入同一函数，删除 Web 侧推导                                          | 不支持插话的模型不提供插话；暂停、自动完成回报与排队顺序与移动端一致；Main 与 Room 正式发送      |
| W2 · 启动体积       | 检测到公式时再加载 KaTeX 与其样式；`unbash` 按需加载；PR diff loader 移到 PR 视图运行时；源码控制改用显式子路径导出                                | 首屏分包 gzip 前后对比；历史消息里的公式与代码块首次渲染不闪烁、不丢内容                         |
| W3 · 投影订阅       | client-runtime 提供按会话、按 Bot 的选择器与等值比较，只推进游标时不产生新状态；从外壳根、时间线与 Composer 开始迁移 46 处订阅                     | 先用 `architectureBaseline` 与 `hotspotRegressions` 浏览器测试测基线，再比较渲染次数与长对话滚动 |
| W4 · 设置分区       | 每个分区一个连接容器，只在进入该分区时挂载和取数，拆分 `SettingsSurfaceProps`                                                                      | 打开设置只发当前分区请求；切换分区保持滚动、焦点与自动保存                                       |
| W5 · 状态权威       | 客户端设置 store 移入 `client-runtime/host/settings` 并删除旧版迁移；Web 内的 RPC 与查询定义及事项分页移入 client-runtime 对应领域，Web 只留薄绑定 | 刷新与多窗口读回一致；断线与未知态保持未知                                                       |
| W6 · 原语与文件切分 | 三处手写菜单改用 `ui/overlays`；沿真实领域边界拆分设置类型、Composer 与时间线，删除一行转发文件                                                    | 键盘、焦点返回、窄窗与减少动态效果                                                               |

**顺序。** W1 → W2 → W3 → W4 与 W5 并行 → W6。W1 和 W3 把状态推导与订阅收进 client-runtime，[执行内核替换](execution-kernel.md)的 K7 届时只改 client-runtime 内部数据源。W3 与 W5 会改 client-runtime 的 `package.json` 导出，由协调者串行合入。

## 待决定

- `connection/storage.ts` 与 client-runtime 连接监管中的 PR 路由授权。它是否仍属于核心连接职责，决定 W2 能否把 PR 相关代码完全移出首屏。

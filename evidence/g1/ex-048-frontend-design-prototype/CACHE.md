# CACHE｜§18.8 单一服务端缓存决策

## 决策（唯一）

**TanStack Query（`@tanstack/react-query`）作为唯一服务端业务状态缓存层。**

- 服务端真源形态：`snapshot + incremental sync projection`（本原型用 `fetchSnapshot` / `applyIncrementalDemo` mock 表达）。
- Query keys 命名空间：`["server", …]`（见 `apps/desktop/renderer/src/cache/keys.ts`）。
- Provider：单一 `queryClient`（`cache/queryClient.ts`）。

## 为什么选它

- 与「快照 + 增量投影」契合：query 存投影结果，invalidate/setQueryData 模拟增量。
- 避免 Context 业务 store、自研 global store、另一套 Query 缓存并行成为第二真源。
- 渲染层依赖仍限于 contracts + React 栈（加 Query）；无 Runtime HTTP。

## UI-only（不得当作服务端真源）

`state/uiStore.ts`：导航、选中项、检查器开关、主题、按房间草稿、展开态、演示状态下拉。

## 乐观更新边界

| 允许 | 禁止 |
| --- | --- |
| 消息「pending-send」 | 批准「已批准」 |
| | 工作项 / 任务「成功」 |

批准 UI 明确不写乐观成功；须等后续真实快照确认（本卡未接线）。

## 明确不采用

- 不另建业务 Context 真源。
- 不引入第二全局 store 镜像服务端实体。
- 不在组件本地 `useState` 缓存服务端列表作为权威。

# KNOWN-RISKS

1. **HTTP `/v1/biz/work-items*` 未接线**：领域 API + 单测可验收；对外 HTTP 后置，避免与 011 合同路由冲突。
2. **Desktop WorkItemsPage 仍假数据**：本卡未改 011/桌面渲染；任务卡投影后置。
3. **并发双写同 WorkItem**：epoch 守卫在 `applyWorkOutcome`；依赖 SQLite 单写者。跨进程文件锁未做分布式选举。
4. **unknown → WorkItem `review`**：带 unresolved 时写入 `waiting_reason=unresolved:…`；UI 不得把 review/unknown 当成功（声明）。
5. **同 epoch 多 Attempt**：未强制“同时仅一活跃 Attempt”；改派/作废应 `bumpAssignmentEpoch` 或 `assignWorkItem`。未 bump 则同 epoch 后写可覆盖（调用约定）。
6. **Pi 全量任务图恢复 / 授权 epoch 端到端编排**：本卡落地 assignment_epoch 写守卫与 abort 策略；完整 Pi 任务恢复后置。
7. **未抬入**：011 UI、013 执行内核、012 Policy 扩面、room_members、global-stop、048。

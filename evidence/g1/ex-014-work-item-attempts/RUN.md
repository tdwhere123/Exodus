# RUN｜WorkItem / Attempt 领域

时区：Asia/Taipei。

## 方法

1. 分支 `g1/work-item-attempts`，基线 `569e552d75e25ebda5edc9253e5beee0cb77d724`，实现 tip `0d82895e6c15460faf84e30f0dc351896dca4738`
2. `git fetch` 后 `git rebase 569e552d…`（无冲突）
3. `export COREPACK_HOME="$HOME/.local/corepack"`；必要时 `pnpm install`（main 新增 `@exodus/workspace-search`）
4. `pnpm typecheck` / `pnpm build` / `pnpm test`；biz：`node --test --import tsx` 覆盖 `work-items/store/agent-registry/messages/outbox/view/hub`
5. 短抽 raw：`raw/rebase-569e552d/`；`sha256sum -c SHA256SUMS`

## 结果摘要

- Node / pnpm：见 `raw/rebase-569e552d/versions.txt`
- rebase 短抽：`FULL_SUITE_OK`（typecheck/build/test EXIT 0；biz-unit 43 pass）
- 探针：epoch-stale-reject / abort-ne-success / long-task-chat-free / schema-migrate-v4 均为 PASS（Acc：long-task-chat-free=域层可 post ≠ Pi 不堵聊）

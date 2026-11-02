# RUN｜WorkItem / Attempt 领域

时区：Asia/Taipei。

## 方法

1. 分支 `g1/work-item-attempts`，基线 `4c9a94787f94c13e23baa7725c61fc6f1b3e2449`，tip `1c6f9451566f513bcf52ef376101f1df64b1b388`
2. `export COREPACK_HOME="$HOME/.local/corepack"` 后：`pnpm typecheck` / `pnpm build` / `pnpm test`
3. 针对性：`node --test --import tsx apps/runtime/src/biz/{work-items,store,agent-registry,messages,outbox}.test.ts apps/runtime/src/biz/view/hub.test.ts`（在 `apps/runtime` 下相对 `src/...`）
4. `sha256sum -c SHA256SUMS`

## 结果摘要

- Node / pnpm：见 `raw/versions/versions.txt`
- full suite：`FULL_SUITE_OK`（`raw/full-suite/`）
- 探针：epoch-stale-reject / abort-ne-success / long-task-chat-free / schema-migrate-v4 均为 PASS

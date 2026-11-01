# Exodus

Exodus: local durable multi-agent workbench (Linux V1). Design and docs live in Notion.

## Workspaces

| Package | Path | Role |
| --- | --- | --- |
| `@exodus/contracts` | `packages/contracts` | DTO / schema / error codes / business IDs (no Pi, no Electron) |
| `@exodus/runtime` | `apps/runtime` | Runtime service bootstrap shell |
| `@exodus/desktop` | `apps/desktop` | Electron main / preload / renderer shell |

Requires Node `>=22.19.0` and pnpm `>=10`.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
pnpm --filter @exodus/runtime start
```

G0 biz-outbox sources remain at `src/biz-outbox/**` with probes under `tests/biz/**` and `tests/upstream/**`.

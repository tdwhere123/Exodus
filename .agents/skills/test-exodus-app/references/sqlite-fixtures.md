# Isolated SQLite fixtures

Read this only when the test needs database inspection or fixture data.
Use the running task's explicit isolated base directory. Never copy a live
user database, migrate it for a test, or read protected host configuration.

## Discover the current schema

`apps/server/scripts/exodus-sqlite-state.ts` is the existing query/fixture tool;
it uses `<base-dir>/userdata/statev2.sqlite`, protects host paths, and backs up
fixture mutations. Inspect its current help and implementation before use:

```bash
node apps/server/scripts/exodus-sqlite-state.ts --help
node apps/server/scripts/exodus-sqlite-state.ts query \
  --base-dir /absolute/path/to/worktree/.exodus \
  --sql "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"
```

Use the base directory printed by the task's dev runner; the path above is an
example, not a directory to create blindly. For writes, stop the owned server
first and use the tool's supported mutation operation after reading its help.
Keep SQL in a task-local file when it is nontrivial.

The authority is the current migration manifest in
`apps/server/src/composition/startup/migrations/Migrations.ts` and the relevant
domain's contracts. Do not infer a V1 auto-import path from old documentation
or bypass migration conflicts by editing the migration history table.

## What fixtures can establish

- Visual fixtures may seed valid current-schema data to exercise long names,
  long history, partial state, or error presentation. Label that evidence as
  rendering/interaction only.
- Behavior and permission tests must go through the real acceptance owner,
  command path, transactions, and projections. Direct inserts cannot prove
  those paths work.
- For model behavior use the existing local harness under
  `apps/server/test/testkit/pi/`; inspect the focused test and `piTestHarness.ts`.
  Do not switch to a paid provider to make a scenario easier.

After controlled writes, validate relevant foreign keys and projections,
restart only this task's server, and record the fixture recipe. Generated
databases, tokens, screenshots, and local backups stay outside committed source.

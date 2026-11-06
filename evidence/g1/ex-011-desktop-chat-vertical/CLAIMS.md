# CLAIMS｜桌面聊天纵链（领域 Pi wire · 有条件通过）

- **基线**：见 （ = 当前 main，含已合 EX-014；由  起本地 rebase 至此）
- **契约**： v0
- **证据包**：
- **审 tip（领域功能，rebase 后）**：
- **审 tip（前端，rebase 后）**：
- **本轮 tip（typecheck TS2375 修复，rebase 后）**：
- **rebase**：本地已 rebase onto ；**未 push**；push 须 force-with-lease 另经 review

## 本轮主张（领域）

1. lifecycle ：writable 时挂  +  + generation cancel register。
2. post + deliveries：ensure session_map → outbox → Pi submit；无 vault 密钥 →  / （勿假成功；不写 global-stop）。
3.  下 HTTP session stop → （generation cancel）。
4.  vault 包装： 下 omit absent （修 CI TS2375）；不放宽 tsconfig、无类型断言。
5. rebase 后自测 raw（）：runtime/repo typecheck PASS；根 
> exodus@ build /workspace/projects/exodus-eng/Exodus-ex011
> pnpm -r --if-present build

Scope: 4 of 5 workspace projects
packages/contracts build$ tsc -b
packages/workspace-search build$ tsc -b
packages/workspace-search build: Done
packages/contracts build: Done
apps/desktop build$ tsc -b && vite build
apps/runtime build$ tsc -b && mkdir -p dist/biz && cp src/biz/schema.sql dist/biz/schema.sql
apps/runtime build: Done
apps/desktop build: vite v6.3.5 building for production...
apps/desktop build: transforming...
apps/desktop build: ✓ 112 modules transformed.
apps/desktop build: rendering chunks...
apps/desktop build: computing gzip size...
apps/desktop build: ../dist/renderer-ui/index.html                   0.42 kB │ gzip:  0.30 kB
apps/desktop build: ../dist/renderer-ui/assets/index-JZtM7r8E.css    2.66 kB │ gzip:  1.07 kB
apps/desktop build: ../dist/renderer-ui/assets/index-BaowD3KZ.js   278.22 kB │ gzip: 86.68 kB │ map: 1,198.28 kB
apps/desktop build: ✓ built in 922ms
apps/desktop build: Done EXIT 0；biz-routes 7/7；runtime test **136/136**（含 main 并入的 work-items）；显式顶层 Pi 5 文件 **24/24**；desktop 28/28；boundaries 9/9。

## 同分支前端（另 tip；阿墨复审已绿）

- bridge 打回修 tip（rebase 后）；desktop 28/28。
- **卡级真实模型 E2E 未通 / 未送验**；用户暂缓真人链；**勿合**直至验证组通过且另授权。

## 明确非主张

- **卡级 E2E（干净 profile → 真实模型回复可见）未通 / 未抬**。
- 有密钥真人模型回合 / 流式投影未钉。
- 默认 
> @exodus/runtime@0.0.0 test /workspace/projects/exodus-eng/Exodus-ex011/apps/runtime
> node --test --import tsx src/bootstrap.test.ts src/lock/write-lock.test.ts src/stop-state/global-stop.test.ts src/profile/open.test.ts src/creds/**/*.test.ts src/pricing/**/*.test.ts src/local-auth/**/*.test.ts src/http/**/*.test.ts src/pi/**/*.test.ts src/execution-env/**/*.test.ts src/policy/**/*.test.ts src/skills/**/*.test.ts src/biz/store.test.ts src/biz/work-items.test.ts src/biz/agent-registry.test.ts src/biz/messages.test.ts src/biz/outbox.test.ts src/biz/view/hub.test.ts

TAP version 13
# (node:2519420) ExperimentalWarning: SQLite is an experimental feature and might change at any time
# (Use `node --trace-warnings ...` to show where the warning was created)
# Subtest: open seeds default entry agent without skill auto-grant
ok 1 - open seeds default entry agent without skill auto-grant
  ---
  duration_ms: 31.227084
  type: 'test'
  ...
# Subtest: schema migrates v1 → v2 and fresh install stamps v2
ok 2 - schema migrates v1 → v2 and fresh install stamps v2
  ---
  duration_ms: 44.247214
  type: 'test'
  ...
# Subtest: model change keeps agentId; revision bumps; old revision readable
ok 3 - model change keeps agentId; revision bumps; old revision readable
  ---
  duration_ms: 30.636118
  type: 'test'
  ...
# Subtest: archive default entry does not invalidate other agents; can set new default
ok 4 - archive default entry does not invalidate other agents; can set new default
  ---
  duration_ms: 30.158757
  type: 'test'
  ...
# Subtest: new global skill id does not auto-grant onto existing agent revisions
ok 5 - new global skill id does not auto-grant onto existing agent revisions
  ---
  duration_ms: 31.807939
  type: 'test'
  ...
# Subtest: attempt freezes config_revision; later model change does not rewrite it
ok 6 - attempt freezes config_revision; later model change does not rewrite it
  ---
  duration_ms: 32.89261
  type: 'test'
  ...
# Subtest: updateAgent optimistic ifMatchRevision conflict
ok 7 - updateAgent optimistic ifMatchRevision conflict
  ---
  duration_ms: 24.18747
  type: 'test'
  ...
# Subtest: create / edit / restore round-trip
ok 8 - create / edit / restore round-trip
  ---
  duration_ms: 48.446236
  type: 'test'
  ...
# Subtest: migrateV1ToV2 is callable explicitly
ok 9 - migrateV1ToV2 is callable explicitly
  ---
  duration_ms: 0.285866
  type: 'test'
  ...
# Subtest: migrateV2ToV3 is callable explicitly
ok 10 - migrateV2ToV3 is callable explicitly
  ---
  duration_ms: 0.263922
  type: 'test'
  ...
# (node:2519421) ExperimentalWarning: SQLite is an experimental feature and might change at any time
# (Use `node --trace-warnings ...` to show where the warning was created)
# Subtest: schema migrates v2 → current and fresh install stamps current
ok 11 - schema migrates v2 → current and fresh install stamps current
  ---
  duration_ms: 65.229429
  type: 'test'
  ...
# Subtest: migrateV2ToV3 is callable explicitly
ok 12 - migrateV2ToV3 is callable explicitly
  ---
  duration_ms: 0.167194
  type: 'test'
  ...
# Subtest: ensureRoom is idempotent get-or-create for dm/group/peer
ok 13 - ensureRoom is idempotent get-or-create for dm/group/peer
  ---
  duration_ms: 23.002497
  type: 'test'
  ...
# Subtest: replay same requestId yields one business message and original ack
ok 14 - replay same requestId yields one business message and original ack
  ---
  duration_ms: 31.756149
  type: 'test'
  ...
# Subtest: same requestId different content raises IDEMPOTENCY_CONFLICT
ok 15 - same requestId different content raises IDEMPOTENCY_CONFLICT
  ---
  duration_ms: 28.475028
  type: 'test'
  ...
# Subtest: host-bound author: client-claimed author is ignored
ok 16 - host-bound author: client-claimed author is ignored
  ---
  duration_ms: 47.971743
  type: 'test'
  ...
# Subtest: missing hostActor is rejected
ok 17 - missing hostActor is rejected
  ---
  duration_ms: 17.449349
  type: 'test'
  ...
# Subtest: refs persist and round-trip via payload authority
ok 18 - refs persist and round-trip via payload authority
  ---
  duration_ms: 52.82299
  type: 'test'
  ...
# Subtest: server ack summarizes outbox queue after commit
ok 19 - server ack summarizes outbox queue after commit
  ---
  duration_ms: 69.64362
  type: 'test'
  ...
# (node:2519422) ExperimentalWarning: SQLite is an experimental feature and might change at any time
# (Use `node --trace-warnings ...` to show where the warning was created)
# Subtest: pending reconcile delivers via injected Pi surface
ok 20 - pending reconcile delivers via injected Pi surface
  ---
  duration_ms: 45.389643
  type: 'test'
  ...
# Subtest: reconcile marks delivered when prior submission observable (crash window)
ok 21 - reconcile marks delivered when prior submission observable (crash window)
  ---
  duration_ms: 30.078556
  type: 'test'
  ...
# Subtest: MAP_CONFLICT stays explicit; inactive map blocks outbox
ok 22 - MAP_CONFLICT stays explicit; inactive map blocks outbox
  ---
  duration_ms: 25.297989
  type: 'test'
  ...
# Subtest: submit error pauses as blocked — never invents success
ok 23 - submit error pauses as blocked — never invents success
  ---
  duration_ms: 30.891363
  type: 'test'
  ...
# (node:2519428) ExperimentalWarning: SQLite is an experimental feature and might change at any time
# (Use `node --trace-warnings ...` to show where the warning was created)
# Subtest: migrate installs schema version and refuses damaged pre-meta db
ok 24 - migrate installs schema version and refuses damaged pre-meta db
  ---
  duration_ms: 39.82535
  type: 'test'
  ...
# Subtest: newer schema version fails closed
ok 25 - newer schema version fails closed
  ---
  duration_ms: 28.172804
  type: 'test'
  ...
# Subtest: room / work_item / approval / task_map round-trip
ok 26 - room / work_item / approval / task_map round-trip
  ---
  duration_ms: 26.68996
  type: 'test'
  ...
# Subtest: MAP_CONFLICT on session_map and task_map
ok 27 - MAP_CONFLICT on session_map and task_map
  ---
  duration_ms: 28.109646
  type: 'test'
  ...
# Subtest: history pagination is bounded — no infinite global array
ok 28 - history pagination is bounded — no infinite global array
  ---
  duration_ms: 55.087586
  type: 'test'
  ...
# Subtest: claiming success before commit is detectable as still-pending
ok 29 - claiming success before commit is detectable as still-pending
  ---
  duration_ms: 40.957193
  type: 'test'
  ...
# (node:2519434) ExperimentalWarning: SQLite is an experimental feature and might change at any time
# (Use `node --trace-warnings ...` to show where the warning was created)
# Subtest: SSE disconnect does not stop outbox advancement
ok 30 - SSE disconnect does not stop outbox advancement
  ---
  duration_ms: 112.88795
  type: 'test'
  ...
# Subtest: reconnect from cursor; gap hints snapshot; history page bounded
ok 31 - reconnect from cursor; gap hints snapshot; history page bounded
  ---
  duration_ms: 35.10671
  type: 'test'
  ...
# Subtest: optimistic success forbidden: publish must not claim approved/succeeded without store
ok 32 - optimistic success forbidden: publish must not claim approved/succeeded without store
  ---
  duration_ms: 29.902705
  type: 'test'
  ...
# (node:2519440) ExperimentalWarning: SQLite is an experimental feature and might change at any time
# (Use `node --trace-warnings ...` to show where the warning was created)
# Subtest: schema v4 installs acceptance_json and attempt assignment_epoch
ok 33 - schema v4 installs acceptance_json and attempt assignment_epoch
  ---
  duration_ms: 31.923384
  type: 'test'
  ...
# Subtest: explicit v3→v4 migration adds columns without wipe
ok 34 - explicit v3→v4 migration adds columns without wipe
  ---
  duration_ms: 23.313947
  type: 'test'
  ...
# Subtest: work item lifecycle: acceptance, waiting_reason, assign bumps epoch
ok 35 - work item lifecycle: acceptance, waiting_reason, assign bumps epoch
  ---
  duration_ms: 26.147395
  type: 'test'
  ...
# Subtest: attempt freezes assignment_epoch and config_revision; list by work item
ok 36 - attempt freezes assignment_epoch and config_revision; list by work item
  ---
  duration_ms: 23.468386
  type: 'test'
  ...
# Subtest: epoch-stale-reject: outdated outcome does not overwrite current result
ok 37 - epoch-stale-reject: outdated outcome does not overwrite current result
  ---
  duration_ms: 38.420576
  type: 'test'
  ...
# Subtest: abort-ne-success: native abort cancels attempt; work item not succeeded
ok 38 - abort-ne-success: native abort cancels attempt; work item not succeeded
  ---
  duration_ms: 40.44076
  type: 'test'
  ...
# Subtest: outcome unknown maps work item to review, not succeeded
ok 39 - outcome unknown maps work item to review, not succeeded
  ---
  duration_ms: 39.646432
  type: 'test'
  ...
# Subtest: long-task-chat-free: running attempt does not block postRoomMessage
ok 40 - long-task-chat-free: running attempt does not block postRoomMessage
  ---
  duration_ms: 61.28182
  type: 'test'
  ...
# Subtest: task-vs-session-map: MAP_CONFLICT still enforced; maps do not cross
ok 41 - task-vs-session-map: MAP_CONFLICT still enforced; maps do not cross
  ---
  duration_ms: 62.272185
  type: 'test'
  ...
# Subtest: attempt waiting requires waiting_reason; illegal terminal transition fails
ok 42 - attempt waiting requires waiting_reason; illegal terminal transition fails
  ---
  duration_ms: 32.963655
  type: 'test'
  ...
# Subtest: migrateV3ToV4 is idempotent on already-v4 columns
ok 43 - migrateV3ToV4 is idempotent on already-v4 columns
  ---
  duration_ms: 22.171655
  type: 'test'
  ...
# Subtest: bootstrap prints ready and serves /health when profile is valid
ok 44 - bootstrap prints ready and serves /health when profile is valid
  ---
  duration_ms: 630.004238
  type: 'test'
  ...
# Subtest: second process cannot acquire write lock while first holds it
ok 45 - second process cannot acquire write lock while first holds it
  ---
  duration_ms: 1371.884964
  type: 'test'
  ...
# Subtest: global stop persists across restart and blocks writable paths
ok 46 - global stop persists across restart and blocks writable paths
  ---
  duration_ms: 1216.990314
  type: 'test'
  ...
# Subtest: damaged data-version fails start and does not recreate a healthy marker
ok 47 - damaged data-version fails start and does not recreate a healthy marker
  ---
  duration_ms: 963.838685
  type: 'test'
  ...
# Subtest: doctor reports real per-item status including damage
ok 48 - doctor reports real per-item status including damage
  ---
  duration_ms: 366.036275
  type: 'test'
  ...
# Subtest: provider store CRUD keeps multiple providers without secrets on disk metadata
ok 49 - provider store CRUD keeps multiple providers without secrets on disk metadata
  ---
  duration_ms: 6.615716
  type: 'test'
  ...
# Subtest: scrubEnvForChild removes known model credential keys
ok 50 - scrubEnvForChild removes known model credential keys
  ---
  duration_ms: 0.837989
  type: 'test'
  ...
# Subtest: real child process: unscrubbed env leaks; scrubbed env does not
ok 51 - real child process: unscrubbed env leaks; scrubbed env does not
  ---
  duration_ms: 53.985552
  type: 'test'
  ...
# Subtest: vault stores secrets with mode 0600 and round-trips by provider id
ok 52 - vault stores secrets with mode 0600 and round-trips by provider id
  ---
  duration_ms: 1.770727
  type: 'test'
  ...
# Subtest: redactSecrets removes known keys from log lines
ok 53 - redactSecrets removes known keys from log lines
  ---
  duration_ms: 0.266008
  type: 'test'
  ...
# Subtest: completed disposition carries the real exit code
ok 54 - completed disposition carries the real exit code
  ---
  duration_ms: 0.529956
  type: 'test'
  ...
# Subtest: timeout and cancel dispositions do not invent an exit code
ok 55 - timeout and cancel dispositions do not invent an exit code
  ---
  duration_ms: 2.763575
  type: 'test'
  ...
# Subtest: restart orphan is unknown without an exit code
ok 56 - restart orphan is unknown without an exit code
  ---
  duration_ms: 0.122469
  type: 'test'
  ...
# Subtest: probeIsolation on linux reports degraded without claiming kernel sandbox
ok 57 - probeIsolation on linux reports degraded without claiming kernel sandbox
  ---
  duration_ms: 0.622248
  type: 'test'
  ...
# Subtest: probeIsolation on win32 is unsupported and does not claim path gate isolation
ok 58 - probeIsolation on win32 is unsupported and does not claim path gate isolation
  ---
  duration_ms: 0.085164
  type: 'test'
  ...
# Subtest: probeIsolation on darwin is unsupported
ok 59 - probeIsolation on darwin is unsupported
  ---
  duration_ms: 0.069257
  type: 'test'
  ...
# Subtest: spawnManaged runs a real command successfully
ok 60 - spawnManaged runs a real command successfully
  ---
  duration_ms: 8.86562
  type: 'test'
  ...
# Subtest: spawnManaged times out without fabricating success
ok 61 - spawnManaged times out without fabricating success
  ---
  duration_ms: 203.915151
  type: 'test'
  ...
# Subtest: spawnManaged cancel kills the process group and leaves unrelated pids alive
ok 62 - spawnManaged cancel kills the process group and leaves unrelated pids alive
  ---
  duration_ms: 159.739879
  type: 'test'
  ...
# Subtest: spawnManaged spills oversized output to an artifact instead of refusing
ok 63 - spawnManaged spills oversized output to an artifact instead of refusing
  ---
  duration_ms: 31.26363
  type: 'test'
  ...
# Subtest: spawnManaged scrubs model credential env by default
ok 64 - spawnManaged scrubs model credential env by default
  ---
  duration_ms: 5.359206
  type: 'test'
  ...
# Subtest: resolveContainedPath accepts a file inside the root
ok 65 - resolveContainedPath accepts a file inside the root
  ---
  duration_ms: 5.346544
  type: 'test'
  ...
# Subtest: resolveContainedPath rejects lexical traversal with parent segments
ok 66 - resolveContainedPath rejects lexical traversal with parent segments
  ---
  duration_ms: 2.217023
  type: 'test'
  ...
# Subtest: resolveContainedPath rejects absolute paths outside the root
ok 67 - resolveContainedPath rejects absolute paths outside the root
  ---
  duration_ms: 4.59417
  type: 'test'
  ...
# Subtest: resolveContainedPath rejects a symlink that points outside the root
ok 68 - resolveContainedPath rejects a symlink that points outside the root
  ---
  duration_ms: 1.549063
  type: 'test'
  ...
# Subtest: resolveContainedPath rejects a directory symlink escape
ok 69 - resolveContainedPath rejects a directory symlink escape
  ---
  duration_ms: 3.608417
  type: 'test'
  ...
# Subtest: isPathInsideRoot treats the root itself as inside
ok 70 - isPathInsideRoot treats the root itself as inside
  ---
  duration_ms: 0.118184
  type: 'test'
  ...
# Subtest: clean-profile: default agent, post+list messages, hostActor bound
ok 71 - clean-profile: default agent, post+list messages, hostActor bound
  ---
  duration_ms: 782.737831
  type: 'test'
  ...
# Subtest: sse reconnect: abort subscriber then cursor catch-up; disconnect ≠ stop
ok 72 - sse reconnect: abort subscriber then cursor catch-up; disconnect ≠ stop
  ---
  duration_ms: 2641.939517
  type: 'test'
  ...
# Subtest: stop-reply: cancels active generation; does not write global-stop
ok 73 - stop-reply: cancels active generation; does not write global-stop
  ---
  duration_ms: 605.512059
  type: 'test'
  ...
# Subtest: deliveries without Pi key: explicit failure state; no global-stop; no secrets
ok 74 - deliveries without Pi key: explicit failure state; no global-stop; no secrets
  ---
  duration_ms: 492.891732
  type: 'test'
  ...
# Subtest: biz routes require bearer; secrets stay out of agent/message responses
ok 75 - biz routes require bearer; secrets stay out of agent/message responses
  ---
  duration_ms: 677.224018
  type: 'test'
  ...
# Subtest: reopen same profile: messages still listed from biz.sqlite
ok 76 - reopen same profile: messages still listed from biz.sqlite
  ---
  duration_ms: 1007.01508
  type: 'test'
  ...
# Subtest: no bare /v1/agents or /v1/rooms aliases
ok 77 - no bare /v1/agents or /v1/rooms aliases
  ---
  duration_ms: 600.692943
  type: 'test'
  ...
# Subtest: local API: Host/Origin/token gates; secrets absent from process output and metadata
ok 78 - local API: Host/Origin/token gates; secrets absent from process output and metadata
  ---
  duration_ms: 815.450351
  type: 'test'
  ...
# Subtest: settings routes: multi-provider upsert, secret write-only, connect-test, no key in logs
ok 79 - settings routes: multi-provider upsert, secret write-only, connect-test, no key in logs
  ---
  duration_ms: 38.076513
  type: 'test'
  ...
# Subtest: Host must be loopback; non-loopback rejected
ok 80 - Host must be loopback; non-loopback rejected
  ---
  duration_ms: 0.535054
  type: 'test'
  ...
# Subtest: Origin empty allowed; foreign Origin rejected
ok 81 - Origin empty allowed; foreign Origin rejected
  ---
  duration_ms: 0.357678
  type: 'test'
  ...
# Subtest: Bearer required when requireBearer; wrong token unauthorized
ok 82 - Bearer required when requireBearer; wrong token unauthorized
  ---
  duration_ms: 0.371309
  type: 'test'
  ...
# Subtest: local auth token is unguessable, persisted mode 0600, and rotatable
ok 83 - local auth token is unguessable, persisted mode 0600, and rotatable
  ---
  duration_ms: 2.638624
  type: 'test'
  ...
# Subtest: acquireWriteLock is exclusive within one process identity check
ok 84 - acquireWriteLock is exclusive within one process identity check
  ---
  duration_ms: 1.87382
  type: 'test'
  ...
# (node:2519681) ExperimentalWarning: SQLite is an experimental feature and might change at any time
# (Use `node --trace-warnings ...` to show where the warning was created)
# Subtest: coding profile registers durable + search tools without second loop
ok 85 - coding profile registers durable + search tools without second loop
  ---
  duration_ms: 4.082655
  type: 'test'
  ...
# Subtest: search tools via SecureLocalExecutionEnv: grep→edit path gated
ok 86 - search tools via SecureLocalExecutionEnv: grep→edit path gated
  ---
  duration_ms: 33.302373
  type: 'test'
  ...
# Subtest: structured grep benefit vs bash: no shell metacharacter execution
ok 87 - structured grep benefit vs bash: no shell metacharacter execution
  ---
  duration_ms: 2.967145
  type: 'test'
  ...
# Subtest: policy admission still required for search tool names
ok 88 - policy admission still required for search tool names
  ---
  duration_ms: 1.310691
  type: 'test'
  ...
# Subtest: budget tracker refuses after maxToolCalls
ok 89 - budget tracker refuses after maxToolCalls
  ---
  duration_ms: 0.428327
  type: 'test'
  ...
# Subtest: durable harness runs coding profile search tool via faux model
ok 90 - durable harness runs coding profile search tool via faux model
  ---
  duration_ms: 74.103123
  type: 'test'
  ...
# Subtest: AGENTS filename priority prefers override over AGENTS.md
ok 91 - AGENTS filename priority prefers override over AGENTS.md
  ---
  duration_ms: 7.427991
  type: 'test'
  ...
# Subtest: rejects agents path outside allowedRoots
ok 92 - rejects agents path outside allowedRoots
  ---
  duration_ms: 2.93295
  type: 'test'
  ...
# Subtest: prompt templates load only from allowed prompt roots
ok 93 - prompt templates load only from allowed prompt roots
  ---
  duration_ms: 3.190793
  type: 'test'
  ...
# Subtest: section order is identity → agents → skills → prompts
ok 94 - section order is identity → agents → skills → prompts
  ---
  duration_ms: 0.151971
  type: 'test'
  ...
# Subtest: intersection narrows to tools present in every layer
ok 95 - intersection narrows to tools present in every layer
  ---
  duration_ms: 1.687971
  type: 'test'
  ...
# Subtest: explicit deny wins over allowlist intersection
ok 96 - explicit deny wins over allowlist intersection
  ---
  duration_ms: 0.427667
  type: 'test'
  ...
# Subtest: explicit tool selection required; catalog registration alone does not admit
ok 97 - explicit tool selection required; catalog registration alone does not admit
  ---
  duration_ms: 0.306555
  type: 'test'
  ...
# Subtest: new catalog tool is not auto-granted
ok 98 - new catalog tool is not auto-granted
  ---
  duration_ms: 0.164671
  type: 'test'
  ...
# Subtest: caller binding failure is unbound_caller not denied
ok 99 - caller binding failure is unbound_caller not denied
  ---
  duration_ms: 0.181251
  type: 'test'
  ...
# Subtest: worker caller requires workerId and agentId
ok 100 - worker caller requires workerId and agentId
  ---
  duration_ms: 0.230509
  type: 'test'
  ...
# Subtest: worker layer further narrows effective tools
ok 101 - worker layer further narrows effective tools
  ---
  duration_ms: 0.088494
  type: 'test'
  ...
# Subtest: risk class rejection is risk_rejected distinct from not_admitted
ok 102 - risk class rejection is risk_rejected distinct from not_admitted
  ---
  duration_ms: 0.100762
  type: 'test'
  ...
# Subtest: missing capability uses UNSUPPORTED_CAPABILITY
ok 103 - missing capability uses UNSUPPORTED_CAPABILITY
  ---
  duration_ms: 0.227684
  type: 'test'
  ...
# Subtest: unknown tool status distinct from not_admitted
ok 104 - unknown tool status distinct from not_admitted
  ---
  duration_ms: 0.305084
  type: 'test'
  ...
# Subtest: revoke blocks new invokes with status revoked
ok 105 - revoke blocks new invokes with status revoked
  ---
  duration_ms: 0.566301
  type: 'test'
  ...
# Subtest: schema change voids prior admission (re-admit required)
ok 106 - schema change voids prior admission (re-admit required)
  ---
  duration_ms: 0.166099
  type: 'test'
  ...
# Subtest: listAdmissibleTools hides non-admitted and schema-mismatched tools
ok 107 - listAdmissibleTools hides non-admitted and schema-mismatched tools
  ---
  duration_ms: 5.720203
  type: 'test'
  ...
# Subtest: audit sink records every decision
ok 108 - audit sink records every decision
  ---
  duration_ms: 0.14328
  type: 'test'
  ...
# Subtest: keys are not policy: having credential capability material is orthogonal
ok 109 - keys are not policy: having credential capability material is orthogonal
  ---
  duration_ms: 0.079889
  type: 'test'
  ...
# Subtest: already-allowed single invoke completes even if revoke happens after gate
ok 110 - already-allowed single invoke completes even if revoke happens after gate
  ---
  duration_ms: 0.165792
  type: 'test'
  ...
# Subtest: registration filter alone is insufficient: direct execute still runs denied tool
ok 111 - registration filter alone is insufficient: direct execute still runs denied tool
  ---
  duration_ms: 0.970129
  type: 'test'
  ...
# Subtest: hidden channel: raw bypass works; adapter requires admission; hidden stays off list
ok 112 - hidden channel: raw bypass works; adapter requires admission; hidden stays off list
  ---
  duration_ms: 6.787754
  type: 'test'
  ...
# Subtest: nested channel: parent success does not skip child gate
ok 113 - nested channel: parent success does not skip child gate
  ---
  duration_ms: 0.452634
  type: 'test'
  ...
# Subtest: MCP adapter stub cannot widen grants; unadmitted MCP tool blocked
ok 114 - MCP adapter stub cannot widen grants; unadmitted MCP tool blocked
  ---
  duration_ms: 0.278444
  type: 'test'
  ...
# Subtest: Worker entry cannot bypass; unbound worker rejected; narrow layer enforced
ok 115 - Worker entry cannot bypass; unbound worker rejected; narrow layer enforced
  ---
  duration_ms: 0.252262
  type: 'test'
  ...
# Subtest: revoke after prior allow blocks new actions on all four channels
ok 116 - revoke after prior allow blocks new actions on all four channels
  ---
  duration_ms: 0.26546
  type: 'test'
  ...
# Subtest: unknown prices display 未知, never 免费 or fabricated 0
ok 117 - unknown prices display 未知, never 免费 or fabricated 0
  ---
  duration_ms: 0.603523
  type: 'test'
  ...
# Subtest: finite numeric prices stringify without claiming free for unknown
ok 118 - finite numeric prices stringify without claiming free for unknown
  ---
  duration_ms: 0.09381
  type: 'test'
  ...
# Subtest: openProfile refuses missing and corrupt markers without repair
ok 119 - openProfile refuses missing and corrupt markers without repair
  ---
  duration_ms: 1.904502
  type: 'test'
  ...
# Subtest: loads skill from user-specified directory including declared resources
ok 120 - loads skill from user-specified directory including declared resources
  ---
  duration_ms: 2.784291
  type: 'test'
  ...
# Subtest: path escape with .. is rejected
ok 121 - path escape with .. is rejected
  ---
  duration_ms: 0.924521
  type: 'test'
  ...
# Subtest: symlink that resolves outside allowed roots is rejected
ok 122 - symlink that resolves outside allowed roots is rejected
  ---
  duration_ms: 0.749337
  type: 'test'
  ...
# Subtest: resource path with .. is rejected
ok 123 - resource path with .. is rejected
  ---
  duration_ms: 0.817002
  type: 'test'
  ...
# Subtest: SKILL.md over size limit fails with RESOURCE_LIMIT
ok 124 - SKILL.md over size limit fails with RESOURCE_LIMIT
  ---
  duration_ms: 1.228632
  type: 'test'
  ...
# Subtest: rejects resource over 512 KiB with RESOURCE_LIMIT
ok 125 - rejects resource over 512 KiB with RESOURCE_LIMIT
  ---
  duration_ms: 1.809432
  type: 'test'
  ...
# Subtest: rejects package over 2 MiB with RESOURCE_LIMIT
ok 126 - rejects package over 2 MiB with RESOURCE_LIMIT
  ---
  duration_ms: 5.200794
  type: 'test'
  ...
# Subtest: rejects resource count over 64 with RESOURCE_LIMIT
ok 127 - rejects resource count over 64 with RESOURCE_LIMIT
  ---
  duration_ms: 4.133457
  type: 'test'
  ...
# Subtest: missing SKILL.md fails explicitly (not silent empty success)
ok 128 - missing SKILL.md fails explicitly (not silent empty success)
  ---
  duration_ms: 0.647899
  type: 'test'
  ...
# Subtest: declared but missing resource fails explicitly
ok 129 - declared but missing resource fails explicitly
  ---
  duration_ms: 0.843015
  type: 'test'
  ...
# Subtest: content hash changes on disk apply to next load; attempt pin keeps prior snapshot
ok 130 - content hash changes on disk apply to next load; attempt pin keeps prior snapshot
  ---
  duration_ms: 1.302972
  type: 'test'
  ...
# Subtest: install into catalog does not auto-enable (009 enabledSkillIds collaboration)
ok 131 - install into catalog does not auto-enable (009 enabledSkillIds collaboration)
  ---
  duration_ms: 0.835585
  type: 'test'
  ...
# Subtest: resolveEnabledSkills requires explicit ids and fails on missing catalog entry
ok 132 - resolveEnabledSkills requires explicit ids and fails on missing catalog entry
  ---
  duration_ms: 0.562446
  type: 'test'
  ...
# Subtest: bundled example skills load from skills-examples root
ok 133 - bundled example skills load from skills-examples root
  ---
  duration_ms: 0.886206
  type: 'test'
  ...
# Subtest: skill channel does not expand privilege: unadmitted tool still denied via invokeViaSkill
ok 134 - skill channel does not expand privilege: unadmitted tool still denied via invokeViaSkill
  ---
  duration_ms: 0.741971
  type: 'test'
  ...
# Subtest: attempt resolve without pin fails explicitly
ok 135 - attempt resolve without pin fails explicitly
  ---
  duration_ms: 0.096237
  type: 'test'
  ...
# Subtest: global stop write/read/clear round-trip
ok 136 - global stop write/read/clear round-trip
  ---
  duration_ms: 1.3765
  type: 'test'
  ...
1..136
# tests 136
# suites 0
# pass 136
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 14638.247133 在无 globstar 环境下仍可能漏顶层 ；本轮以**显式路径 24/24**补证，未改 package.json 脚本。
- **未 push**；远端 PR#17 仍旧 tip 直至 force-with-lease。

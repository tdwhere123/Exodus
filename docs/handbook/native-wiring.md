# Native wiring

Runtime DSH/Cordis packages are built together from pinned source commit
`39163dd30f703a79079e2d2446545cff3c453738`, not mixed with registry DSH packages.
The E01 local patch in `patches/dsh/` adds owned Inbox/Step/cwd and cleanup seams.
See [source-build.md](source-build.md) for acquisition and hash verification.
Registry `0.2.2-rc.3` equivalence to this source remains **NOT_VERIFIED** and is
not relied on.

## Proven by confined tests

Only the external LLM adapter is replaced, using
`ctx.llm.registerAdapter(['exodus-fake'], FakeLlmAdapter)`.

`packages/native-chain/tests/chain.spec.ts` covers:

- Real Cordis Loader and Typert Loader, Session store, Agent Loop (the upstream
  testkit mounts production services), JSONL persistence, storage-json/domain,
  workspace registry, SQLite session-query (`openAt: 'never'`, no SQLite open),
  attachments, local fs/credentials, commands, default-model, Gateway, Session
  Controller and Remote Access.
- `session.create` / `session.prompt` through native `TypertGatewayService.invoke`.
  Native Connection peers are always disposed; no fabricated peer fallback.
- Non-owner denial with `remote-access/denied`, no Session creation or Provider call.
- Exact completed reply, request ID and model provenance, plus equality with
  flushed JSONL events read through the real persistence plugin.
- Actual Turns while the Exodus observer is unloaded; the old listener remains
  silent and a remounted observer sees each later native event exactly once.
  The card permits unload/reload **or** Client reconnect; reconnect is not claimed.

`packages/native-chain/tests/browser.spec.ts` additionally covers:

- Native WebServer, token authentication, frontend-static, client-modules and
  api-remotes Host plugins, through the real Cordis Loader.
- The normal built web shell's `AppWebEntry`: static React/ReactDOM/Cordis/Zod/
  client-store/Slots seeds, native ModuleLoader factories and native boot audit.
- Native Connection HTTP and Gateway WebSocket `/api/remote.mux`, generated Remote
  contributions, Session Controller's retained reference / `ready` / binding /
  projection store, and ui-session's Session scope and `useProjection` hook.
- `exodusTranscript`, registered through the native Host projection registry,
  derives messages from committed native events. Native control-stream updates
  reach an actual React-rendered Session Slot; the DOM's message ID/event seq
  equals the original native event. No manual `host.events → string` bridge,
  SlotCore invocation, test Client runtime or allow-all Remote proxy is involved.
- Anonymous HTTP Session creation returns 401 with zero Session/Provider effects.
- Live, empty `mock_unwired`, and error/unwired adapters use the same
  `ExodusDataPort` and `TranscriptPanel` consumer. Native source references remain
  on the Live view, rather than inside fake Provider reply text.

The minimal roster deliberately omits ui-layout/ui-chat. Its Exodus contribution
owns the otherwise-empty native `root` Slot and declares one Session-scoped child;
it does not shadow the shipped AppFrame or implement product Bot/Room screens.
The sample is not a complete conversation presentation or business DTO framework.

Chromium's OS network sensor reports offline in a loopback-only namespace. The
fixture uses CDP `Network.overrideNetworkState` to report online without replacing
any IO carrier; actual HTTP/WS sockets still run under the outer isolation guard.

## Entry points and evidence

- Host composition: `packages/native-chain/src/host-boot.ts`
- Native browser roster: `packages/native-chain/src/browser-host.ts`
- Derived projection: `packages/native-chain/src/transcript-projection.ts`
- Client contribution: `packages/native-client/src/client/index.tsx`
- Port consumer: `packages/native-client/src/client/transcript-panel.tsx`
- Commands and retained DOM/screenshot evidence: [source-build.md](source-build.md)

## Host plugin (E01)

`@exodus/host` mounts on the E00 composition. Native DSH remains the Session
transcript, Inbox, credentials, and Agent Loop. Exodus SQLite holds Bot
identity, bindings, frozen send metadata, outbox/reconciliation, lifecycle
progress, and event cursors — not chat bodies.

Proven by `packages/host/tests` (including `native-host.spec.ts`):

- WAL SQLite, forward migrations, version CAS, payload-digest idempotency
- unready Bot → catalogued `ready`; primary pointer switch without merging rows
- authorized partial batch create + retry of failed items only
- Main send through native Session Controller with fake LLM; ordinary chat with
  `cwd` absent; Gateway `session.prompt` on a managed session is denied
- all four real process-exit delivery windows (before SQLite commit, after business
  commit, native acceptance before receipt, receipt before SQLite writeback), plus
  unknown receipt/concurrent reconciliation, archived-before-dispatch and a crash
  after actual private unlink before cleanup-receipt commit
- unclaimed queue edit/removal acknowledgement waits for native persistence and
  survives abrupt process exit; a failed flush reports uncertain durability, not rollback
- claimed-race refusal, Stop keepInbox, queued→Steer refused
- actual two-Step tool pause, Steer and native retry retain Provider/Model/Effort,
  cwd and resource hashes; old/new queued defaults remain distinct
- actual captured-Turn cancellation request, stopped native event and FIFO continuation;
  native version CAS and claimed-race refusal; independent same-Bot bindings
- archive/restore, irreversible intent and item-level cleanup recovery; real writer/scope
  disposal before JSONL deletion; private uploads/image variants removed, shared/user
  objects retained (including distinct filename aliases for shared bytes); archive and
  permanent delete cancel owned WorkItems, stop Worker/Fork sessions, and complete
  `running_work`; paused Alaya/Room items remain explicitly unwired
- real Cordis business-plugin unload/reload keeps composition-owned fences alive;
  unmanaged native Sessions still run and managed history cannot be forked/adopted;
  native creation cannot resurrect a purged managed Session, including after cold restart
- instance-aware event resync includes per-message native versions and read versions
  (`null` means never acknowledged), without copying chat bodies; stale acknowledgements
  cannot emit regressed read events
- separate reminder domains and authorized cold Main search without Agent resumption;
  search publication rechecks live ownership after native reads, retaining archived
  history but discarding results when the Bot was permanently deleted
- native Typert strict invocation descriptors (prototype property names are not declared
  RPC fields/methods), shared typed live/mock port, trusted owner
  commands and an actual native creation tool requiring a bound user intent/delegation

Local native extensions in `patches/dsh/` are applied to disposable
`/build/upstream` only and packed into the 148 recorded source artifacts
(including pinned Worker preset, permission presets, sandbox policy, user
approval/questions, and Skill discovery/tool packages from commit
`39163dd30f703a79079e2d2446545cff3c453738`).
Cordis seams are actually **provided services**, not inert property assignments.
The Step resolver awaits durable native acceptance before tools or Provider work.
WorkingDirectory resolves from the active Turn instead of mutating it on queued dispatch;
null cwd permits chat (and blocks `/skill` and project file operations) without breaking
ordinary Prompts. Native `llm-retry` owns retry scheduling/events; Host admission caps
managed Turns at three transient retries, settling WorkItem lineage budget via
`reserveWorkRetry` after durable `llm/retry-started` confirmation.

## Background work, Worker/Fork, ActionRequired, Recovery & Routines (E02)

Host startup recovers open WorkItems after native projection:
- Pre-creation planned Worker/Fork bindings are retired cleanly without blocking
  projection startup or burning retry budget.
- Unmatched `approval/asked` becomes `interrupted` (never fake-resumed, never carrying
  `allowed-once` across Attempts).
- Claimed child turns without a durable `turn/end` (including multi-turn Forks) or
  uncompleted child `tool/call`s land in `unknown_pending_reconcile` with
  `reconcile_required` and are never auto-retried.
- Terminal Attempt writebacks and Fork merges share one atomic authority CAS over
  WorkItem version, active Attempt, Session, and captured lease epoch, waiting for
  durable native evidence before finalizing or releasing write leases.
- Reciprocal workspace write leases serialize overlapping non-null `cwd` writes across
  Main-session tools and Worker/Fork Attempts, retaining cancelled writers' leases until
  durable stop confirmation.
- Public Workers run as ordinary Host-owned Sessions under the `worker-ephemeral` preset
  (read-only in UI, no Alaya tools, workspace-write sandbox when `cwd` is non-null,
  strictly `read-only` with zero writable roots when `cwd` is `null`, global + `cwd`
  Skills). Same-identity `Fork` validates a closed `turn/end` with empty inherited inbox,
  re-verifies source/destination audience and Skill/path provenance before seed
  persistence, projects completed Fork turns to `waiting_user`, and merges explicitly via
  UI-only `mergeWorkResult` (`wake_parent` explicitly rejected).
- `ActionRequired` cards bind to originating `(session, attempt, epoch)` and settle
  per-call on durable reply acceptance.
- Minimal controlled `Routine` triggers enforce owner-bound `originBindingId`,
  `(routine_id, dedupe_key)` deduplication (Migration 7), trigger-spec evidence checks,
  cooldown/grace windows, and live `outbox` dispatch.
- Permanent deletion scrubs private WorkItem/Attempt/Routine/ActionRequired/outbox
  payloads across owner, executor, and caller attributions while retaining `work_item_id`
  tombstones and usage counts for `eventsSince` resync.

## Room multi-Bot collaboration, streaming projection & §6.1 boundary (E03)

- Migrations 8–9 (`packages/host/src/room-schema.ts`) add `rooms`, `room_members`,
  `room_messages`, `room_send_requests`, `room_deliveries`, `room_message_read_state`,
  `room_bounded_summaries`, `room_consumption_ledger` (range-aware uniqueness),
  `room_delegation_chains`, `room_session_intents`, and `room_publication_cutoffs`, plus
  SQLite triggers enforcing that non-null `rooms.coordinator_bot_id` always references an
  active `room_members` row.
- Room lifecycle supports active and archived states (permanent Room deletion is deferred
  post-v1): archive stops new sends and Room Routines, reconciles and removes unclaimed
  native Inbox deliveries, settles active streams, and preserves read-only history;
  restore never resurrects cancelled work or routines.
- Structured `@Bot` mentions are authoritative (ignoring code fences, exact-delimiter
  inline code, blockquotes, and literal `@`); invalid/archived/removed `@Bot` chips fail
  closed without falling back to Coordinator; `@file` chips resolve through workspace
  containment into frozen sha256 `fileRefs`.
- Multi-recipient `sendRoomMessage` commits 1 user `room_messages` row + `K` independent
  `room_deliveries`/`outbox` rows (`${requestId}:${recipientBotId}`) in one SQLite
  transaction after lazy `room_member` Session provisioning (zero LLM calls on join/open/
  focus) and final-transaction revalidation of Coordinator/member/binding versions.
  `cancelRoomDelivery` reconciles each recipient against its native Inbox (`ifVersion`
  CAS) without disturbing claimed siblings.
- Trusted Host `delegateRoomMessage` verifies Coordinator role and enforces delegation
  depth (max 2) and shared root dispatch budget (max 5), recording `delegation_notice`
  when capped.
- `room-stream-projection.ts` binds `(room_id, binding_id, native_turn, native_step)` to
  a stable `(roomMessageId, seq)` with cursor idempotency, monotonic finality
  (`streaming -> committed_complete | committed_interrupted | failed`), durable terminal
  flushing, revocation cutoffs, coupled `(seenContentVersion, seenIsFinal)` read state,
  and append-only corrections that invalidate covered `room_bounded_summaries`.
- `room-context-usage.ts` reports independent per-recipient `room_member` usage/window
  from the latest request (zero LLM calls, never substituting `bot_main`, never summing
  across targets, never normalizing unknown counters to `0`).
- `room-context-sync.ts` implements `RoomContextCandidatePort`, bounded summary checks,
  verified `RoomConsumptionProjection`, and a fail-closed `ContextAuthorizationPort` seam
  checked fresh on every LLM request (including DSH same-Step retries) inside the single
  `ctx.systemPrompt.context` hook.
- Bot archive/permanent delete wires `'room_coordinator'`, `'room_pending_delivery'`, and
  `'room_shared_tombstone'` (rewriting deleted Bot Room messages to
  `'deleted_bot_tombstone'` / `'deleted'`), leaving only `'alaya_grants'` and
  `'alaya_private_memory'` in `UNWIRED_LIFECYCLE_CONSUMERS`.

Proven by `packages/protocol/tests/` and `packages/host/tests/` (including
`native-worker-fork.spec.ts`, `native-work-fences.spec.ts`,
`native-work-authority.spec.ts`, `native-room.spec.ts`, `room-context.spec.ts`, and
Worker/Fork/Room `process.exit(73)` crash windows in `native-recovery.spec.ts`).
Verified by full confined `pnpm build && TMPDIR=/tmp pnpm check`: **41 test files / 362
provider-free tests** passed with 148 exact-source artifacts.

Attachment storage records ownership before publishing an accepted object, uses
Session-scoped temporary paths and durable retirement/deletion fences, and retains
unknown legacy/user-owned objects. The Host checks retained native references before
private cleanup. Native persistence deletion refuses live writer ownership.

`native-recovery.spec.ts` builds its crash worker **inside** the confined test stage.
The child inherits the same network/PID/HOME boundary and exits without disposal.
Restart takes the SQLite Host-owner lease only after the prior PID/start identity is
dead, queries the original native target/key, and never replays an unknown effect.
A cold native read does not claim the Agent resumed; tests separately activate/repair
the native Agent and verify one input/Turn and at most one fake Provider call.
Interrupted Turns remain native interrupted history, not fabricated completed replies.
Startup explicitly asks the native controller to resume accepted, unclaimed FIFO work;
it does not replay interrupted Turns or their stranded next-step supplements, and
persistent emergency stop blocks this activation. Cold supplements are also retired
when FIFO is empty or emergency stop defers activation; a later ordinary send cannot
inherit them. These tests use abrupt `process.exit(73)`, not power-loss simulation.

RPCs use actual Typert invocation descriptors and the shared `ExodusHostPort`
request/result codecs. Lifecycle and emergency-stop commands require CAS versions;
creation-tool calls require a user-issued Session-bound intent. Archive revokes those
intents, and restore never regrants them. Native Main-creation identities are persisted
before effects, including partial-batch recovery after a lost native creation receipt.

Unknown native evidence returns `unknown_pending_reconcile`, not a fake queued
receipt or permission failure. A live receipt certifies only the event prefix captured
before flushing. A matching input appended beyond that barrier remains unknown;
unrelated tail activity must not prevent absence proof for a different request. Resync snapshots include delivery metadata without
message bodies; native Inbox remains the execution queue. A cold Inbox query fails
explicitly rather than pretending its pending list is known empty. Whole-Turn
resource checks use current Host workspace authority, independently of the immutable
accepted snapshot: dispatch, claim/Step, source reads, history replay and retries
recheck it, including after awaited persistence. A narrowed, replaced or absent root
cannot reuse old authority merely because the file remains OS-readable. Plugin disposal drains admitted dispatch/lifecycle
work and native cancellation before releasing the SQLite owner.

Captured-Turn Stop preserves next-turn FIFO but cancels that Turn's unclaimed
next-step supplements, so a Steer cannot leak into its successor. The receipt says
`cancellation_requested`; actual stopped state comes from the native Turn end.
A Steer arriving during aborted-Turn cleanup is rejected before Inbox insertion,
not demoted into an ordinary FIFO message.

Main creation remains owned before native writer acquisition and through retirement;
teardown drains admitted creation and retains minimal Session fences after deletion.
Late batch receipts rehydrate current identities so they cannot resurrect private profiles.
If archive fences binding publication during acquisition, restore reuses the durable
planned Main identity; startup repairs an interrupted restore's missing binding.
Direct restore uses the same creation admission/drain: shutdown rejects new restores
and retains the owner until admitted binding publication or failure settles.

Post-review local acceptance: main independently rebuilt all 145 native artifacts
with matching hashes; `pnpm build`, `pnpm check` and a retained-evidence `pnpm test`
pass 26 files / 213 tests (including 100 source-family guard cases), with actual
browser/Slot success and anonymous denial. Original acceptance is historical in
the archived plan cards. A single historical browser bootstrap 401/Session-readiness
timeout remains unexplained; three additional isolated browser starts and the
combined suites passed unchanged assertions. Root cause remains `NOT_VERIFIED`;
failure diagnostics deliberately omit token and cookie values.

## Native client workspace shell (E05)

`@exodus/native-client` ships the Mint Mist visual system, offline OFL font assets
(`Inter`, `JetBrains Mono`, `Noto Sans SC`, `LXGW WenKai`) plus GFS Didot wordmark
outlines (`NOTICE`), matte oil-painting micro-weather orbs (`orb/`), responsive
3-column shell (`48px` unified chrome baseline), left rail navigation (`rail/`),
center `640px` reading stream with left hidden-branch frosted spine rail and Liquid
Glass floating composer (`shell/`), zero-redundancy `272px` Companion Card with
active-left Connector Dock and `440px` Right IDE Workbench, 4-tab Personal Center
shell (`profile/`), onboarding/batch creation card (`onboarding/`), and import wizard
UI (`import/`).

- Live mode (`#mode=live`) binds `ExodusHostPort` over real DSH Connection RPC,
  renders zero `mock_unwired` provenance, enforces `model_unavailable` send gating,
  and surfaces fail-closed `UnwiredNotice` badges for unimplemented Alaya/usage
  surfaces (`packages/host/tests/native-workspace-shell.spec.ts`).
- Preview mode (`#mode=mock`, `client-preview.js`) verifies Mint Mist tokens, offline
  fonts, zero external requests, orb states, responsive `1440`/`860`/`390` layouts,
  rail FLIP freeze, `AvatarPicker`, and Import Wizard (`packages/native-chain/tests/workspace-shell.spec.ts`).
- Conversation track (`branch-track-geometry.ts`): at rest only the current
  foreground spine renders (minimum node pitch, no clumping); foreground Fork
  cut-points hang left of the spine, live background Workers run as one parallel
  lane on the right, and only a confirmed `completed` Worker joins back
  (`unknown_pending_reconcile` never does). Expanded, foreground lanes and background
  lanes are separate sections (`packages/native-client/tests/branch-track-geometry.spec.ts`).
- Right Preview channel (`right-preview-channel.ts`): inline cards and Companion
  outputs only *request* open/close; the Right panel alone publishes the visible
  external preview key, which inline Rich UI cards use to fold into a
  "previewing on the right" line. Companion Worker outputs open read-only documents
  assembled strictly from the Worker projection.
- Typography: one scale in `tokens.css` (`--ex-text-body` equals the document root;
  integer steps only); prose ink equals `--ex-ink`. Offline `@font-face` families
  match the stacks exactly (`Inter Variable`, `Noto Sans SC Variable`,
  `JetBrains Mono Variable`, `LXGW WenKai`).

## Live session controls, work tracks & Room collaboration UI (E06)

- Protocol & Host add `QueueSnapshot.activeTurn` (so `stop` and `steer` target the
  real native turn beyond Turn 1) and `bot_fork`-only `SendCommand.executionOverride`
  (catalog-validated and frozen per request without mutating Bot defaults; zero DSH
  core patches).
- `useHostSnapshot` polls visibility-gated `events { seq }` with automatic `instanceId`
  resync; `LiveWorkspaceRoot` binds DSH `retain` + `useProjection('exodusTranscript')`
  without mock fallback.
- Real `ExodusHost` + `DSH Connection RPC` + Chromium suites (`native-workspace-queue.spec.ts`,
  `native-workspace-branch.spec.ts`, `native-workspace-room.spec.ts`,
  `native-workspace-work-tracks.spec.ts`, `workspace-ide-preview.spec.ts`) prove
  receipt-gated queuing/edit/conflict/remove/Stop-keepInbox/reconcile, CJK IME Enter
  safety, read-only Worker supplement routing by `originBindingId`, Fork override
  isolation and scroll+draft anchor restoration, Room per-`deliveryId` cancellation
  and per-member Stop, persistent `ActionRequired` recovery across reload, Room focus
  right-side isolation, and 5-part IDE preview deduplication without mutating Composer `cwd`.

## Controlled rich UI, memory popover & Context usage ring (E07)

- Host mounts `exodus_ui` via `ctx.tools.register(defineTool(...))` (SQLite migration 12:
  `rich_ui_views`, `rich_ui_items`, `rich_ui_datasets`, `rich_ui_actions`) with frozen-`cwd`
  realpath/`O_NOFOLLOW` dataset containment, `v1:<sha256>` version checks, author-bound
  idempotent `richUiSubmit`/`richUiReconcile`, `acceptPrivateMemberDelivery` + restricted
  Room projection suppression, and Host `quoteRefs` audience verification (`quote_audience_denied`).
- Client renders 11 controlled whitelist components (including 5 pure-SVG chart kinds) via
  pure `{{ui:key}}` anchor parsing (ignoring user text and fenced/inline code), strict local-vs-submit
  separation, selection & block quoting, `(principal, scope, grantVersion, viewGeneration)`
  race-guarded Memory Popover, and live `bindingContextUsage` / independent multi-recipient
  Room Context Ring (`native-rich-ui-security.spec.ts`, `workspace-rich-ui.spec.ts`,
  `workspace-context-memory.spec.ts`, `binding-context-usage.spec.ts`).

## Personal Center, bounded memory graph & Bot lifecycle management (E08)

- Host exposes read-only `usageLedger` (folding real DSH request/retry events with Fork
  `cutSeq` deduplication, preserving unreported `null` tokens without zero-normalization),
  `providerDirectory` (DSH provider registrations + observed success timestamps, env names
  only), `botSkills` + pre-transaction `updateBotProfile` validation (ephemeral Workers
  continue to discover project Skills from their own `cwd`), and `lifecycleImpact` /
  `lifecycleOp`.
- Client ships static-route `returnContext` (`返回会话`), live Overview/Usage/Connections
  views, 5-step Archive Pre-Handover Wizard, restore non-reclaim notice, two-step Permanent
  Delete dialog with per-layer cleanup progress & idempotent retry (`native-workspace-profile.spec.ts`),
  and deterministic bounded 1-hop Memory Graph Canvas + Detail Drawer + read-only Source
  Viewer + idempotent Correction Form + `(principal, scope, grantVersion, viewGeneration)`
  race guard (`workspace-profile-memory.spec.ts`).

## Phase 2 full-stack wiring & Memory-Optional runtime (E09 / E04 / E10 / E11)

- **Five live Typert RPC namespaces on `ExodusHost`** (`packages/host/src/plugin.ts`,
  all owner-principal gated):
  1. `exodus/*` (`packages/host/src/remotes.ts`): `HOST_COMMAND_METHODS` + `watchEvents` stream.
  2. `exodus-models/*` (`packages/host/src/model-connections-remote.ts`):
     `listConnections`, `setApiKey`, `clearApiKey`, `saveRoute`, `deleteCustomRoute`,
     `testConnection`.
  3. `exodus-workspace/*` (`packages/host/src/workspace-remote.ts`):
     `tree`, `readFile`, `gitDiff`, `ideContext`.
  4. `exodus-import/*` (`packages/host/src/import-remote.ts`):
     `listTools`, `startScan`, `getScan`, `listCandidates`, `getRedactionReview`,
     `submitBatch`, `getBatch`, `listBatchItems`, `listBatches`, `cancelBatch`.
  5. `exodus-memory/*` (`packages/host/src/memory-remote.ts`):
     `getEngineStatus`, `detectEngine`, `saveEngineConfig`, `listRecent`, `search`,
     `getDetail`, `getGraph`, `getSource`, `getContextDelivery`, `submitGovernance`.
- **`ConfigurableLlmAdapter` & `ctx.credentials`** (`packages/host/src/configurable-llm-adapter.ts`,
  `model-connections-schema.ts`, `model-connections-live.spec.ts`): built-in presets plus
  custom `openai_compatible` / `anthropic_messages` / `gemini` routes stored as non-secret
  rows in SQLite `model_provider_routes`; API keys are written/cleared exclusively via DSH
  `ctx.credentials` (`0600` store, never persisted in SQLite or returned in plaintext). Route
  and credential mutations hot-update `ctx.llm` registrations and recompute Bot
  `readinessState` (`model_unavailable` ↔ `ready`). Verified against local loopback SSE and
  `/models` endpoints (`model-connections-live.spec.ts`).
- **Root auto-entry & persistent dev runner** (`packages/native-client/src/client/index.tsx`,
  `scripts/dev-exodus.mjs`): when URL mode is unset, `NativeRoot` probes `/exodus/capabilities`
  and `exodus/settings`; when `ExodusHost` is mounted, `/` renders `LiveWorkspaceRoot`
  (`AppShell`) wired with all 5 live surface ports (`hostPort`, `importPort`, `memoryPort`,
  `workspacePort`, `modelConnectionsPort`), while preserving `#mode=proof` and bare
  `bootHost()` compatibility (`NativeProof`). `pnpm dev` launches persistent `.local/exodus-dev`
  (or `EXODUS_HOME` / `EXODUS_WORKSPACE`) with `--smoke` and `--preview` flags.
- **Live transcript, IDE workspace & `skillFilterPolicy`** (`packages/protocol/src/transcript-fold.ts`,
  `packages/host/src/workspace-surface.ts`, `packages/host/src/bot-skills.ts`):
  `exodusTranscript` derives `createdAt`, `streamingTurn`, `turnProcesses` (including read-only
  `Preparing` `tool-call-delta` steps without side effects), and `connectorActivity`;
  `exodus-workspace/*` enforces `realpath` + `O_NOFOLLOW` workspace containment for the 5-tab
  IDE and Composer `@file` (`workspace-surface.spec.ts`); `bot-skills.ts` enforces per-Bot
  `skillFilterPolicy` on `bot_main`, `room_member`, and `bot_fork` while keeping ephemeral
  Workers isolated (`bot-skills.spec.ts`, `live-session-runtime.spec.ts`).
- **Memory-Optional progressive lifecycle & process-isolated Alaya runtime** (`packages/host/src/host-memory-runtime.ts`,
  `alaya-engine-controller.ts`, `alaya-process-client.ts`, `alaya-mcp-session.ts`,
  `alaya-codec-v2.ts`, `alaya-dsh-tools.ts`, `alaya-acl-kernel.ts`, `alaya-context-auth.ts`,
  `alaya-lifecycle.ts`, `packages/protocol/src/lifecycle.ts`):
  - Without Alaya (`memoryState: 'not_configured'`), full workspace chat, streaming, IDE,
    models, and Bot archive/delete cleanup work cleanly with zero error banners
    (`memory-optional-ux.spec.ts`, `alaya-live-end-to-end.spec.ts`).
  - When enabled (`memoryState: 'connected'`, or `'degraded'` on probe failure),
    `AlayaEngineController` runs `Do-SOUL-Alaya` (`15a435d17`, daemon `0.3.11`, protocol
    `44.0.0`, AGPL-3.0-only) strictly as an isolated subprocess (`XDG_CONFIG_HOME`, `DATA_DIR`,
    `mcp stdio` / CLI JSON), decodes `Codec v2` `page_delta` source disclosures, exposes scoped
    `exodus_memory_recall` / `exodus_memory_open_source` DSH tools (physically absent from public
    Workers), enforces `(Bot readable ∩ Room deliverable)` ACL and revoked-session replay fencing,
    wires `exodus-import/*` redacted `Codex CLI` / `Claude Code` incremental capture, supports
    1-hop graph + `correct` / `retire` governance, and empties `UNWIRED_LIFECYCLE_CONSUMERS`
    (`[]`) across SQLite + DSH + Alaya cleanup (`alaya-subprocess-bridge.spec.ts`,
    `alaya-acl-and-revocation.spec.ts`, `alaya-live-end-to-end.spec.ts`).
- **Organic motion choreography** (`packages/native-client/src/client/{shell,rail,theme,profile}/`,
  `motion-choreography.spec.ts`): WAAPI FLIP `identity-shared-flight.ts`, fixed-width
  `Name <-> Memory` morph, right-edge Kokonut Gaussian `scroll-index-ruler`, Composer 3-state
  morph, spring queue drawer & tabular rolling counters, `TurnProcessRow` CSS Grid + SVG
  stroke checkmarks, sliding tab indicators, `rail-fluid-tooltip.tsx`, `usePresence`
  non-blocking exits, mint-mist shimmer skeletons, and `prefers-reduced-motion` degradation.

## Wave 4 live runtime, workspace tools, charters & controls

- **Zero-fake default Host boot** (`packages/native-chain/src/host-boot.ts`,
  `packages/host/src/boot.ts`, `scripts/dev-exodus.mjs`, `packages/host/tests/zero-fake-default.spec.ts`):
  `bootHost` and `bootExodusHost` default `testFakeProvider` to `false` (leaving
  `AgentDefaultModel` unset with `{ provider: '', model: '' }`), so `pnpm dev` launches
  without `exodus-fake` / `fake-model` in clean 0-Bot onboarding. `testFakeProvider: true`
  is restricted to deterministic test harnesses (`bootNativeChain` in
  `packages/native-chain/src/boot.ts`) and `scripts/preview-client.mjs` (`--preview`).
- **DeepSeek Official Account OAuth & local credential file import**
  (`packages/host/src/deepseek-account-bridge.ts`, `packages/host/src/credential-file-import.ts`,
  `packages/host/src/model-connections-remote.ts`, `packages/host/tests/deepseek-account-oauth.spec.ts`):
  - `DeepSeekAccountBridge` mounts DSH `@deepseek-ai/dsh-authorization` (`AuthorizationService`)
    and `@deepseek-ai/dsh-deepseek-account` (`DeepSeekAccount`, credential key
    `credentialKey('deepseek-account-platform', 'default')`), exposing `getAccountState`,
    `startAccountSignIn`, `cancelAccountSignIn`, and `signOutAccount` on `exodus-models/*`
    and resolving/rejecting inference tokens inside `ModelConnectionsController`.
  - Owner-explicit `importCredentialFile` (`readCredentialFromFile`) reads an absolute UTF-8
    regular file up to `65_536` bytes with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` via
    `withScopedFile` (rejecting symlinks and control bytes), extracts JSON or
    `KEY=VALUE`/single-token secrets, and stores them solely through DSH `ctx.credentials`.
- **Multi-protocol `reasoningEffort` wire mapping** (`packages/protocol/src/model-reasoning-profile.ts`,
  `packages/host/src/configurable-llm-wire.ts`, `packages/host/src/configurable-llm-alt-wire.ts`,
  `packages/host/tests/reasoning-effort-wire.spec.ts`):
  `inferModelReasoningProfile` normalizes per-model effort options (`off`, `low`, `medium`,
  `high`, `xhigh`) and defaults. At the wire boundary, OpenAI-compatible routes map
  `reasoning_effort` (`off` → `'none'`, `max` → `'high'`) and DeepSeek routes map
  `thinking: { type: 'enabled' | 'disabled' }`; Anthropic maps `thinking: { type: 'enabled', budget_tokens }`
  / `{ type: 'disabled' }` with `max_tokens >= budget + 4096`; Gemini maps
  `generationConfig.thinkingConfig` (`thinkingBudget`, `includeThoughts: true`) and emits
  `reasoning-delta` chunks when `part.thought === true`.
- **Dynamic directory browsing, live `cwd` binding & private path protection**
  (`packages/host/src/workspace-directories.ts`, `packages/host/src/workspace-roots-schema.ts`,
  `packages/host/src/workspace-private-paths.ts`, `packages/host/src/execution.ts`,
  `packages/host/tests/workspace-cwd-binding.spec.ts`):
  - `exodus-workspace/*` `listDirectories` enforces symlink-free absolute directory listing via
    `requireRealWorkspaceDirectory` + `withScopedDirectory` + `assertPublicWorkspacePath`.
  - `exodus/*` `setBindingCwd` updates active `bot_main` / `room_member` `session_bindings.cwd`
    with optimistic `expectedVersion` CAS, persists newly selected roots in SQLite
    `authorized_workspace_roots`, and updates `sandboxPolicy.registerWritableRoot`;
    `execution.ts` (`syncBindingWritableRoot` on `session/created`, live agents, and
    `agentTurnSelection`/`agentWorkingDirectory`) restores writable roots across cold Host restarts
    from `effectiveWorkspaceRoots`.
  - `workspace-private-paths.ts` excludes `$EXODUS_HOME` private state (`charters`, `sessions`,
    `storage`, `.dsh`, `.agents`, `attachments`, `exodus.sqlite*`, `session-query.sqlite*`, or
    the entire data home when enclosed by a workspace) from native tools, `@file` reads,
    directory browsing, and `exodus-workspace/*` IDE surfaces.
- **Six native workspace tools & Bubblewrap shell isolation**
  (`packages/host/src/workspace-native-tools.ts`, `packages/host/src/workspace-shell.ts`,
  `packages/host/src/workspace-tool-access.ts`, `packages/host/src/native-owner-approval.ts`,
  `packages/host/tests/native-workspace-tools.spec.ts`):
  `mountWorkspaceNativeTools` registers `read`, `glob`, `grep` (bounded `/usr/bin/rg` over
  scoped UTF-8 text), `write`, `edit`, and `bash` (masked when `cwd === null` or overlapping
  data/system roots). `write`, `edit`, and `bash` require live owner approval via
  `requireOwnerApproval` (`ctx.get('approval').request`, `ctx.sessionPersistence.flush()`, and
  pre/post-approval `requireToolWorkspace` authority rechecks). `bash` (`runWorkspaceShell`)
  runs inside network-isolated `/usr/bin/bwrap` (`--unshare-all --unshare-user --die-with-parent
  --disable-userns --as-pid-1`), binds the pinned directory descriptor (`--bind /proc/self/fd/3`),
  masks private Host paths (`--tmpfs ... --remount-ro` / `--ro-bind /dev/null`), and bounds
  output (`OUTPUT_LIMIT`) and timeout/abort `SIGKILL`.
- **Modular system prompt, charters, transcript fold v3 & Fork `skill-catalog` policy**
  (`packages/host/src/exodus-system-prompt.ts`, `packages/host/src/charters.ts`,
  `packages/host/src/charter-profile-schema.ts`, `packages/protocol/src/transcript-fold.ts`,
  `packages/host/src/fork-session.ts`, `packages/host/src/send-authority.ts`,
  `packages/host/tests/native-system-prompt.spec.ts`, `packages/host/tests/native-charter-profile.spec.ts`):
  - `mountExodusSystemPrompt` hooks `system-prompt/assemble` with `interpolate: false` sections
    (`harness:identity`, `exodus:bot-persona`, `exodus:shared-charter`, `exodus:bot-charter`,
    workspace `AGENTS.override.md` / `AGENTS.md` `exodus:project-instructions`, and
    `exodus:capabilities`), isolating `ephemeral_worker` from personal persona and charters.
  - `charters.ts` stores versioned shared (`$EXODUS_HOME/charters/AGENTS.md`) and per-Bot
    (`$EXODUS_HOME/charters/bots/<botId>/AGENTS.md`) charters in `charter_documents` + disk
    with external-edit version advancement, `readCharter` / `saveCharter` / `updateUserProfile`
    RPCs, `exodus_charter_read` / `exodus_charter_write` tools (owner-approved writes, absent
    from `ephemeral_worker`), and permanent-delete purge (`purgeBotCharterFile` + DB delete).
  - `transcript-fold.ts` v3 suppresses synthetic `runtime-context`, `skill-catalog`, and
    `skill-invocation` `user/message` frames plus empty `<system-reminder>` wrappers.
  - `forkSession` accepts `cutMessageId` (resolved to a closed Turn's `turn/end` `cutSeq` via
    `closedMessageCut`), and `recheckInheritedEventPaths` permits verified `skill-catalog`
    history on Fork while enforcing the Bot's `skillFilterPolicy` and still denying
    `skill-invocation` / `skill` tool calls.

## NOT_VERIFIED / outside this baseline

- Native Client reconnect (the required alternative Host lifecycle test passes)
- Concurrent request-image variant generation versus purge with future image-capable
  providers: current managed sends are text/file-reference-only and the enabled fake
  provider does not call the variant API. Awaited variant deletion tests do not prove
  this future concurrency boundary.
- Full DSH product roster/CLI/desktop and other platform/native-addon targets
- Paid remote external cloud LLM HTTP endpoints (verified via local loopback SSE & `/models`
  endpoints plus DSH `0600` `ctx.credentials` storage; zero paid external calls by policy)
- Real browser DeepSeek platform OAuth login flow on the public internet (verified via local
  OAuth bridge tests against `@deepseek-ai/dsh-authorization` + `@deepseek-ai/dsh-deepseek-account`)
- Unseeded LLM-driven Alaya Garden background memory formation (capture, recall,
  `explore_graph`, `Codec v2` delta decode, `correct` + `retire` governance, and Host
  ACL/revocation are verified against live `Do-SOUL-Alaya` `15a435d17` / `0.3.11` /
  protocol `44.0.0` subprocesses)
- PTC nested `run_code` parity for `exec.callId` / `output.presentationMeta` and DSH
  `ContextMeter` slot

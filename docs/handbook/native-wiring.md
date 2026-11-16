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
- unclaimed queue edit, claimed-race refusal, Stop keepInbox, queued→Steer refused
- actual two-Step tool pause, Steer and native retry retain Provider/Model/Effort,
  cwd and resource hashes; old/new queued defaults remain distinct
- actual captured-Turn cancellation request, stopped native event and FIFO continuation;
  native version CAS and claimed-race refusal; independent same-Bot bindings
- archive/restore, irreversible intent and item-level cleanup recovery; real writer/scope
  disposal before JSONL deletion; private uploads/image variants removed, shared/user
  objects retained (including distinct filename aliases for shared bytes); paused
  E02/E03/E04 items remain explicitly unwired
- real Cordis business-plugin unload/reload keeps composition-owned fences alive;
  unmanaged native Sessions still run and managed history cannot be forked/adopted
- instance-aware event resync, native message/terminal content versions, monotonic reads,
  separate reminder domains and authorized cold Main search without Agent resumption
- native Typert strict invocation descriptors, shared typed live/mock port, trusted owner
  commands and an actual native creation tool requiring a bound user intent/delegation

Local native extensions in `patches/dsh/` are applied to disposable
`/build/upstream` only and packed into the 145 recorded source artifacts.
Cordis seams are actually **provided services**, not inert property assignments.
The Step resolver awaits durable native acceptance before tools or Provider work.
WorkingDirectory resolves from the active Turn instead of mutating it on queued dispatch;
null cwd permits chat but denies file/project operations. Native `llm-retry` owns retry
scheduling/events; Host admission caps managed Turns at three transient retries.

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
persistent emergency stop blocks this activation.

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
resource checks include path/hash validation and authorization checks before replay
of old native resource context. Plugin disposal drains admitted dispatch/lifecycle
work and native cancellation before releasing the SQLite owner.

Captured-Turn Stop preserves next-turn FIFO but cancels that Turn's unclaimed
next-step supplements, so a Steer cannot leak into its successor. The receipt says
`cancellation_requested`; actual stopped state comes from the native Turn end.

Main creation remains owned before native writer acquisition and through retirement;
teardown drains admitted creation and retains minimal Session fences after deletion.
Late batch receipts rehydrate current identities so they cannot resurrect private profiles.

Final local acceptance: `pnpm build` and `pnpm check`
exercise 80 tests, including the real browser/Slot success and anonymous denial.
A single browser bootstrap 401/Session-readiness timeout was observed; subsequent
full-suite and three isolated browser checks passed with unchanged assertions.
Root cause remains `NOT_VERIFIED`; failure diagnostics deliberately omit token and
cookie values.

## NOT_VERIFIED / outside this baseline

- Native Client reconnect (the required alternative Host lifecycle test passes)
- Full DSH product roster/CLI/desktop and other platform/native-addon targets
- Alaya runtime (candidate metadata only), product Bot/Room UI (paused)

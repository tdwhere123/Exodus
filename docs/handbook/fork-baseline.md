# Fork baseline

T3 Code snapshot: `pingdotgg/t3code@b9c310971001a4b0ca3010ddb13af4d028c60acc`.
Upstream is not tracked. Every T3/Pi core change lands in the ledger below.

Toolchain pins: [`pins.json`](../../pins.json) (Node `26.13.1`, pnpm
`12.14.0`, Pi `1.11.0` from `earendil-works/pi@968e93846beaa5c881d32ed95dd8b7be072e323f`,
Linux x64 CLI SHA-256 `e79626f2dd6f94aa45d30f3fa63cd84319a6eefcd150b353cfaf274366926774`).

T3 `.repos/` (vendored Effect/Alchemy references) was **not imported**
(size). Do not edit or import from it if a later checkout adds it.

## Module map

| Path                             | Duty                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------ |
| `apps/server` (`@exodus/server`) | HTTP/WebSocket backend, orchestration, providers, CLI, boot service                              |
| `apps/web`                       | React/Vite UI and Capacitor Android client                                                       |
| `apps/desktop`                   | Electron shell around web                                                                        |
| `packages/contracts`             | Effect/Schema contracts                                                                          |
| `packages/shared`                | Shared runtime helpers, subpath exports                                                          |
| `packages/client-runtime`        | Client state shared by web and mobile                                                            |
| `packages/provider-*`            | Agent runtime (`provider-pi`, `provider-core`, `provider-testing`; non-Pi drivers removed in B1) |
| `packages/secret-provider-*`     | Secret backends                                                                                  |
| `packages/source-control-*`      | Git forges                                                                                       |
| `packages/ssh`                   | Remote SSH server launch                                                                         |
| `packages/tailscale`             | Tailnet helpers                                                                                  |
| `packages/issue-tracker-linear`  | Linear issue tracker                                                                             |
| `native/resource-monitor`        | Native resource-monitor crate                                                                    |
| `scripts/`                       | Dev runner, installers, desktop packaging, license sync                                          |

## Change ledger

### Local project approval during native tool execution

The managed Pi extension pauses a file or shell call at the host execution barrier.
The project request binds the run, binding, operation, canonical target and input.
A one-time decision travels with the original invocation through resource checks.
Keep the native tool wrapper and the guard protocol in sync when upgrading Pi.
The provider context tests cover waiting, resumption and attempted reuse.

### Restore ownership and Main continuity

Server startup replays an interrupted offline restore while it owns the home,
before opening SQLite. CLI readers leave that journal intact and refuse to
open a partially installed home. The usage ledger migration records pending
reconciliation alongside the facts it tracks.

When returning to a project, Main checks the newest segment in that project.
An invalid segment leads to a fresh thread. Choosing an earlier segment
explicitly still requires the current grant and a safe handoff history.

### Native client and hosted relay retirement

Removed the inherited Expo client and Alchemy relay stack, their deployment and test tooling,
and the patches used only by those workspaces. Android uses the Capacitor target in `apps/web`.
The web and desktop clients retain support for externally configured Connect endpoints.

### Execution protocol 5 and lifecycle ownership

Update the Host and all clients together. The ten WebSocket methods use
`execution.*`. Shell, transcript, bounded snapshot and history requests use
`/api/execution`. The existing handshake rejects clients on protocol 4.
The authorization scopes still protect reads and mutations. The RPC groups
reference the command and projection schemas directly.

The execution kernel decides admission, queue transitions and receipts.
The command layer supplies the runtime services. Local Worker completion
uses the task identity frozen on the WorkAttempt. Remote task mutations use
the dedicated writer. Pi compaction shares the turn submission checks.
Local and linked clients merge live events and history with one reducer.

Workspace services own issue links, pull request synchronization and
worktree branch reconciliation. The latter reads each branch with its path
and submits both expected values to the kernel, so an intervening checkout
or thread move cannot be overwritten by a stale notification.

### Provider session ownership and release

The kernel reserves sessions for direct, deferred, handoff and queued starts.
An account switch can carry native history across instances. It cannot carry
the live session. Deferred starts wait for checkout preparation before
resolving the workspace and allocating a checkpoint.

The same plan now produces each detach event and its outbox request. Archive
and deletion release bound errored runtimes as well as live ones, skip stopped
sessions and request MCP credential cleanup. Temporary switches preserve
credentials for reattachment.

### Tool ownership across native turns

Live output, background routing and SQLite use the originating provider turn
and native call ID to identify a tool and its parent. The provider reference
retains the raw call ID. A superseded attempt cannot write a tool event into
its successor, and a known background item can still finish after its root.
Existing persisted IDs are unchanged. Entries already overwritten by a reused
call ID are not reconstructed.

### Run admission and replay order

Direct, deferred, handoff and queued messages reserve their ordinal, run,
first attempt and root node in the execution kernel. Admission records the
run before superseding a fork and records any handoff before the user prompt.
Only queued messages start with a queue position and revision. The SQLite
receipt test checks that retrying both direct and queued sends preserves the
ordered identities and creates no additional runs.

### Command ownership and runtime acknowledgements

The kernel checks the writer before it replays a successful command receipt,
reads events or advances a queue. The same ownership tables determine which
commands each writer accepts. Direct and queued starts share the provider
switch decision and session release checks. A scheduled fresh start leaves
busy sessions running. A queued native resume waits for exclusive use.

The Pi bridge supplies native tool, compaction and interaction data. The
commit layer derives node and timeline identities. A duplicate request or
late acknowledgement cannot replace a recorded answer. If native expiry
wins first, the receipt transaction rejects the stale response before any
delivery can enter the outbox. Thread history and
the shell use the same pending access request selection. Worker settlement
and recovery read the relevant attempt and delivery cohort together.

### Bounded subscriptions and single-thread Pi sessions

Orchestration protocol 4 requires a bounded thread window and client history
paging. The socket no longer sends an unbounded fallback. The Worker detail
reader follows deferred work anchors in the active local window. Update the
server and clients together.

The execution kernel prepares ordinary mutations, remote task records and
access requests with one dispatch context. Each dedicated writer keeps its
own capability and thread lock. Worker status reads the current attempt and
published source. Pi sessions own one application thread. Replaced sessions
cannot attach another thread, update their successor or retain its credentials.
The database upgrade retires the unused native title effect. Timeline titles,
generation work and command receipts remain intact.

Conversation location locks persist across restarts. Pointer changes, file
operations and Worker dispatch check live scope. Managed shell admission binds
human confirmation to the run, tool call, exact command, host, directory,
binding and grant revision. Only that process can renew its lease. A managed
file approval covers one canonical target and the exact write content or
ordered edits. The adapter consumes it before opening and rechecks the
same operation before truncation. It cannot create parent directories
outside the lock. A locked local project Worker needs confirmation for its
exact parent run and payload. Admission consumes it in the attempt transaction.
Dispatch rechecks that attempt, location, lock version and grants. Only an
already admitted attempt can resume after normal parent completion. Remote
dispatch under a location lock still requires host proof and stays disabled.

### Admission, replay and history

Queued runs now use the same project-level Pi instance selection rule as
admission. Removing a custom instance after enqueue holds the affected run.
The built-in Pi instance retains its default behavior.

The kernel now replays an existing receipt through the same path whether it
finds it before planning or in the commit transaction. Only the winning
writer initiates new delivery and steering follow-ups. Replayed queue starts
remain subject to the stored receipt proof.

The inherited live background verifier depended on Claude background commands
and delegation tools absent from the Pi host. It was removed together with
its Knip entry. Session instructions now describe the available task lookup.
The Pi integration harness supplies the same Worker query service as the host.

The kernel now owns the live queue cursor, terminal advancement and deferred
steering. Child settlement finishes under the child lock before the parent
task is updated outside it. The full thread HTTP route was removed. The stale
cache fixture follows older cursors. Socket subscribers without pagination
still have a complete history read.

The kernel builds a user timeline item once for direct and queued admission.
Returning a steer to the queue and resuming after restart preserve the original
item and ordinal. Session startup uses the native thread and its continuation
data. The test-only `nativeThreadHasTurns` flag was removed.

Live and replayed delegated task details share the same UTF-8 safe 32 KiB
limit. The task retains its complete result. Transcript exports and Git history
now read the same timeline, including inherited rows, without decoding unrelated
records. The export still checks both the byte floor and the encoded transcript.

### Delegated task progress and Room admission

The parent task event now carries progress, cancellation and local or remote
results. SQLite, replay and the client derive existing execution nodes and
timeline rows from that event. Initial creation still supplies each row's
identity and position. A result receipt alone leaves timeline activity intact.
The session bridge shares native fork and rollback boundary selection. The
unused child-thread enumeration query and its service method were removed.

Room sends accept an explicit `recordOnly` flag. Such a send writes the official
message, source and receipt without allocating a member workspace or dispatch.
An ordinary send with no selected member still goes to the coordinator.

### Thread stream consumers

Removed the single-read thread projection RPC. Diagnostics and render probes
now follow the bounded subscription through the client's thread reducer.
Desktop workload verification checks the exact message and thread on a live
stream, then confirms the durable snapshot sequence before reading history.

### Runtime selection

The instance registry supplies the enabled flag, continuation identity and
session operations in one lookup. Switching models on the same instance reuses
that result. Opening a session requires the caller's ID allocator. Synthetic
driver registrations now live only in the server testkit.

### Runtime event authorship

The runtime ingestion path records the source of a batch in the journal.
Native events identify the provider, while host-generated results identify the
server. Both use the same transaction guard for late request closures. Removed
the unused raw event identifier, allocator and separate normalization API.

### Execution command capabilities

Removed the universal orchestrator service and its runtime-response alias.
Internal commands, task requests, remote task updates, access requests and queue
recovery share the command journal and binding lock. Startup takes delegation
recovery independently. The old entry point now exports only layer composition.

Removed the unused WebSocket search enrichment and the empty mobile search
subscription. MCP still searches across threads. Git uses the existing range
query for both individual turns and the full history.

### Launch receipts and history reads

Protocol 3 launch replies carry the thread ID, replay status and optional
initial message sequence. Mobile evaluation starts threads through this RPC
and reads history separately. The server resolves initial attachments and
the MCP launch result from the committed Run and message IDs. Writer takeover
checks the lease attempt and its native turns. These callers no longer require
a full transcript from thread management.

Git pull request context and inherited history use the same visibility rules
as snapshots. They read only the thread, Runs, attempts and timeline items.
Full snapshots remain available to history readers through the projection store.
If creation already committed the initial Run, a subsequent shell or record
read failure preserves its attachment files. A successful retry reconciles
against the committed message. If the read fails again, the message dispatch's
replay flag proves that the retry can release its own new copies.
The empty-thread claim and other preparation failures precede the message
dispatch and can release that attempt's copies immediately.

### Session lifetime and thread search

The session bridge consumes Pi's start acknowledgement once. Admission already
records the turn owner. Native EOF and errors drain through the session queue.
The turn permit cleans up staged skill packages unless a session adopts them.
Replaced and abandoned starts no longer retain package directories until shutdown.
Session reuse checks the ordered names and paths of adopted skills alongside
Run and binding identity. Re-preparing the same Run can produce a new private
directory. In that case an idle session reopens and a busy one rejects the open.

Removed the single-thread search RPCs, their SQL reader and the finite-stream
cache used only by that search. Conversation history uses the timeline reader.
Room invitation replay checks current authority. Document edit recovery preserves
the committed version and timestamp across reopen.

### Execution commands and thread subscriptions

The kernel now validates command plans and receipts, records rejected commands,
checks replay conflicts and owns queue advancement after commit. The session
manager uses the Effect queue termination channel and no longer exposes an
empty provider snapshot. The Git transport uses workspace commands.

Orchestration protocol 3 made completion markers, compact thread frames and
body restoration mandatory. Removed the thread-title, link-metadata and worktree-ID RPCs.
Main and Room queues validate the current conversation and binding together.
Worker queues stay private.

### Pi session tools

Removed the unused adapter wait marker from session credentials, provider
capabilities, MCP discovery and tool summaries. Delegated task status, thread
waits and stop requests still use the task and thread owners.

### Execution admission, settlement and delivery

Pi has no promptless turn resume. The client and server use the same
continuation history to find an undelivered message. The server may also
carry authorized pending context into a prompted turn. An already delivered
message alone cannot trigger another turn. Resuming a paused queue remains
a separate operation.

The host binds Pi events to runs using the payload types from
`AgentRuntimeEvent`. This removes the duplicate adapter schema. The domain
commit still validates persisted records. Content and compaction can enter a
run only when their native turn ID matches the admitted turn. Session
maintenance without a turn ID stays outside the run.

Local and remote delegations use host task identities. Their wire and
stored records reject obsolete provider task references and nested script
workflows. The client reads the task roster directly. Product workflows
continue to use the separate workflow service.

The run accepts text only for its active provider thread, turn and root.
Paragraph delivery strips the raw delta and full input before handing
the visible text to storage. Idle flushes recheck ownership. The adapter
can no longer supply a preassembled content snapshot.
Session status events carry only mutable fields. The session manager
retains the identity, working directory and capabilities from open and
commits each update once, outside the run stream.

Pi content and tool events now enter the run stream in order. The host
derives nodes, messages and timeline items at commit. Removing the old
adapter snapshots also retires their scheduling queue, viewer priority and
write barriers. Commands and forks still use shared SQLite transactions,
savepoints and publication after commit. An answer may be retried while
its session is absent and no call was made. An uncertain provider result
remains held for reconciliation.

Only the host creates delegated threads and settles their tasks. Runtime
events cannot create child threads or stop a separate agent tree. A Stop
with an obsolete child target fails decoding before it can interrupt a
whole turn. Startup and session release share the two process-bound tool
kinds and leave live delegations to their owning threads. Clients no
longer infer work from a child root without a run or offer native task
controls. Unsupported provider children remain read-only.

The execution outbox owns restart effect identities and pending status.
Waiters observe settlement even when a run is cut after subscription and
the host declines to continue it without publishing another thread event.

The release schema stores threads, execution nodes, runtime subagents and
timeline items as canonical records with indexed fields derived by SQLite.
Identity mismatches and malformed JSON fail at write time. The last four
legacy projection tables and their migration directory are gone. The desktop
fixture, mobile seed, local development seeder and benchmarks use the same
schema. Existing development stores require a rebuild. Thread subscriptions
resume from the applied client state sequence, including filtered events.

Run attempts, runtime threads, turns and sessions now derive indexed fields
from the stored record. Explicit attachments link a shared session to each
thread. Recovery uses the last event thread only after the last detach.
The development database copier filters generated thread keys while writing
only ordinary columns.

Pi turn admission now establishes Stop ownership before dispatch. A native
acknowledgement cannot reopen a settled turn. The commit path builds the
turn record from the admitted identity and records the native result once.
Failed settlement writes still interrupt live work and preserve dropped
input for recovery. Automatic sends queue behind a pending context reset.

Workspace checkpoint records now generate their indexed fields in SQLite.
Capture, rollback and retention share those records. The release manifest
rejects profiles that still carry the old projection schema.

Pi steers a running turn directly. Explicit restart stops that turn and queues
a new Run. The synthetic restart effect, its second attempt and its waiting
protocol are gone. Queued and immediate account changes preserve one native
thread identity for compatible accounts. A delivered prompt stays delivered
across retries. Clients no longer maintain an unused failure source.

The legacy force-stop RPC, mobile action and per-thread process kill are gone.
A Stop timeout reports missing confirmation. Normal settlement, binding queue
control, process cleanup after exit and OOM diagnostics remain in place.

The binding checks the admitted execution snapshot. Workspace resolves the
project folders and the provider owns its runtime settings. The old project
policy layer, replay hooks in production and duplicate session events are gone.
Pi and host failures share `turn.settled`. Only a committed native turn can
finalize a Run. An in-flight dispatch with no receipt remains unknown until
reconciliation establishes its outcome.
Idle compaction selects the last eligible Run by ordinal and considers only
completed usage on its root. A clock correction cannot select an older Run.

SQLite maintains one `exodus_event_progress` row for the projection cursor,
retention mark and pruning boundary. Replay preserves the retention fields.
The unused plan artifact table and completion events have been removed.
Historical plan items retain their content. Workflow owns the milestone hub.
Live and catch-up delivery share a bounded buffer. Each pull releases the
prior batch and a full buffer still allows one catch-up record.
The fresh database manifest is `1_ExodusV010ExecutionRecords`. Older internal
databases require a fresh profile.

The live subscription owns viewer priority. Closing the last viewer releases
it even if internal consumers remain. WebSocket delivery coalesces replaceable
updates within a batch, preserving the first update, last update and sequence
order. Run metrics observe committed terminal transitions. The active shell
has one delta reducer and retains its offline cache. Archived threads are
queried separately and are absent from the active shell wire format.

### Shared event log and Worker settlement

Command commits, replay and publication share the SQLite event store. The
execution kernel owns command receipts and timeline reservations, the Outbox
owns execution effects, and content owns attachment claims. The inherited
journal service and its extra dependency layer have been removed.

Workspace owns `exodus_projects`. Conversation handoffs, runtime handoffs and
transfers use disjoint identities in `exodus_handoff_evidence`. Rebuilding
runtime history preserves binding evidence.

Local Worker dispatch creates no parent task card. WorkAttempt owns the
outcome, including cancellation and recovery. Ordinary delegation and remote
tasks still have projected cards. Pi emits one settled turn to the commit path,
which records usage, closes interactions and updates the thread and turn
together. Queue badges and lists share the client workflow selector.

### Command ownership and native runtime activity

Binding messages, metadata continuations, forks, delegated work and approvals
use the kernel command writer for intake and parent-before-child lock ordering.
The runtime bridge passes native compaction and interaction events to commit.
The journal assigns durable item positions. Only committed child records enter
interruption tracking. A late expiry or cancellation cannot replace a recorded
decision or change its execution node and timeline item.

### Pi tool lifecycle

The session assigns the first ordinal and carries the original tool input
through completion. The Run commits each tool node and its timeline item
together, then tracks the committed rows for child handoff. Live output
stays on the command output channel. Completion, failure and interruption
move the tail out of the live cache even when the tool emits no final text.
Session-scoped command events still use the same cache for background work.

### Pi content delivery

Pi keeps a cumulative block during one assistant message and gives each
block a turn-wide identity across tool iterations. The session records first
appearance alongside tools. The Run uses the existing Markdown streaming
filter for paragraph and idle delivery. A successor can commit the full
block without replaying earlier deltas. Commit materializes the node, message
and timeline item together for existing readers. Reasoning stays separate
from assistant messages.

### Current conversation queues

Main, Fork and Room queue reads use the domain snapshot and its journal cursor.
Only eligible current bindings contribute active runs. The result schema
is reduced to a presence flag before transmission. A binding change requires
a replacement snapshot before the client acknowledges the new cursor.
After project access is revoked, a connected composer reports an invalid
segment, preserves its draft and blocks sending until a valid segment opens.
Room membership, Bot activity and the effective project grant determine the
visible binding for each recipient. The client invalidates its queue when
that choice changes and disables edits until synchronization completes.
Personal Worker threads are excluded. Pause revisions, messages and history
still use the thread projection.

### Native Pi failures

A failed turn carries the original runtime event to the commit boundary.
The error item is still needed by the timeline and recovery readers. Commit
produces it once, subject to current Run ownership. The Run finalizer uses a
control value after ingestion and never republishes the failure. A single
terminal reference now controls both end-of-stream and late writes. Stop
continues to translate a requested abort into an interruption.

### Local Worker completion and status

The work reconciler settles the current attempt before the parent thread can
reserve a completion. Recovery finds committed results after a restart. Shared
queued notifications retain their other owners when one result is observed.
The status tool checks the live caller and the admitted prompt against the
frozen binding, then reads the published source through WorkReconciler.
Cancellation requires terminal evidence before it can wake the parent.
Pi resource tracking now uses only ResourceTrackerPort.

### Message search

The kernel stores normalized search text with each eligible message. The
product FTS5 index, fallback scan and post-VACUUM rebuild read that column.
The projection writer supplies the thread lineage check. The release baseline
uses the new index and rejects mismatched catalogs before opening a writer.

### Worker questions and shared projection reads

Worker questions follow the current attempt, its frozen parent and the Run
that owns the request. Answering or cancelling a question reconciles queued
wakes against durable Runs. Non-product delegation retains its own routing.
Snapshot assembly and paging live in the projection module. Transport supplies
the domain readers. Room previews and search suggestions use committed Room
messages, keeping individual member threads private.

### Pi runtime host ports

The Pi driver captures execution permission, resource tracking, model directory
locking and the active MCP endpoint when the host constructs it. The session
manager owns credential issuance. Before launch, a protected execution must
match the host's thread, provider instance, Run, binding and generation.
Process exit and scope closure await the same resource release. Pi prompt
handling receives only its file operations. The session bridge still translates
runtime events for legacy turn consumers.

### Worker dispatch and recovery

Worker admission freezes a task identity. The dispatch receipt and the original
prompt Run establish execution. Settlement, answer routing and question wakes
follow accepted responses from that Run. Cancellation preserves unresolved
dispatches. Remote notices retain their original text and grant revision through
restart and share the origin confirmation sweep. The engine still projects
delegated tasks for completion delivery and legacy readers.

### Binding queue and execution records

The kernel owns intake and thread locks, queue admission order, claims and
advancement after terminal events. Runs, messages and runtime interactions
are written in the event transaction. The older thread projection still
provides lineage for search and the remaining read APIs.

Main, Room and Fork bind controls through the execution kernel. Worker notices
use the same intake and receipt path without reopening missing threads. Room
revocation persists before interruption so recovery can finish a pending stop.
Segment creation, Worker cancellation and Bot deletion use the same writer.

### Durable command receipts and effect recovery

Product and native commands share a receipt table with disjoint keys. The
product outbox owns continuation scheduling and native dispatch evidence.
Startup reconciles held effects before retrying, and only confirmed terminal
outcomes qualify for cleanup. Superseded release ledgers are refused.

### Client identity, settings and delivery views

Verified local subjects partition retained queries, live subscriptions and
offline records. Client-runtime owns settings state and paginated matter
queries. Web binds storage, mounts settings sections on demand and selects
the current conversation and Bot for hot timeline views.

### Scheduled workflows and extension grants

Workflow definitions register schedule subscriptions. Automation owns the due
clock and claims runs under an explicit rule and grant. A schedule declaration
alone only collects facts. Document services recheck the provider chain before
passing material across each plugin boundary.

### Single event journal

`platform/sqlite/DomainEvents.ts` owns appends to `exodus_domain_events`.
The fresh schema and all readers use the new journal and index names.
The release ledger rejects profiles carrying the previous baseline name.

### Source control and the execution boundary

Checkpoint storage and queries, issue linking, pull request synchronization and
the pull request MCP service live in `workspace/source-control`. Engine adapters
still supply thread reads, link writes and live events until the execution
kernel owns those operations. MCP write tools share caller dependencies and
check the live invocation before accessing the target project.

### Durable workflows, connector state, and portable documents

The workflow store checks expiry at lookup and claim, remembers directly
delivered IDs for the signal's TTL, and pages mail in enqueue order. Creation
watermarks only advance for a complete pull-request read; no-check grace is
scoped to the head commit. [Current implementation](../../apps/server/src/workflow/run).

Rate-limit deadlines belong to the existing collector scheduler. Calendar
entity state follows its checked-in cursor order rather than event start time,
and draft/workbench file lifetimes are not tied to the current visible tab.
[Scheduler](../../apps/server/src/composition/connectors/observationCollectors.ts) ·
[Backup validation](../../apps/server/src/platform/sqlite/backup/snapshot.ts).

The native mobile Main text path uses the paired Host's formal command and
projection; unsupported legacy project sends stay retired. Windows/Linux ARM64
can ship a client without claiming supported local protected Pi execution.
Native device and installed WSL2 journeys require separate evidence.

Template for later cards: **file**, **reason**, **call boundary**,
**regression tests**.

### Workflow authoring API

Trusted workflow scripts use the host-injected `Exodus` global. The editor starter,
loader diagnostics and authoring examples share that name. Existing hand-written
scripts need their old global references updated. Stored plans and run IDs are unchanged.

### Local document extensions and editor disclosure

The Effect Host shares a bounded document executor between review, selected
text translation and listener titles. Cordis owns the trusted service graph.
SQLite migrations `DocumentExtensions` and `DocumentGrantScope` bind the
approved bytes and Bot grants. See the [SDK guide](document-extensions.md).
Pi receives an explicitly authorized excerpt through its one-request context
hook. The transport guard rechecks the source before submission.

Regression coverage includes `documentRegistry.test.ts`, `editorTranslation.test.ts`,
`workspaceFileAutomation.integration.test.ts` and `piEditorDisclosure.integration.test.ts`.

### BE-04 — Idle compaction monotonic wait budget

Service-layer in-process wait consumes a process-local remaining budget on
the monotonic clock (`idleCompactionNowMs`). Civil `promptCacheExpiresAt`
stays the persisted expiry and the restart-reconciliation timestamp.
`IdleCompactionSession.compact` expires against the same `nowMs`, not
wall `DateTime.now`.

| File                                                                  | Reason                                                    | Call boundary                                 | Regression tests                                                           |
| --------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------- |
| `apps/server/src/execution/engine/policy/IdleCompaction.ts`           | Split civil window from process-local now                 | `idleCompactionWindow`, `idleCompactionNowMs` | `apps/server/test/execution/engine/policy/IdleCompaction.test.ts`          |
| `apps/server/src/execution/engine/reactions/IdleCompactionService.ts` | Pin first-observation origin; pass `nowMs` into compact   | `compactWhenDue`                              | same                                                                       |
| `apps/server/src/execution/engine/sessions/IdleCompactionSession.ts`  | Expiry owner uses monotonic `nowMs` instead of wall clock | `IdleCompactionSession.compact`               | `apps/server/test/execution/engine/sessions/IdleCompactionSession.test.ts` |

### BE-14 — Observation registry, outbound URL guard, external OAuth2

Poll and push collectors dispatch by canonical source kind from a driver
registry. Restart coverage and trust follow source-definition metadata.
An active source with no registered definition records `history_gap` on
restart; an unverified source is not treated as continuous. Correlation
hints are written in the fact transaction with `authorizing` forced false.
Outbound HTTP refuses private, loopback, and metadata addresses, including
redirect hops. The response cap is applied while the body is read, with a
deadline, and the per-request dispatcher is closed on every exit.
Credentialed token exchange, refresh, and Bearer probes use a separate
policy: HTTPS only, bound to the configured provider origin, and no
redirects, so `Authorization` and the token POST body never cross origins.
The account row is that provider record. Authorize, token, and probe
endpoints are stored together, and a destination that is not one of those
endpoints fails closed. The credential HTTP wrapper takes the configured
endpoint and the request URL as separate inputs.
External accounts are migration 28 (`exodus_external_accounts`); id 27 stays
unused on this branch. OAuth2 PKCE tokens live in `ServerSecretStore`,
isolated from `GoogleProfileAuth`. Revoke marks the credential unusable
immediately and deletes both ciphertexts on every attempt, including a retry
after a partial delete. A provider rejection of an expired or withdrawn grant
returns the same account to `pending` and bumps its secret generation, so
that account id can be authorized again. An explicit revoke stays `revoked`.
A refresh that still holds the previous generation cannot write the old
credentials back. A real Google Cloud browser callback stays `NOT_VERIFIED`.

| File                                                                            | Reason                                                                            | Call boundary                                                        | Regression tests                                                     |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `apps/server/src/composition/connectors/observationCollectors.ts`               | Registry dispatch replaces the source-kind switch                                 | `selectObservationCollector`                                         | `apps/server/test/observation/collectorDispatch.test.ts`             |
| `apps/server/src/automation/delivery/observationRecovery.ts`                    | Restart gaps follow coverage metadata; a missing definition records `history_gap` | `reconcileObservationSubscriptionsOnStartup`                         | `apps/server/test/automation/delivery/observationRecovery.test.ts`   |
| `apps/server/src/platform/http/outboundUrlGuard.ts`                             | Shared SSRF guard, streaming body cap, credential transport                       | `guardOutboundUrl`, `pinnedOutboundFetch`, `credentialOutboundFetch` | `apps/server/test/platform/http/outboundUrlGuard.test.ts`            |
| `apps/server/src/access/secrets/oauthTokenManager.ts`                           | PKCE, single-flight refresh, retryable revoke                                     | `OAuthTokenManager`                                                  | `apps/server/test/access/secrets/externalAccount.test.ts`            |
| `apps/server/src/composition/startup/migrations/access/028_ExternalAccounts.ts` | External accounts occupy id 28                                                    | `migrationManifest`                                                  | `apps/server/test/composition/startup/migrations/Migrations.test.ts` |

### Pi 1.9.0 runtime upgrade

Updated both workspace consumers and `pins.json` / `transportGuardSource.ts`
chunk digests to Pi `1.9.0` (`earendil-works/pi@1a6ac0bd5f435e21e35f1f9314ac24765664820d`).
All 23 Run-bound transport guard patch sites remain intact; `google-ai-ultra`
(`google-interactions`) stays fail-closed in `transportModelRouteSource.ts`
pending an Exodus-registered Google OAuth client.

### Pi 1.8.0 runtime upgrade

Both server and Pi provider use the same locked upstream package. The protected
launcher still verifies the CLI and runtime chunk digests and applies the same
Run-bound guard to the new artifact before Pi starts.

### Pi 1.7.0 runtime upgrade

Updated the workspace dependency and pinned transport guard inputs for Pi 1.7.0.
Anthropic thread creation and fallback both use the guarded Messages route.
RPC launch rejects `--agent-dir` overrides so profile selection stays with the
provider environment, and strips the terminal resume token from the child
environment. The Run-bound MCP bridge continues to negotiate `2025-06-18`.

### First-release CLI distribution contract

The archive is `exodus-<version>-<platform>-<arch>.tar.gz` (Windows: `.zip`).
Its root has the same stem; the executable inside is `exodus` or `exodus.exe`.
The npm launcher, direct installer, SSH and pinned service verify this archive
against the release checksums. Windows desktop embeds the matching Linux archive
for WSL. Published CLI binaries are cached only in `<home>/cli-runtime/versions`;
the WSL runtime cache is `<home>/wsl-cli-runtime`. Preview caches are not
searched or converted, and uninstalling the new CLI does not remove them.
The durable release backend home is `~/.exodus-release` on each host. SSH and
WSL use the remote user or distro home, never the Windows user's home. The
Electron profile is `exodus-release` below the current platform's app-data root
(`%APPDATA%` on Windows, `~/Library/Application Support` on macOS,
`${XDG_CONFIG_HOME:-~/.config}` on Linux); dev Electron stays `exodus-dev`.
No previous profile is copied, moved, or removed. With a non-default
`EXODUS_HOME`, the desktop uses `<EXODUS_HOME>/electron-userdata` for Chromium
storage. Setting the default release path explicitly keeps the platform profile.
Packaged desktop updates require a configured feed and respect
`EXODUS_DISABLE_AUTO_UPDATE=true`. Release checks validate both Linux architecture
feeds against the packaged assets. The installer records the channel, download
base and optional repository in `<home>/cli-runtime/release-source` so later
updates use the same origin. npm installations remain managed by npm.

Older entries below describe the original import, not this distribution contract.

### B0 — local isolation (this import)

Isolation values: home `~/.exodus` (worktree `.exodus` outranks ambient
`T3CODE_HOME`); env `EXODUS_HOME` preferred over `T3CODE_HOME`; production
port `4877`; dev ports `14877` / `6877`; cookie `exodus_session`; service
`exodus`; CLI PATH command `exodus`; app ids `com.exodus.*`; schemes
`exodus` / `exodus-dev` / `exodus-preview`; Chromium userData `exodus` /
`exodus-dev`. Internal env names stay `T3CODE_*`. UI copy stays "T3 Code".
Workspace package name stays `t3` so pnpm filters keep working. Release
archives still contain `t3` / `t3.exe`.

| File                                                                                                                                                                                                                                                                                                                                                             | Reason                                                                                    | Call boundary                                          | Regression tests                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `packages/shared/src/devHome.ts`                                                                                                                                                                                                                                                                                                                                 | Worktree home is `.exodus`                                                                | Dev runner, migrate-dev-db, sqlite-state               | `devHome.test.ts`                                                                                   |
| `apps/server/src/os-jank.ts`                                                                                                                                                                                                                                                                                                                                     | Default `~/.exodus`; remap inherited `~/.t3`                                              | Server `resolveBaseDir`                                | `cli/config.test.ts`, invocation tests                                                              |
| `apps/server/src/cli/browser.ts`, `cli/config.ts`                                                                                                                                                                                                                                                                                                                | `EXODUS_HOME` then `T3CODE_HOME` then `~/.exodus`                                         | CLI serve / browser open                               | `cli/config.test.ts`                                                                                |
| `apps/desktop/src/app/DesktopStatePaths.ts`, `DesktopConfig.ts`, `DesktopEarlyElectronStartup.ts`                                                                                                                                                                                                                                                                | Desktop home `.exodus`; auto-update default off                                           | Electron startup                                       | Desktop config / identity tests                                                                     |
| `scripts/dev-runner.ts`, `setup-worktree.ts`                                                                                                                                                                                                                                                                                                                     | Dev ports 14877/6877; no seed-from-`~/.t3`; worktree `.exodus`                            | `pnpm dev`                                             | `dev-runner.test.ts`                                                                                |
| `apps/server/src/config.ts`, `apps/desktop/src/app/DesktopApp.ts`, `scripts/scenarios/start-app.ts`                                                                                                                                                                                                                                                              | Default backend port 4877                                                                 | Serve / desktop backend / scenarios                    | `cli/config.test.ts`                                                                                |
| `apps/server/src/auth/utils.ts`                                                                                                                                                                                                                                                                                                                                  | Cookie `exodus_session`                                                                   | HTTP session                                           | `auth/utils.test.ts`, `auth/http.test.ts`                                                           |
| `apps/server/src/cloud/bootService.ts`, `serviceLauncher.ts`, `process/agentScope.ts`, `cloud/serviceProtection.ts`, `apps/server/src/cli/update.ts`                                                                                                                                                                                                             | Service name, Windows task, cgroup slices, protect drop-in, linux cgroup match            | `t3 service` / boot / `exodus update`                  | `bootService.test.ts`, `agentScope.test.ts`, `serviceProtection.test.ts`, `cli/update.test.ts`      |
| `apps/server/package.json`                                                                                                                                                                                                                                                                                                                                       | PATH bin `exodus` beside `t3`                                                             | Installed CLI                                          | installer / DesktopCli tests                                                                        |
| `apps/desktop/src/app/DesktopCliShim.ts`, `DesktopCliCommand.ts`                                                                                                                                                                                                                                                                                                 | Shim / PATH lookup `exodus`                                                               | Desktop CLI                                            | `DesktopCliCommand.test.ts`                                                                         |
| `apps/desktop/src/electron/ElectronProtocol.ts`, `apps/server/src/httpCors.ts`, `packages/shared/src/{promptLinks,remote,codexAuthHandoff,providerAuthReturnUrl}.ts`, `apps/mobile/src/lib/appLinking.ts`, `apps/mobile/app.config.ts`, `apps/mobile/src/features/connection/pairing.ts`, `apps/mobile/src/widgets/AgentActivity.tsx`, `AgentActivityWidget.tsx` | Schemes and bundle ids                                                                    | Deep links, CORS, Expo, QR unwrap, widgets             | co-located `*.test.ts`, `app.config.test.ts`                                                        |
| `apps/desktop/src/app/DesktopUserData.ts`, `DesktopLegacyLocalStorage.ts`, `DesktopEnvironment.ts`, `scripts/electron-launcher.mjs`, `scripts/build-desktop-artifact.ts`                                                                                                                                                                                         | userData `exodus`; no copy from T3 Chromium                                               | Desktop first launch                                   | `DesktopUserData.test.ts`, `build-desktop-artifact.test.ts`                                         |
| `packages/shared/src/managedPolicyFile.ts`, `apps/server/src/policy/policyTemplates.ts`                                                                                                                                                                                                                                                                          | Managed-policy paths / payload ids                                                        | MDM                                                    | policy tests                                                                                        |
| `packages/shared/src/desktopAppControl.ts`, `apps/desktop/src/compileCache.ts`                                                                                                                                                                                                                                                                                   | Named pipe and compile-cache prefixes                                                     | Desktop control                                        | `desktopAppControl.test.ts`                                                                         |
| `packages/provider-pi/src/server/{usage,driver,adapter}.ts`                                                                                                                                                                                                                                                                                                      | Pi agent/session dir under Exodus home; never `~/.pi`                                     | ProviderHost launch                                    | usage/driver/adapter tests                                                                          |
| `apps/server/src/telemetry/AnalyticsService.ts`                                                                                                                                                                                                                                                                                                                  | Telemetry default off; empty Posthog key/host; skip send                                  | Server analytics                                       | (config default; S01)                                                                               |
| `apps/server/src/provider/ModelManifest.ts`                                                                                                                                                                                                                                                                                                                      | Empty `T3CODE_MODEL_MANIFEST_URL`; no pingdotgg GitHub fetch                              | Catalog refresh on server start                        | `ModelManifest.test.ts`                                                                             |
| `packages/shared/src/cliRelease.ts`, `apps/server/src/cli/update.ts`, `apps/server/src/cloud/pinnedRuntime.ts`, `packages/ssh/src/tunnel.ts`, `scripts/npm-launcher/t3.mjs`, `scripts/install.sh`, `scripts/install.ps1`                                                                                                                                         | No T3 GitHub download/index without explicit mirror + version; empty URL does not GET     | CLI install/update, pinned runtime, SSH archive runner | `cli/update.test.ts`, `install.test.ts`, `pinnedRuntime.test.ts`, `packages/ssh/src/tunnel.test.ts` |
| `apps/server/src/cloud/publicConfig.ts`, `apps/server/src/auth/McpOAuth.ts`, `mcpOAuthHttp.ts`, `apps/web/src/hostedPairing.ts`, `.env.example`                                                                                                                                                                                                                  | Empty Clerk/relay/hosted config; no `DEFAULT_HOSTED_APP_URL` runtime fallback             | Cloud / MCP / pairing                                  | `hostedPairing.test.ts`, public-config tests                                                        |
| `apps/desktop/src/app/DesktopStartupRecovery.ts`                                                                                                                                                                                                                                                                                                                 | Empty releases URL; no GitHub fetch                                                       | Desktop startup recovery                               | `DesktopStartupRecovery.test.ts`                                                                    |
| `apps/mobile/src/features/settings/{environment-maintenance,environmentUpdateCheck}.ts`, `SettingsEnvironmentDetailRouteScreen.tsx`, `packages/shared/src/cliRelease.ts`                                                                                                                                                                                         | Release checks report unconfigured without a public release page                          | Mobile environment version checks                      | `environment-maintenance.test.ts`, `environmentUpdateCheck.test.ts`                                 |
| `apps/web/src/components/promptLinks/copyPromptLink.ts`                                                                                                                                                                                                                                                                                                          | Prompt sharing requires a configured hosted origin                                        | Chat timeline and guest page                           | `MessagesTimeline.browser.test.tsx`, `GuestPage.browser.test.tsx`                                   |
| `packages/{client-runtime/src/threadReference,shared/src/threadLinks}.ts`                                                                                                                                                                                                                                                                                        | Thread references use in-app v2 links without a hosted origin                             | Web/mobile thread references and clipboard             | `ChatView.browser.test.tsx`, `composerInlineTokenPaste.test.ts`, `threadReference.test.ts`          |
| `apps/web/src/hostedPairing.ts`, `apps/web/src/components/settings/SettingsPanels.tsx`                                                                                                                                                                                                                                                                           | Hosted pairing and update track selection require a hosted origin                         | Pairing links and hosted channel selector              | `hostedPairing.test.ts`, `pairingUrls.test.ts`                                                      |
| `.github/workflows/*` except `ci.yml`                                                                                                                                                                                                                                                                                                                            | Deploy/publish/bots become `workflow_dispatch` (or `workflow_call`) only                  | GitHub Actions                                         | workflow `on:` inspection                                                                           |
| `apps/desktop/src/snapShot/{KdeSnapShot,GnomeCaptureSetup,HyprlandSnapShot}.ts`                                                                                                                                                                                                                                                                                  | XDG helper data under `exodus/`                                                           | Linux screenshot helpers                               | SnapShot tests                                                                                      |
| `apps/marketing/src/lib/stats.ts`                                                                                                                                                                                                                                                                                                                                | Do not fetch `pingdotgg/t3code` GitHub stars unless `T3CODE_MARKETING_GITHUB_REPO` is set | Marketing static build                                 | `pnpm build`                                                                                        |

### B1 — Pi-only runtime

Removed 10 standalone non-Pi packages (`provider-{acp,acp-registry,cursor,fx,grok,kiro,muse,opencode}`, `effect-acp`, `effect-codex-app-server`), inline server Codex/Claude/Antigravity/ACP drivers and fixtures, retired SDK dependencies/patches, and retired UI selectors/setup dialogs. Preserved `IdleCompaction` scheduling chain (still targeting legacy Claude until B6), `@t3tools/shared/claudeCompaction`, MCP Apps (`McpAppSnapshot.ts` + `packages/shared/src/mcpApp.ts`), `provider-core`/`provider-pi`/`provider-testing`, `source-control-*` (including `source-control-cursor-origin`), `secret-provider-*`, `issue-tracker-*`, T3 Connect, and historical SQLite migrations.

| File                                                                                                                                                                                                                                                                                          | Reason                                                                                                                                                                                                                        | Call boundary                                           | Regression tests                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `pins.json`, `apps/server/src/exodus/testkit/{localModelEndpoint,piTestHarness,piCompatibility.integration.test,piProductionDriver.integration.test}.ts`                                                                                                                                      | Pin Pi `1.6.0` with portable `~/` paths & SHA-256; add reusable loopback programmable model endpoint and real Pi compatibility/S03 tests                                                                                      | Real Pi 1.6.0 RPC & production `PiDriver` test boundary | `localModelEndpoint.test.ts`, `piCompatibility.integration.test.ts` (5/5), `piProductionDriver.integration.test.ts` (2/2) |
| `apps/server/src/provider/builtInDrivers.ts`, `ProviderRegistry.ts`, `ProviderInstanceRegistryHydration.ts`, `providerInstallation.ts`, `policy/managedProviders.ts`                                                                                                                          | Register only `PiDriver` in `BUILT_IN_DRIVERS` and `BUILT_IN_USAGE_DRIVERS`; reject managed non-Pi installs                                                                                                                   | Server provider & usage registration                    | `runtimeRegistry.test.ts` (8/8), `ProviderRegistry.test.ts`, `providerInstallation.test.ts`                               |
| `packages/client-runtime/src/providerClients.ts`                                                                                                                                                                                                                                              | Package only `piClient` in client registry                                                                                                                                                                                    | Web/mobile provider client lookup                       | `providerClients.test.ts`, `runtimeRegistry.test.ts`                                                                      |
| `packages/contracts/src/{settings,model,usage,rpc,server,ipc,index}.ts`, `apps/server/src/serverSettings.ts`                                                                                                                                                                                  | Enable Pi by default; drop non-Pi settings decoders, ACP registry RPCs, and Codex auth IPC; block project overrides & settings RPC writes for non-Pi drivers (while allowing `"remove"`)                                      | Settings decode, project overrides, WS RPC writes       | `settings.test.ts`, `serverSettings.test.ts`, `runtimeRegistry.test.ts`, `ws.test.ts`                                     |
| `packages/provider-pi/src/server.ts`, `evals/{package.json,pr-content,thread-titles,voice-cleanup}`                                                                                                                                                                                           | Export `makePiTextGeneration` and retarget remaining evals to Pi; delete retired Codex/Claude `evals/mcp-tool-use` replay runner                                                                                              | `@t3tools/evals`                                        | `pnpm --filter @t3tools/evals test` (496/496)                                                                             |
| `apps/server/src/{ws,server,binCli,binMain,terminal/Manager,project/AgentSessionScanner,project/AgentSessionImporter,usage/UsageService,usage/cliproxyUsageParsers,orchestration-v2/NativeChildWorkQuery,orchestration-v2/IdleCompactionService}.ts`, `apps/server/scripts/migrate-dev-db.ts` | Drop non-Pi CLI/WS/usage/scanner/terminal paths; fix `migrate-dev-db.ts` to copy stored `pragma_table_info` columns (avoiding Exodus VIRTUAL generated columns) and Claude monthly spend parsing in `cliproxyUsageParsers.ts` | Server startup, WS RPC, session import, usage, DB copy  | `apps/server` full suite (479 files, 7167 passed)                                                                         |
| `apps/web/src/{piRuntime,composerDraftStore,modelSelection,components/settings/*,onboarding/*}.ts(x)`, `apps/desktop/src/app/DesktopClerk.ts`, `apps/mobile/src/lib/{piRuntime,modelOptions}.ts`                                                                                              | Minimal Pi-only UI cleanup; fix `composerDraftStore` catalog alias normalization and mobile `isModelSelectionUnavailable` for `availability === "unavailable"`                                                                | Web/desktop/mobile pickers, settings, handoff           | `apps/web` unit (5810 passed), `apps/desktop` (1257 passed), `apps/mobile` (3735 passed)                                  |
| `package.json`, `apps/server/package.json`, `packages/client-runtime/package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `patches/*`, `knip.jsonc`, `scripts/*`, `third-party-licenses.config.json`                                                                                       | Drop retired non-Pi packages, SDK overrides/patches, and non-Pi replay recorders (`record:pi-replay` kept)                                                                                                                    | Workspace install, knip, desktop/CLI packaging          | `pnpm install --frozen-lockfile`, `pnpm build` (8/8), `knip:check` (3/3), `scripts` tests (311 passed)                    |

### B2 — domain skeleton, admission, and projection

| File                                                                                       | Reason                                                                                                                                                                                                                                           | Call boundary                                            | Regression tests                                                                                                            |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/package.json`, `packages/client-runtime/package.json`                  | Export public `@t3tools/contracts/exodus` and `@t3tools/client-runtime/exodus` subpaths                                                                                                                                                          | All Exodus contract and client-runtime consumers         | `packages/contracts/src/exodus/contracts.test.ts`, `packages/client-runtime/src/exodus/*.test.ts`                           |
| `packages/contracts/src/rpc.ts`, `clientRpcPermissions.ts`                                 | Merge `ExodusRpcGroup` (`exodus.command.dispatch`, `exodus.projection.subscribe`, `exodus.evidence.query`) into `WsRpcGroup` and bind operate/read/diagnostics scopes                                                                            | Shared T3 WebSocket RPC contract & client permissions    | `ws.test.ts`, `RpcAuthorization.test.ts`, `ProjectionStream.test.ts`                                                        |
| `packages/client-runtime/src/rpc/client.ts`                                                | Classify `exodus.projection.subscribe` in `EnvironmentSubscriptionRpcTag`; export `subscribeDynamicMapped` and `waitBeforeRetryOnEnd` for EOF backoff recovery                                                                                   | Supervised WS stream subscription                        | `packages/client-runtime/src/rpc/client.test.ts`, `projectionSubscription.test.ts`                                          |
| `apps/server/src/persistence/Migrations.ts`, `Migrations/111_ExodusDomainFoundation.ts`    | Register migration 111 adding `exodus_*` core tables (`STRICT, WITHOUT ROWID` tombstone-protected `exodus_source_refs`, typed `attempt_id` & `native_commands_json` on `exodus_command_receipts`) and `idx_orchestration_events_exodus_sequence` | `runMigrations` / `SqlClient` startup                    | `Migrations.test.ts`, `111_ExodusDomainFoundation.test.ts`                                                                  |
| `apps/server/src/persistence/OrchestrationEventStore.ts`                                   | Indexed append and replay for `aggregate_kind = 'exodus'` events while keeping native project/thread replay isolated                                                                                                                             | `OrchestrationEventStore` append / replay                | `OrchestrationEventStore.test.ts`, `OrchestrationEventStore.sequence.test.ts`, `ProjectionStream.test.ts`                   |
| `apps/server/src/orchestration-v2/EffectOutbox.ts`, `EffectWorker.ts`, `runtimeLayer.ts`   | Dedicated per-thread outbox lane & recovery classification for `exodus.native.dispatch` (lazy thread creation + native dispatch settling on acceptance only); wire `CommandAdmission` & `CommandDispatch` onto shared event store/outbox         | `EffectOutboxV2` / `EffectWorker` / server runtime layer | `EffectWorker.test.ts`, `FoundationPersistence.test.ts`, `CommandAdmission.test.ts` (real `SIGKILL` recovery)               |
| `apps/server/src/auth/RpcAuthorization.ts`, `observability/RpcInstrumentation.ts`, `ws.ts` | Enforce scopes, record metrics, and mount `exodus.command.dispatch`, `exodus.projection.subscribe`, and read-only `exodus.evidence.query` on the shared WS server                                                                                | `layerWsRpc` / RPC middleware                            | `ws.test.ts`, `RpcAuthorization.test.ts`, `RpcInstrumentation.test.ts`, `ProjectionStream.test.ts`, `EvidenceQuery.test.ts` |

### B3 — Pi execution boundary

**Send Barrier design choice (Option 1 — Exodus-owned Node preload transport guard):** Empirical testing against pinned Pi `1.6.0` confirmed Pi's `before_provider_request` hook catches and ignores extension exceptions, and an `HTTP_PROXY` `CONNECT` tunnel would miss reused HTTPS keep-alive sockets, OAuth endpoints, and Codex WebSocket `response.create` frames. Instead of mutating `~/.pi/`, Exodus injects an owned Node preload transport guard (`NODE_OPTIONS` / preload module) whose target Pi `1.6.0` bundle chunk digests are verified against `pins.json` (`executionGuardInputs`), checking a live Run-bound loopback permit (`POST /mcp/execution-permit`) before `fetch`, Node `http`/`https` first-byte socket writes, and Codex WebSocket upgrade / `response.create` frames while pinning authenticated MCP loopback `fetch` onto a preload-owned loopback `node:http` agent (immune to Undici per-request or global dispatchers and 3xx redirects).

| File                                                                                                                                                                                                                                                                                                                                  | Reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Call boundary                                                                                         | Regression tests                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pins.json`, `packages/provider-pi/package.json`, `packages/provider-pi/src/server/{toolCeiling,skillFilter,mcpInjection,mcpExtensionSource,transportGuard,transportGuardSource,adapter,testkit}.ts`                                                                                                                                  | Canonical tool ceiling across CLI flags, MCP discovery/call, aliases, nested/codemode/`tool_search`, resume & model switch before Full-access; project-scoped Skill filter; preload Send Barrier verifying `pins.json` digests & live Run-bound permits                                                                                                                                                                                                                                                                         | Pi `1.6.0` launch, tool execution, HTTP/HTTPS/WS egress                                               | `toolCeiling.test.ts`, `skillFilter.test.ts`, `mcpInjection.test.ts`, `mcpExtensionSource.test.ts`, `piToolCeiling.integration.test.ts`, `piProductionDriver.integration.test.ts`, `piNodeTransportGuard.integration.test.ts` |
| `packages/contracts/src/exodus/{execution,authorization,domain,index}.ts`, `packages/contracts/src/orchestrationV2.ts`                                                                                                                                                                                                                | `ExecutionSnapshot` (reserving `personaVersionRefs`), `DEFAULT_NO_PROJECT_TOOL_IDS`, `BotProjectGrant` commands/projections, `ExecutionBindingProjection.invalidationReason`, `requireActiveRun` on `run.output.submit`                                                                                                                                                                                                                                                                                                         | Exodus execution/grant contracts & T3 Run output submission                                           | `packages/contracts/src/exodus/{execution,authorization}.test.ts`, `packages/client-runtime/src/exodus/projectionReducer.test.ts`                                                                                             |
| `packages/provider-core/src/server/{ProviderAdapter,mcpSession}.ts`, `apps/server/src/mcp/{McpSessionRegistry,McpHttpServer,McpInvocationContext,McpToolAccess,McpToolExposure,threadAccess}.ts`                                                                                                                                      | Bind MCP credentials & `mcp-session-id` ownership to `(runId, bindingId, generation)`; mount `POST /mcp/execution-permit`; enforce canonical tool ceiling on `tools/list`, `tool_search`, and `tools/call`; skip inherited ancestor loads before auth                                                                                                                                                                                                                                                                           | MCP HTTP server, session auth, permit endpoint, tool discovery                                        | `executionMcp.integration.test.ts`, `executionRuntime.integration.test.ts`, `McpHttpServer.test.ts`, `McpSessionRegistry.test.ts`, `threadAccess.test.ts`                                                                     |
| `apps/server/src/persistence/Migrations.ts`, `Migrations/112_ExecutionSnapshots.ts`                                                                                                                                                                                                                                                   | Register migration 112 adding `exodus_execution_snapshots`, `exodus_execution_adoptions`, and `exodus_binding_source_dependencies` (`STRICT, WITHOUT ROWID`)                                                                                                                                                                                                                                                                                                                                                                    | `runMigrations` / `SqlClient` startup                                                                 | `Migrations.test.ts`, `112_ExecutionSnapshots.test.ts`, `111_ExodusDomainFoundation.test.ts`                                                                                                                                  |
| `apps/server/src/orchestration-v2/{RuntimePolicy,Orchestrator,EventSink,EventStore,ProjectionStore,ProviderSessionManager,ProviderTurnStartService,ThreadManagementService,ThreadTitleRegenerationService,runtimeLayer}.ts`, `apps/server/src/server.ts`, `apps/server/src/project/{ManagedProjectFolders,ScratchThreadPromotion}.ts` | Report multi-root `RuntimePolicy` degradation; freeze & pin `DispatchExecutionSnapshot` / protected `steer_active`; enforce `DispatchTargetProject` before receipt replay & queue maintenance; validate start workspace/scratch & record adoption diagnostics; skip model title regeneration for Exodus-bound threads; atomically invalidate null-project bindings on scratch promotion; require `ManagedProjectFolders` in shared `SourceAuthorization` production wiring; filter fork ancestry metadata-first before indexing | Orchestrator, provider turn start, session manager, title worker, scratch promotion, runtime DI graph | `RuntimePolicy.test.ts`, `executionDispatch.integration.test.ts`, `executionRuntime.integration.test.ts`, `runtimeLayer.test.ts`, `ThreadTitleRegenerationService.test.ts`, `ProjectionStore.test.ts`                         |
| `apps/server/src/mcp/{OrchestratorMcpService,toolkits/{issues,orchestrator,project,pullRequests,thread,toolSearch}/handlers}.ts`, `apps/server/src/issue/IssueService.ts`, `apps/server/src/peer/{PeerForwarding,RemoteDelegation}.ts`, `apps/server/src/scheduledTasks/ScheduledTaskService.ts`                                      | Route T3 cross-thread/project/issue/PR/schedule/remote MCP tools through `SourceAuthorization`; fail closed (`capability_denied`) on protected project create/clone, scratch launch, remote delegation/status/cancel, and scheduled-task mutations until B12; harden `ScheduledTaskService` target checks, firing-time binding revalidation, reservation timestamps, and retargeted occurrence handling                                                                                                                         | MCP toolkits, IssueService, peer forwarding, scheduled tasks                                          | `OrchestratorMcpAuthorization.test.ts`, `executionMcp.integration.test.ts`, `IssueService.test.ts`, `RemoteDelegation.test.ts`, `apps/server/src/scheduledTasks/*.test.ts` (132 tests)                                        |

### B4 — persona store, public context assembly, and Pi injection

Persona documents (`public_baseline`, `about_me`, `self_agreement`, `self_habits`) freeze onto `ExecutionSnapshot.personaVersionRefs` at admission. `ContextAssembler` is the sole model-context exit. Bot self-write MCP tools are identity-bound, human-source gated, excluded from workers and native threads even under full-access, and allowed in Pi's permission hook only after the tool ceiling and bridge provenance checks.

Pi startup checks Run liveness through `POST /mcp/execution-permit/bootstrap`. Outbound permits require an active context delivery acknowledged by the Pi bridge. Credential fetches and WebSocket handshakes only check authorization. Model sends settle the active turn and registered steers carried in the bounded JSON permit body. Pi preserves steer evidence when replacing blocked images and retires submitted IDs from later permits. The pinned Pi RPC path frames native slash-command expansions before prompt and steering delivery. The turn starter excludes historical handoffs without canonical source identities and records the reason in context evidence.

| File                                                                                                                                                                                                                                | Reason                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Call boundary                                                                     | Regression tests                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/provider-core/src/server/ProviderAdapter.ts`                                                                                                                                                                              | Optional `assembledContext` (`stablePrefix`, `dynamicContext`) on V2 turn and steer input                                                                                                                                                                                                                                                                                                                                                                           | Provider adapter turn/steer                                                       | `packages/provider-core` typecheck; Pi adapter injection tests                                                                                                                                                                                                                                                   |
| `packages/provider-pi/src/server/{mcpExtensionSource,adapter,transportGuardSource,transportModelRouteSource}.ts`                                                                                                                    | Run-bound loopback context with positive acknowledgement enforced by the send permit. Pi adds the stable prefix through `before_agent_start` and delivers dynamic context before the framed current request. Model route matching separates credential exchanges from exact inference sends (including Azure `openai-completions` and Google MLDev/Vertex/query/fragment handling). The supervised self-write exception requires the canonical bridge registration. | Pinned Pi `1.6.0` launch, system prompt, tool_call permission, outbound transport | `mcpExtensionSource.test.ts`, `mcpExtensionSource.context.test.ts`, `personaInjection.integration.test.ts`, `personaAssembly.integration.test.ts`, `personaFreeze.integration.test.ts`, `executionPermit.integration.test.ts`, `piModelEvidence.integration.test.ts`, `piNodeTransportGuard.integration.test.ts` |
| `apps/server/src/persistence/Migrations.ts`, `Migrations/113_PersonaDocuments.ts`                                                                                                                                                   | Register migration 113 adding persona document pointers/revisions/mutation receipts and `exodus_context_evidence` (`STRICT, WITHOUT ROWID`)                                                                                                                                                                                                                                                                                                                         | `runMigrations` / `SqlClient` startup                                             | `Migrations.test.ts`, `113_PersonaDocuments.test.ts`                                                                                                                                                                                                                                                             |
| `apps/server/src/mcp/{McpHttpServer,McpInvocationContext,McpSessionRegistry,toolkits/toolSearch/handlers}.ts`, `apps/server/src/exodus/mcp/{tools,handlers,personaAccess}.ts, exodus/authorization/ExecutionPermitHttp.ts`          | Register the Exodus toolkit and authenticated Run context routes. Persona writes revalidate the active Run, binding, and grants in the revision transaction. Agreements require a readable, persisted human message.                                                                                                                                                                                                                                                | MCP HTTP `tools/list`, `tool_search`, `tools/call`                                | `personaMcp.integration.test.ts`, `executionMcp.integration.test.ts`, `piToolCeiling.integration.test.ts`                                                                                                                                                                                                        |
| `packages/contracts/src/exodus/{persona,rpc}.ts`, `packages/contracts/src/clientRpcPermissions.ts`, `apps/server/src/{auth/RpcAuthorization,observability/RpcInstrumentation,ws}.ts`, `packages/client-runtime/src/exodus/persona/` | `exodus.persona.current` / `exodus.persona.history` read RPCs on `ExodusRpcGroup` / `WsRpcGroup` with orchestration-read scope; command dispatch for authenticated user mutations with body-free receipts                                                                                                                                                                                                                                                           | Shared T3 WebSocket RPC                                                           | `personaRpc.integration.test.ts`, `ws.test.ts`, `RpcAuthorization.test.ts`, `packages/client-runtime/src/exodus/persona/persona.test.ts`                                                                                                                                                                         |
| `apps/server/src/orchestration-v2/{runtimeLayer,ProviderTurnStartService,ProviderTurnControlService}.ts`, `apps/server/src/server.ts`, `apps/server/src/exodus/{persona,context,admission}/`                                        | Freeze persona revisions in snapshot admission. Assemble protected starts and steers, recheck canonical source references, and persist body-free preparation and submission evidence.                                                                                                                                                                                                                                                                               | Admission, MCP, provider turn start, WS RPC                                       | `personaInjection.integration.test.ts`, `personaFreeze.integration.test.ts`, `PersonaDocuments.test.ts`, `ContextAssembler.test.ts`                                                                                                                                                                              |

`--seed` / `T3CODE_DEV_SEED` remain as flags and are ignored.

Mobile release checks use `EXPO_PUBLIC_T3CODE_RELEASES_PAGE_URL` and an optional
`EXPO_PUBLIC_T3CODE_RELEASE_REPOSITORY` for GitHub index pagination. Both are
unset by default.

### B4R1 — dead-module, legacy-compatibility, and retired-protocol purge

Retired upstream-only surfaces, niche forge packages, V1 runtime cutover, cross-layer deprecated protocols, hollow `UsageLimitSources`, and verified non-Pi dead branches across 17 self-green slices plus R1–R3 review follow-ups (`1d00d89..b0d9f19` + `64aea9f`, 759 files, +3,538 / −67,217 lines) while preserving `IdleCompaction*` / `claudeCompaction` (for B6), `ExodusTurnPrepareError`, local `observability/` + `resourceTelemetry/`, generic source-control forges (`github`, `gitlab`, `forgejo`, `bitbucket`, `azure-devops`), non-MDM caller `runtimeModeCeiling` / `DispatchModeLimit`, and historical SQLite migrations.

- R1–R3 review and gate follow-ups retired the upstream `pr-limits` workflow (it required deleted `.github/TRIAGE_EXEMPTIONS.td`), cleaned unrunnable `acpRegistry` E2E scenarios, pruned stale user/internal docs for managed policy, PostHog, CLIProxyAPI, ACP Registry, GitCafe, and Cursor Origin, retired `UsageLimitSources` and residual MDM fields, made the `/welcome` scan explicit with updated privacy copy, aligned `GuestPage` and owner clients with read-only sharing (with atomic `skipReferenced: true` cleanup for released pending guest attachments), gated `McpAppModelContext` capability/write/turn delivery on one optional service authority, and removed retired Codex `rejectedHistory` tests in `ProviderSwitch.integration.test.ts` (`64aea9f`).

| Slice / Area                                                                                                                                                                                                                       | Reason & Scope                                                                                                                                                                                                                                                                                                                                                                          | Call Boundary                                                                    | Verification                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `B4R1-1` (`apps/marketing/`, `.agents/skills/{contribution-triage,launch-video}`, `.macroscope/`, `.coderabbit.config.ts`, `evals/test-signal/`)                                                                                   | Removed upstream marketing site and repo-only automation; synced `package.json`, `pnpm-lock.yaml`, `knip.jsonc`, `vite.config.ts`, `scripts/release-smoke.ts`, `.github/workflows/release.yml`, `.github/scripts/{ci-changes,vercel-deployment-output.test}.cjs`, and `AGENTS.md`                                                                                                       | Workspace build/CI/release/knip                                                  | `pnpm install --frozen-lockfile`, `knip:check`, 50 CI script tests, 311 script tests                                  |
| `B4R1-2` (`packages/source-control-{cursor-origin,tanstack-source,gitcafe}`)                                                                                                                                                       | Retired three upstream-internal source-control drivers and synced `source-control-definitions`, `apps/server/src/sourceControl/{builtInDrivers,sourceControlDefinitions}.ts`, `pullRequestTarget.ts`, `client-runtime`, `web`, `mobile`, `release-smoke.ts`, and `pnpm-lock.yaml`                                                                                                       | Source-control registry, PR target parsing                                       | 6 package `effect-tsgo`, 847 targeted tests                                                                           |
| `B4R1-3a` (`apps/server/src/orchestration-v2/legacy/`)                                                                                                                                                                             | Deleted `LegacyV1ThreadImporter` / `LegacyV1Cutover` and removed all startup, project, thread-management, projection-maintenance, and WS consumers while keeping historical migration `055_OrchestrationV2.ts` intact                                                                                                                                                                   | Startup, project/thread lifecycle, WS                                            | `t3` `effect-tsgo`, 656 targeted tests                                                                                |
| `B4R1-3b` (`AgentSessionScanner`, `AgentSessionImporter`)                                                                                                                                                                          | Moved external session scanning/importing behind an on-demand WS boundary so default startup runs zero eager session scanning                                                                                                                                                                                                                                                           | `runtimeLayer.ts`, `ws.ts`                                                       | `t3` `effect-tsgo`, 311 targeted tests                                                                                |
| `B4R1-3c` (`apps/server/src/guest/`, `GuestShareDecider.ts`, `Orchestrator.ts`, `ThreadMessageIntake.ts`, `ThreadSettlementService.ts`)                                                                                            | Stripped external guest write-message / attachment-upload branches and settlement-blocking hooks from core orchestration while preserving read-only share links at the edge                                                                                                                                                                                                             | Guest HTTP routes, message intake, orchestration, settlement                     | `t3` `effect-tsgo`, 108 targeted tests                                                                                |
| `B4R1-3d` (`apps/server/src/mcpApps/`, `RunExecutionService.ts`, `ProviderTurnControlService.ts`, `runtimeLayer.ts`, `ws.ts`)                                                                                                      | Made `McpAppModelContext` opt-in so core turn start/control runs zero MCP-App SQLite queries when disabled, and lazy-initialized `McpAppRequests` on first authorized WS call                                                                                                                                                                                                           | Turn execution/control hot path, WS RPC                                          | `t3` `effect-tsgo`, 437 targeted tests                                                                                |
| `B4R1-3e` (`OrchestratorMcpService.ts`, `Orchestrator.ts`, `providerStatusCache.ts`, `apps/server/src/usage/cliproxy*`, 7 `apps/web/*.browser.test.tsx`)                                                                           | Removed `FULL_CATALOG_DRIVERS`, `antigravitySuffixedModel`, `BUILT_IN_DRIVER_ORDER` retired drivers, and `cliproxy` usage hub + `AddUsageLimitSourceDialog`; migrated 6 legacy web browser tests to Pi-only and deleted dead Claude-only `ChatView.handoffCompaction.browser.test.tsx`                                                                                                  | MCP catalog, orchestration, usage limits, web browser suite                      | 6 package `effect-tsgo`, 482 unit tests + 45 Chromium browser tests                                                   |
| `B4R1-4a` (`apps/server/src/triage/`, `cli/triage.ts`, `packages/shared/src/triagePrompt.ts`, `apps/{web,mobile}` triage UI, `docs/user/triage.md`, `.github/TRIAGE_EXEMPTIONS.td`)                                                | Retired upstream T3 Triage workflow/CLI/RPC/UI end-to-end while keeping generic issues, PR labels, and workflows intact                                                                                                                                                                                                                                                                 | CLI, WS `server.prepareTriage`, contracts, web/mobile                            | 7 package `effect-tsgo`, 281 targeted tests                                                                           |
| `B4R1-4b` (`packages/contracts/src/acpRegistry.ts`, `apps/web/src/components/settings/AcpRegistryIcon.tsx`)                                                                                                                        | Retired `acpRegistry` contracts, icons, and display/model-picker consumers across `contracts`, `provider-core`, `provider-pi`, `client-runtime`, `shared`, `server`, `web`, and `mobile`                                                                                                                                                                                                | Provider UI, model picker, contracts                                             | 8 package `effect-tsgo`, 341 targeted tests                                                                           |
| `B4R1-5a` (`apps/server/src/telemetry/`)                                                                                                                                                                                           | Deleted PostHog product analytics and unsubscribed all server callers while retaining local `observability/`, `resourceTelemetry/`, and `packages/shared/src/telemetryId.ts`                                                                                                                                                                                                            | Startup, WS, MCP, orchestration                                                  | `t3` `effect-tsgo`, 426 targeted tests                                                                                |
| `B4R1-5b` (`apps/server/src/feedback/`, `cli/feedback.ts`, `mcp/toolkits/feedback/`, `packages/contracts/src/agentFeedback.ts`, `FeedbackRequestCard.tsx`)                                                                         | Retired official bug-report upload stack, MCP tool, `feedback_request.record` command/recovery branches, CLI, WS, and UI cards (`agentContextBudget.json` `62945 → 61739`) while keeping desktop snapshot feedback and generic UI feedback                                                                                                                                              | CLI, MCP, Orchestrator, WS, contracts, web/mobile                                | 8 package `effect-tsgo`, 297 targeted tests                                                                           |
| `B4R1-6a/6b/6c` (`apps/server/src/policy/`, `cli/policy.ts`, `packages/contracts/src/managedPolicy.ts`, `packages/shared/src/managedPolicyFile.ts`, `apps/{desktop,mobile,web,server}`, `ProviderTurnStartService.ts` (`4b80607`)) | Deleted enterprise MDM `ManagedPolicy` stack, contracts, file loader, CLI, and all client/server consumers; preserved non-MDM caller `runtimeModeCeiling` and `DispatchModeLimit`; cleaned remaining dead exports so `knip:check:files` & `knip:check:exports` pass with 0 issues; closed leftover Codex `rejectedHistory` and non-Pi `/goal` branches in `ProviderTurnStartService.ts` | Auth/pairing, startup, settings, cloud/peer, MCP, desktop/web/mobile, turn start | 9 package `effect-tsgo`, `knip:check:files` & `knip:check:exports` 0, 22 suites / 616 tests (incl. B1–B4 regressions) |

### B4R2 — server host decomposition, layered orchestration DAG, and AST structure guard

Closed on local `main` (`98eac36fdba0fde969fbfe4d0d8e68754c77edc9` + post-gate fix `96a55062fb12ce45d53124662156253cde4b4899`, `889 files changed, +64,135 / -46,041`): decomposed the five server hosts, cut the three runtime cycles, folded `apps/server/src/` to the five root files (removing `apps/server/src/utils/`), laid out a verified 12-rank (`0..11`) `orchestration-v2/` DAG (zero cycles, zero upward edges, zero same-rank cross-bucket exceptions), and landed `pnpm check:structure` (`6766` code files across `29` workspaces, `errors=0 staleRatchets=0`). Approved by Astra + Neon Double Review (Round 5 + post-gate fix) and verified by the independent serial full gate (all static/build/typecheck/lint/knip gates, 24 light workspaces + `scripts` + 10 web browser smoke files, 497/500 server files on `98eac36`, plus 19/19 suites / 293/293 tests confirming all 3 post-gate server fixes on `96a5506`).

| File                                                                                                                                                                                                                                                          | Reason                                                                                                                                                                                                                                                                            | Call boundary                                                      | Regression tests                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/orchestration-v2/commands/Orchestrator.ts` (17,252→628L) plus `commands/{commandRouter,readFacade,reactions,ThreadDeletion,delegation,execution,stop,thread}/`                                                                               | Keep the host as lock/receipt/`ExecutionSnapshot`/`EventSink.commitCommand` authority; extract command domains into `commands/`                                                                                                                                                   | Thread command dispatch, receipts, fork/merge/handoff, queue, stop | `Orchestrator.receipt-race.test.ts`, `DelegatedCompletionDelivery.test.ts`, `ThreadFork.execution.test.ts`, `executionDispatch.integration.test.ts` |
| `apps/server/src/orchestration-v2/projection/ProjectionStore.ts` (10,074→672L) plus `projection/{apply,queries,shell}/`                                                                                                                                       | Keep one `SqlClient` / read-only snapshot-order boundary; extract appliers, queries, and shell reads                                                                                                                                                                              | Projection apply, history windows, shell/sidebar reads             | `ProjectionStore.test.ts`, `ProjectionControlReads.test.ts`, `ProjectionRecovery.test.ts`, `threadHistoryPaging.test.ts`                            |
| `apps/server/src/mcp/OrchestratorMcpService.ts` (3,996→287L), `mcp/McpHttpServer.ts` (1,442→390L), `mcp/{access,orchestrator,transport,toolkits}/`                                                                                                            | Group MCP by access / orchestrator / transport / toolkits; keep `McpInvocationContext` and `assertLiveCaller`                                                                                                                                                                     | MCP HTTP, toolkits, caller auth                                    | `OrchestratorMcpAuthorization.test.ts`, `McpHttpServer.test.ts`, `executionMcp.integration.test.ts`                                                 |
| `apps/server/src/ws/ws.ts` (3,464→278L), `apps/server/src/pullRequest/PullRequestMutationCoordinator.ts`                                                                                                                                                      | Thin WS host (auth, lazy scanner/importer, scoped `McpAppRequests`); PR mutation orchestration above `PullRequestService` / `PullRequestSyncReactor`                                                                                                                              | WS RPC, PR refresh                                                 | `ws.test.ts`, `PullRequestSyncReactor.test.ts`                                                                                                      |
| `packages/provider-pi/src/server/{session,protocol,execution}/`, `packages/provider-core/src/server/{adapter,sessions,catalog,maintenance,auth,text-generation,usage,runtime}/`, `apps/server/src/provider/{registry,installation,credentials,catalog,host}/` | Split Pi adapter/runtime, provider-core ports, and server provider glue; drop unused server provider helpers                                                                                                                                                                      | ProviderHost launch, catalog, installation                         | `adapter.test.ts`, `runtimeRegistry.test.ts`, `ProviderRegistry.test.ts`, `piCompatibility.integration.test.ts`                                     |
| `apps/server/src/{bin,binMain,binCli,server,config}.ts`; `cli/`, `host/`, `process/`, `http/http.ts`, `ws/ws.ts`, `attachments/`, `settings/`, `observability/`, `workspace/`; `apps/server/src/utils/` removed                                               | Fold the 38 root files into domain folders; drop `utils/`                                                                                                                                                                                                                         | Server boot, HTTP, WS, CLI                                         | `t3` `effect-tsgo`, `pnpm check:structure`                                                                                                          |
| `apps/server/src/orchestration-v2/{policy,history,workflow-files,journal,projects,live,projection,commit,streams,sessions,checkpoints,continuity,execution,commands,threads,reactions,effects,transport,testkit}/`, `runtimeLayer.ts`                         | 12-rank DAG: `ThreadCommandExecutor` in `commit/` (rank 3), `RuntimePolicy` in `projects/` (rank 1), `CommandOutputHub` in `sessions/` (rank 4), `streams/` rank 3, `checkpoints/` & `continuity/` rank 5 below `execution/` rank 6, `reactions/` rank 9 below `effects/` rank 10 | Orchestration DI graph                                             | `scripts/ci/check-repository-structure.mjs`, `pnpm check:structure`                                                                                 |
| `docs/`, `.agents/skills/t3-workflows/`, `README.md`, `CONTRIBUTING.md`, retired `assets/prod/logo.svg` / `.github/readme/hero.webp`                                                                                                                          | Wave 1 docs/skills/asset cleanup (`B4R2u1`–`u3`): retire non-Pi provider guides, move `t3-workflows` under `.agents/skills/`, clean repo facade                                                                                                                                   | Docs, skills, knip                                                 | link audit, `evals/workflow-authoring`, `knip:check`                                                                                                |
| `scripts/ci/check-repository-structure.mjs`, `scripts/ci/repository-structure-policy.json`, `scripts/check-changed.ts`, `.github/workflows/ci.yml`, `docs/handbook/README.md`                                                                                 | AST/export-map structure guard and merge-base ratchet; `pnpm check:structure` in the full gate and `check:changed`                                                                                                                                                                | CI Lint/structure, local `check:changed`                           | `scripts/ci` structure fixtures, `check-changed.test.ts`, `pnpm check:structure`                                                                    |

### B4R3 — monorepo package decoupling, contracts/shared/scripts domain layout, and upstream retirement

Closed on local `main` (`427d343b83ce06902466b6dcf681517a8554228a`, relative to `ed72754`: `666 files changed, +11,624 / -20,424`): eliminated the remaining pluggable-provider dependencies on `@t3tools/provider-core`, organized `packages/contracts/src/` (11 domains + split `orchestrationV2`/`rpc` B5/B8 seams), `packages/shared/src/` (12 domains, zero root barrel, 326/326 verified export targets), and `scripts/` (domain subfolders, only `package.json` + `tsconfig.json` at root), retired 19 upstream community/preview/AUR/EAS/showcase workflows and consumer chains, tightened browser-safe/cross-workspace/root-allowlist AST structure guards (`errors=0 staleRatchets=0`), and refreshed `B5–B14` paths to close **S36**. Approved by Astra + Neon Double Review (Round 7 double `APPROVE`) and verified by the independent serial full gate (`install`, `build` 6/6, `typecheck` 29/29, `lint` 0 errors, `check:structure` & `--base-ref ed72754` `errors=0 staleRatchets=0`, `knip:check:files` & `knip:check:exports` 0 issues, `apps/server` 500/500 files / 7,138 passed, `apps/web` unit 391/391 / 5,773 passed, `scripts` 44/44 / 322 passed, all other 10 workspaces green, and `@t3tools/shared` 111/111 / 1,896 passed across 3 consecutive post-gate re-runs after one transient 5000ms SIGTERM timeout in `spawnAndCollect.test.ts`; web browser 247 files and device E2E `NOT_VERIFIED`).

| File / Area                                                                                                                                                                                               | Reason                                                                                                                                                                                                                                                                                                                                 | Call boundary                                                 | Regression tests                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/streams/collectStreamText.ts`, `packages/shared/src/host/process/spawnAndCollect.ts`, `packages/source-control-{github,forgejo,bitbucket}/`, `packages/secret-provider-onepassword/` | Move pure Web-API `collectStreamText` and generic `spawnAndCollect`/`isWindowsCommandNotFound` into `@t3tools/shared`; drop all `@t3tools/provider-core` imports and manifest dependencies from pluggable providers                                                                                                                    | Pluggable forges, 1Password secret provider, provider probes  | `collectStreamText.test.ts`, `spawnAndCollect.test.ts`, `github`/`forgejo`/`bitbucket`/`onepassword` suites, `pnpm check:structure` |
| `packages/contracts/src/{identity,orchestration,orchestration/v2,providers,projects,source-control,content,environment,device,settings,transport,transport/rpc,exodus}/`                                  | Organize `contracts/src` into 11 domain folders (root `index.ts` only); split `orchestrationV2.ts` (4,822→633L + 9 modules) and `rpc.ts` (2,552→32L + `rpcExecution.ts` / `rpcDelegation.ts` etc.); extract `environment/desktopUpdates.ts` removing `environment -> transport` edge; preserve 4 public entrypoints                    | All contract consumers across server/client/mobile/desktop    | `packages/contracts` (35 files / 229 passed), AST export parity (2,112 / 159 / 119 / 131), `pnpm typecheck`                         |
| `packages/shared/src/{appearance,content,content/directives,host,network,orchestration,persistence,projects,relay,source-control,streams,testing,usage}/`, `packages/shared/package.json`                 | Organize `shared/src` into 12 domain folders with 0 root files, no root barrel, and all `326/326` subpath exports remapped; rename `content/codex/` → `content/directives/`                                                                                                                                                            | Browser-safe & Node shared subpaths                           | `packages/shared` (111 files / 1,896 passed, 3× consecutive), `knip:check:exports`, `pnpm check:structure`                          |
| `scripts/{ci,dev,distribution,distribution/release,lib,mobile,scenarios}/`, `scripts/mobile/mobile-e2e/{fixtureEnvironment,fixtureServer}.ts`, `.gitignore`, `docs/operations/scenarios.md`               | Group `scripts/` into domain folders (root `package.json` + `tsconfig.json` only); un-ignore `!scripts/distribution/release/`; keep 114/114 scenario discovery and base-commit launcher fallback; migrate mobile-e2e fixture to V2 projection tables (incl. `orchestration_v2_projection_runtime_requests`); retire `mobile-showcase*` | CI checks, release scripts, E2E scenarios, mobile E2E fixture | `scripts` (44 files / 322 passed under `TMPDIR=/tmp`), real migrated SQLite `ProjectionStoreV2.getShellSnapshot()` check            |
| `.github/workflows/`, `.github/scripts/`, `.github/actions/`, retired `packaging/aur/`, `.github/triage/`, `.github/VOUCHED.td`, `.vercelignore`, `.github/ISSUE_TEMPLATE/via-triage.yml`                 | Retire 19 upstream community/preview/AUR/EAS/showcase workflows and consumer chains; strip hosted Vercel deploy jobs from `release.yml` while keeping `ci.yml`, `agent-context-budget.yml`, `windows-tests.yml`, `mobile-fingerprint-check.yml`                                                                                        | GitHub CI & local release builds                              | `build-desktop-artifact.test.ts`, `check-changed.test.ts`, `knip:check:files`                                                       |
| `scripts/ci/{repository-structure-policy.json,structureGraph.mjs,structureRules.mjs,check-repository-structure.test.ts}`                                                                                  | Zero out pluggable-provider and moved-root ratchets; add `rootFileAllowlists`, `shared-browser-safe-no-node`, `shared-no-cross-workspace-imports`, `contracts-browser-safe-no-node`; strip query/fragment suffixes while preserving leading `#` subpath imports                                                                        | Repository structure gate & CI merge-base enforcement         | `check-repository-structure.test.ts` (33/33), `pnpm check:structure`, `--base-ref ed72754` (`errors=0 staleRatchets=0`)             |

### B14 — Exodus naming unification, workspace-pinned Pi 1.6.0, and host-home isolation

Closed on local `main` (`be59759828a1019402ba93060cc9f0e1dd8eb96d` + post-gate test-fixture alignment `e8b1227e4b3981fa86346b99b91bf8247394d5e1`, relative to `c8fb1ac4`: `4,801 files changed, +30,655 / -37,403`): unified all active workspace package scopes and local mobile JS manifests to `@exodus/*` (`@exodus/server`, `@exodus/relay`), switched MCP server identity, tool prefixes, and 38 internal MCP tools to `exodus` / `mcp__exodus__` / `exodus_*`, unified prompt wrapper tags (`<exodus_*>`) and runtime/host/CI environment variables (`EXODUS_*`), renamed 30 local observability metrics to `exodus_*`, declared workspace-pinned `@earendil-works/pi-coding-agent@1.6.0` directly in `apps/server` (matching `pins.json` SHA-256 `e79626f2...6774` with zero `~/.pi` runtime dependency), guarded server/desktop/installer paths against all four protected host homes (`.t3`, `.pi`, `.codex`, `.claude`), retired `.task-cache.json` and `infra/task-cache/`, and enforced repo-wide tracked-file naming anti-reflow in `pnpm check:structure` (`errors=0 staleRatchets=0`) while keeping legal `LICENSE`/`NOTICE`, `ExecutionSnapshot.t3ThreadId`, Connect wire protocol, and 12 native mobile bridges intact to close **S35**. Verified by Astra + Neon Double Review (Round 8 closure) and independent serial full gate `B14d` (`vp i --frozen-lockfile`, `build` 6/6, `apps/server/dist/bin.mjs --version` → `exodus v0.1.11`, `typecheck` 28/28, `lint` 0 errors, `i18n:check`/`i18n:untranslated` 0, `check:structure` & `--base-ref c8fb1ac4` `errors=0 staleRatchets=0`, `knip:check:{files,exports}` 0, empty-`HOME` isolated real-Pi 7/7 suites / 51 tests, 8/10 workspaces clean on first run, and the remaining 1 desktop + 6 server stale test fixtures aligned and re-verified 7/7 / 78 tests green on `e8b1227e`; `@exodus/web` unit/browser suites, mobile device E2E, live Windows PowerShell runtime of final `install.ps1` edit, and SEA archive `NOT_VERIFIED`).

| File / Area                                                                                                                                                                                                                                      | Reason                                                                                                                                                                                                                                                                                           | Call boundary                                                                                          | Regression tests                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace manifests (`package.json`, `apps/*`, `packages/*`, `infra/relay`, `evals`, `scripts`, `oxlint-plugin-exodus`, `pnpm-lock.yaml`, `.github/workflows/*`)                                                                                 | Atomic scope rename to `@exodus/*` (`@exodus/server`, `@exodus/relay`), `exodus.json` config, `.agents/skills/{exodus-workflows,test-exodus-app,test-exodus-mobile}`, and retirement of `.task-cache.json` / `infra/task-cache/`                                                                 | Build, typecheck, CI/release workflows, linter, skills                                                 | `pnpm build` (6/6), `pnpm typecheck` (28/28), `pnpm lint`, `knip:check:{files,exports}`                                                                                                                                                 |
| `apps/server/src/mcp/`, `packages/provider-pi/src/server/`, `packages/provider-core/src/server/`, `packages/contracts/`, `packages/shared/`                                                                                                      | Rename MCP server to `exodus`, tool prefix to `mcp__exodus__`, 38 exposed tools to `exodus_*`, prompt wrapper tags to `<exodus_*>`, and runtime/guard env vars to `EXODUS_*`; split `exodusToolSummary`/`exodusToolSentences` removing 2 structure ratchets                                      | MCP HTTP/toolkits, Pi extension bridge, tool ceiling, prompt instructions                              | Empty-`HOME` real-Pi 7 suites / 51 tests (`piToolCeiling`, `piNodeTransportGuard`, `executionMcp`, `personaMcp`, `personaInjection`, `piCompatibility`, `piProductionDriver`), `PiReplayFixtures` (8/8), `OrchestratorMcpToolkit` (4/4) |
| `apps/server/package.json`, `packages/provider-pi/src/server/protocol/transportGuard.ts`, `packages/provider-pi/src/server/session/{fork,status}.ts`, `packages/provider-pi/src/server/execution/usage.ts`, `.github/workflows/{ci,release}.yml` | Bundle workspace-pinned `@earendil-works/pi-coding-agent@1.6.0` in `@exodus/server`, route `forkSessionIntoCwd` through `resolvePiLaunchCommand`, type missing-Pi resolution error, strip ambient host `PI_CODING_AGENT_*`, and align CI/release digest verification and OS-aware login guidance | Production `apps/server/dist` Pi launch, fork, auth status, CI/release verification                    | `node apps/server/dist/bin.mjs --version`, CI/release digest snippet local run, `status.test.ts` (26/26), `driver.test.ts`, `usage.test.ts`                                                                                             |
| `packages/shared/src/host/desktop/devHome.ts`, `apps/server/src/process/os-jank.ts`, `apps/desktop/src/app/DesktopStatePaths.ts`, `scripts/distribution/{install.sh,install.ps1}`, `packages/shared/src/host/process/subprocessEnvironment.ts`   | Fail-closed canonical protection against `.t3`, `.pi`, `.codex`, and `.claude` across server startup, Electron pre-ready, dev runner, SQLite tools, and installers; scrub all pinned Pi provider keys from non-model subprocesses while keeping GitHub/SSH env                                   | Server/desktop/dev startup, installers, non-model subprocesses (`VcsProcess`, `maintenanceProbe`, SSH) | `devHome.test.ts` (6/6), `os-jank.test.ts`, `DesktopEarlyElectronStartup.test.ts`, `DesktopPreReadyPlatform.test.ts` (7/7), `VcsProcess.test.ts`, `subprocessEnvironment.test.ts`                                                       |
| `apps/server/src/{binCli,cli/*,cloud/*,observability/*}`, `scripts/ci/{structureNaming.mjs,repository-structure-policy.json,check-repository-structure.test.ts}`                                                                                 | Switch CLI identity (`exodus`), npm update package (`@exodus/cli`), service recovery guidance, and 30 local metrics (`exodus_*`); enforce tracked-file naming anti-reflow with anchored historical exemptions and independent `S35` result scanning                                              | CLI, launcher/self-update, observability metrics, repo structure gate                                  | `cliCompileCache.test.ts`, `browser.test.ts`, `ServerEnvironment.test.ts`, `service.test.ts`, `check-repository-structure.test.ts` (40/40), `check:structure --base-ref c8fb1ac4`                                                       |

### B4R4 — historical baggage purge, SQLite migration squash, and frozen-edge retirement

Closed on local `main` (relative to `d29f3db9`: `524 files changed, +6,509 / -40,391`): squashed all 113 historical SQLite migrations into 3 domain baseline files (`001_EngineBaseline.ts` + `Migrations/engine/indexesAndTriggers.ts`, `002_WorkflowsBaseline.ts`, `003_ExodusBaseline.ts`), retired 8 dead tables (`agent_feedback`, `orchestration_v2_legacy_imports`, `projection_thread_{messages,pull_requests,sessions}`, `projection_threads`, `provider_session_runtime`, `mcp_app_model_context`), deleted `reconcileV2PreviewMigration`, V1 DB init, `composerContextLegacy`, residual non-Pi branches, pre-lock/legacy launcher & desktop storage migration shims, and the three frozen edge modules (`AgentSessionScanner`/`Importer`, `guest/`, `mcpApps/`), while keeping all useful peripheral packages (`backlog.md §1.1`) and standard MCP server/OAuth intact. Verified by Astra `B4R4a` DDL spot-check (`APPROVE`, 0 P0/P1) and the full `B4R4` tiered gate (`typecheck` 28/28, `lint` 0 errors, `check:structure` `errors=0 staleRatchets=0` across 6,778 files, `knip:check:{files,exports}` 0, `i18n:check` 0, `build` green, empty-`HOME` isolated persistence + Exodus/Pi core red-line smoke 24/24 files / 149 tests, mobile `reviewCommentSelection.test.ts` 16/16).

### B5 — Bot identity, Main queue/pause/steer/stop overhaul, and projectless Main de-ADE

Closed on local `main` (relative to `a978d432`, verified by Astra single-pass red-line review + all 8 P1 fixes closed with targeted real-boundary regressions and tiered gate): added `004_BotSkillsConfig.ts`, `apps/server/src/exodus/{bots,main,sources/mainMessageSources.ts}`, `ExodusRuntimeAdapter`, declarative `exodus_create_bots` MCP tool (active Main Bot non-Worker binding + real user `sourceRef` only), fail-closed Pi 1.6.0 skill discovery/precedence (`project` > `pi_global`, disabling winner never exposes shadowed sibling), production Main user `exodus_source_refs` creation & `EventSink` edit revision updates, thread-level versioned `user_stop` pause (even with 0 queued items) requiring version-bound `heldQueueDisposition` (`resume_then_send` | `clear_and_send`), Pi `clear_queue` + compaction `heldPrompts` unread steer return with durable `unknown` recovery and bound-Main snapshot cloning, and full projectless Main de-ADE across `RuntimePolicy`, `RunExecutionService`, `RunFinalizationService`, `PullRequestSyncReactor`, `git/`, `WorkspaceSearchIndex`, `VcsStatusBroadcaster`, and `ResourceTelemetry`. Verified with `typecheck` 28/28, `lint` 0 errors, `check:structure` `errors=0 staleRatchets=0`, `knip` 0, and empty-`HOME` pinned-Pi 20/20 server suites / 316 tests (`S06`, `S12`, `S13` closed; `S14 Main` & `S34 Main` verified).

### B8 — Worker, explicit target-scope subagent projection, and `completionWake: "never"`

Closed on local `main` (`4267093f`, verified by Astra single-pass red-line review + all 9 P0/P1 fixes closed with real-boundary regressions and tiered gate): added `005_ExodusWorkItems.ts` (`exodus_work_items`, `exodus_work_attempts`, `exodus_work_deliveries` with immutable origin, non-resurrecting `cancelled`, and SQLite separation of publication / UI delivery / user viewed / non-null `observed_by_run_id`), replaced implicit parent-thread spread in `packages/provider-core/src/server/sessions/subagentProjection.ts` with explicit target scope, propagated immutable `completionWake: "never"` (restricted strictly to admitted Workers, rejected on public unbound delegation and unsupported remote peers) across `completionCohort`, `delegationRequests`, `subagentFinalization`, `DelegatedTaskQuestionReactor`, `RestartBackgroundNote`, `RestartContinuation`, `ProviderRuntimeRecoveryService`, `ProviderContinuationService`, `RemoteDelegation`, and MCP `wait`/status/follow-up/`threadRead`, enforced D19 human-only runtime request answering + MCP timeline redaction + transactional outbox answer admission + `dispatchPlan` idempotent replay no-op, enabled live-grant-checked `restricted_work` authorization with project dependency recording, and opened single-transaction `work.startWorker` (UI + `exodus_start_worker` MCP, blocking naked `delegate_task` bypass on Exodus bindings, attaching frozen `ExecutionSnapshot` on `delegated_task.request`, and launching idle-Main Workers with zero fake parent Run via `ThreadLaunchService`). Verified with `typecheck` 28/28, `lint` 0 errors, `check:structure` `errors=0 staleRatchets=0`, `knip` 0, and empty-`HOME` pinned-Pi 18/18 suites / 302 tests (`S23`, `S24`, `S25` closed; `S26 Worker` & `S34 Worker` verified).

### B6 — Main execution segments, Pi idle compaction, authorized handoff, and cross-binding timeline

Closed on local `main` (`ee521f01`, verified by Neon single-pass red-line review + both P0/P1 fixes closed with real-boundary regressions and tiered gate): atomically replaced `claudeCompaction` across all 5 active packages (`shared`/`client-runtime`/`web`/`mobile`/`server`) with `packages/shared/src/orchestration/v2/contextCompaction.ts`, implemented real Pi 1.6.0 maintenance idle compaction gated by `getPromptCacheTtlMs` and model window threshold with B3 `authorizeMaintenance` send-barrier permits, `cacheWarming: "idle"` dedupe, and turnless JSONL reconciliation (`IdleCompactionService`, `IdleCompactionSession`, `compactionSink`), added `006_ExodusChaptersAndCompaction.ts` (`exodus_chapter_anchors`, `exodus_compaction_records`, `exodus_handoff_evidence`), implemented versioned Main segment switching/restart/restore/safety-invalidation replacement, explicit Run ID binding isolation, authorized handoff selection with origin-binding dependency propagation and mixed-summary blocking, and single read-only transaction `windowAround(anchorId)` / proportional ruler / early history search (`ExodusTimelineRpcGroup`) with timestamp/order resumed-anchor resolution. Verified with `typecheck` 28/28, `lint` 0 errors, `check:structure` `errors=0 staleRatchets=0` (`6,915` files), `knip` 3/3 (0 issues), and empty-`HOME` pinned-Pi 17/17 suites / 67 tests (`S15`, `S16`, `S17` closed; `S14` segment parallelism verified).

### B7 — Room collaboration, single-transaction admission, five-window crash recovery, and official history context

Closed on local `main` (`54633d69`, verified by Astra single-pass red-line review + all 12 P1 findings and P2 context fault propagation closed with real-boundary regressions and tiered gate): added `007_ExodusRooms.ts` (`exodus_rooms`, `exodus_room_members`, `exodus_room_messages`, `exodus_recipient_deliveries`), Room CRUD/atomic coordinator handoff/project mount (`apps/server/src/exodus/rooms/crud/`), structured routing and single-SQLite-transaction admission writing the official message, single canonical `SourceRef`, frozen recipient deliveries, and outbox effects (`rooms/{routing,admission,delivery}/`), production `EffectWorker` Room dispatch reconciliation (`DispatchEffect.ts` / `EffectWorker.ts`) and startup recovery before worker start (`serverRuntimeStartup.ts`), monotonic `seq` publication and per-binding member removal interruption (`rooms/timeline/`), catchup-safe observer (`rooms/runtime/roomEventObserver.ts`), live mount-change Worker disclosure recheck (`rooms/worker/roomWorkerDisclosure.ts`), revision-preserving `RoomContextProvider` (`rooms/context/`), 6 real `SIGKILL` crash recovery windows (`rooms/recovery/`), and `packages/client-runtime/src/exodus/rooms/`. Verified with `typecheck` 28/28, `lint` 0 errors, `check:structure` `errors=0 staleRatchets=0` (`6,960` files), `knip` 3/3 (0 issues), and empty-`HOME` pinned-Pi 20/20 suites / 127 tests (`S11`, `S14`, `S18`, `S19`, `S20`, `S21`, `S22`, `S31` closed; `S34` Room Skills verified).

### B9 — Strict native Pi Fork, explicit summary continuation, and zero-wake bring-back

Closed on local `main` (`e386046a`, verified by Neon single-pass red-line review + 1 P0, 3 P1, and 3 P2 findings closed with real-boundary regressions and tiered gate): proved closed Pi `1.6.0` cut points (`sessionTree.ts`, `ThreadForkService.ts`, `CommandPolicy.ts`, `ProviderTurnStartService.ts`) while blocking both planning-time and first-actual-`native_fork`-run `portable_context` fallback (0 model requests on failure, zero parent queued run copy), kept native forks in `pending_native_fork` until Pi settlement (`forkNativeSettlement.ts`) with atomic `failed` + binding invalidation + live `OrchestrationEventStore` projection deltas and zero ghost anchors on planning rejection, added `008_ExodusForks.ts`, `packages/contracts/src/exodus/fork/`, `apps/server/src/exodus/fork/`, `packages/client-runtime/src/exodus/fork/`, L1 Fork/Worker timeline anchors (`timelineQuery.ts`), fail-closed `ForkService` routing across `MainService`/`CommandDispatch`/`runtimeLayer.ts`, origin-protected `protectOrigin = true` authorization for `bot_fork` cross-conversation summaries and per-message `explicitSources` (`ContextHandoffDelivery.ts`, `handoffService.ts`, `dynamicContext.ts`), and Fork-owned cited-source zero-wake `fork.bringBackConclusion`. Verified with `typecheck` 28/28, `lint` 0 errors, `check:structure` `errors=0 staleRatchets=0` (`6,979` files), `knip` 3/3 (0 issues), and empty-`HOME` pinned-Pi 18/18 suites / 123 tests (`S27` and `S34` closed).

### B10 — Rich content (`exodus_ui`), `SourceRef` extensions, hardened `html_render`, and viewer-bound `AssetAccess`

Closed on local `main` (`0f8ad03b`, verified by Astra single-pass red-line review + all 10 P1 findings and P2 component-shadowing fix closed with real-boundary regressions and tiered gate): added `009_ExodusSourceExtensions.ts` (`user_private` audience hard-denied to all 4 Bot kinds, `environment_event` locator, bounded `SourceResourceMetadata`, FK-safe rebuild) and `011_ExodusRichContent.ts` (`exodus_ui_views`, `exodus_ui_action_receipts`), implemented 6 fixed `exodus_ui` schemas with independent degradation, write-time `SourceRef` & safe-title validation, live Room-member/project-grant replay & list recheck, single-transaction live-verified `submitAction` with full operation-identity idempotency digest, declarative `exodus_ui` MCP tool with aligned `exodus_ui`/`html_render` channel-selection descriptions (`conversation_rich` deferred tier), crash-orphan-safe private HTML attachment cleanup (`deleteThreadHtmlAttachments`), zero-egress CSP + self-navigation hardening (`documentPolicy.ts`, `BrowserDocumentFrame.tsx`, removing `terminal.toggle` and `preview.toggle` from the iframe shortcut bridge), unified canonical/hardlink/projectless disk-read guards across `html_render`, `html_preview`, and `inlineLocalImages`, and Room viewer-bound signed asset token verification (`AssetAccess.ts`, `threadAssetAuthorization.ts`). Verified with `typecheck` 28/28, `lint` 0 errors, `check:structure` `errors=0 staleRatchets=0` (`6,979` files), `knip` 3/3 (0 issues), empty-`HOME` pinned-Pi + Chromium 12/12 server/contract/client suites (171 passed, 1 Windows-only skip), and Chromium `BrowserDocumentFrame.browser.test.tsx` (11/11) (`S28` closed).

### B12 — Environment observation decoupling, controlled execution, 4D usage attribution, and progressive tool exposure

Closed on local `main` (`c193c3f1`, verified by Neon single-pass red-line review + all 4 P1 findings and 3 P2 alignments closed with real-boundary regressions and tiered gate): added `010_ExodusObservation.ts` (six strict observation tables + keyset-paged `scheduled_tasks` due/list indexes), decoupled botless scheduled/webhook/PR fact capture (0 LLM calls, 0 fabricated Bot usage) from explicit `ObservationRule` execution with `ThinObservationWakeHeader` (`sourceId`-only wakes, zero raw webhook/PR comment push, on-demand authorized `openObservationSourceReader`), offline relay (`receivedAt < startedAt`) and overdue-batch default suppression (`suppressed_offline`) with opt-in `<= 1` batch wake, quota suppression preserving fact recording, `ruleLifecycle.ts` for `B11`, full scheduled MCP ownership isolation (`run_scheduled_task_now`), credential-isolated `PullRequestSharedObservation` with bounded LRU/TTL and Phase A/B Exodus PR thin-wake admission (`pullRequestWatchDelivery.ts`), dormant `WorkflowRuntime` serving history from `WorkflowStore` with 3-state `TriggerCursorCoverage` (`history_gap` on >64 schedule catchup, webhook deliveries, and `>= LOOK_AT_MOST` timestamp-tied poll saturation), ancestor-inherited `WorkflowForge` project sandboxing + live `checkWorkflowBot`, formal local/remote `WorkflowAgents` admission, Pi-only `usage/` cleanup + real Pi per-turn `turnTokenUsage` + 4D `UsageAttribution` (`knownTotals: null` when `unknown`, never coerced to `0`), live-auth zero-wake `milestoneDeepLink`, and `packages/client-runtime/src/exodus/{observation,usage}/`. Verified with `typecheck` 28/28, `lint` 0 errors, `check:structure` `errors=0 staleRatchets=0` (`6,981` files), `knip` 3/3 (0 issues), and empty-`HOME` pinned-Pi 33/33 suites / 351 tests (`S32` closed).

#### Progressive MCP Tool Exposure Policy (`toolExposurePolicy.ts` / `McpToolExposure.ts` / `mcpExtensionSource.ts`)

All tiers remain strictly bounded by `B3` `allowedToolIds` and live `SourceAuthorization`; `x-exodus-direct-tools` keeps server listing and Pi extension exposure aligned:

| Tool category                                                                 | Tools                                                                              | `bot_main` / `room_member` / `bot_fork` (projectless) | `bot_main` / `room_member` / `bot_fork` (granted project)  | `ephemeral_worker`                           |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------- |
| `discovery`                                                                   | `tool_search`                                                                      | `direct` (when deferred search enabled)               | `direct` (when deferred search enabled)                    | `direct` (when deferred search enabled)      |
| `persona_self_write`                                                          | `update_self_agreement`, `update_self_habits`                                      | `direct`                                              | `direct`                                                   | `forbidden`                                  |
| `bot_management`                                                              | `exodus_create_bots`                                                               | `direct` (active Main Bot `bot_main` only)            | `direct` (active Main Bot `bot_main` only)                 | `forbidden`                                  |
| `worker_dispatch`                                                             | `exodus_start_worker`                                                              | `deferred`                                            | `deferred` (granted only; `forbidden` if revoked)          | `forbidden`                                  |
| `conversation_core`                                                           | `send_to_user`, `request_secret`, `exodus_submit_output`, `exodus_pending_request` | `direct`                                              | `direct`                                                   | `direct` (except `send_to_user` `forbidden`) |
| `conversation_rich`                                                           | `exodus_ui`, `html_preview`, `html_render`                                         | `deferred`                                            | `deferred`                                                 | `deferred`                                   |
| `conversation_attachment`                                                     | `exodus_attachment_*`, `exodus_thread_send_attachments`                            | `deferred`                                            | `deferred`                                                 | `deferred`                                   |
| `appearance_and_environment`                                                  | `exodus_theme_*`, `exodus_environment_*`                                           | `deferred`                                            | `deferred`                                                 | `deferred`                                   |
| `project_*` (orchestration, repository, pull_request, issue, preview, device) | Worktree, PR, Issue, Preview, Device, Schedule, Thread, Workflow tools             | `forbidden` (zero ADE noise)                          | `deferred` (requires active grant; `forbidden` if revoked) | `deferred` (granted project only)            |

### B11 — Bot lifecycle barriers, resumable cleanup, 5-step startup recovery, and idle Pi session pool

Closed on local `main` (`a4e31bd7`, verified by Astra single-pass red-line review + all 6 P1 findings and P2 unknown-wake receipt reconciliation closed with real-boundary regressions and tiered gate): added `012_ExodusLifecycleAndCleanup.ts` (`exodus_bot_deletion_jobs` and `exodus_bot_deletion_steps`; startup readiness uses in-process `StartupBarrierRegistry`), implemented atomic Bot archive with sole-Main-Bot onboarding return (`archiveBot`, `restoreBot`, safe non-reviving restore preserving revoked grants and Room departure), irreversible permanent deletion barrier with atomic Main transfer / unstarted Work cancellation / started-dispatch receipt preservation / Room snapshot persona unpinning while keeping Room messages FK-clean / private schedule & task cleanup / 8-step crash-resumable cleanup (`exodus/lifecycle/`, calling `B4` persona & `B10` rich-content/HTML & `B12` observation rules & canonical-contained Pi session/state dir cleanup), 5-step production startup barriers gating `WorkReconciler`, `EffectWorker`, `ScheduledTaskService`, `PullRequest{Sync,Watch}Reactor`, `WorkflowRuntime`, `ProviderContinuationService`, `IdleCompactionService`, and HTTP webhook handlers (`StartupBarrierRegistry`, `ExodusRecoveryService`, `serverRuntimeStartup.ts`, `server.ts`, `runtimeLayer.ts`, `CommandDispatch.ts`) with native receipt reconciliation, `unknown` effect non-retry guard, durable `user_input` question message-mode continuity alongside ephemeral approval expiry, warm idle Pi session pool governance (`idleSessionPool.ts` + `ProviderSessionManager.ts`: cap 4, shorter Worker/rule TTL, `HostResources` low-memory LRU eviction with `critical`-only optional compaction skip), and client snapshot-first recovery (`packages/client-runtime/src/exodus/recovery/`). Verified with `typecheck` 28/28, `lint` 0 errors, `check:structure` `errors=0 staleRatchets=0` (`7,008` files), `knip` 3/3 (0 issues), and empty-`HOME` pinned-Pi 23/23 suites / 207 tests (`S26`, `S29`, `S30` closed).

### B13 — Option C convergence, 3-file SQLite baseline, physical resource admission, 4-model deep review closure, and single-SHA backend seal

Closed on local `main` (**final verified code SHA `1d8bf10d`**, spanning Stage A purge `bf4ba695` → Stage B `953fcb4b` + `B13c`/`B13d` → Option C `W0–W8` `9976555f` → 4-model multi-perspective review closure `e3d14586`..`1d8bf10d`):

- **First-principles convergence & Automation unification:** retired all automatic background dispatch into Exodus Main (`bot_conversation`, PR-watch protected-Main send, Workflow `target: main`), unified persistent Automation under 5-axis `exodus_automation_grants`, decoupled non-conversation `WorkItem`/`WorkDelivery`/`ExecutionBinding` origins, enforced causal recursion fan-out guards, landed minimal 3-authority `user_private` disclosure (`exodus_source_disclosure_grants` + live send-permit disclosure recheck + 3-point Worker recheck), and installed a fail-closed positive-native fence (`requireNativeScheduleThread` + `OrchestratorMcpService`/`httpAuth` optional `SqlClient` propagation) over temporary native coding-thread schedules.
- **Host perception & atomic physical resource admission:** extended `HostResources` with bounded refresh timeout (`1s` fallback), added single-host atomic reservation broker (`resourceAdmission.ts`), managed Pi bash/script launchers with host env scrubbing (`SUBPROCESS_*`) and Linux `bwrap`/cgroup scope containment + startup reconciliation/quarantine, and wait-state projections (zero 1 Hz telemetry persisted to SQLite/Alaya).
- **Queue, receipt, projection & runtime correctness:** unified `Q04` binding-scoped executability and closed all 17 historical `runtimeLayer.test.ts` failures (`Q-R01–R17`), added pre-action `requestReservation` on Main controls, self-contained `result_proof_json` on `orchestration_command_receipts` preserved across `EventSink` upserts, `json_valid(payload_json) = 1` outbox/recovery guards, atomic webhook relay claim + durable `immediate:<deliveryId>` handoff, `EffectWorker` protected steer fallback (`ReturnUnreadSteer` + `queue_after_active`), dead-session non-live background settlement on `thread.stop`, unified `orchestration_events` (`exodus_observation`) projection stream with batched `stream_version` allocation and reconnect scoped removals, canonical model/effort/skills freshness fail-closed resolution, and static `undici` `Agent` construction in `McpWebhookTransport.ts` so the Rolldown-bundled server CLI boots cleanly.
- **Option C topology, 3-file DDL squash & `src/`→`test/` mirror:** squashed SQLite schema to 3 baseline files (`001_EngineBaselineV2`, `002_WorkflowsBaseline`, `003_ExodusBaseline`; 97 tables, 168 indexes, 45 triggers, 0 FK violations, 14/14 `DB09/10/13` index/covering-index query plans), moved 996 test/testkit/asset paths across 6 core workspaces (`server`, `client-runtime`, `shared`, `contracts`, `provider-core`, `provider-pi`) into `test/<domain>/` mirrors, relocated server composition to `apps/server/src/host/composition/runtimeLayer.ts`, split `runtimeLayer.test.ts` into 14 behavioral groups, and contracted structure ratchets.
- **4-model deep review & single-SHA gate (`1d8bf10d`):** remediated 20/21 findings across Astra (security), Sol (SQLite/recovery), Hydrogen (runtime/projections), and Grok 4.6 (architecture) plus the live-boot Undici bundling bug, with 8 new real-boundary regression tests and a post-B13 Track P0–P3 polishing roadmap recorded in [the historical B13 deep audit](https://github.com/tdwhere123/Exodus/blob/f222ee157e34681ba16c87c51320aac2b3f4c09d/.do-it/reviews/B13-deep-audit.md) §5. Verified at `1d8bf10d`: `pnpm install --frozen-lockfile`, `pnpm build` 6/6 (`exodus v0.1.11`), `typecheck` 28/28, `pnpm lint` 0 errors, `pnpm check:structure` (`7,100` files / 28 workspaces, `errors=0 staleRatchets=0`), `knip` 0/0, `i18n:check`, `test:perf:v2-wire` 16/16 (310/310), live built-CLI isolated coexistence on port `4877` (`HTTP 200`, 4 protected host dirs untouched, `verify-isolated-coexistence.test.ts` 8/8), 75 core server suites (`B13e1–e5` + 6 physical resource scenarios + persistence + MCP + real-Pi testkit + `GitVcsDriverCore` 372/372 + `SteeringCompletion` 68/68), and 22 non-server workspaces + Exodus Chromium suites (`d611b707`, 1,432 files / 18,196 tests, 0 failures; `cargo`, `/usr/bin/strace`, Windows/macOS/mobile devices, desktop/SEA packaging, and unsharded 245-file Chromium marked `NOT_VERIFIED`). Closes `S33` and re-verifies `S01–S36`.

### B13R1 — Typed command protocol, domain WS RPC groups, three-stage Environment Truth, and extension seams

Closed on local `main` (**final verified code SHA `22460ddb`**, built atop `1451d79e` through `83a2ab36`–`22460ddb`):

- **Typed command catalog & single-entry human write boundary:** replaced generic command payloads with a discriminated domain-typed `CommandEnvelope` / `CommandReceipt` catalog and per-command receipt/business-error codecs (`apps/server/src/exodus/persistence/CommandReceipts.ts`, `apps/server/src/exodus/admission/requestReservation.ts`), folded the six standalone human automation/disclosure write RPCs into `exodus.command.dispatch` with `requiresHumanPrincipal` enforcement before routing/replay, added concrete disclosure revision checks, fixed `version_conflict` / stale-proposal handling in `exodusQueryHandlers`, and unified transactional rule activation, action/cadence widening, and proposal CAS (`apps/server/src/exodus/observation/crud/automationRuleActivation.ts`).
- **Domain WS `RpcGroup`s, canonical `ResourceRef`, and `client-runtime` parity:** split the monolithic `WsRpcGroup` into 7 per-domain WS `RpcGroup`s with strict startup assembly (retiring `CoreWsRpcGroup.of` and prefix slicing), replaced `DeepLinkTarget` with the canonical 18-kind `ResourceRef`, implemented monotonic `BotReadiness` reconnect reconciliation and Observation `snapshotPage` streaming, and completed Fork/Room/Main queue & stop symmetry plus the `client-runtime` RPC binding coverage matrix.
- **Three-stage Environment Truth & SQLite observation ledger (`015`–`017`):** introduced the narrow-waist `@exodus/observation-core` port package, extracted external read-only connectors `@exodus/connector-webhook`, `@exodus/connector-pull-request`, and `@exodus/connector-issue`, isolated host-local perception under `apps/server/src/host/perception/`, and separated the pure SQLite `apps/server/src/exodus/observation/core/` ledger with durable-cursor `automationFeedConsumer.ts`, `apps/server/src/workflows/observation/observationFeedWait.ts`, and `WorkflowMilestoneFactParticipant` (`workflowAdmissionPort.ts`). Opened `ObservationSourceKind` with first-class `observation.subscription.*` / `automation.rule.*` CRUD and queries, hardened forge credential scope pinning, hostless single-Issue lookup, PR wait gap preservation, reserved host subscription namespaces, coverage-only sink writes, per-hook rate admission, and inactive trigger/wait guards, and landed SQLite migrations `015`–`017` (`015_ObservationTruthLedger.ts`, `016_ObservationLedgerHardening.ts`, `017_ObservationLedgerGenerationRepair.ts`; pre-release, scheduled for schema squash before launch).
- **Dependency inversions, extension seams, and isolation fixes:** eliminated all 3 `orchestration-v2 → mcp` reverse dependencies via `ProviderMcpCredentialPort` and `McpSessionRegistry`, moved generic `toolCeiling` from `provider-pi` to `packages/provider-core/src/server/sessions/toolCeiling.ts`, derived the MCP tool catalog and exposure policy declaratively from required `ExodusToolCategory` annotations, established the disabled Phase 2 Alaya `ExperiencePort` + `FormalSourceCatalogPort` seam in `ContextAssembler`, exposed browser-safe Secret/Issue definition registries (`packages/secret-provider-core/src/shared/definition.ts`, `packages/source-control-definitions/src/issueTrackers.ts`), fixed Node 24 `process` signal registration in `scripts/exodus/verify-isolated-coexistence.ts`, and registered `packages/connectors/*/package.json` in `scripts/lib/third-party-licenses/first-party-package-roots.ts`.
- **Verification & review closure (`22460ddb`):** Astra redline review verified all functional redlines and Migration 17 SQL (final `CHANGES_REQUESTED` strictly concerned adding a Migration 18 for unpushed local commit `8bedc3dd`, waived under pre-release no-legacy-compatibility & pre-launch SQLite squash policy). On `22460ddb`: `vp lint` (0 errors on touched files), `node scripts/ci/check-repository-structure.mjs --no-check-merge-base` (`7,217` files / 32 workspaces, `errors=0`, `staleRatchets=0`), `@exodus/server typecheck` (exit 0), `Migrations.test.ts` (25/25), `@exodus/server build` (2/2), and `verify-isolated-coexistence.ts` (PASS, 0 decoy/sentinel violations). On `926c2e9c` / `8bedc3dd` (identical runtime/non-migration code): `typecheck` 32/32 workspaces, `vp lint --report-unused-disable-directives` (`7,214` files, 0 errors, 14 pre-existing warnings), `knip --include files,dependencies --no-config-hints` (0 issues), `cargo test --locked` (`native/resource-monitor`, 20/20), `observationEndToEnd.integration.test.ts` (8/8 real Pi 1.6.0), `Workflows.test.ts` + `observationCrud.test.ts` + `observation.test.ts` + `workflowWaitCollector.test.ts` (71/71), plus Fix-A/B/C/D/E/F1/F2 targeted suites. `NOT_VERIFIED`: `knip:check:exports` reports 99 pre-`F1` public exports in `packages/client-runtime/src/exodus/` (0 issues elsewhere, tracked for `B13R2` subpath export cleanup); native iOS/Android, desktop Electron/SEA packaging, Windows/macOS hosts, and live third-party forge OAuth endpoints remain `NOT_VERIFIED`.

### B13R2 — 12+2 domain topology unification, monolith decomposition, driver/legacy isolation, and structure policy lock

Closed on local `main` (`1e73c1b7..ce75cef9` + closeout commit, built atop `B13R1` `5a27c50a` / `22460ddb`; zero remote pushes):

- **Unified 12+2 cross-layer domain topology & explicit package exports:** removed `exodus/` product shells across `packages/contracts`, `packages/client-runtime`, and `apps/server`, consolidated `packages/client-runtime/src/state/` (113 files) into the unified `12+2` domains (`host`, `access`, `source`, `bot`, `conversation`, `execution`, `work`, `observation`, `automation`, `workflow`, `workspace`, `content`, `protocol`, `legacy-ade`) + `transport/rpc` with server `platform/` / `transport/` / `composition/` and `test/<domain>/` mirrors, removed root/private barrels, and switched to explicit subpath exports (`packages/contracts` 23, `packages/client-runtime` 30, `forbidWildcardExports: true`).
- **Monolith decomposition & ownership convergence:** decomposed server startup and runtime monoliths below `800L` (`apps/server/src/composition/startup/server.ts` 141L, `apps/server/src/composition/runtime/runtimeLayer.ts` 761L, `apps/server/src/composition/startup/serverDependencies.ts` 727L, `apps/server/src/work/attempt/workAdmission.ts` 779L, `apps/server/src/work/item/workStore.ts` 724L, `ScheduledTaskService` 8-file split across `schedule/` and `webhook/`, and `execution/engine/` phase splits), split large `contracts` files with declarative `RICH_UI_COMPONENT_SPECS` and server/client relocation of timeline cursor codecs and display selectors, eliminated the remaining `client-runtime` type cycles (`0`), and wired `WebhookObservationConnector` in production runtime (`53f963c2`) alongside `ProviderInstanceRegistryHydration` `SecretResolver` ordering and `SettingsDriverMetadataRef` fixes (`3f18328a`).
- **Zero-exception `domain-topology-v2` structure lock (`scripts/ci/`):** locked the 11-rank `server-domain-dag` (`0` exceptions; `orchestration-v2-dag` Rank 11 `transport/` promoted to outer Rank 9), internal 11-rank `execution-engine-dag` (`0` exceptions), `no-direct-concrete-driver-imports` (`0` exceptions, `allowSamePackageSelfImport: true`), `no-browser-server-subpaths` (`0` exceptions), `no-target-imports-legacy` (`0` server-to-server edges; 8 `B17`-owned `ScheduledTask` wire bridges only), zero runtime/type cycles across all 6 core scopes, recursive `rootFileAllowlists` across all 6 target trees, and code-pinned `v1 -> domain-topology-v2` transition + `v2 -> v2` `testkitIsolation` ratchet coverage in `scripts/ci/structureRatchet.mjs`.
- **Dual review & verification (`ce75cef9`, re-verified after closeout):** Round 1 Astra + Neon remediation landed across `3f18328a`–`ce75cef9`; Round 2 closed with Neon `APPROVE` on `ce75cef9` and Astra's 2 final `structureRatchet.mjs` hardening checks in the closeout commit. Verified on `ce75cef9`: `check:structure` (default, `--base-ref 5a27c50a`, `--base-ref 70db87b7`, `errors=0 staleRatchets=0`), `check-repository-structure.test.ts`, `pnpm lint` (0 errors), `typecheck` (32/32 workspaces), `knip:check:files` & `knip:check:exports` (26 workspaces, 0 issues), `@exodus/web` + `@exodus/server` `build`, `verify-isolated-coexistence.ts`, `test:perf:v2-wire` (16/16 files, 310/310 tests), `test:resource-monitor` (20/20), and targeted real-boundary suites. `NOT_VERIFIED`: Playwright web browser E2E, native iOS/Android runtime, Electron/SEA desktop packaging, Windows/macOS hosts, and live third-party forge OAuth endpoints.

### B16 — Conversation read cursors, cross-device unread projections, and zero-wake read commands

Closed on local `main` (`563fb224`, `18ea27c3`, `546d4faf`, `c9b38487` + closeout commit, built atop `B13R2`; zero remote pushes):

- **Contracts, storage & monotonic cursor invariants:** added read-cursor schemas, error details, and human-only commands (`conversation.markRead`, `conversation.markAllRead`) under `@exodus/contracts/conversation` (`packages/contracts/src/conversation/read-cursor/readCursor.ts`) and `protocol/{command,projection}`, landed SQLite migration `018_ConversationReadCursors.ts` (`BUILD_MIGRATION_HEAD = 18`, `exodus_conversation_read_cursors` table with target ownership and monotonic triggers), and wired client-runtime envelopes/selectors (`packages/client-runtime/src/conversation/read-cursor/`) plus `projectionReducer.ts` and `rpcCoverage.ts`.
- **Cross-segment, Room seq & zero-wakeup projection sync (`apps/server/src/conversation/read-cursor/`):** implemented cross-segment Main/Fork anchors (`timeline_item`), Room committed-`seq` watermarks with read-ahead compaction without inferring read progress from max `seq`, strict human-operate authorization with zero model wakeups or outbox effects, startup-reconciling `ConversationReadCursorObserver` (including `rolled_back` run observation), snapshot (`ProjectionSnapshot.ts`) and incremental stream deltas, and permanent-deletion cursor cleanup (`deletionResources.ts`).
- **Single-pass review & verification (`c9b38487`, re-verified after closeout):** Neon single-pass review closed all 2 P0 blockers (monotonic `version` across Room deletion and Main/Fork rollback; archived/deleted Bot and archived Fork unread alignment plus permanent-deletion cleanup), 2 P1 findings (backward non-assistant read-ahead idempotency; observer startup catch-up and `rolled_back` observation), and 3 P2 cleanups (dead duplicate `CommandDispatch` registration removal, shared `ConversationReadCursorInvalidDetail` error detail reuse, and `readCursorStore.ts` deduplication) with regression tests. Verified on `c9b38487`: `check:structure` (`errors=0 staleRatchets=0`), `pnpm lint` (0 errors), `typecheck` (32/32 workspaces), `knip:check:files` & `knip:check:exports` (0 issues), and contracts/client-runtime/migration-018/server read-cursor/bot-lifecycle/room/timeline suites (with the `seedTimelineItem` run `payload_json` fixture repaired on closeout). `NOT_VERIFIED`: frontend unread badges/auto-advance UI (`F1a`/`F1b`) and notification intensity (`F1f`, out of scope).

### B15 — Worker dispatch separation, completion wakes, question routing, blocking grant approval, and automation reports

Closed on local `main` (**final verified code SHA `d4e219ec`**, linearly landed across `B15a`..`B15f` `6e981d90..6fbef2f2` + Astra single-pass redline review remediation `843a5047..d4e219ec` + closeout commit, built atop `B16` `ff7a1480`; zero remote pushes):

- **Migration 019 & internal non-user Worker dispatch:** landed SQLite migration `019_WorkerDispatchAndReports.ts` (`BUILD_MIGRATION_HEAD = 19`), rebuilding `exodus_work_items` (removing `origin_initiator_kind = 'user'`, cancelling non-terminal legacy `'user'` rows & attempts so zero migrated rows gain Bot routing/wake authority, adding `waiting_reason = 'project_grant_approval'`, `'rejected'` status / `rejection_reason`, and `causal_root_id` / `causal_depth`), rebuilding `exodus_source_refs` (`native_kind = 'automation_report'`), adding `exodus_project_grant_requests`, and extending `exodus_observation_rules` (`report_target_conversation_id`) + `exodus_automation_reports`. Removed `work.startWorker`, `origin.initiator.kind = "user"`, `grantProjectAccessOnConfirm`, client-runtime user-dispatch wrappers, and `apps/web/src/exodus/debug/` user-dispatch controls, converging trusted launch behind `WorkService` internal `InternalStartWorkerCommand` (`internal.work.startWorker`) for Bot (`exodus_start_worker`, keeping raw `delegate_task` on Exodus bindings fail-closed with `capability_denied`) and Automation/Workflow callers.
- **Bot completion wakes, coalescing, `queuePause` & causal guards:** Bot-dispatched Workers use `completionWake: "always"` (`Automation` / `Workflow` remain `completionWake: "never"`, with late completions on cancelled/superseded Automation Workers publishing zero reports); multi-Worker completions on the same binding coalesce into the native FIFO (zero parallel queue), obey `queuePause` hard hold and atomic `queue.clear` cohort disposal (including pre-materialized open cohorts), enforce causal root/depth (`MAX_WORKER_CAUSAL_DEPTH = 4`), fan-out (`MAX_WORKER_CAUSAL_FAN_OUT = 16`), and wake budgets (`MAX_COMPLETION_WAKES_PER_CAUSAL_ROOT = 12`) across all contributing roots, and dispose wakes when the Bot, conversation, or target project grant (including cross-project revocation) becomes unavailable while preserving valid original-binding wakes across Main segment switches.
- **Runtime-request channel split, Bot question routing, escalation & human override:** separated runtime-request channels so approval requests remain strictly human-only; Bot-dispatched `user_input` questions route first to the origin Bot via `mcp__exodus__exodus_pending_request` (with wake-scoped `mcp__exodus__task_status` granted only during question wakes for projectless Bots), record `RuntimeRequestAnswerActor` Bot attribution without triggering human `waiting(user_decision)` / `PendingAttention` until escalated, atomically cancel queued Bot question wakes upon escalation, and allow non-destructive human overrides appending over Bot answers (`WorkService.answerRuntimeRequest` / `runtimeRequests.ts`); Automation/Workflow questions route directly to the human.
- **Shared blocking `ProjectGrantRequest` approval & Automation L1 report delivery:** added `ProjectGrantRequest` (`exodus_project_grant_requests`, `access.approveProjectGrantRequest` / `access.rejectProjectGrantRequest`, `apps/server/src/access/project-grants/projectGrantRequestStore.ts`) shared by `worker_dispatch` (`waiting(project_grant_approval)`, retaining `parent_run_delegation`, return route, question routing, and causal guards on resume, rejecting `work.retry` on `currentAttemptId === null` or `waiting(project_grant_approval)`, and handling preflight/commit grant TOCTOU races without dirty state while headless Automation fails with `permission_denied`) and `main_project_switch` (superseding conflicting pending switch requests). Added `reportTargetConversationId` and `AutomationReportCardL1` (`exodus_automation_reports` + `automation_report` formal `SourceRef` readable via `SourceReader`) in `apps/server/src/automation/delivery/{automationReportDelivery,automationReportDisclosure}.ts`: zero-model/zero-wakeup delivery freezing `reportTargetConversationId` into `sealed_action_json` with strict `delivery_id` dedupe, evaluating live audience and disclosure expiry at delivery time (`DateTime.now`), requiring `roomProjectId === projectId` for Room targets and immutable `origin.audience` + project grant checks for Main `restricted_work` evidence, and withholding failed checks to `withheld_disclosure`.
- **Astra single-pass redline review & verification (`d4e219ec`):** `gpt-6.2-astra` high on `ff7a1480..e1e1b738` returned `CHANGES_REQUESTED` with 5 P0 + 13 P1 findings; all **5 P0 + 12 P1** concrete defects were fixed with real-boundary regressions across `843a5047`..`d4e219ec` (with P1-13 raw `delegate_task` `capability_denied` intentionally retained as the settled `B8` fail-closed boundary). Verified at `d4e219ec` (and `b09db0fe`/`9bcf621c`/`60ad310e` with zero `src` diff for unchanged suites): `check-repository-structure.mjs` (`7,447` code files / `32` workspaces, `errors=0 staleRatchets=0`), `pnpm lint` (`0` errors), `knip:check:{files,exports}` (`0`/`0`), `vp run -r --cache --concurrency-limit 1 typecheck` (`32/32`), `@exodus/server build:bundle` (`exodus v0.1.11`), `@exodus/web build` (`60ad310e`), isolated real-Pi `1.6.0` (`workerCompletionWake` `10/10`, `workerQuestionRouting` `5/5`, `workerExecution` `1/1`, plus core redline smoke `CommandAdmission`, `SourceAuthorization` `15/15`, `piToolCeiling`, `piNodeTransportGuard`, `executionMcp`, `personaMcp`, `personaInjection` `6/6`, `progressiveToolExposure`, `verify-isolated-coexistence` `8/8`), and unit/integration suites (`automationReportDelivery` `11/11`, `observationExecution` `6/6`, `projectGrantRequest` `8/8`, `toolExposurePolicy` `10/10`, `workService` `6/6`, `workStore` `8/8`, `workCausalGuards` `4/4`, `DelegatedCompletionDelivery` `74/74`, `runtimeRequests` `5/5`, `DelegatedTaskQuestionReactor` `2/2`, `segments` `3/3`, `roomWorker` `4/4`, `recovery` `15/15`, `workerAndRichContent.e2e` `3/3`, `Migrations` `27/27`, `003_ExodusBaseline`, `domain/work`, `readCursor` `9/9`, `ProjectionStream` `9/9`, `packages/contracts` `4/4` files / `11/11`, `packages/client-runtime` `3/3` files / `6/6`, `exodusDebugInspector.test.ts` `6/6`). Closes `S23`, `S24`, and the `B15` scope of `S15`, `S25`, `S32`. `NOT_VERIFIED`: frontend production UI (`F1f`), native mobile, desktop/SEA packaging, and commercial paid endpoints.

### BE-05 — Host physical resource admission measurement

No production change: finish/cancel already admit waiters immediately.
Live-clock record (linux 6.12.113+, 4 CPU, 16003 MB, Node 26.13.1):
light P95 0.024ms; FIFO finish-promote max 0.181ms; light during heavy
queue P95 0.027ms; sample-driven recovery 1007ms (1s waiter loop, not
hardcoded). RSS is start/end of the run (215.6→256.4 MB), plus a
checkpoint high-water of sampled RSS (not a continuous profiler).
Reproduce:
`vp test run apps/server/test/host/admission/resourceAdmission.measurement.test.ts`
on SHA `71e2c34f253069c41f5dc8d3d41f6823e18f120a`. cgroup hard-enforce,
Windows/macOS **NOT_VERIFIED**.

| File                                                                    | Reason                                                                                | Call boundary                      | Regression tests                    |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------- |
| `apps/server/test/host/admission/resourceAdmission.measurement.test.ts` | Live-clock wait/start-end RSS/light-path record with reproduce command; no src change | `PhysicalResourceAdmission.handle` | same file + existing scenario tests |

### BE-03 — Host Relay SIGINT/SIGTERM drain

Isolated-process tests showed a same-tick child-exit vs `process.on` listener
race: the supervisor could respawn after group SIGTERM. Listeners now
`prependListener`, and the scope finalizer sets `shutdownSignalReceived`
before `applyConfig(null)` so IPC `stop` + `Effect.interrupt` also inhibits
restart. The fake `ChildProcessSpawner` does not cover a real same-process-group
child exit. Linux `real-group-exit` is a same-group **smoke test**: it requires
positive parent/connector PGIDs equal to the detached fixture PID before the
group signal, then checks no respawn. It is not a deterministic proof of no
respawn under all callback orderings. `prependListener` does not close the
native waitpid-before-parent SIGTERM window (**NOT_VERIFIED**).

| File                                                              | Reason                                       | Call boundary                             | Regression tests                                                                                                                         |
| ----------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/host/connection/relay/ManagedEndpointRuntime.ts` | Prepend shutdown flag; set it on scope close | `superviseConnector`, `applyConfig(null)` | `ManagedEndpointRuntime.isolated-process.test.ts` (fake group-exit + Linux same-group SIGTERM smoke), existing unit SIGINT/SIGTERM cases |

### BE-02 — Retired native schedule leftover compatibility

B17 removed native schedule writers. Zero production `INSERT INTO scheduled_tasks`.
The baseline table, webhook FKs, independent-schedule exclusion, and
`botLifecycleParticipants` DELETE stay for leftover upgraded rows.
`storageCleanup` SELECTs enabled rows to decide scratch retention; it is not
DELETE. Recovery denies leftover `["scheduled-task",…]` wakes unless a matching
enabled row remains. No DROP migration; `001_EngineBaselineV2` is not squashed.
A real upgraded user DB with leftover rows remains **NOT_VERIFIED**.

| File                                                         | Reason                                                                   | Call boundary                | Regression tests                                                                                                                              |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/automation/delivery/observationRecovery.ts` | Keep leftover-row `denied_auth` gate; comment SELECT vs DELETE ownership | `evaluateOfflinePendingWake` | `recovery.test.ts` leftover native scheduled-task case; `scheduledTasksLeftoverCompatibility.test.ts`; storageCleanup real-SQLite SELECT keep |

### BE-01 — EventSink live-tail bound and durable resync

| File                                                                        | Reason                                                                                                | Call boundary                                                                                | Regression tests                                                                               |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `apps/server/src/platform/sqlite/LiveStreamBudget.ts`                       | Per-subscriber overflow resyncs from last delivered sequence without failing the logical subscription | EventSink internal `stream`                                                                  | `LiveStreamBudget.test.ts`                                                                     |
| `apps/server/src/execution/engine/commit/EventSink.ts`                      | Default `stream` uses bounded live tail + durable resync; `bounded: true` still fails for RPC         | `publishAll` stays on unbounded PubSub; commit path unchanged                                | `EventSink.backpressure.test.ts`, `EventSink.test.ts`, FoundationPersistence live-stream cases |
| `apps/server/src/execution/engine/commands/router/readFacade.ts`            | `streamStoredEventsFrom` defaults to overflow-fail; internal watches may pass `bounded: false`        | WS `threadStreams` stays default-true; `ProviderContinuationService` passes `bounded: false` | continuation overflow case in `EventSink.backpressure.test.ts`                                 |
| `apps/server/src/execution/engine/reactions/ProviderContinuationService.ts` | Wake-latch watch resyncs after overflow instead of ending on `run-watch-failed`                       | `releaseIfNeverStarted`                                                                      | same                                                                                           |

### Brand icons & wordmark asset replacement

Replaced inherited T3 Code application icons (`t3-black-*`, `black-*`, `blueprint-*`, `assets/nightly/*`, DMG backgrounds, mobile `T3Wordmark` / `T3Mark`, and single-letter `favicon.svg`) with deterministic `sharp`-rendered Exodus icons (`assets/{prod,dev}/exodus-{prod,dev}-*`): horizontal `0°` sculpted Liquid Obsidian (`production`) and `Ember` draft-grid (`development`) icons built from the canonical `L2 · Cursiva` `exodus` wordmark (`32px–1024px`), switching to the pointed-pen `ex` ligature at `16–32px` browser favicons and Android notification icons.

### Windows Persona storage & desktop installer branding

- **Windows Persona storage:** Added 64-bit Windows NT handle-relative persona storage (`PersonaWindowsNt.ts`, `PersonaWindowsDirectories.ts`) behind `PinnedPersonaDirectory` (`PersonaDirectories.ts`, `PersonaBlobs.ts`, `PersonaGc.ts`) using `ntdll.dll` / `kernel32.dll` via `ffi-rs`. Traversal pins every segment from the volume/UNC anchor via `RootDirectory` handles with `FILE_OPEN_REPARSE_POINT`, rejects symlinks, NTFS junctions, and non-disk devices, creates hard links via `FileLinkInformation`, and removes files or reparse points without following targets via `FileDispositionInformationEx` (with readonly-clear + `FileDispositionInformation` fallback). Native Windows kernel execution remains `NOT_VERIFIED` from Linux WSL2; Linux real-FS tests and simulated Windows NT boundary tests cover isolation and handle lifecycle.
- **Desktop installer & packaging branding:** Replaced remaining T3 Code product/installer metadata across `apps/desktop/package.json` (`productName: "Exodus"`), `apps/desktop/resources/installer.nsh`, `apps/desktop/resources/linux/com.exodus.exodus.metainfo.xml`, `scripts/distribution/build-desktop-artifact.ts` (`Exodus-${version}-${arch}.${ext}`, `name: "exodus"`, `exodus-server`, `exodusCommitHash`, `exodusWebAuthn`, macOS/Linux protocols & usage descriptions), `scripts/distribution/release/*`, `.github/workflows/release*.yml`, `apps/desktop/src/**` (including all 10 desktop i18n catalogs), `apps/desktop/scripts/electron-launcher.mjs`, `apps/desktop/gnome-extension/metadata.json`, `apps/server/package.json`, and `apps/web/src/host/boot/bootError.ts`.
- **Nightly release channel removal:** Removed the unused Nightly release train and channel across `.github/workflows/{ci,release,release-desktop}.yml`, `.github/scripts/check-release-source.cjs` (replacing `check-nightly-release.cjs`), `scripts/distribution/{build-desktop-artifact,install.sh,install.ps1}` and `scripts/distribution/release/resolve-preview-release.ts` (replacing `resolve-nightly-release.ts`), `packages/contracts`, `packages/shared`, `packages/client-runtime`, `apps/desktop` (deleting `updateChannels.ts`), `apps/web`, `apps/server`, `apps/mobile`, `docs/operations/release.md`, and `README.md`. Public desktop/CLI releases ship on `stable`/`latest` only (with draft-only `preview` cuts for release pipeline verification).

### Manual Pi compaction on an existing Main binding

The composer uses the existing `main.send` admission and request receipt for a plain `/compact` message, with optional instructions. A maintenance turn cannot be sent as steer or open a replacement binding. Attachments keep normal prompt semantics. The timeline reports success only from the settled compaction event, and replaying the same request does not schedule a second compaction.

### K0 — single EX02 SQLite baseline and engine import guards

Folded the 27-entry EX01 release ledger into one `1_ExodusV010` baseline
and changed `RELEASE_APPLICATION_ID` to `0x45583032` (`EX02`) so older
profiles and backups are rejected rather than rewritten. Fresh installs
keep the same tables, indexes, triggers, and seed rows as the previous
1–27 chain. Structure policy now ratchets engine imports, raw
`orchestration_*` SQL, and the remaining `exodus` folders.

| File                                                       | Reason                                                              | Call boundary                                             | Regression tests                                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `apps/server/src/composition/startup/migrations/`          | Fold migrations 2–27 into `ExodusV010`; drop superseded modules     | `runMigrations`, `BUILD_MIGRATION_HEAD`                   | `ReleaseBaseline.test.ts` catalog + EX01/unknown-ledger/old-archive reject             |
| `apps/server/src/platform/sqlite/releaseDatabaseFormat.ts` | New application id; one-row `releaseMigrationManifest`              | `inspectDatabaseFormat`, `profileDatabaseIncompatibility` | same; `Sqlite.test.ts`; `serviceLauncherBackupProfile.test.ts`                         |
| `scripts/ci/repository-structure-policy.json`              | Engine-import and orchestration-SQL ratchets; ban `exodus` dir name | `check-repository-structure.mjs`                          | `check-repository-structure.test.ts`; `node scripts/ci/check-repository-structure.mjs` |

### Rich-view invocation recovery

Pi forwards its tool-call ID as MCP HTTP metadata. The rich-view adapter scopes
it to the authenticated Run and binding and reuses `CommandAdmission` receipts.
View creation and its compact typed result commit in one SQLite transaction.
Live authorization precedes both fresh admission and receipt replay inside that
transaction. Renewed MCP credentials retain identity, conflicting arguments are
rejected, and distinct invocations remain independent. No new receipt store or
migration is introduced. Calls without identity retain independent-create
semantics. Integration evidence is maintained in
[`web-ui.md`](../internals/web-ui.md), including the remaining process-crash and
streaming-disconnect verification gaps.

## Known limitations (B0)

- Remote SSH installer in `packages/ssh/src/tunnel.ts` uses `$HOME/.exodus`.
  A PATH `exodus` whose `--version` is exactly `exodus v<archive version>`
  is an already-installed command. A file is pushed only to
  `$HOME/.exodus/runtime/pushed/exodus`, and only when this server registered
  that build and rechecked its type, size, and digest. Otherwise the runner
  downloads the release producer's `t3-<version>-<platform>.tar.gz` (the
  binary inside is `t3`) from `EXODUS_RELEASE_BASE_URL` and checks
  `t3 --version`. An `exodus-` tarball is not a release asset and is not
  requested. Windows archives are `t3-<version>-<platform>.zip` with
  `t3.exe`; this runner does not install them. With no mirror URL the runner
  prints `{"code":"bootstrap_required"}` and exits 78. Public NAT traversal,
  macOS/Windows remote SSH, and interactive 2FA/Duo prompts remain
  `NOT_VERIFIED`.
- Linux SnapShot DBus name `com.t3tools.SnapShot` is unchanged. Desktop
  screenshot coexistence is `NOT_VERIFIED`.
- `DEFAULT_HOSTED_APP_URL` (`https://app.t3.codes`) remains so historical
  T3 thread-link markdown still parses. Runtime config fallbacks are empty.
- Release archive layout ships `t3` / `t3.exe` inside
  `t3-<version>-<platform>.tar.gz` (`.zip` on Windows), produced by
  `scripts/distribution/build-cli-archive.ts`. The SSH mirror install requests
  that archive and runs the `t3` binary inside it. PATH lookup for an already
  installed `exodus` is separate from the archive.
- Preview Chromium partition names `persist:t3code-preview-*` and
  LocalStorage keys `t3code:*` live inside isolated userData.
- Relay/desktop-window tests still use port `3773` as a **sample origin**,
  not as the local bind default.
- Evals and some fixtures still mention `~/.t3` as an example path.
- Mobile e2e scripts and Apple team id stay T3 packaging values.
- UI copy and marketing Play Store URLs stay T3 (F1).
- Desktop `pnpm build` requires `pkg-config` and `libsecret-1-dev` on Linux hosts to compile `native/browser-secret`. First-ship is WSL2+Web.
- Native resource-monitor is skipped when `cargo` is missing (dev-runner warning).
- Non-Pi drivers remain until B1. S01 under a temp HOME auto-started `codex app-server`, which wrote `$TMPHOME/.codex` and git-synced plugins. It did not open the operator's real `~/.codex`.
- S01 `vp` opened one HTTPS connection to Clash fake-ip `198.18.2.203:443`. The hostname is `NOT_VERIFIED` (no strace). Logs contained no Posthog or `app.t3.codes` URLs.

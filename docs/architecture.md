# Architecture

Exodus keeps execution in the environment that owns the workspace. Web and desktop clients control it over authenticated RPC and must never substitute
their own filesystem, credentials, or machine state. The desktop app bundles a server; its renderer follows the same boundary. Product topology lives in
`.do-it/specs/architecture.md`. This page records code-level ownership and traps.

## Ownership boundaries

Provider processes, terminals, Git, and project files belong to the server. Shared connection and domain state belongs in `packages/client-runtime`;
clients supply platform services and UI. The [RPC contract](../packages/contracts/src/protocol/rpc/rpc.ts) is the client/server boundary. Authenticating
a socket does not authorize every method on it. Client preferences stay on the current client; environment defaults stay on their owning server. An
unavailable settings target must not fall back to another environment. **All environments** is an explicit bulk edit of connected, loaded servers, not a
durable global default.

The Electron shell acquires [`DesktopPreReadyPlatform.layer`](../apps/desktop/src/app/DesktopPreReadyPlatform.ts) before asynchronous services so Linux
desktop-entry identity and portal flags are set before Chromium opens its portal connection. Later
[`DesktopAppIdentity`](../apps/desktop/src/app/DesktopAppIdentity.ts) is too late; the identity must match
[`DesktopLinuxUrlHandler`](../apps/desktop/src/app/DesktopLinuxUrlHandler.ts). Native modules never load in Electron main on startup.

## Durable intent and side effects

The [command layer](../apps/server/src/execution/commands/router/commandLayer.ts) connects thread commands to the
[execution kernel](../apps/server/src/execution/kernel/commandPlan.ts), which plans changes before any provider work starts.
[EventSink](../apps/server/src/execution/commit/EventSink.ts) commits events, persisted projections, the accepted command receipt, and outbox effects in
one database transaction. Subscribers receive events after that commit.

The [effect worker](../apps/server/src/execution/effects/EffectWorker.ts) performs side effects after intent is recorded. A command acknowledgement
means the intent committed, not that the provider, checkpoint, or follow-up finished. Keep external I/O out of command decisions and the database
transaction. Effects tied to a lost provider process cannot simply replay; recovery retires them before admitting new work.

[Event retention](../apps/server/src/platform/sqlite/EventRetention.ts) prunes replay history only through the committed projection watermark. Command
receipts in `exodus_command_receipts` deduplicate retries independently of that window. Retained events must remain decodable on replay.

## Turn completion and checkpoints

A provider turn ending and its follow-up settling are separate milestones. Orchestration records provider turn and run state independently from
[run finalization](../apps/server/src/execution/runs/RunFinalizationService.ts). A late checkpoint must not extend recorded provider duration.

[Checkpoints](../apps/server/src/workspace/source-control/git/checkpoint/CheckpointStore.ts) use hidden Git refs. Scopes are sparse: a turn costs one
`git status` per tracked repository, and only a repository the turn changed gets a snapshot ref. A missing record means the turn left it alone. Run
ordinals are never reused, so snapshots of discarded runs are deleted rather than overwritten. A file rewind restores the thread's folder and every
repository a discarded run changed, or none of them. Worktree threads use a task folder keyed by directory, not thread.
[Branch reconciliation](../apps/server/src/workspace/source-control/git/worktrees/WorktreeBranchSync.ts) rejects a stale write if path or branch changed
while the update waited. Settlement is server-owned ([`ThreadSettlementService`](../apps/server/src/execution/reactions/ThreadSettlementService.ts));
the [PR sync reactor](../apps/server/src/workspace/source-control/pull-request/sync/PullRequestSyncReactor.ts) re-reads open links when a run that
merged or closed a change request ends. Clients render the persisted result; they do not derive settlement from clocks or PR caches.

## Connection runtime and remote/peer boundaries

Web and the desktop renderer share one connection owner per environment. The
[supervisor](../packages/client-runtime/src/host/connection/supervisor/supervisor.ts) owns transport retry policy; resolving an endpoint and opening an
RPC session are single attempts. Transient failures retry with jittered exponential backoff, capped at five minutes, resetting only after a connection
stays up. Offline and auth failures wait for a wakeup. Foregrounding, a network change, an explicit retry, and an offline report probe the session; only
a failed probe reconnects. If the host answers a fresh descriptor request while the socket delivers no frame, the socket is dead.

The [registry](../packages/client-runtime/src/host/connection/supervisor/registry.ts) scopes connections by environment. Involuntary disconnect retains
cache; explicit removal clears credentials, projections, and platform-owned state. RPC authenticates at socket upgrade. HTTP needs current credentials
from the [authorization service](../packages/client-runtime/src/access/session/service.ts); do not replace a healthy socket for HTTP renewal. The server
closes a socket on revoke or expiry ([`SessionStore.awaitInvalidation`](../apps/server/src/access/session/store/SessionStore.ts)). A socket opening is
not evidence the environment is usable. The [RPC session](../packages/client-runtime/src/transport/rpc/session.ts) waits for initial server
configuration. Cached projections remain readable offline; they must neither imply a live connection nor overwrite newer live data. A missing shell row
does not prove a thread is gone. Reconnection does not replay mutations.

An environment keeps its ID across restarts and endpoint changes. [Initialization](../apps/server/src/host/connection/endpoints/ServerEnvironment.ts)
must publish a complete ID atomically. Advertised endpoints are reachability hints; loopback on another device is a different machine. The
[driver](../packages/client-runtime/src/host/connection/supervisor/driver.ts) walks an ordered route list and checks each direct route with the public
descriptor first. Only an incompatible server stops the walk. A paired token learns a plain HTTP address off the tailnet only when it was paired over
plain HTTP.

A [peer link](../apps/server/src/host/connection/peer/PeerLinks.ts) signs in to the other's `/mcp`. `linkedEnvironmentsEnabled` gates new links;
already-running remote work can still complete or be cancelled. Tools taking `environmentId` as `OrchestratorMcpEnvironmentTarget` are forwarded after
[`McpToolAccess`](../apps/server/src/transport/mcp/access/McpToolAccess.ts) checks the caller. Forwarded calls carry modes in `T3-Mode-Limit`; the
receiving `/mcp` only ever narrows approved access. A descriptor id filters addresses and never proves identity; tokens never go to loopback. The
receiving side owns expiry (`T3-Link-Expires-At`). Idempotency keys are hashed with the caller's namespace. Forwarded waits split into ≤50 s calls.
[`PeerThreadRelay`](../apps/server/src/host/connection/peer/PeerThreadRelay.ts) exposes a linked thread as that thread's own stream. Work a link paired
below full access stays within that link ([`linkOrigin.ts`](../apps/server/src/transport/mcp/access/linkOrigin.ts)); a full-access link is not fenced.
Delegated remote tasks are ordinary threads there ([`RemoteDelegation`](../apps/server/src/host/connection/peer/RemoteDelegation.ts)) and are followed
again at startup.

Tailscale is an endpoint; authentication stays the environment's. Desktop main owns SSH lifecycle and
[stops a remote server only if it launched it](../packages/ssh/src/tunnel.ts). Desktop previews keep `localhost` URLs and tunnel loopback through
`/api/preview/tunnel` with a fixed SOCKS5 proxy (Chromium never consults PAC for loopback). System browser links have no tunnel
([`browserTargetResolver.ts`](../apps/web/src/domains/environment/preview/browserTargetResolver.ts)). `localEnvironmentEnabled` turns off the bundled
primary server. The renderer is served from disk via `exodus://` (development: `exodus-dev://`)
([`ElectronProtocol.ts`](../apps/desktop/src/electron/ElectronProtocol.ts)).

## Environment authentication

The environment issues its own sessions. Pairing delegates scopes; exchange can narrow that grant but cannot widen it ([auth
handlers](../apps/server/src/transport/http/auth/authHttp.ts)). Client labels have no authorization role. The access read model never contains
recoverable pairing secrets. DPoP binds a token to a proof key; an invalid proof must fail rather than fall back to bearer. CLI and desktop sessions
never renew. A peer link's session renews on use; its bearer token is never reissued.

### MCP clients are a separate audience

Outside agents sign in to `/mcp` through [McpOAuth](../apps/server/src/transport/http/auth/McpOAuth.ts). Every client is public and proves itself with
PKCE. Registration is stateless. The user grants either read-only access or a runtime-mode ceiling, not a scope list. The session subject is
`mcp-client`. Only `/mcp` (plus peer-link thread routes and pairing) accepts these sessions; every other HTTP and WebSocket path rejects that subject.
Inside MCP the credential sets the limits; parameters only pick targets ([threadAccess](../apps/server/src/transport/mcp/access/threadAccess.ts)).
Issuer and resource URLs come from Host and `X-Forwarded-Proto`.
[Every RPC declares a required scope](../apps/server/src/access/policy/PolicyEngine.ts). Desktop restarts forget the previous local bearer token, so its
reusable bootstrap grant replaces earlier sessions in one [transaction](../apps/server/src/access/session/store/AuthSessions.ts). Setup:
[development](./development.md#reusable-dev-credential).

### Google profile, Gmail, and Calendar on desktop

These are independent OAuth grants, not a Host login. Personal Center uses only `openid email profile`. Use public IDs only, never a client JSON,
secret, or token.

| Destination     | Desktop **build** variable              | **Runtime** variable              |
| --------------- | --------------------------------------- | --------------------------------- |
| Personal Center | `EXODUS_BUILD_GOOGLE_OAUTH_CLIENT_ID`   | `EXODUS_GOOGLE_OAUTH_CLIENT_ID`   |
| Gmail           | `EXODUS_BUILD_GMAIL_OAUTH_CLIENT_ID`    | `EXODUS_GMAIL_OAUTH_CLIENT_ID`    |
| Calendar        | `EXODUS_BUILD_CALENDAR_OAUTH_CLIENT_ID` | `EXODUS_CALENDAR_OAUTH_CLIENT_ID` |

Set build variables in the job running `vp pack` for `apps/desktop`. A runtime override replaces its bundled default; a bad override does not fall back.
A valid public ID ends in `.apps.googleusercontent.com`. These clients do not share grants. Calendar requests only `calendar.readonly`. Tests use a fake
loopback provider; they do not certify live Google authorization.

### Filesystem boundary

Projects are organizational boundaries, not filesystem sandboxes. `filesystem:read` permits reading files the server account can read, including
absolute paths outside a project. Relative paths and writes still follow
[workspace path rules](../apps/server/src/workspace/files/fs/WorkspaceFileSystem.ts). Signed asset URLs are bearer credentials.
[Asset access](../apps/server/src/content/media/AssetAccess.ts) rechecks the opened file's identity when serving it. Host videos omit cache validators
because metadata cannot prove byte-for-byte identity for `If-Range`.

## Server self-update launcher contract

A [stable launcher](../apps/server/src/host/connection/service/serviceLauncher.ts) owns the runtime selected by systemd, launchd, or Task Scheduler. It
is the only runtime writer of durable service state. Children request updates over inherited IPC; they never rewrite their service definition.
Foreground CLI processes do not self-update. Writers serialize through
[file leases](../apps/server/src/host/connection/service/launcher/serviceSelectionLock.ts). Exact-version installs keep restarts independent of npm
cache eviction. A remote update replaces only the child; upgrading the launcher requires a local service update with a restart. The server names its
launcher's protocol to preflight, not its own.

The launcher records the pending update, then starts the target as a trial. The trial must finish migrations, acquire dependencies, bind HTTP, and park
every long-running root at the activation gate before `prepared`. Only after `committed` may the child accept commands. A listener alone does not prove
readiness. After the old child exits, the launcher snapshots SQLite's main file, WAL, and shared-memory file. Files outside SQLite are outside rollback.
Clients correlate the launcher's update ID with the ready event after reconnect; a reconnect alone cannot distinguish commit from rollback. Desktop
updates use a two-phase handoff because installing the app stops its bundled backend.

Restart continuation is an environment-owned preference, on by default. The
[runtime recovery service](../apps/server/src/execution/reactions/ProviderRuntimeRecoveryService.ts) requires matching durable run, provider thread,
session, and native resume identity. Recovery retires effects tied to the lost process and records continuation intent in the durable outbox. The
[continuation handler](../apps/server/src/execution/reactions/RestartContinuation.ts) rechecks preference, provider selection, newer user work, a user
stop, and maintenance turns before dispatching. Delivery stops before the fourth crash recovery of an unfinished turn. Delegated tasks are reconciled as
their own threads, never as the parent's background work.

## Terminal runtime

The environment server owns PTYs, session lifetime, and retained output. Every client attaches through the environment connection.
[Terminal history](../apps/server/src/workspace/terminal/Manager.ts) is incremental; persistence queues the mutable buffer and reads its latest value
when the write runs. Clear, restart, and close must drain writes first. History is capped at 5,000 lines and 8 MiB of UTF-8 text per terminal.
Restoration must read only the bounded tail, skip any incomplete UTF-8 prefix, and close the read handle before rewriting. Web uses `@xterm/xterm`
behind [`TerminalSurface`](../apps/web/src/domains/environment/terminal/terminalSurface.ts). Restoring scrollback must not send terminal replies to the
current shell.

## Resource telemetry

Process counters come from a [standalone Rust monitor](../native/resource-monitor/src/main.rs). A missing collector leaves the server running. The child
samples on a timer only while diagnostics has live subscribers; otherwise only on request. OTLP metrics export requests one sample a minute and exports
process totals by group ([`ProcessGroupMetrics`](../apps/server/src/host/perception/telemetry/ProcessGroupMetrics.ts)), never by process ID. Linux task
enumeration is disabled. Process identity includes start time (PIDs are reused). Snapshot sequence numbers belong to a monitor generation. Historical
replay must not merge latest Electron CPU or memory into past samples. A WSL backend needs a Linux monitor; Windows desktop packages currently ship only
the Windows executable, so WSL process telemetry is unavailable.

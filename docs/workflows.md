# Workflows

A workflow run is a journaled function: each succeeded step stores its result, restarts replay to
the last checkpoint, and waits sleep until signaled. A step body may execute more than once across
retries or crashes, so external effects must be idempotent. Source lives in
[`apps/server/src/workflow`](../apps/server/src/workflow); see
[runtime-boundaries.md](../.agents/skills/exodus-workflows/references/runtime-boundaries.md) for
current adapter capability checks before writing agent steps.

New scheduled, webhook, or issue/PR automation belongs on the unified Automation source, grant,
pause, and budget model. Workflow provides the durable step/recovery kernel, not a second
scheduler.

**Host-code trust boundary:** workflow TypeScript runs as trusted host code inside the server
process. Bot or Automation grants authorize registered, version-bound capabilities with enforced
ceilings — never arbitrary file writes, imports, or module evaluation. Keep definition loading
under host-code authorization and never treat model output or external content as permission to
load code.

## Bot proposals and reviewed automation

A Main Bot can propose a structured workflow in conversation. The plan is a bounded DAG of
registered node kinds, not executable JavaScript or an arbitrary file. The conversation displays
an approval card backed by the host's immutable proposal receipt. The user can inspect the steps,
configured Worker models, and version, then register or reject that exact plan. Registration
requires a verified human and does not start the workflow. A stale proposal must be reviewed again.

A separate automation proposal can reference the reviewed plan, or request a bounded Bot Worker
for an authorized trigger. The approval card displays the trigger, responsible Bot, target,
execution instructions, and grant limits. Confirming activates the exact rule through the
existing Observation/Automation grant and delivery pipeline; it does not bypass scope or quota
checks and cannot grant arbitrary native tools. An approved workflow version and plan digest
are pinned for later automatic delivery; a changed version or digest is not silently substituted.

## Core invariants

- **Effect engine beside SQLite tables:** `effect/workflow` journals runs in its own tables, while
  runs, steps, waits, and kept signals live in sibling SQLite tables rather than the orchestration
  event store.
- **Lazy activation:** workflows require the `workflowsEnabled` Labs setting. When off, no files
  load and requests are refused; turning it off closes the runtime cleanly like a restart. When on
  with nothing defined and no retained runs, the engine stays disabled and never imports
  `effect/workflow` or `effect/cluster`
  ([`WorkflowRuntime.ts`](../apps/server/src/workflow/run/WorkflowRuntime.ts)) so server/CLI
  startup pays zero cost.
- **Step failure pauses the run:** failed steps suspend the run so resuming retries only the failed
  step without discarding earlier work. Engine primitives type errors as `never`; use `step.try` or
  `agent.try` to handle failures as data. Steps do not auto-retry unless requested; `stop` ends a
  run cleanly rather than failing it.
- **Agent steps run as admitted Workers:** trusted definitions assign responsible Bot and project
  scope; [`WorkflowAgents.ts`](../apps/server/src/workflow/step/WorkflowAgents.ts) blocks per-step
  changes to the responsible Bot or target, and [`WorkflowAgentThreads.ts`](../apps/server/src/workflow/step/WorkflowAgentThreads.ts)
  rejects missing Bots. A local continuation must target a Worker thread already recorded by
  this run and pass binding, Bot and project checks again. Local admission calls
  `WorkService.startWorker` (`workflow_step` initiator, null binding/conversation/message/parent-run
  IDs) and never wakes Main on background completion. A structured Worker node can optionally
  select a concrete available Pi model and reasoning effort; otherwise it inherits the Bot's
  default. The selected model is revalidated at Worker admission and frozen for that execution.
  The running view only labels recorded model evidence, not the Bot's current defaults.
- **Local Worker results:** the journal binds the initial step to its admitted WorkItem,
  attempt, binding, snapshot and responsible Bot. The engine subscribes to commits before
  checking SQLite, including on recovery. A native turn ending or a report being delivered
  does not complete the step. Only the current successful attempt can supply a result.
  The engine checks authorization again before reading its body. A failed or uncertain
  attempt pauses the step or returns failure to `agent.try` without launching a replacement.
  Timeouts can cancel the admitted work even before a native turn has started.
- **DSL options vs adapter support:** DSL schemas may declare options (such as `outputSchema`,
  `launch`, `quiet`, `untilOutput`) that the local formal Worker adapter rejects. Treat adapter
  admission tests — not DSL types — as the source of truth, and verify `WorkflowAgentLinks` plus
  remote Bot/project scope separately before using remote assignments.
- **Child runs (`invoke`):** starts a child run with the caller as parent and waits on completion
  even if the child finished early. A key uniquely identifies one run and parent.
- **Scoped store and references:** only `step` and `onEnd` receive the store, signaling, and run
  controls (never read mutable state in the replayed workflow body).
  [`noteReference`](../apps/server/src/workflow/step/runReferences.ts) records deduplicated
  `(run, kind, key)` links for human inspection on run detail; failures are logged and never fail a
  step.
- **Cleanup (`onEnd`):** receives only the start payload and run ID (never body locals) so
  cancelled runs can clean up outside the engine.
- **Hot reload and isolation:** changing workflow files replaces the engine on the same database
  (like a restart) while queuing callers across the swap. Each file retains its last good version
  if a reload fails or drops a version with active runs. Because `Exodus.workflow` registers via
  process globals, files load sequentially under fresh URLs; put shared helpers in subfolders so
  only definition files re-register.

## Traps

- **Replay determinism:** after a restart or wait, the body replays from the top and journaled
  activities return stored results (`journaled` for `step`/`agent`, open/close activities around
  `DurableDeferred` for `wait`). Code between steps must be pure: no wall clock, randomness, or
  external reads.
- **Step names are journal keys:** duplicate names across kinds are rejected by `claim`. Changing
  step order or return shape requires a new workflow `version`; keep the old version registered
  until its runs finish (missing versions render as `retired`).
- **BigInt isolation (`SqlClient.SafeIntegers`):** the engine reads 64-bit IDs with `SafeIntegers`
  enabled on its fibers, which child calls inherit. `journaled` and the sweep explicitly disable it
  around user step code, turn stops, and cancelled `onEnd` so ordinary SQL queries decode cleanly.
- **Two-place pause & resume race:** a failing step marks the run paused just before the engine
  records the failure. `resume` must wait for the engine record, and the sweep reconciles runs
  stuck between states without disturbing an in-progress resume.
- **Paused runs stay paused:** waking a paused run replays and retries its failed step. Signals,
  timeouts, or child completions for other waits on a paused run are claimed and delivered only
  upon resume.
- **In-flight cancellation:** the engine cannot preempt an active step body. `cancel` marks the
  run ended first so late step results are ignored, interrupts only the step's recorded Worker run
  ID (never Main or another binding), and delays `onEnd` until in-process steps finish. Keep a
  version registered while cancelled cleanup still has retries left.
- **Keys span versions:** the engine hashes `name@version` with the key, so Exodus enforces key
  uniqueness per workflow to prevent version bumps from duplicating trigger/webhook runs.
- Set `deduplicateByInput: true` on a trusted definition only when its entire encoded payload
  identifies one action. For example, include the repository, check ID and revision for an
  archive step. Independent starts of the same version and assignment share a run when these
  inputs match. A direct start and a webhook each retain a receipt, even after restart. A change
  to any encoded field, including a webhook header, changes the input. Use distinct event IDs
  in the payload for per-event processing, or keep the default request-key behavior. Child
  invocations, polled project triggers and claimed Automation deliveries retain their own scope.
- **Ended-run journal pruning:** the sweep deletes engine messages an hour after a run ends with no
  active steps. Never re-submit an ended run to the engine — without a journal it would restart
  from step one; starting an ended key returns the existing run.
- **Signal delivery and double validation:** one signal wakes one wait; extra signals queue on the
  channel until consumed or their `ttl` expires (default 7 days), and delivered signal IDs are
  deduplicated for at least 7 days. Waits validate JSON Schema before waking and codec-decode inside
  the run; codec rejections reopen the wait cleanly rather than failing every replay.
- **`signalAll` is not retained:** broadcasts wake only currently open waits. Runs waiting on a
  condition must inspect state in a step and wait with a timeout to avoid missing a broadcast.

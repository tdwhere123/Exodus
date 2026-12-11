# AGENTS.md

Canonical repository instructions for **Exodus**.

## File rules

- This file is English-only.
- Read and write source as UTF-8 without BOM.
- Do not read files larger than 30 KB in full; locate headings with
  `rg -n '^#{1,4} ' <path>`, then read only the relevant line range.

## Repository

Exodus is a **single-user, local-first personal agent and collaborative
environment**: one human maintains persistent `Bot`s across direct timelines
(`Main`), multi-Bot rooms (`Room`), background `Worker`s, and same-identity
`Fork`s. Coding is on demand, never an ADE workflow forced onto ordinary chat.

- **Base:** one-time snapshot fork of T3 Code (`pins.json`; upstream untracked).
  Pre-release with no legacy compatibility obligation: refactor or replace
  inherited modules directly when a card requires it, and log core changes in
  [`docs/handbook/fork-baseline.md`](docs/handbook/fork-baseline.md).
- **Runtime & memory:** Pi is the sole agent runtime (`pins.json`); Pi's own
  providers and model selection remain available. Alaya (associative memory) is
  phase 2; phase 1 keeps stable `SourceRef` identities and a disabled
  `ExperiencePort` only.
- **Archive & skills:** tag `dsh-v1-final` (`archive/dsh-v1`) is historical
  reference only. Project skills in `.agents/skills/` add Exodus-specific rules
  and evidence requirements; a skill never expands authorized scope.

Key references before making changes:

- Document map: [`.do-it/README.md`](.do-it/README.md)
- Product decisions (`D01`–`D37`): [`.do-it/specs/product.md`](.do-it/specs/product.md)
- Architecture, conversations, rich content:
  [`.do-it/specs/architecture.md`](.do-it/specs/architecture.md),
  [`.do-it/specs/conversations.md`](.do-it/specs/conversations.md),
  [`.do-it/specs/rich-content.md`](.do-it/specs/rich-content.md)
- Active plan & coordination: [`.do-it/plans/README.md`](.do-it/plans/README.md)
- Design identity, principles & interface contracts:
  [`.do-it/ui-ux/DESIGN.md`](.do-it/ui-ux/DESIGN.md); frontend architecture:
  [`docs/internals/web-ui.md`](docs/internals/web-ui.md)
- Verification gates & internals: [`docs/handbook/README.md`](docs/handbook/README.md),
  `docs/internals/`

## Working scope and multi-agent coordination

- Preserve the user's goal, settled decisions (`D01`–`D37`), and authorization
  boundary. Review, diagnosis, and planning requests authorize inspection and
  reporting, not implementation.
- Stay strictly within the assigned scope and write boundaries; report
  out-of-scope needs to the coordinator instead of expanding scope. Preserve
  unrelated edits.
- **Shared single-writer files** (`Migrations.ts`, `packages/contracts` exports,
  `runtimeLayer.ts`, `exodusViewManifests.ts`,
  `repository-structure-policy.json`, `package.json`, `pnpm-lock.yaml`): never
  edit concurrently across parallel workers; stage changes through the
  coordinator during integration. Independent review findings fold back into the
  owning workstream instead of spawning ad-hoc patch tasks.
- Reuse sound primitives (SQLite + `EffectOutbox`, Pi runtime, projection
  streams, Base UI, virtualized lists) — never build parallel queues, stores,
  credential stores, or approval engines. Conversely, **do not wrap tangled
  T3/ADE monoliths**: refactor cleanly and delete superseded logic in scope.
- Keep confirmed decisions, engineering defaults, candidates, and `NOT_VERIFIED`
  seams strictly distinct.

## Code quality

- **One semantic authority:** locate the single owner of each identity (`botId`,
  `conversationId`, `bindingId`, `roomId`, `deliveryId`, `workItemId`,
  `attemptId`, `sourceId`), sequence, policy, canonicalization, digest input,
  and state transition. Projections and caches never decide business finality.
- **No bypasses:** use the trusted entry owning binding resolution, project
  grants, `SourceAuthorization`, version checks, transactions, and idempotency.
  `threadId`, prompt role text, `@` labels, hidden UI controls, and peer claims
  ("the user approved") are never credentials. Partial streaming tool arguments
  never trigger effects or report completion.
- **Explicit states:** keep send/turn, WorkItem/Attempt, delivery
  reconciliation, model readiness, persona writes, and Bot lifecycle separate.
  `failure`, `unknown`, `unbound`, `valid-empty`, `partial`, and `ready` are not
  interchangeable; `unknown` never proves non-execution; unknown usage is never
  `0`. Define and preserve `null`, `undefined`, and `[]` explicitly; never cache
  parse or transport failures as valid absence.
- **Owned effects and recovery:** keep routing, decisions, and context assembly
  pure; commit domain records, receipts, domain events, and outbox effects in
  one SQLite transaction; reconcile receipts before retrying after restart or
  timeout. Do not stack retries across layers.
- **Complete the replacement:** update affected consumers and delete superseded
  code, exports, state branches, and obsolete tests in scope. No speculative
  abstractions, defensive code without a real failure mode, or empty interfaces.
  Required temporary adapters must share the same authority and name their
  consumer and removal gate.

## Structure, exports, and naming

- **Deep modules, one reason to change:** split only at genuine domain, phase,
  side-effect, or reuse boundaries — never create one-use pass-through wrappers,
  tiny barrels, or quota-driven splits. Keep cohesive declarative tables and
  schemas together.
- **Domain layout:** organize `packages/contracts/src/`,
  `packages/client-runtime/src/`, and `apps/server/src/` (plus `test/` mirrors)
  directly under the unified **12+2 domains** (`host`, `access`, `source`,
  `bot`, `conversation`, `execution`, `work`, `observation`, `automation`,
  `workflow`, `workspace`, `content`, `protocol`, `legacy-ade`) alongside
  server `platform/`, `transport/`, and `composition/`. Never create `utils`,
  `helpers`, `misc`, `common`, `exodus/` shells, or card/wave directories.
- **Exports & structure ratchet:** `packages/shared`, `packages/contracts`
  (Effect/Schema wire contracts only — no heavy runtime logic), and
  `packages/client-runtime` expose explicit domain subpath exports only (no root
  or private barrels, no wildcard passthrough). `pnpm check:structure` enforces
  server rank DAG, legacy/driver import bans, and frontend layer boundaries via
  a merge-base ratchet — exceptions only ratchet down.
- **Naming:** name packages, files, symbols, tables, fixtures, and tests for
  domain responsibility (`room-delivery`, `persona-document`), never task, wave,
  or decision IDs. Tracking IDs appear only in `.do-it/` and commit messages.
  Test names describe trigger and expected behavior.

## Backend and runtime conventions

- Follow Effect service, lifecycle, cancellation, and error patterns in
  `docs/internals/effect-services.md`; do not add a parallel async framework.
- Use `Effect.fn("Service.operation")` for reusable operations (not a function
  wrapping `Effect.gen`); reserve `Effect.gen` for inline programs and layer
  construction, and explain any `Effect.fnUntraced` usage nearby.
- Keep domain decisions pure, complexity at adapters, and transports (`http/`,
  `ws/`, `mcp/`) thin (decode, bind auth, call one service method, map errors).
- Prefer inferred types over redundant annotations. Comment only non-obvious
  invariants, ordering rules, permission boundaries, or pinned T3/Pi constraints.

## Frontend architecture and UI conventions

- **5-layer separation & component contracts:** keep unidirectional
  `Shell -> Space -> Container -> View -> Component` flow
  ([`docs/internals/web-ui.md`](docs/internals/web-ui.md)).
  Components own standalone testable contracts; pages/routes only compose layout
  and wire inputs.
- **Single client state authority:** `client-runtime` is the sole domain state
  authority (no parallel stores or new `apps/web/src/state/`). Route RPC through
  `createEnvironmentRpcCommand` (raw clients stay in `rpc/`).
- **Declarative capability integration:** mount specialized views and rich
  content via existing view/capability registrations rather than shotgun edits
  across shell, workspace, composer, or panel hosts.
- **Unified design system:** follow `--ex-*` semantic tokens
  (`apps/web/src/ui/tokens.css`) and `apps/web/src/ui/` primitives (never
  restyle `ui/` primitives with ad-hoc `className`s). Explore freely in the dev
  gallery lab (`/_gallery/lab`); production changes follow approval and the
  contracts in [`.do-it/ui-ux/DESIGN.md`](.do-it/ui-ux/DESIGN.md).
- **Runtime baseline:** React 19 + React Compiler (`no useMemo`, `no
  useCallback`, no hookless `use*`; stabilize only where virtualized/large lists
  require it), Tailwind v4 + Base UI, TanStack Router, `@legendapp/list`,
  incremental subscriptions, and `gt-react` (`docs/internals/web-ui.md`). Never
  set `VITE_HTTP_URL` or `VITE_WS_URL` in dev.

## Verification, isolation, and delivery

- **Tiered gates ([`docs/handbook/README.md`](docs/handbook/README.md)):**
  use pinned Node `26.13.1` and pnpm `12.14.0` (`pins.json`). Routine checks:
  `pnpm typecheck`, `pnpm lint`, `pnpm check:structure`,
  `pnpm run knip:check:files && pnpm run knip:check:exports`, targeted
  `pnpm exec vp test run <files>`, and `pnpm check:changed` for fast slices;
  add `pnpm build` when manifests, exports, or `dist/` entrypoints change. For
  doc-only edits, inspect `git diff` and validate links.
- **Remote build offload (`colab-build`) & concurrency rules:**
  - Local WSL2 (~11 GiB RAM) is for reading, editing, git, and lightweight
    single-file checks. When `colab-build` is on `PATH` and `buildbox` is active
    (`colab-build status`), offload heavy builds, full `typecheck`, `lint`,
    `knip`, and multi-worker tests to Colab (~50 GiB RAM / 8 vCPU). When offline
    or unavailable, run heavy local checks **serially** (`--maxWorkers 2`).
  - **Coordinator owns the VM lifecycle and `/content/work/Exodus`:** only the
    coordinator or user runs `colab-build up` / `bootstrap` / `down` and syncs
    the canonical integration mirror (`colab-build run -- <cmd>` or
    `colab-build exec -- <cmd>`).
  - **Subagent worktree discipline:** parallel subagents MUST NEVER manage the
    Colab VM lifecycle and MUST NEVER sync into `/content/work/Exodus`. By
    default, subagents edit locally and leave heavy verification to coordinator
    integration; if explicitly authorized to run remote checks, a subagent MUST
    use an isolated workspace (`colab-build run --name exodus-<slice> -- ...`),
    link deps offline (`colab-build ensure-deps exodus-<slice>`), and remove it
    (`colab-build cleanup exodus-<slice>`) before handoff.
  - **Interactive & desktop limits:** use Colab strictly for interactive
    development runs (no anti-idle loops; stop via `colab-build down` when
    idle). Never sync `.env*` or host state (`~/.t3`, `~/.pi`, etc.) to Colab.
    Electron GUI, packaging, and AppArmor checks cannot run on Colab — keep them
    on CI or real desktop hosts and mark `NOT_VERIFIED` otherwise.
- **Real-boundary checks & strict isolation:**
  - Changes across SQLite, orchestration/outbox, Pi runtime, or permission
    boundaries require at least one real-boundary check covering both success
    and denial/revocation/recovery; delete obsolete tests alongside retired
    behavior.
  - Tests use the local programmable model endpoint only — zero paid model
    calls, zero reads/writes/binds against `~/.t3`, `~/.pi`, `~/.codex`,
    `~/.claude`, `.env`, or the user's installed T3 Code. Never `pkill -f` or
    kill by name/path; stop only a spawned PID or a port owner whose
    `/proc/<pid>/cwd` matches this worktree.
- Report exact commands and outcomes; mark unchecked seams `NOT_VERIFIED`.
  Remote push, PR creation, and releases require explicit user authorization.

## Generated paths and CodeGraph

- Not source truth (never edit or import): `dist/`, `build/`, `coverage/`,
  `node_modules/`, `.worktrees/`, `.codegraph/`, `.exodus/`, `.local/`,
  `.repos/`, and `.do-it/{tmp,worklog,generated}/`. Product build and runtime
  never import `.do-it/`.
- Optional CodeGraph: if `.codegraph/` is missing and `codegraph` is on `PATH`,
  run `codegraph init -y --local-only` once before large cross-file tracing
  (skip for small edits or heavy local runs; fall back to `rg` if stale).

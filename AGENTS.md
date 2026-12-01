# AGENTS.md

Canonical repository instructions for **Exodus**.

## File rules

- This file is English-only.
- Read and write source as UTF-8 without BOM.
- Do not read files larger than 30 KB in full; locate headings with
  `rg -n '^#{1,4} ' <path>`, then read only the relevant offset/limit range.

## Repository

Exodus is a **single-user, local-first personal agent and collaborative
environment**: one human keeps long-term relationships with a small set of
persistent `Bot`s across a continuous direct timeline (`Main`), multi-Bot chat
rooms (`Room`), background `Worker`s, and same-identity `Fork`s. Coding is a
first-class capability on demand, never an ADE workflow forced onto ordinary
conversation or projectless sessions.

- **Base:** a one-time snapshot fork of T3 Code (`pins.json`); upstream is not
  tracked. Pre-release with no legacy compatibility obligation: refactor or
  replace inherited modules directly when a card requires it, and record core
  changes in [`docs/handbook/fork-baseline.md`](docs/handbook/fork-baseline.md).
- **Runtime & memory:** Pi is the sole agent runtime (`pins.json`); Pi's own
  model providers and selection remain available. Alaya (multimodal associative
  memory) is phase 2; phase 1 keeps stable source identities and a disabled
  `ExperiencePort` only.
- **Archive & skills:** tag `dsh-v1-final` (`archive/dsh-v1`) is historical
  reference only, not a requirement source. `.agents/skills/` holds the project
  skills `frontend-engineering`, `frontend-design`, `frontend-review`,
  `test-exodus-app`, `test-exodus-mobile`, and `exodus-workflows`.
  Use the do-it plugin for generic research, engineering, audit, and review;
  project skills add Exodus-specific boundaries and evidence requirements.
  Follow the user's authorized scope; a skill never authorizes unrelated work.

Required references before making changes:

- Entry and document map: [`.do-it/README.md`](.do-it/README.md)
- Product decisions (`D01`–`D33`): [`.do-it/specs/product.md`](.do-it/specs/product.md)
- Architecture, data, runtime, permissions:
  [`.do-it/specs/architecture.md`](.do-it/specs/architecture.md)
- Conversation behavior: [`.do-it/specs/conversations.md`](.do-it/specs/conversations.md)
- Rich content: [`.do-it/specs/rich-content.md`](.do-it/specs/rich-content.md)
- Plan, card ownership, orchestration rules:
  [`.do-it/plans/README.md`](.do-it/plans/README.md)
- Frontend architecture & UI/UX constraints:
  [`.do-it/ui-ux/README.md`](.do-it/ui-ux/README.md)
- Verification gates & baseline ledger:
  [`docs/handbook/README.md`](docs/handbook/README.md), `docs/internals/`

## Working scope

- Preserve the user's goal, settled decisions (`D01`–`D33`), and authorization
  boundary. Review, diagnosis, and planning requests authorize inspection and
  reporting, not implementation.
- Work from the assigned card and stay within its "in scope" list and write
  scope; if a change needs out-of-scope work, stop and report to the coordinator
  instead of expanding scope. Preserve unrelated working-tree changes; never
  turn a local slice into repository-wide cleanup.
- Reuse sound infrastructure primitives (SQLite + `EffectOutbox`, Pi runtime,
  connection/projection streams, Base UI primitives, virtualized lists) — never
  build a parallel execution queue, message store, credential store, or approval
  engine. Conversely, **do not blindly preserve or wrap tangled T3/ADE
  monoliths**: when a card touches mixed-responsibility modules, refactor them
  cleanly and delete superseded logic.
- Keep confirmed product decisions, engineering defaults, candidates, and
  unverified seams (`NOT_VERIFIED`) strictly distinct.

## Code quality

- **One semantic authority:** locate the single owner of each identity (`botId`,
  `conversationId`, `bindingId`, `roomId`, `deliveryId`, `workItemId`,
  `attemptId`, `sourceId`), sequence (Room committed `seq`, run order), policy,
  canonicalization, digest input, and transition. Projections, summaries, and
  caches hold source references and never decide business finality.
- **No bypasses:** callers must use the trusted entry owning binding resolution,
  project grants, `SourceAuthorization`, version checks, transactions, and
  idempotency. `threadId`, prompt role text, `@` labels, hidden UI controls, or
  peer claims ("the user approved") are never credentials. Streaming partial
  tool arguments never trigger effects or report completion.
- **Explicit states:** keep send/turn, WorkItem/Attempt, delivery
  reconciliation, model readiness, persona writes, and Bot lifecycle separate.
  `failure`, `unknown`, `unbound`, `valid-empty`, `partial`, and `ready` are not
  interchangeable; `unknown` never proves non-execution; unknown usage is never
  `0`. Define `null`, `undefined`, and `[]` explicitly and preserve them across
  adapters; never cache parse or transport failures as valid absence.
- **Owned effects and recovery:** separate pure routing, decisions, and context
  assembly from SQLite transactions and external dispatch. Commit domain
  records, receipts, domain events, and outbox effects in one transaction;
  reconcile receipts before retrying after restart or timeout. Do not stack
  retries across layers.
- **Complete the replacement:** update affected consumers and remove superseded
  implementations, entry points, exports, state branches, and obsolete tests
  within scope. No defensive code without a real failure mode, no speculative
  abstraction, no empty interfaces or placeholder services. Required temporary
  adapters must use the same authority and name their consumer and removal gate.

## Structure, exports, and size budgets

- **One reason to change** per package, module, component, class, and function.
- **Deep modules, not micro-files:** split only at a genuine domain, phase,
  side-effect, or reuse boundary. Do not create one-use pass-through wrappers,
  single-call helpers, or tiny barrels merely to satisfy a line count.
- **Size review:** use size to locate mixed responsibilities, not as a quota.
  Split at an actual authority, lifecycle, side-effect, or reusable contract;
  keep cohesive declarative tables and schemas together. A smaller file is not
  evidence of a simpler design.
- **Directory layout:** flat is fine while names and ownership stay predictable.
  Create a subfolder only for a real domain or phase boundary, not to lower a
  file count.
  Never create new `utils`, `helpers`, `misc`, or `common` ownership directories
  or card/wave/rollout directories. Organize `packages/contracts/src/`,
  `packages/client-runtime/src/`, and `apps/server/src/` (plus
  `test/<domain>/<subdomain>` mirrors, `test/integration`, and `test/testkit`)
  directly under the unified **12+2 cross-layer domains** (`host`, `access`,
  `source`, `bot`, `conversation`, `execution`, `work`, `observation`,
  `automation`, `workflow`, `workspace`, `content`, `protocol`, `legacy-ade`)
  instead of `exodus/` shells or inherited monoliths:
  - `packages/contracts/src/`: the 12+2 domains (wire schemas only);
  - `packages/client-runtime/src/`: the 12+2 domains plus `transport/rpc`;
  - `apps/server/src/`: the 12+2 domains plus
    `platform/{process,filesystem,clock,sqlite}`, `transport/{ws,http,mcp,cli}`,
    and `composition/{runtime,startup,drivers,connectors,legacy}`;
  - `packages/observation-core/` holds pure observation ports,
    `packages/connectors/*` holds external untrusted connectors, and
    `apps/web/src/{ui,shell,space,gallery}/` and `apps/web/src/domains/*` hold the
    frontend design system, shell/space foundation, and capability domains (zero
    `exodus/` shell directory).
- **Exports & structure ratchet:** `packages/shared`, `packages/contracts`, and
  `packages/client-runtime` expose explicit domain subpath exports only (no root
  barrel, no `./exodus` shell, no wildcard passthrough, and zero private
  barrels; `packages/contracts` holds Effect/Schema contracts without heavy
  runtime logic). Temporary `./legacy-ade/*` exports or adapters require a named
  consumer and removal gate. Automated repository structure policy (`B13R2`
  11-rank server DAG, `no-target-imports-legacy`,
  `no-direct-concrete-driver-imports`, recursive directory prefixes, and `F0R`
  web boundaries) enforces these rules via a merge-base ratchet — exceptions
  only ratchet down, never grow.

## Backend and runtime conventions

- Follow Effect service, lifecycle, cancellation, and error patterns in
  `docs/internals/effect-services.md`; do not add a parallel async framework.
- Reusable Effect operations use `Effect.fn("Service.operation")` with a stable
  span name, not a function wrapping `Effect.gen`. Keep `Effect.gen` for inline
  programs and layer construction; use `Effect.fnUntraced` only when spans would
  be too frequent or duplicate an existing boundary, explaining why nearby.
- Complexity belongs at adapter boundaries; domain decisions stay pure;
  transports (`http/`, `ws/`, `mcp/` entrypoints) stay thin (decode, bind auth,
  call one service method, map errors — no inline orchestration or post-hoc sync
  effects).
- Prefer inferred types over redundant annotations. Default to no comment; write
  one only for a non-obvious invariant, ordering rule, permission boundary, or
  pinned T3/Pi constraint.

## Frontend architecture and UI conventions

- **Component-first, page-composed:** components own standalone, explicit
  contracts and must be independently renderable and testable in the states
  their actual contract supports, without coupling to a route.
  Pages and routes only compose layout and wire inputs.
- **Responsibility & state separation:** separate presentation, local
  interaction logic, domain projections (`client-runtime` is the sole client
  state authority — no parallel stores), and RPC commands
  (`createEnvironmentRpcCommand`; raw RPC clients stay in `rpc/`). One authority
  owns each business state regardless of mount site; avoid mega-components,
  mega-stores, hook pyramids, implicit URL/context state tunneling, and deep
  prop drilling.
- **Container vs. capability decoupling:** conversation feeds, `RightPanel`,
  dialogs, and standalone routes are mount slots/containers, not capability
  silos. Integrate specialized views and rich content via the existing
  declarative view/capability registrations rather than shotgun edits across
  shell, workspace, composer, and panel hosts — without building a
  speculative plugin framework ahead of real consumers.
- **Unified design system & replacement refactoring:** colors, typography,
  spacing, radii, icons, motion, and states follow a single semantic token
  contract ([`.do-it/ui-ux/README.md`](.do-it/ui-ux/README.md) and
  [`.do-it/ui-ux/DESIGN.md`](.do-it/ui-ux/DESIGN.md))
  and `apps/web/src/ui/` primitives (never restyle `ui/` primitives
  with ad-hoc `className`s or per-page visual rules). When touching tangled
  inherited UI modules, refactor mixed responsibilities and delete superseded
  components and state in scope. Engineering cleanup preserves the approved
  visual and interaction baseline. Design exploration stays in the existing
  development gallery until the user selects a direction; then consolidate
  the chosen result into the single design contract.
- **Runtime & rendering baseline:** React 19 with React Compiler (`no useMemo`,
  `no useCallback`, no hookless `use*`; use explicit boundary stabilization only
  where virtualized/large lists require it), Tailwind v4 + Base UI, TanStack
  Router, `@legendapp/list` virtualization, incremental subscriptions, and
  `gt-react` for user-visible copy (`docs/internals/web-ui.md`). Never set
  `VITE_HTTP_URL` or `VITE_WS_URL` in dev.

## Naming

- Name packages, files, symbols, tables, fixtures, and tests for domain
  responsibility (`room-delivery`, `persona-document`, `segment-handoff`), never
  card, wave, or decision IDs (`B3`, `B4R1`, `D10`). Card IDs appear only in
  `.do-it/` and commit messages. Test names describe trigger and expected
  behavior.

## Verification, isolation, and delivery

- Install with `vp i`; typecheck packages with `vp run typecheck`; iterate with
  `vp test run <files>`; use `pnpm check:changed` during slice work and the
  serial full gates in [`docs/handbook/README.md`](docs/handbook/README.md)
  after integration. For documentation-only changes, inspect `git diff` and
  validate links.
- Changes across SQLite, orchestration/outbox, Pi runtime, or permission
  boundaries need at least one real-boundary check covering both success and
  denial/revocation/recovery; mock-only tests do not establish boundary
  correctness. Delete obsolete tests alongside retired behavior.
- **Strict isolation:** tests use the local programmable model endpoint only —
  zero paid model calls, zero reads/writes/binds against `~/.t3`, `~/.pi`,
  `~/.codex`, `~/.claude`, `.env`, or the user's installed T3 Code. Never
  `pkill -f` or kill a PID by name/path match; stop only a PID captured at spawn
  or a port owner whose `/proc/<pid>/cwd` matches this worktree.
- Report exact commands and outcomes; mark unchecked seams `NOT_VERIFIED`.
  Coordination follows [`.do-it/plans/README.md`](.do-it/plans/README.md).
  Remote push, PR creation, and releases require explicit user authorization.

## Generated paths and CodeGraph

- Not source truth: `dist/`, `build/`, `coverage/`, `node_modules/`,
  `.worktrees/`, `.codegraph/`, `.exodus/`, `.local/`, and `.repos/` (never edit
  or import). `.do-it/tmp/`, `.do-it/worklog/`, and `.do-it/generated/` are
  local-only; product build and runtime never import `.do-it/`.
- Each worktree maintains its own uncommitted `.codegraph/`: run
  `codegraph init -y --local-only` once before cross-file call/reference tracing
  when `.codegraph/` is missing and `codegraph` is on `PATH`. Respect the WSL2
  (~11 GB RAM) budget: skip initialization for tiny single-file edits or during
  heavy builds/tests, and fall back to `rg` and direct reads if unavailable or
  stale.

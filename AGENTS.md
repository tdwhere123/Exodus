# AGENTS.md

Canonical repository instructions for **Exodus**.

## File rules

- This file is English-only.
- Read and write source as UTF-8 without BOM.
- Do not read files larger than 30 KB in full; locate headings with
  `rg -n '^#{1,4} ' <path>`, then read only the relevant offset/limit range.

## Repository

Exodus is a **single-user, local-first personal agent**: one human keeps
long-term relationships with a small set of persistent `Bot`s across a
continuous direct timeline (`Main`), multi-Bot chat rooms (`Room`), background
`Worker`s, and same-identity `Fork`s. Ordinary conversation is never forced
into task, plan, or review workflows.

- **Base:** a one-time snapshot fork of T3 Code
  `pingdotgg/t3code@b9c310971001a4b0ca3010ddb13af4d028c60acc`. Upstream is not
  tracked; T3 core may be modified directly when a card requires it, and every
  core change is recorded in `docs/handbook/fork-baseline.md`.
- **Runtime:** After B1, Pi is the only agent runtime. Pi's own model providers
  and model selection remain available.
- **Memory:** Alaya (long-term memory) is phase 2. Phase 1 keeps stable source
  identities and a disabled `ExperiencePort` only.
- **Archive:** the last DSH implementation is tag `dsh-v1-final` (branch
  `archive/dsh-v1`). It is not a requirement source.
- **Frontend skills:** `design-taste-frontend`, `redesign-skill`, and
  `soft-skill` under `.agents/skills/` apply only after F0 design approval.
  Stale DSH Client and deleted DSH UI-spec references were removed in B0.

Required references before making changes:

- Entry and document map: [`.do-it/README.md`](.do-it/README.md)
- Product decisions: [`.do-it/specs/product.md`](.do-it/specs/product.md)
- Architecture, data, runtime, permissions:
  [`.do-it/specs/architecture.md`](.do-it/specs/architecture.md)
- Conversation behavior: [`.do-it/specs/conversations.md`](.do-it/specs/conversations.md)
- Rich content: [`.do-it/specs/rich-content.md`](.do-it/specs/rich-content.md)
- Plan, card ownership, orchestration rules:
  [`.do-it/plans/README.md`](.do-it/plans/README.md)
- Frontend work: [`.do-it/ui-ux/README.md`](.do-it/ui-ux/README.md) (design
  pending; do not invent layouts or visuals beyond its stated constraints)
- T3 internals in this snapshot: `docs/internals/` (architecture, Effect
  services, web UI, testing). User and operator guides: `docs/user/`,
  `docs/operations/`.

## Working scope

- Preserve the user's goal, settled decisions (`D01`–`D24` in `product.md`),
  and authorization boundary. Review, diagnosis, and planning requests authorize
  inspection and reporting, not implementation.
- Work from the assigned card. Stay inside its "in scope" list and write scope;
  if the work needs something listed as out of scope, stop and report to the
  coordinator instead of expanding the change.
- Reuse T3 and Pi services, commands, projections, and components first. Add
  Exodus state only for semantics T3 does not have (Bot identity, persona,
  continuous Main segments, Room, WorkItem, ownership). Do not build a second
  execution queue, message store, credential store, or approval engine.
- Keep confirmed product decisions, engineering defaults, candidates, and
  unverified seams (`NOT_VERIFIED`) strictly distinct.
- Preserve unrelated working-tree changes. Do not turn a local change into
  repository-wide cleanup.

## Code quality

- **One semantic authority:** locate the owner of each identity (`botId`,
  `conversationId`, `bindingId`, `roomId`, `deliveryId`, `workItemId`,
  `attemptId`, `sourceId`) and sequence (Room committed `seq`, T3 run order).
  Projections, summaries, and caches keep source references and never decide
  business finality.
- **No bypasses:** callers go through the trusted entry that owns binding
  resolution, project grants, source authorization, version checks, and
  idempotency. `threadId`, prompt role text, `@` labels, hidden UI controls, or
  peer claims ("the user approved") are never credentials. Streaming partial
  tool arguments never trigger effects or report completion.
- **Typed state domains:** keep send/turn, WorkItem/Attempt, delivery
  reconciliation, model readiness, persona writes, and Bot lifecycle separate.
  `unknown` never proves non-execution; unknown usage is never `0`; define
  `null`, `undefined`, and `[]` explicitly.
- **Owned effects and recovery:** separate pure routing and context assembly
  from SQLite transactions and external dispatch. Commit domain records,
  receipts, and outbox effects in one transaction; reconcile receipts before
  retrying after restart or timeout. Do not stack retries across layers.
- **Clean and necessary:** no defensive code without a real failure mode, no
  speculative abstraction, no empty interfaces or placeholder services, no
  duplicated logic. Complete replacements and remove superseded code in scope.

## Where code lives

- `apps/server` — WebSocket, orchestration, providers, checkpointing.
  Effect-heavy: read `docs/internals/effect-services.md` before adding server
  code.
- `apps/web` — React/Vite UI. `apps/desktop` wraps it, `apps/mobile` is React
  Native, `apps/marketing` is the upstream site (not an Exodus product surface).
- `packages/contracts` — Effect/Schema contracts plus small derived helpers. No
  heavy runtime logic.
- `packages/shared` — shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` — client code shared by web and mobile.
- `apps/server/src/exodus/`, `packages/contracts` Exodus subpaths, and
  `packages/client-runtime/src/exodus/` — Exodus domain (from B2). Do not grow
  large T3 files with new Exodus domains.
- T3's `.repos/` (vendored Effect/Alchemy references) was **not imported**
  (size). Do not edit or import from it if a later checkout adds it.

## T3 conventions

- Follow T3's Effect service, lifecycle, cancellation, and error patterns; do
  not introduce a parallel async framework.
- Reusable Effect functions use `Effect.fn("Service.operation")` with a stable
  span name, not a function wrapping `Effect.gen`. Keep `Effect.gen` for inline
  programs and layer construction. Use `Effect.fnUntraced` only when spans
  would be too frequent or duplicate an existing tracing boundary; explain that
  choice nearby.
- Complexity belongs at the adapter boundary. Orchestration stays pure, UI
  stays dumb. Server features are services; transports stay thin.
- Client mutations use `createEnvironmentRpcCommand`. Keep raw RPC clients
  inside `rpc/`.
- Web: React 19 with React Compiler (no `useMemo`, `useCallback`, or hookless
  `use*` functions), Tailwind v4 with Base UI, TanStack Router, client-runtime
  projections as the only state source, `gt-react` for all user-visible copy.
  `apps/web/src/components/ui` exports own their look; do not restyle one with
  `className`. See `docs/internals/web-ui.md`.
- Inferred types over annotations. Default to no comment. Write one only for a
  constraint, an external quirk, or an invariant the code cannot show.
- Install with `vp i`. Typecheck with `vp run typecheck` (caches per package;
  each package runs `effect-tsgo tsrs --noEmit`). Iterate with
  `vp test run <files>`. `pnpm check:changed` runs the fast changed-file
  checks (format, lint, knip, affected typecheck and tests). Full
  `build` / `typecheck` / `lint` / `test` gates are defined in
  `docs/handbook/README.md` and run after integration.
- Never `pkill -f` or kill a PID found by matching a name or worktree path.
  Stop only a PID captured at spawn, or the owner of a port after confirming
  `/proc/<pid>/cwd` is this worktree.
- Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev.

## Naming and comments

- Name packages, files, symbols, tables, fixtures, and tests for domain
  responsibility (`room-delivery`, `persona-document`, `segment-handoff`), never
  card or decision IDs (`B3`, `D10`). Card IDs appear only in `.do-it/` and
  commit messages.
- Comments explain non-obvious reasons, invariants, ordering, permission
  boundaries, and pinned T3/Pi constraints. Test names describe trigger and
  expected behavior.

## Structure and size budgets

- One reason to change per module, class, and function. Split at a domain,
  phase, side-effect, or reuse boundary, not to satisfy a line count.
- New source files target `<500` lines; at `800+` split before adding behavior.
  Functions target `<50` lines; review at `80+`. Existing large T3 files are
  modified in place when a card requires it; do not grow them with new Exodus
  domains — put those under `apps/server/src/exodus/` and siblings.
- No `utils`, `helpers`, `misc`, or `common` ownership directories. Package
  barrels expose intended public contracts only.

## Verification and delivery

- For code changes, implementers run typecheck and lint for affected packages
  and the card's targeted tests in their worktrees. After integration, the full
  verification gate runs the commands B0 defines in `docs/handbook/README.md`.
  For documentation-only changes, inspect `git diff` and validate links.
- Changes across SQLite, T3 orchestration/effects, Pi runtime, or permission
  boundaries need at least one check through the real boundary covering both
  success and denial/revocation/recovery. Mock-only tests do not establish
  boundary correctness.
- Tests are provider-free and user-data-free: Pi talks to the repository's
  local programmable test endpoint; never call paid models; never read `~/.t3`,
  `~/.pi`, `~/.codex`, `~/.claude`, or `.env` secrets. Do not seed a database
  from the user's installed T3 Code.
- Never read, write, or bind the data directories, ports, or services of the
  user's installed T3 Code.
- Report exact commands and outcomes; mark unchecked seams `NOT_VERIFIED`.
- Orchestration (roles, models, review tiers, integration, gates) follows
  [`.do-it/plans/README.md` §4](.do-it/plans/README.md#4-编排规则). Remote
  push, PR creation, and releases require explicit user authorization.

## Generated and local paths

Not source truth: `dist/`, `build/`, `coverage/`, `node_modules/`,
`.worktrees/`, `.codegraph/`, local data directories. `.do-it/tmp/`,
`.do-it/worklog/`, `.do-it/generated/` are local-only. Product build and
runtime never depend on `.do-it/`.

## CodeGraph

Each worktree needs its own isolated index; never borrow another tree's
`.codegraph/` and never commit `.codegraph/`.

- At the start of a worktree task that traces cross-file call chains, reverse
  dependencies, or symbol references (implementation or review), check whether
  `.codegraph/` exists in the current worktree. If it is missing and
  `codegraph` is available on `PATH`, run `codegraph init -y --local-only` once
  before querying CodeGraph (`--local-only` keeps `.codegraph/` out of git).
- Respect the WSL2 (~11 GB RAM) memory budget: skip initialization for tiny
  single-file edits or while heavy builds/tests are running, and fall back to
  `rg` and direct file reads if `codegraph` is unavailable or flags stale or
  pending sync.

# AGENTS.md

Canonical repository instructions for **Exodus**.

## File rules

- This file is English-only.
- Read and write source as UTF-8 without BOM.
- Do not read files larger than 30 KB in full; use targeted reads or `rg`.
  Follow each card's section/interface references: locate headings with
  `rg -n '^#{1,4} ' <path>`, then read only the relevant offset/limit range.

## Repository

Exodus is a **local-first personal multi-Bot workspace** built on **DeepSeek
Harness (`DSH`)** and **Alaya** (`@do-soul/alaya-*`). Users maintain long-term
relationships with a small set of persistent `Bot`s across continuous direct
chat (`Main`), multi-Bot `Room` collaboration, and background work (`Worker` /
`Fork`) without forcing ordinary conversation into programming-style task,
plan, or review workflows.

- `DSH` owns the Agent Loop, provider/model catalog, credentials, tools
  (`Native` and `PTC`), native `Session` transcripts and events (`Main`,
  `Fork`, `Worker`), `Session Controller` / `Inbox` queueing, native sandbox
  permissions (`Workspace Write` + `ask` default), Skill discovery, Gateway /
  Remote transport, and base Client UI / Conversation / Slots.
- `Exodus` (DSH Client UI adaptation + DSH Host / `Cordis` plugins + shared
  typed contracts) owns persistent `Bot` identity and defaults, `Room`
  membership / `Coordinator` / committed shared timeline (`seq`), cross-session
  `WorkItem` and `Attempt` linkage, `SessionBinding`, minimal `Outbox` /
  `Delivery` durability where multi-recipient or cross-session recovery
  requires it, trusted principal/audience authorization, and UI projections.
- `Alaya` independently owns durable sources, long-term memory objects,
  evidence governance, semantic indexing, relations, and recall. Exodus maps
  trusted principals, source authorship, audience grants, bounded delegation,
  and revocation at the Host boundary without reimplementing memory algorithms.

Required local references before making changes:

- Specification index: [`.do-it/specs/README.md`](.do-it/specs/README.md)
  ([`overview.md`](.do-it/specs/overview.md),
  [`core-architecture.md`](.do-it/specs/core-architecture.md),
  [`alaya-memory-and-source-contract.md`](.do-it/specs/alaya-memory-and-source-contract.md))
- UI/UX and visual contracts (for frontend/Slot work):
  [`.do-it/ui-ux/README.md`](.do-it/ui-ux/README.md)
- Active execution plan and card ownership:
  [`.do-it/plans/README.md`](.do-it/plans/README.md)

Once `docs/handbook/` is initialized in `E00`, keep stable code-level
invariants synchronized there without creating a second source of truth.
Historical commits prior to `5c4fd02` (retired Pi/Electron implementation) are
not current requirements.

## Working scope

- Preserve the user's goal, settled decisions, and authorization boundary.
  Review, diagnosis, and planning requests authorize inspection and reporting,
  not implementation.
- Frontend and backend develop in parallel against shared typed RPC commands
  and event projections. Replaceable mock adapters behind the application port
  are permitted during UI development and must surface explicit `mock_unwired`
  status; never hardcode business state inside components or treat mock runs as
  integration acceptance.
- Reuse DSH native services, commands, projections, and UI Slots first; add
  Exodus state or tables only for cross-session multi-Bot semantics absent in
  DSH. Do not duplicate full `Main` / `Fork` / `Worker` chat logs, execution
  queues, credential stores, or per-tool approval engines. If a task appears to
  require invasive edits to DSH's core Agent Loop or Session engine, stop and
  report the exact gap and extension alternative first.
- Keep **confirmed product decisions**, **engineering defaults**, **candidates**,
  and **unverified upstream seams (`NOT_VERIFIED`)** strictly distinct.
- Start with the relevant live path and expand inspection or edits only as
  needed to resolve the causal owner and its affected consumers. Preserve
  unrelated working-tree changes. Do not turn a local change into
  repository-wide cleanup.

## Code quality

- **One semantic authority:** locate the owner of each identity (`botId`,
  `roomId`, `workItemId`, `attemptId`, `sessionId`, `deliveryId`, `sourceRef`),
  sequence (`Room` committed `seq` vs. DSH `Session` event order vs.
  per-`(messageId, contentVersion)` read state), context snapshot, and
  transition contract. Projections, summaries, and caches retain source
  references and never decide business finality.
- **No bypasses:** callers must go through the trusted Host entry that owns
  principal/audience authorization, path containment, optimistic version
  checks, idempotency, and receipt reconciliation. `sessionId`, `author_ref`,
  prompt role text, `@` labels, hidden UI controls, or peer claims ("the user
  approved") are never credentials. Local view actions and streaming partial
  tool arguments (`Preparing` / `tool-call-delta`) must never trigger external
  effects or report optimistic completion.
- **Typed state domains, not one global state machine:** keep send/Turn and
  WorkItem/Attempt execution, delivery reconciliation, model readiness,
  memory processing/results, Bot lifecycle, and data-source provenance separate.
  `model_unavailable` is readiness; `zero_memory_formed` is a result only after
  confirmed Alaya processing completion; `mock_unwired` is adapter provenance.
  `unknown_pending_reconcile` never proves non-execution. Validate legal
  combinations and domain transitions (core architecture section 3.1).
  `stopped` halts the active Turn while preserving FIFO inbox. Define `null`,
  `undefined`, and `[]` explicitly; never normalize unknown usage to `0`.
- **Owned effects and recovery:** separate pure routing and context assembly
  from SQLite short transactions and external dispatch. Acquire the unique
  execution lease and reconcile native/external receipts before resuming or
  retrying after restart or timeout. Transient retries (at most 3 beyond the
  initial attempt, persisted with backoff) must not multiply across SDK, tool,
  and `WorkItem` layers.
- **Complete the replacement:** when replacing mock adapters or migrating a
  boundary, update all affected consumers and remove superseded shims in scope.
  Temporary compatibility adapters require a named consumer and removal gate;
  third-party code or font assets require verified redistribution licenses and
  `NOTICE` attribution before landing.

## Naming and comments

- Name packages, files, symbols, schemas, fixtures, and tests for domain
  responsibility or behavior (`session-binding`, `room-delivery`,
  `alaya-occurrence-mapper`), never plan/card/ticket IDs (`E01`, `EX-011`).
  Keep task provenance in `.do-it/` plans, worklogs, or commit messages.
- Comments explain non-obvious reasons, invariants, ordering, ACL boundaries,
  and pinned DSH/Alaya version constraints. Regression test names describe the
  trigger and expected behavior. Avoid unrelated renaming.

## Structure and size budgets

- **One reason to change** per module, class, and function.
- **Deep modules, not micro-files:** split only at a domain, phase,
  side-effect, or reuse boundary. Do not create one-use pass-through wrappers,
  single-call helpers, or tiny barrels merely to satisfy a line count.
- **Size budgets:** source files target `<500` lines; at `500+` explain
  cohesion, and at `800+` split before adding behavior. Functions target `<50`
  lines; review at `80+`, and split mixed decisions/effects before extending at
  `120+`. Do not split cohesive declarative tables merely for size.
- **Layout:** flat is fine when names and ownership remain predictable. At
  roughly **10–12** sibling modules, review the directory; create a subfolder
  only for a real domain or lifecycle boundary. Do not create `utils`,
  `helpers`, `misc`, or `common` ownership directories.
- **Exports:** package-root barrels expose intended public contracts only;
  avoid internal barrel chains that hide ownership or create cycles.

## Verification and delivery

- Pin exact `DSH` and `Alaya` versions/commits for reproducible builds;
  historical read-only source clues are not proof of live compatibility.
- For code changes, `build`, `typecheck`, structure/lint checks, and targeted
  tests must pass before claiming completion. For documentation-only changes,
  inspect `git diff` and validate links and cross-references.
- When changing behavior across SQLite, `Cordis` plugin lifecycle, DSH
  `Session Controller` / Gateway / Slots, Alaya IPC/MCP, external transcript
  import/redaction, or rich-UI validation boundaries, run at least one check
  through the real affected boundary covering both success and denial/
  revocation/recovery; mock-only tests do not establish boundary correctness.
- Repository tests must remain **provider-free** and **user-data-free** by
  default: zero external model calls, zero reads of real `~/.codex`,
  `~/.claude`, or `.env` secrets. Report exact commands and outcomes; mark
  unchecked upstream seams `NOT_VERIFIED` with what remains missing.
- Local verification is the default. Independent parallel write streams use
  isolated `.worktrees/` checkouts and deliver verified commits integrated by
  the coordinator. Delegate full-suite verification (`pnpm build` and confined
  `TMPDIR=/tmp pnpm check`) to a verification/test subagent once changes are
  integrated and targeted checks pass, rather than running repeated full-suite
  checks directly in the coordinator turn. Remote push, PR creation, release,
  and paid provider runs follow explicit user authorization within scope.

## Architecture

Domain rules belong to [`.do-it/specs/core-architecture.md`](.do-it/specs/core-architecture.md)
and [`.do-it/specs/alaya-memory-and-source-contract.md`](.do-it/specs/alaya-memory-and-source-contract.md):

- One DSH `Session` writes at most one active `Turn` at a time; `Main`,
  per-`Room` member (`roomId + botId`), `Fork`, and `Worker` run on separate
  `SessionBinding`s with no global `Bot` lock.
- Public ephemeral `Worker` sessions are fresh per run, read-only in UI, carry
  **no** Alaya tools or long-term memory by default, and discover global + real
  `cwd` project Skills; same-identity `Fork` preserves `botId` from a closed
  cut-point only when the user asks the `Bot` itself to execute.
- Send acceptance freezes message revision, target bindings, `Coordinator` role
  version, `Provider` / `Model` / `Effort`, and `cwd` + file reference
  versions; `claim`, source reads, and publication re-verify live permissions.
- `Room` recall and context injection enforce `(Bot readable) ∩ (Room
  deliverable)` at one provider-boundary context assembly seam; revocation and
  member removal also gate next-request replay of affected old `Session`
  history. Default "Delete Bot" archives; permanent delete purges exclusive
  private data while preserving user-owned imported sources and shared `Room`
  history under an irreversible `"Deleted"` author tombstone.

## Commands and environment

Workspace scripts, engines, and package-manager pins are established in `E00`
(`package.json`); once set, do not lower engine requirements to fit a stale
host environment.

## Generated and local paths

Do not treat as source truth: `dist/`, `build/`, `var/`, `data/`, `coverage/`,
`node_modules/`, `.worktrees/`, `.codegraph/`.

Keep `.do-it/specs/`, `.do-it/ui-ux/`, and `.do-it/plans/` (including completed
cards) versioned so independent worktrees share the same contracts. Ignore only
local temporary records and generated artifacts, such as `.do-it/worklog/`,
`.do-it/tmp/`, and `.do-it/generated/`; preserve existing tracked historical
records. Product build and runtime tests must never depend on `.do-it/`.

## CodeGraph

Each worktree needs its own index: run `codegraph init -i` there before relying
on CodeGraph; never borrow another tree's `.codegraph/`. If no index exists or
a response flags stale or pending sync, use normal search and read files
directly.

# Pi coding capability compatibility (CodingProfile)

## Sources / versions / licenses

| Surface | Package | Version | License | Role in Exodus V1 |
| --- | --- | --- | --- | --- |
| Durable runtime | `@earendil-works/pi-durable` | **1.4.0** (locked; see `docs/upstream-lock.md`) | MIT | Sole Conversation/Task/Harness execution chain |
| Durable coding tools | `@earendil-works/pi-durable/tools` `createCodingTools` | same | MIT | `read` / `write` / `edit` / `bash` via ExecutionEnv |
| Coding Agent (reference) | `@earendil-works/pi-coding-agent` | 1.4.0 inspected | MIT | **Not** mounted in V1 production chain |
| Exodus search primitives | `@exodus/workspace-search` | workspace | MIT (repo) | Pure grep/find/ls with pluggable FsOps |
| Exodus adapter | `apps/runtime/src/pi/coding/**` | this tree | repo | CodingProfile Extension + context priority + budget hooks |

Pi import confinement (EX-052): only `apps/runtime/src/pi/**` may import Pi packages. `@exodus/workspace-search` has **no** Pi dependency.

## What Durable already provides

`createCodingTools()` installs `read`, `write`, `edit`, `bash`. Each call uses `api.env` (Exodus wires `SecureLocalExecutionEnv`: path gate + process group + scrub; `isolationLevel=degraded` on Linux V1 — not a full kernel sandbox; cwd ≠ sandbox).

## What Coding Agent has that Durable does not

From `@earendil-works/pi-coding-agent@1.4.0` (MIT), inspected offline:

- Structured `grep` / `find` / `ls` tools (default ops use local fs + ripgrep/fd where available)
- `AGENTS.md` / `AGENTS.override.md` project context loading (ancestor walk)
- Skills + prompt-template resource loader + CLI/TUI + `AgentSession` / `SessionManager` / `pi --mode rpc`

## What we reuse vs reject (V1)

| Capability | Decision | Rationale |
| --- | --- | --- |
| Durable `read/write/edit/bash` | **Reuse** via `createCodingTools` inside CodingProfile | Already Env-gated; no fork of mutation tools |
| Structured `grep/find/ls` | **Reimplement** in `@exodus/workspace-search` + Durable `defineTool` adapters | Measured benefit: no shell metacharacter execution; structured counts; same path gate. Does **not** import coding-agent tools or AgentSession |
| AGENTS.md priority | **Reimplement** rules in `context-priority.ts` | Filename priority + root→cwd walk; path must stay in `allowedRoots` |
| Skills | **Reuse EX-027** loader; CodingProfile only advertises enabled skills | Skills = instructions/materials ≠ permissions; still 012-gated |
| Prompt templates | **Load** direct `.md` under allowed `promptRoots` | Names/descriptions as sections; no second command router |
| AgentSession / SessionManager / `pi --mode rpc` | **Reject for V1 production** | Would add a second loop/storage; EX-052/053 hard ban |
| Coding-agent CLI/TUI/RPC entry | **Reject** | Eval isolation ≠ production mount |

## CodingProfile tool / resource manifest

Extension name: `exodus.coding-profile`

**Tools (selected):** `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`

**System section order:** `exodus_identity` → `project_agents` → `skill_ads` → `prompt_templates`

**AGENTS filename priority (per directory):** `AGENTS.override.md` > `AGENTS.md` > `AGENTS.MD`

**Budget hooks:** optional `maxToolCalls` / `maxCallsPerTool` on the profile (soft). Does **not** replace Policy admission (EX-012).

## Security wiring

- New tools must pass **012 × 013**: Policy `authorizeToolInvocation` / `runAuthorizedTool` for admission; ExecutionEnv path gate for filesystem.
- Search tools resolve paths through `env.fileInfo` / `listDir` / `readTextFile` (SecureLocalExecutionEnv).
- Resources outside `allowedRoots` fail closed (`assertPathInsideAllowedRoots`).
- isolationLevel remains **degraded** unless a later card upgrades the probe; do not claim full sandbox.

## Quality eval

- Offline contract: `scripts/eval-coding-quality.mjs` (default) + focused unit tests under `apps/runtime/src/pi/coding/**` and `packages/workspace-search`.
- Live model comparison vs Pi Coding Agent requires user-authorized budget. Without it, mark **`live-unverified`** — do not invent pass rates / token / latency numbers.

## Provenance note

Search tool **behavior** (names, schemas, “prefer structured search”) is informed by the MIT coding-agent implementations. Source was inspected from the published npm tarball; **no** AgentSession/SessionManager/rpc code was copied into the production tree. Pure algorithms live in `@exodus/workspace-search` under the Exodus repository license with this attribution.

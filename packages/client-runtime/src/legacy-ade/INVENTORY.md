# client-runtime `legacy-ade` inventory

Temporary ADE leftovers exported only through the five `./legacy-ade/*` subpaths
in `packages/client-runtime/package.json`. Target domains (`host`, `access`,
`source`, `bot`, `conversation`, `execution`, `work`, `observation`,
`automation`, `workflow`, `workspace`, `content`, `protocol`) do not import
this tree. The only `legacy-ade` imports under `packages/client-runtime/src/`
are `@exodus/contracts/legacy-ade` inside these modules.

## Subpaths

| Subpath | Owns | Live consumers | Removal gate |
| --- | --- | --- | --- |
| `./legacy-ade/pr-watch` | Thread pull-request watch compatibility (`threadPullRequestLinkMode`, `canStartThreadPullRequestWatch`, visible linked-thread helpers) | `apps/mobile` pull-request and issue surfaces; pre-`F1i` `apps/web` Command Palette, PR/issue thread links, PR watch panel | `F1i` deletes the inherited ADE web shell. `B17` retires the native coding-thread leftover after that. |
| `./legacy-ade/scheduled-tasks` | Scheduled-task timezone, webhook address, worktree base-ref helpers | `apps/mobile` settings scheduled-task routes; pre-`F1i` `apps/web` scheduled-task settings | Same: `F1i` then `B17`. |
| `./legacy-ade/thread-controls` | Native thread commands, lifecycle, title, undo, visits, activity announcement, orchestration atoms | `apps/mobile` composer, thread detail, home actions, outbox; pre-`F1i` `apps/web` ChatView, composer send, undo, visits, activity | Same: `F1i` then `B17`. |
| `./legacy-ade/thread-shell` | Archived threads, families, older-settled shelf, inbox/settled sort, search, tag filter, shell presentation | `apps/mobile` home/archive/thread list; pre-`F1i` `apps/web` Sidebar, Command Palette, older-settled shelf, thread notifications | Same: `F1i` then `B17`. |
| `./legacy-ade/thread-ui` | Side-thread presentation, composer thread items, prompt links, thread-reference copy targets | `apps/mobile` composer, hardware keyboard, prompt links; pre-`F1i` `apps/web` ChatView, side chat, prompt links, chip copy | Same: `F1i` then `B17`. |

`apps/desktop` has no `./legacy-ade/*` imports.

## Isolation

- Target-domain modules under `packages/client-runtime/src/` import none of
  `@exodus/client-runtime/legacy-ade/*` and none of relative `legacy-ade/`
  paths.
- `execution/engine/projection/threads.ts` does not re-export thread-shell or
  thread-controls symbols. Consumers import those from the subpaths above.
- Project create/update/delete dispatch lives in `workspace/project/` and is
  exported from `@exodus/client-runtime/workspace`.

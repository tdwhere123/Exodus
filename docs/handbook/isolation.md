# Test isolation

`pnpm test` always re-execs through `packages/test-isolation/src/run.ts`.
That public launcher **always** creates a `bwrap` sandbox. Inherited env
is not authority to skip confinement. `inner.ts` is the in-sandbox entry,
not a public launcher; its probes are not a substitute for `run.ts`.

`pnpm check:isolation-guard` runs outside the sandbox and proves the
public launcher, staging filter, host-owned canaries, pid-1 `bwrap`
check, child exit status, and sandbox cleanup. It does not claim that a
caller who invokes `inner.ts` with a dead canary is confined.

## Confinement

- new user, network, and PID namespaces, with a fresh `--proc /proc`
- no wholesale bind of `/` and no bind of the host home or worktree
- `/home` is tmpfs; the Node executable is bind-mounted only when it is
  not already under `/usr` or `/bin`, and never as a home-wide prefix
- a filtered snapshot of `packages/`, `node_modules/`, `scripts/`, the acquired
  browser binary directory `.cache/browser/`, and root manifests
  is copied into the sandbox (`.codex`/`.claude` names, every basename
  starting with `.env`, sockets, and escaping symlinks omitted; those
  files are not read)
- environment is cleared to an allowlist
- the host process listens on owned `127.0.0.1:<ephemeral>` and a host
  Unix socket that is **not** mounted; in-sandbox connects to those
  canaries must fail
- in-sandbox owned loopback `127.0.0.1` with an ephemeral port must succeed
- sandbox directories are deleted after the run unless
  `EXODUS_KEEP_ISOLATION_EVIDENCE=1`

The source build uses the same cleared-env/network/PID sandbox and probes, but
mounts only **disposable build copies** at `/build`. Its private acquisition tree
(installer, source/config/hooks, dependency store, Git and HOME) has no build mount
or hardlinked files in common with those copies. A fresh temporary launcher
snapshot/HOME is discarded after every build; reused guest-created `stage/`
paths are never parent copy destinations. The source-operation lease lives
outside both mounts, and artifact ingestion checks pinned regular files before
reading/publishing anything. Ownership and interrupted-run recovery are detailed
in [source-build.md](source-build.md#acquisitionbuild-ownership-and-recovery).

The process-crash acceptance fixture is compiled inside the staged sandbox. Its
Node children inherit that sandbox's PID/network/filesystem boundaries and use
only synthetic SQLite/JSONL/attachment data and the local fake LLM. Abrupt exits
exercise real recovery without opening external Provider or real user-data paths.
Use `EXODUS_KEEP_ISOLATION_EVIDENCE=1 pnpm test` only when retaining evidence;
do not apply that flag to `pnpm check`, whose launcher guard verifies cleanup.

The only extra host input is the current Node installation's `include/node`
header directory, not the Node installation or home prefix. GCC and shared
libraries are already inside the read-only `/usr` mount. The resolved GCC binary
avoids mounting `/etc/alternatives`.

Exodus's browser build collects only `packages/native-client/lib/` after success.
The Chromium runtime stays confined; CDP's synthetic online-state signal does
not grant host-network access or bypass any canary.

## Commands

```sh
pnpm typecheck
pnpm check:structure
pnpm check:isolation-policy
pnpm check:isolation-guard
pnpm check:source-cache-boundary
pnpm test
pnpm check
```

## Negative probes

Probes never open real `~/.codex`, `~/.claude`, or `.env` paths. They use
synthetic fixtures and host-owned loopback/UDS canaries. They do not
contact public Internet addresses.

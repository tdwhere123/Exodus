# host-startup / idle-memory: launch and idle memory

Build the server (and desktop when applicable) **from the pinned checkout** first. The tools neither build nor install dependencies. Use the pinned Node; the Electron adapter reuses the repository's Playwright. A supplied SHA is a label only. Record the complete build provenance separately (including bundled assets, lockfile and toolchain); one executable checksum does not attest every loaded chunk. A 200 from a relay's /health is not the app's readiness. The server benchmark checks the fresh runtime marker belongs to the launched PID and port. The desktop probes the environment descriptor at `/.well-known/t3/environment`. Runs start with a new synthetic HOME and application profile. They do not drop OS page caches, simulate a reboot, read user profiles, carry provider keys, or use a model. Auto-update and project-from-CWD bootstrap are explicitly disabled.

```sh
node --test scripts/exodus/bench/desktop/bench-startup.test.mjs
node scripts/exodus/bench/desktop/bench-startup.mjs --repo . --mode server --runs 2 --source-sha 55cd7c2338dc5c1262577af35d12abca95f93ed5
node scripts/exodus/bench/desktop/bench-startup.mjs --repo . --mode desktop --executable /path/to/Exodus --runs 2
node scripts/exodus/bench/desktop/bench-idle-memory.mjs --repo . --mode server --idle-seconds 60 --runs 2
node scripts/exodus/bench/desktop/bench-idle-memory.mjs --repo . --mode desktop --executable /path/to/Exodus --workload /path/to/isolated-journey.json --idle-seconds 60 --runs 2
```

For a local unpackaged Electron runtime add `--desktop-main /abs/path/to/apps/desktop/dist-electron/boot.cjs`. Use the actual product executable, not a launcher that exits and starts a detached copy. Server defaults to the built `apps/server/dist/bin.mjs serve --mode web --no-browser`. `--server-entry` is for instrumented local fixtures and must not be described as a measured release. `--timeout-ms` controls startup wait; `--selector` selects a single real, safe, actionable control for a nondefault product scenario.

**host-startup.** Process spawn to first valid descriptor vs Electron launch to first actionable onboarding control. A Playwright trial click waits for visible, stable, enabled, unobstructed; it sends no click and is not model latency. FCP is separately measured against Chromium navigation and (approximately; different clocks) process launch; a splash window/first paint alone is not an interactive acceptance. Individual repetitions are returned; two runs are not a reliable p95.

**idle-memory.** Linux represents the entire owned process tree at the sample instant, including a server spawned by Electron. Server + SQLite are one process when using worker_threads; thread counts are diagnostic, not separate RSS. Data includes both the sum of process RSS (double-counts shared pages) and PSS where available. Process roles come from Electron app metrics and owned argv (argv is never emitted). Processes disappearing during traversal, inaccessible RSS or incompatible platform are explicit; do not compare RSS from Linux/WSL with native macOS/Windows working set. A server-only run is a **partial** idle-memory even if its 60-second sample is valid.

**Post-work journey fixture.** The JSON manifest is test-owned; never point at real credentials or existing profiles. Optional `prepare` actions run on the empty synthetic instance _after_ the pristine idle sample. Provide objects `{ "click": "selector" }` or `{ "fill": "selector", "text": "synthetic fixture text" }` to set up the four test conversations and a local terminal workspace (without contacting a provider). Then:

- `conversations`: four `{ open, markerText, close? }`. Each literal marker is different, seeded and must appear on the rendered conversation timeline after the corresponding navigation.
- `terminals`: two `{ open, focus, closeView }`. Both must have distinct visible, **live** terminal IDs. On each, the harness clicks the real **Terminate session** button, observes the product's **exited** status, then closes its view. UI labels assume English. Missing terminal/project support fails the workload. Merely hiding a tab never qualifies.
- `returnIdle` (optional navigation) and `idleReady` (a visible fixture assertion). The harness then waits the full idle interval again. This measures retained memory, not necessarily a leak.
- No fixture/native Electron means no post-work measurement, not zero. A full product journey, including a concrete fixture, remains required to promote prototype results to baseline. The sampler does not assert native process exit solely from the UI acknowledgement.

Status and raw samples are emitted as JSON. Keep the Windows/WSL2/macOS rows separate from a cloud Linux result; only exercised platform and artifact combinations can be marked verified.

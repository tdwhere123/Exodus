# E00/E01 scoped review and repair acceptance

Accepted locally on **2026-11-16**, within the user's explicit E00/E01 repair
scope. E02+ and Alaya remain paused. This closes confirmed findings in the
reviewed boundaries, not an assertion that the product has no defects.

Historical acceptance remains unchanged: E00 `123fa77`, E01 `fce96af`.
E00 repair is main `e7e702a`; this record accompanies the separate E01 repair
commit. Recoverable implementation leaves are `c5ba5fb` (isolation), `9b167de`
(projections), `31ef610` and `270948e` (native execution/lifecycle).

## Closed findings and evidence

| Boundary | Repair and observable regression |
| --- | --- |
| Client artifact collection | Validate a fresh regular-file tree and replace output; never follow a previous output link into checkout scripts. Real confined success, denial, failure and next-build recovery plus synthetic rollback tests. |
| Source-family lock guard | Reject exact `cordis`, `cosmokit`, `schemastery`, `node-addon-system` names as well as `dsh-*` registry resolutions. Tests exercise all 97 family names in the installed lock, within 100 guard cases. |
| Current workspace authority | Keep accepted resource identity immutable but recheck current policy at dispatch, claim/Step, source read, history replay and retry; narrower/different/absent authority refuses access, explicit restoration recovers. |
| Queue durability | Edit/remove success follows native persistence flush. Abrupt child exit cannot revive old/removed text; failed flush reports uncertainty without claiming rollback. |
| Captured-Turn Steer | Reject cancellation-demoted Steer before insertion; discard interrupted cold supplements even with empty FIFO or deferred emergency-stop activation. Ordinary FIFO remains usable. |
| Deleted managed Session | Native create is fenced during live operation, business-owner unload/reload and cold restart; no writer or private Session reappears. |
| Main restore ownership | Recover the original planned Main after archive races acquisition; drain direct restore through publication/failure before owner teardown, reject new restore after shutdown, and recover interrupted acquisition on restart. |
| Search and resync | Recheck ownership after native search reads, suppress deleted private hits, include per-message native/read versions without bodies, and never emit regressed read events. |
| RPC shape | Prototype properties are not declared command names or fields; producer, shared schema, Gateway and snapshot consumers agree. |

Regression sources:
- [Artifact collection](../../../packages/test-isolation/tests/client-artifacts.spec.ts),
  [source family](../../../packages/test-isolation/tests/source-family-lock.spec.ts)
  and [real launcher boundary](../../../packages/test-isolation/src/verify-launcher.ts).
- [Native authority](../../../packages/host/tests/native-authority.spec.ts),
  [process recovery](../../../packages/host/tests/native-recovery.spec.ts),
  [queue races](../../../packages/host/tests/native-queue-race.spec.ts),
  [creation/restore teardown](../../../packages/host/tests/native-creation-lifecycle.spec.ts),
  [projection safety](../../../packages/host/tests/native-projection-safety.spec.ts)
  and [RPC validation](../../../packages/protocol/tests/host-command.spec.ts).

Independent repair review found one additional restore-versus-unload ownership gap;
its two runtime regressions failed before the fix. The owner closed it using the
existing creation admission/drain, and the lead inspected the change and verified
the combined result. No replacement Harness or application provider calls were added.
Stable runtime invariants remain in the [handbook](../../../docs/handbook/native-wiring.md),
not in a duplicate specification here.

## Main-checkout acceptance

All commands exited 0, with heavy work serialized under the shared local flock:

1. `node scripts/acquire-dsh.mjs /home/tdwhere/vibe/deepseek-harness`, then
   `node scripts/build-dsh.ts contracts`, `bundle`, `pack`, and
   `node scripts/install-source-artifacts.mjs`: independent main rebuild of all
   **145 artifacts**, matching the reviewed hashes without `--record` or copied caches.
2. `pnpm install:dependencies`: unchanged reviewed lockfile.
3. `pnpm build`: artifact integrity, Host/Client typechecks and confined Client build.
4. `pnpm check`: structure, isolation policy, actual launcher and source-cache
   denial/recovery checks, then **26 files / 213 tests** (including 100 family-guard cases).
5. `EXODUS_KEEP_ISOLATION_EVIDENCE=1 pnpm test`: **26 files / 213 tests** again,
   preserving real browser/Slot render and anonymous-denial evidence.
6. `git diff --check` and relative documentation link/anchor validation.

Local immutable run logs, red/green regressions, independent review reports and
browser evidence are preserved under `.do-it/worklog/baseline-review/`. An initial
check incorrectly applied the retention flag to `pnpm check`; the cleanup guard
correctly rejected retained fixtures. Its failed log is retained separately, owned
temporary fixtures were removed, and the documented commands above passed. It is
not counted as a successful run.

## Explicit limits

- A historical browser bootstrap 401 remains **NOT_VERIFIED** as to root cause.
  Three further isolated browser starts and both combined suites passed unchanged
  assertions; non-reproduction is not a causal fix. Failure diagnostics omit secrets.
- Future image-provider request-variant generation concurrent with purge remains
  **NOT_VERIFIED**. The current fake/text-only managed composition has no such caller;
  awaited variant deletion tests do not establish future concurrency safety.
- Crash probes use abrupt `process.exit(73)`, not literal SIGKILL or power loss.
- Native Client reconnect, other platforms/full DSH product roster, product frontend
  and Alaya runtime remain outside this accepted slice.

import { DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL } from "@exodus/contracts/host";
import type {
  GitManagerServiceError,
  VcsRefreshStatusResult,
  VcsStatusRemoteResult,
} from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as SynchronizedRef from "effect/SynchronizedRef";

import type * as BackgroundPolicy from "../../../../host/perception/BackgroundPolicy.ts";
import type * as GitWorkflowService from "../workflows/GitWorkflowService.ts";
import { fingerprintStatusPart, type CachedRemoteStatus } from "./VcsStatusAuthority.ts";
import {
  getCachedStatus,
  getStatusParts,
  refreshLocalStatusCore,
  updateCachedRemoteStatus,
  withRemoteWriteLock,
  type VcsStatusCacheState,
} from "./vcsLocalStatusStore.ts";
import { remoteRefreshFailureDiagnostics } from "./vcsRemoteStatusDiagnostics.ts";

const VCS_STATUS_REFRESH_FAILURE_BASE_DELAY = Duration.seconds(30);
const VCS_STATUS_REFRESH_FAILURE_MAX_DELAY = Duration.minutes(15);

export interface ActiveRemotePoller {
  readonly fiber: Fiber.Fiber<void, never>;
  readonly subscriberCount: number;
  readonly demandCwds: Ref.Ref<ReadonlyMap<string, number>>;
}

const remoteRefreshFailureDelay = (
  consecutiveFailures: number,
  configuredInterval: Duration.Duration,
) => {
  const exponent = Math.max(0, consecutiveFailures - 1);
  const backoffMs =
    Duration.toMillis(VCS_STATUS_REFRESH_FAILURE_BASE_DELAY) * Math.pow(2, exponent);
  const cappedBackoff = Duration.min(
    Duration.millis(backoffMs),
    VCS_STATUS_REFRESH_FAILURE_MAX_DELAY,
  );
  return Duration.max(configuredInterval, cappedBackoff);
};

export interface VcsRemoteRefreshDeps {
  readonly state: VcsStatusCacheState;
  readonly automaticFetchInterval: Effect.Effect<Duration.Duration>;
  readonly autoPullEnabled: (cwd: string) => Effect.Effect<boolean, never>;
  readonly backgroundPolicy: BackgroundPolicy.BackgroundPolicy["Service"];
  readonly broadcasterScope: Scope.Scope;
  readonly pollersRef: SynchronizedRef.SynchronizedRef<Map<string, ActiveRemotePoller>>;
}

const readRemoteStatusFor = Effect.fn("VcsStatusBroadcaster.readRemoteStatus")(function* (
  deps: VcsRemoteRefreshDeps,
  cwd: string,
  options?: Parameters<GitWorkflowService.GitWorkflowService["Service"]["remoteStatus"]>[1],
) {
  const { state } = deps;
  const branch = yield* state.workflow.currentBranch(cwd);
  // GitManager's remote TTL cache is keyed by cwd, not the checked-out branch.
  yield* state.workflow.invalidateRemoteStatusReads(cwd);
  const previousRemote = (yield* getCachedStatus(state, cwd))?.remote;
  const { statusDetails, ...remoteOptions } = options ?? {};
  const remote = yield* state.workflow.remoteStatus(
    { cwd },
    statusDetails?.branch === branch ? { ...remoteOptions, statusDetails } : remoteOptions,
  );
  const latest = yield* getCachedStatus(state, cwd);
  // An overlapping turn refresh and fetch can both move divergence during the forge lookup.
  const refreshed =
    remote?.hasUpstream && latest?.remote !== previousRemote && latest?.remote?.branch === branch
      ? yield* state.workflow.upstreamDivergence(cwd)
      : null;
  const value =
    remote && refreshed?.refName === branch
      ? { ...remote, aheadCount: refreshed.aheadCount, behindCount: refreshed.behindCount }
      : remote;
  const currentBranch = yield* state.workflow.currentBranch(cwd);
  const cached = yield* getCachedStatus(state, cwd);
  if (branch !== currentBranch || cached?.local?.value.refName !== currentBranch) {
    yield* refreshLocalStatusCore(state, cwd);
  }
  return branch === currentBranch
    ? { branch, value, fingerprint: fingerprintStatusPart(value) }
    : null;
});

const maybeAutoPullFor = Effect.fn("VcsStatusBroadcaster.maybeAutoPull")(function* (
  deps: VcsRemoteRefreshDeps,
  cwd: string,
  remoteRead: CachedRemoteStatus | null,
  policyCwds: ReadonlyArray<string>,
) {
  const { state } = deps;
  const remote = remoteRead?.value ?? null;
  let pullAttempted = false;
  return yield* Effect.gen(function* () {
    const enabled = (yield* Effect.forEach(policyCwds, deps.autoPullEnabled, {
      concurrency: "unbounded",
    })).some(Boolean);
    if (
      remote === null ||
      !remote.hasUpstream ||
      remote.aheadCount > 0 ||
      remote.behindCount <= 0 ||
      !enabled
    ) {
      return null;
    }
    yield* state.workflow.invalidateLocalStatusReads(cwd);
    const local = yield* state.workflow.localStatus({ cwd });
    if (
      !local.isRepo ||
      !local.isDefaultRef ||
      local.hasWorkingTreeChanges ||
      local.refName !== remoteRead?.branch
    )
      return null;
    pullAttempted = true;
    yield* state.workflow.pullCurrentBranch(cwd);
    yield* state.workflow.invalidateStatus(cwd);
    yield* refreshLocalStatusCore(state, cwd);
    const refreshedRemote = yield* readRemoteStatusFor(deps, cwd, { refreshUpstream: false });
    yield* updateCachedRemoteStatus(state, cwd, refreshedRemote, { publish: true });
    return yield* getStatusParts(state, cwd);
  }).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        yield* Effect.logWarning("Automatic project pull failed", {
          cwdLength: cwd.length,
          errorTag: error._tag,
        });
        if (!pullAttempted) return null;
        // A pull or its follow-up reads can fail after local state has changed.
        // Let a failed reconciliation reach the caller instead of publishing old status.
        yield* refreshLocalStatusCore(state, cwd);
        yield* updateCachedRemoteStatus(state, cwd, remoteRead, { publish: true });
        return yield* getStatusParts(state, cwd);
      }),
    ),
  );
});

const refreshRemoteStatusFor = Effect.fn("VcsStatusBroadcaster.refreshRemoteStatus")(function* (
  deps: VcsRemoteRefreshDeps,
  cwd: string,
  options?: {
    readonly refreshUpstream?: boolean;
    readonly policyCwds?: ReadonlyArray<string>;
    /** Refs seen by this caller's last local read; skips the re-read while they hold. */
    readonly refsAtLocalRead?: Ref.Ref<string | null>;
  },
): Effect.fn.Return<VcsStatusRemoteResult | null, GitManagerServiceError> {
  const { state } = deps;
  return yield* withRemoteWriteLock(
    state,
    cwd,
    Effect.gen(function* () {
      const remoteRead = yield* readRemoteStatusFor(deps, cwd, options);
      const pulled =
        options?.refreshUpstream === false
          ? null
          : yield* maybeAutoPullFor(deps, cwd, remoteRead, options?.policyCwds ?? [cwd]);
      if (pulled !== null) return pulled.remote;
      // Base refs and merge bases can move without changing divergence counts.
      const refsAtLocalRead = options?.refsAtLocalRead;
      if (refsAtLocalRead === undefined) {
        yield* refreshLocalStatusCore(state, cwd);
      } else {
        const refs = yield* state.workflow.readLocalStatusRefSnapshot(cwd);
        if (refs === null || refs !== (yield* Ref.get(refsAtLocalRead))) {
          yield* Ref.set(refsAtLocalRead, null);
          yield* refreshLocalStatusCore(state, cwd);
          yield* Ref.set(refsAtLocalRead, refs);
        }
      }
      return yield* updateCachedRemoteStatus(state, cwd, remoteRead, { publish: true });
    }),
  );
});

const refreshRemoteAndLocalTotalsFor = Effect.fn(
  "VcsStatusBroadcaster.refreshRemoteAndLocalTotals",
)(function* (
  deps: VcsRemoteRefreshDeps,
  cwd: string,
  policyCwd: string,
  refsBeforeLocalRead: string | null,
) {
  const { state } = deps;
  return yield* withRemoteWriteLock(
    state,
    cwd,
    Effect.gen(function* () {
      const refreshUpstream = !Duration.isZero(yield* deps.automaticFetchInterval);
      // Expire git-read TTL and bump the PR lookup epoch; keep the published snapshot.
      yield* state.workflow.invalidateStatusReads(cwd);
      const remoteRead = yield* readRemoteStatusFor(deps, cwd, { refreshUpstream });
      // Without a fetch, the cached behind count cannot justify an automatic pull.
      const pulled = refreshUpstream
        ? yield* maybeAutoPullFor(deps, cwd, remoteRead, [policyCwd])
        : null;
      if (pulled !== null) {
        return { status: state.authority.merge(pulled.local, pulled.remote), refs: null };
      }
      yield* updateCachedRemoteStatus(state, cwd, remoteRead, { publish: true });
      // A fetch, ours or not, can move the base used for local Changes totals.
      const refs =
        refsBeforeLocalRead === null ? null : yield* state.workflow.readLocalStatusRefSnapshot(cwd);
      if (refs === null || refs !== refsBeforeLocalRead) {
        yield* refreshLocalStatusCore(state, cwd);
      }
      const parts = yield* getStatusParts(state, cwd);
      return { status: state.authority.merge(parts.local, parts.remote), refs };
    }),
  );
});

// A subscription owns this loop; keep each poll's spans out of a never-ending parent span.
const makeRemoteRefreshLoop = Effect.fnUntraced(function* (
  deps: VcsRemoteRefreshDeps,
  cwd: string,
  demandCwdsRef: Ref.Ref<ReadonlyMap<string, number>>,
  refreshImmediately: boolean,
) {
  const consecutiveFailuresRef = yield* Ref.make(0);
  const needsInitialRefreshRef = yield* Ref.make(refreshImmediately);
  const refsAtLocalReadRef = yield* Ref.make<string | null>(null);
  const refreshRemoteStatusIfEnabled = Effect.gen(function* () {
    const configuredInterval = yield* deps.automaticFetchInterval;
    const activeInterval = Duration.isZero(configuredInterval)
      ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL
      : configuredInterval;
    const needsInitialRefresh = yield* Ref.get(needsInitialRefreshRef);
    if (Duration.isZero(configuredInterval) && !needsInitialRefresh) {
      return activeInterval;
    }
    const demandCwds = yield* Ref.get(demandCwdsRef);
    const shouldRun =
      needsInitialRefresh ||
      (yield* Effect.forEach(
        [...demandCwds.keys()],
        (demandCwd) =>
          deps.backgroundPolicy.shouldRunScopeWork({ type: "vcs-status", cwd: demandCwd }),
        { concurrency: "unbounded" },
      )).some(Boolean);
    if (!shouldRun) return activeInterval;
    const exit = yield* refreshRemoteStatusFor(deps, cwd, {
      refreshUpstream: !Duration.isZero(configuredInterval),
      policyCwds: [...demandCwds.keys()],
      refsAtLocalRead: refsAtLocalReadRef,
    }).pipe(Effect.exit);
    if (Exit.isSuccess(exit)) {
      yield* Ref.set(needsInitialRefreshRef, false);
      yield* Ref.set(consecutiveFailuresRef, 0);
      return activeInterval;
    }
    const interruptionReasons = exit.cause.reasons.filter(Cause.isInterruptReason);
    if (interruptionReasons.length > 0) {
      return yield* Effect.failCause(Cause.fromReasons<never>(interruptionReasons));
    }
    const consecutiveFailures = yield* Ref.updateAndGet(
      consecutiveFailuresRef,
      (count) => count + 1,
    );
    const nextDelay = remoteRefreshFailureDelay(consecutiveFailures, activeInterval);
    yield* Effect.logWarning("VCS remote status refresh failed", {
      cwdLength: cwd.length,
      ...remoteRefreshFailureDiagnostics(exit.cause),
      consecutiveFailures,
      nextDelayMs: Duration.toMillis(nextDelay),
    });
    return nextDelay;
  });
  if (!refreshImmediately) {
    const configuredInterval = yield* deps.automaticFetchInterval;
    yield* Effect.sleep(
      Duration.isZero(configuredInterval)
        ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL
        : configuredInterval,
    );
  }
  return yield* refreshRemoteStatusIfEnabled.pipe(
    Effect.repeat(
      Schedule.identity<Duration.Duration>().pipe(
        Schedule.addDelay(({ output: delay }) => Effect.succeed(delay)),
      ),
    ),
    Effect.asVoid,
  );
});

const retainRemotePollerFor = Effect.fn("VcsStatusBroadcaster.retainRemotePoller")(function* (
  deps: VcsRemoteRefreshDeps,
  cwd: string,
  demandCwd: string,
  refreshImmediately: boolean,
) {
  yield* SynchronizedRef.modifyEffect(deps.pollersRef, (activePollers) => {
    const existing = activePollers.get(cwd);
    if (existing) {
      return Ref.update(existing.demandCwds, (demandCwds) => {
        const next = new Map(demandCwds);
        next.set(demandCwd, (next.get(demandCwd) ?? 0) + 1);
        return next;
      }).pipe(
        Effect.map(() => {
          const nextPollers = new Map(activePollers);
          nextPollers.set(cwd, { ...existing, subscriberCount: existing.subscriberCount + 1 });
          return [undefined, nextPollers] as const;
        }),
      );
    }
    return Ref.make<ReadonlyMap<string, number>>(new Map([[demandCwd, 1]])).pipe(
      Effect.flatMap((demandCwds) =>
        makeRemoteRefreshLoop(deps, cwd, demandCwds, refreshImmediately).pipe(
          Effect.forkIn(deps.broadcasterScope),
          Effect.map((fiber) => {
            const nextPollers = new Map(activePollers);
            nextPollers.set(cwd, { fiber, subscriberCount: 1, demandCwds });
            return [undefined, nextPollers] as const;
          }),
        ),
      ),
    );
  });
});

const releaseRemotePollerFor = Effect.fn("VcsStatusBroadcaster.releaseRemotePoller")(function* (
  deps: VcsRemoteRefreshDeps,
  cwd: string,
  demandCwd: string,
) {
  const pollerToInterrupt = yield* SynchronizedRef.modifyEffect(
    deps.pollersRef,
    (activePollers) => {
      const existing = activePollers.get(cwd);
      if (!existing) return Effect.succeed([null, activePollers] as const);
      if (existing.subscriberCount > 1) {
        return Ref.update(existing.demandCwds, (demandCwds) => {
          const nextDemandCwds = new Map(demandCwds);
          const count = nextDemandCwds.get(demandCwd) ?? 0;
          if (count <= 1) nextDemandCwds.delete(demandCwd);
          else nextDemandCwds.set(demandCwd, count - 1);
          return nextDemandCwds;
        }).pipe(
          Effect.as([
            null,
            new Map(activePollers).set(cwd, {
              ...existing,
              subscriberCount: existing.subscriberCount - 1,
            }),
          ] as const),
        );
      }
      return Effect.succeed([
        existing.fiber,
        new Map([...activePollers].filter(([activeCwd]) => activeCwd !== cwd)),
      ] as const);
    },
  );
  if (pollerToInterrupt) yield* Fiber.interrupt(pollerToInterrupt).pipe(Effect.ignore);
});

export const makeVcsRemoteOperations = (deps: VcsRemoteRefreshDeps) => ({
  readRemoteStatus: (
    cwd: string,
    options?: Parameters<GitWorkflowService.GitWorkflowService["Service"]["remoteStatus"]>[1],
  ) => readRemoteStatusFor(deps, cwd, options),
  refreshRemoteStatus: (
    cwd: string,
    options?: {
      readonly refreshUpstream?: boolean;
      readonly policyCwds?: ReadonlyArray<string>;
      readonly refsAtLocalRead?: Ref.Ref<string | null>;
    },
  ) => refreshRemoteStatusFor(deps, cwd, options),
  refreshRemoteAndLocalTotals: (
    cwd: string,
    policyCwd: string,
    refsBeforeLocalRead: string | null,
  ) => refreshRemoteAndLocalTotalsFor(deps, cwd, policyCwd, refsBeforeLocalRead),
  retainRemotePoller: (cwd: string, demandCwd: string, refreshImmediately: boolean) =>
    retainRemotePollerFor(deps, cwd, demandCwd, refreshImmediately),
  releaseRemotePoller: (cwd: string, demandCwd: string) =>
    releaseRemotePollerFor(deps, cwd, demandCwd),
});

// Layer construction helper for VcsStatusBroadcaster; inner refresh methods carry named spans.
export const makeQueuedRefreshCoordinator = Effect.fnUntraced(function* (
  broadcasterScope: Scope.Scope,
  refreshStatus: (
    cwd: string,
    options?: { readonly localOnly?: boolean },
  ) => Effect.Effect<VcsRefreshStatusResult, GitManagerServiceError>,
) {
  // A request made during a refresh needs a read that starts after it, so overlapping requests
  // share one follow-up. Keyed by raw cwd because auto-pull policy depends on it.
  // Missing means idle; null means running with no follow-up queued.
  type SharedRefresh = Deferred.Deferred<VcsRefreshStatusResult, GitManagerServiceError>;
  const queuedRefreshesRef = yield* Ref.make(new Map<string, SharedRefresh | null>());

  const runQueuedRefreshes = Effect.fn("VcsStatusBroadcaster.runQueuedRefreshes")(function* (
    rawCwd: string,
    first: SharedRefresh,
  ) {
    let next: SharedRefresh | null = first;
    while (next !== null) {
      yield* Deferred.into(refreshStatus(rawCwd), next);
      next = yield* Ref.modify(queuedRefreshesRef, (queued) => {
        const followUp = queued.get(rawCwd) ?? null;
        const nextQueued = new Map(queued);
        if (followUp === null) nextQueued.delete(rawCwd);
        else nextQueued.set(rawCwd, null);
        return [followUp, nextQueued] as const;
      });
    }
  });

  return Effect.fn("VcsStatusBroadcaster.shareQueuedRefreshStatus")(function* (
    rawCwd: string,
    options?: { readonly localOnly?: boolean },
  ): Effect.fn.Return<VcsRefreshStatusResult, GitManagerServiceError> {
    if (options?.localOnly) return yield* refreshStatus(rawCwd, options);
    const requested = yield* Deferred.make<VcsRefreshStatusResult, GitManagerServiceError>();
    // Registering and forking together keeps an interrupt from leaving an entry with no worker.
    const shared = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const followUp = yield* Ref.modify(
          queuedRefreshesRef,
          (queued): readonly [SharedRefresh | undefined, Map<string, SharedRefresh | null>] => {
            if (!queued.has(rawCwd)) return [undefined, new Map(queued).set(rawCwd, null)];
            const next = queued.get(rawCwd) ?? requested;
            return [next, new Map(queued).set(rawCwd, next)];
          },
        );
        if (followUp !== undefined) return followUp;
        // The broadcaster scope owns the work, so one caller's interrupt does not cancel it for the rest.
        yield* runQueuedRefreshes(rawCwd, requested).pipe(Effect.forkIn(broadcasterScope));
        return requested;
      }),
    );
    return yield* Deferred.await(shared);
  });
});

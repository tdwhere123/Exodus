// @effect-diagnostics-next-line nodeBuiltinImport:off -- A synchronous digest of the ref snapshot already in memory.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import type {
  GitManagerServiceError,
  VcsBranchStatus,
  VcsRefreshStatusResult,
  VcsStatusInput,
  VcsStatusLocalResult,
  VcsStatusRemoteResult,
  VcsStatusResult,
  VcsStatusStreamEvent,
  VcsStatusSubscriptionInput,
} from "@exodus/contracts/workspace";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";

import * as BackgroundPolicy from "../../../../host/perception/BackgroundPolicy.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import * as ProjectStore from "../../../project/store/ProjectStore.ts";
import * as RuntimePolicy from "../../../project/store/WorkspaceRuntimePolicy.ts";
import * as GitWorkflowService from "../workflows/GitWorkflowService.ts";
import { VcsAutomaticFetchInterval } from "./VcsAutomaticFetchInterval.ts";
import * as VcsStatusAuthority from "./VcsStatusAuthority.ts";
import { fingerprintStatusPart } from "./VcsStatusAuthority.ts";
import { makeVcsHeadWatcher, type ActiveHeadWatcher } from "./vcsHeadWatcher.ts";
import {
  acquireBranchChangesDemand,
  getCachedStatus,
  getOrLoadLocalStatus,
  getStatusParts,
  publishBranch,
  readHeadBranch,
  refreshBranchStatusCore,
  refreshLocalStatusCore,
  trimCachedStatuses,
  updateCachedRemoteStatus,
  withRemoteWriteLock,
  type VcsBranchChange,
  type VcsStatusCacheState,
  type VcsStatusChange,
} from "./vcsLocalStatusStore.ts";
import {
  makeQueuedRefreshCoordinator,
  makeVcsRemoteOperations,
  type ActiveRemotePoller,
} from "./vcsRemotePoller.ts";
import { remoteRefreshFailureDiagnostics } from "./vcsRemoteStatusDiagnostics.ts";

export class VcsAutoPullPolicy extends Context.Reference<{
  readonly isEnabled: (cwd: string) => Effect.Effect<boolean, never>;
}>("@exodus/server/workspace/source-control/git/status/VcsStatusBroadcaster/VcsAutoPullPolicy", {
  defaultValue: () => ({ isEnabled: () => Effect.succeed(false) }),
}) {}

export const layerAutoPullPolicy = Layer.effect(
  VcsAutoPullPolicy,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    return {
      isEnabled: Effect.fn("VcsAutoPullPolicy.isEnabled")(
        function* (cwd: string) {
          const project = yield* projects.findActiveByWorkspaceRoot(cwd);
          if (project._tag === "None") return false;
          const settings = yield* serverSettings.getSettings;
          return resolveProjectSettings(settings, project.value.projectId).settings.defaultAutoPull;
        },
        Effect.orElseSucceed(() => false),
      ),
    };
  }),
);

export class VcsStatusBroadcaster extends Context.Service<
  VcsStatusBroadcaster,
  {
    readonly streamBranchStatus: (
      input: VcsStatusInput,
    ) => Stream.Stream<VcsBranchStatus, GitManagerServiceError>;
    readonly refreshBranchStatus: (
      input: VcsStatusInput,
    ) => Effect.Effect<VcsBranchStatus, GitManagerServiceError>;
    readonly streamBranchChanges: Stream.Stream<{
      readonly cwd: string;
      readonly refName: string | null;
    }>;
    readonly getStatus: (
      input: VcsStatusInput,
    ) => Effect.Effect<VcsStatusResult, GitManagerServiceError>;
    readonly refreshLocalStatus: (
      cwd: string,
    ) => Effect.Effect<VcsStatusLocalResult, GitManagerServiceError>;
    /**
     * For a checkout someone is waiting on. Returns once the new branch is published, so the
     * caller's reply does not outrun it, and finishes the slower remote read in the background.
     */
    readonly refreshAfterCheckout: (cwd: string) => Effect.Effect<void>;
    readonly refreshStatus: (
      cwd: string,
      options?: { readonly localOnly?: boolean },
    ) => Effect.Effect<VcsRefreshStatusResult, GitManagerServiceError>;
    readonly refreshPullRequestStatus: (
      cwd: string,
    ) => Effect.Effect<VcsStatusRemoteResult | null, GitManagerServiceError>;
    readonly streamStatus: (
      input: VcsStatusSubscriptionInput,
    ) => Stream.Stream<VcsStatusStreamEvent, GitManagerServiceError>;
  }
>()("@exodus/server/workspace/source-control/git/status/VcsStatusBroadcaster") {}

const normalizeCwd = (cwd: string) =>
  Effect.service(FileSystem.FileSystem).pipe(
    Effect.flatMap((fs) => fs.realPath(cwd)),
    Effect.orElseSucceed(() => cwd),
  );

// Lets the client keep its cached branch list when refs and worktree paths match its last refresh.
const withRefsDigest = (status: VcsStatusResult, refs: string | null) =>
  refs === null
    ? status
    : {
        ...status,
        refsDigest: NodeCrypto.createHash("sha256").update(refs).digest("hex").slice(0, 32),
      };

const createCacheState = (
  workflow: GitWorkflowService.GitWorkflowService["Service"],
  authority: VcsStatusAuthority.VcsStatusAuthority["Service"],
  changesPubSub: PubSub.PubSub<VcsStatusChange>,
  branchChangesPubSub: PubSub.PubSub<VcsBranchChange>,
  localRefreshLocks: KeyedLock.KeyedLock<string>,
  remoteWriteLocks: KeyedLock.KeyedLock<string>,
): VcsStatusCacheState => ({
  workflow,
  authority,
  changesPubSub,
  branchChangesPubSub,
  localRefreshLocks,
  remoteWriteLocks,
  detailedSubscribers: new Map(),
  branchChangesDemand: new Map(),
  activeRemoteReads: new Map(),
  localRefreshRequests: new Map(),
  upstreamReads: new Map(),
  localRefreshResults: new Map(),
  branches: new Map(),
  branchRevision: 0,
  branchObservation: 0,
});

interface StatusReaderDeps {
  readonly state: VcsStatusCacheState;
  readonly remote: ReturnType<typeof makeVcsRemoteOperations>;
  readonly automaticFetchInterval: Effect.Effect<Duration.Duration>;
  readonly broadcasterScope: Scope.Scope;
  readonly withFileSystem: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, FileSystem.FileSystem>>;
  readonly isProjectless: (cwd: string) => Effect.Effect<boolean>;
  readonly nonRepoStatus: VcsStatusResult;
}

const getStatusFor = (deps: StatusReaderDeps): VcsStatusBroadcaster["Service"]["getStatus"] =>
  Effect.fn("VcsStatusBroadcaster.getStatus")(function* (input) {
    const cwd = yield* deps.withFileSystem(normalizeCwd(input.cwd));
    if (yield* deps.isProjectless(cwd)) return deps.nonRepoStatus;
    yield* acquireBranchChangesDemand(deps.state, cwd);
    yield* getOrLoadLocalStatus(deps.state, cwd);
    const cached = yield* getCachedStatus(deps.state, cwd);
    if (cached?.local && cached.remote) {
      return deps.state.authority.merge(cached.local.value, cached.remote.value);
    }
    return yield* withRemoteWriteLock(
      deps.state,
      cwd,
      Effect.gen(function* () {
        const latest = yield* getCachedStatus(deps.state, cwd);
        const refreshUpstream = !Duration.isZero(yield* deps.automaticFetchInterval);
        const nextRemote =
          latest?.remote ?? (yield* deps.remote.readRemoteStatus(cwd, { refreshUpstream }));
        yield* updateCachedRemoteStatus(deps.state, cwd, nextRemote, {
          publish: deps.state.detailedSubscribers.has(cwd),
        });
        const parts = yield* getStatusParts(deps.state, cwd);
        return deps.state.authority.merge(parts.local, parts.remote);
      }),
    );
  }, Effect.scoped);

const refreshLocalStatusFor = (
  deps: StatusReaderDeps,
): VcsStatusBroadcaster["Service"]["refreshLocalStatus"] =>
  Effect.fn("VcsStatusBroadcaster.refreshLocalStatus")(function* (rawCwd) {
    const cwd = yield* deps.withFileSystem(normalizeCwd(rawCwd));
    if (yield* deps.isProjectless(cwd)) return RuntimePolicy.NON_REPOSITORY_LOCAL_STATUS;
    deps.state.upstreamReads.delete(cwd);
    const local = yield* refreshLocalStatusCore(deps.state, cwd);
    const cached = yield* getCachedStatus(deps.state, cwd);
    // Divergence is local Git data; a slow forge lookup must not delay turn-end updates.
    if (cached?.remote?.value?.hasUpstream) {
      const divergence = yield* deps.state.workflow.upstreamDivergence(cwd);
      const latest = yield* getCachedStatus(deps.state, cwd);
      if (divergence && latest?.remote?.value && latest.remote.branch === divergence.refName) {
        const value = {
          ...latest.remote.value,
          aheadCount: divergence.aheadCount,
          behindCount: divergence.behindCount,
        };
        yield* updateCachedRemoteStatus(
          deps.state,
          cwd,
          { branch: divergence.refName, value, fingerprint: fingerprintStatusPart(value) },
          { publish: true },
        );
        deps.state.upstreamReads.set(cwd, divergence.details);
      }
    }
    return local;
  });

const refreshStatusFor = (
  deps: StatusReaderDeps,
): VcsStatusBroadcaster["Service"]["refreshStatus"] =>
  Effect.fn("VcsStatusBroadcaster.refreshStatus")(function* (rawCwd, options) {
    const cwd = yield* deps.withFileSystem(normalizeCwd(rawCwd));
    if (yield* deps.isProjectless(cwd)) return deps.nonRepoStatus;
    yield* acquireBranchChangesDemand(deps.state, cwd);
    if (options?.localOnly) {
      const [refs] = yield* Effect.all(
        [deps.state.workflow.readRefSnapshot(cwd), refreshLocalStatusCore(deps.state, cwd)],
        { concurrency: "unbounded" },
      );
      // Never cache a remote here: readers take `value: null` as "read and found no PR".
      const parts = yield* getStatusParts(deps.state, cwd);
      return withRefsDigest(deps.state.authority.merge(parts.local, parts.remote), refs);
    }
    const refsBeforeLocalRead = yield* deps.state.workflow.readLocalStatusRefSnapshot(cwd);
    yield* refreshLocalStatusCore(deps.state, cwd);
    const { status, refs } = yield* deps.remote.refreshRemoteAndLocalTotals(
      cwd,
      rawCwd,
      refsBeforeLocalRead,
    );
    return withRefsDigest(
      status,
      refs === null ? null : yield* deps.state.workflow.readRefSnapshot(cwd, refs),
    );
  }, Effect.scoped);

const refreshAfterCheckoutFor = (
  deps: StatusReaderDeps,
): VcsStatusBroadcaster["Service"]["refreshAfterCheckout"] =>
  Effect.fn("VcsStatusBroadcaster.refreshAfterCheckout")(function* (rawCwd) {
    const cwd = yield* deps.withFileSystem(normalizeCwd(rawCwd));
    if (yield* deps.isProjectless(cwd)) return;
    const localDone = yield* Deferred.make<void>();
    // Owned by the broadcaster so a client disconnecting mid-switch still leaves status correct.
    yield* refreshLocalStatusCore(deps.state, cwd).pipe(
      Effect.ensuring(Deferred.succeed(localDone, undefined)),
      Effect.andThen(deps.remote.refreshRemoteAndLocalTotals(cwd, rawCwd, null)),
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(deps.broadcasterScope),
    );
    yield* Deferred.await(localDone);
  });

const refreshPullRequestStatusFor = (
  deps: StatusReaderDeps,
): VcsStatusBroadcaster["Service"]["refreshPullRequestStatus"] =>
  Effect.fn("VcsStatusBroadcaster.refreshPullRequestStatus")(function* (rawCwd) {
    const cwd = yield* deps.withFileSystem(normalizeCwd(rawCwd));
    if (yield* deps.isProjectless(cwd)) return null;
    return yield* withRemoteWriteLock(
      deps.state,
      cwd,
      Effect.gen(function* () {
        const cached = yield* getCachedStatus(deps.state, cwd);
        if (!cached || cached.remote?.value === null) return null;
        // Turn completion must update divergence even when background polling is paused.
        const statusDetails = deps.state.upstreamReads.get(cwd);
        deps.state.upstreamReads.delete(cwd);
        const remoteRead = yield* deps.remote.readRemoteStatus(cwd, {
          refreshUpstream: false,
          refreshMissingPullRequest: true,
          ...(statusDetails ? { statusDetails } : {}),
        });
        return yield* updateCachedRemoteStatus(deps.state, cwd, remoteRead, { publish: true });
      }),
    );
  });

const makeStatusStreams = (
  deps: StatusReaderDeps,
  headWatcher: ReturnType<typeof makeVcsHeadWatcher>,
  nonRepoSnapshot: {
    readonly _tag: "snapshot";
    readonly local: VcsStatusLocalResult;
    readonly remote: null;
  },
) => {
  const streamStatus: VcsStatusBroadcaster["Service"]["streamStatus"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const cwd = yield* deps.withFileSystem(normalizeCwd(input.cwd));
        if (yield* deps.isProjectless(cwd)) return Stream.make(nonRepoSnapshot);
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            deps.state.detailedSubscribers.set(
              cwd,
              (deps.state.detailedSubscribers.get(cwd) ?? 0) + 1,
            );
          }),
          () =>
            Effect.sync(() => {
              const remaining = (deps.state.detailedSubscribers.get(cwd) ?? 1) - 1;
              if (remaining === 0) deps.state.detailedSubscribers.delete(cwd);
              else deps.state.detailedSubscribers.set(cwd, remaining);
            }).pipe(Effect.andThen(trimCachedStatuses(deps.state))),
        );
        if (input.includeRemote !== false) yield* acquireBranchChangesDemand(deps.state, cwd);
        const subscription = yield* PubSub.subscribe(deps.state.changesPubSub);
        // Watch before reading so a checkout in between still publishes.
        yield* Effect.acquireRelease(headWatcher.retainHeadWatcher(cwd), () =>
          headWatcher.releaseHeadWatcher(cwd),
        );
        const initialLocal = yield* getOrLoadLocalStatus(deps.state, cwd);
        const cachedStatus = yield* getCachedStatus(deps.state, cwd);
        const initialRemote = cachedStatus?.remote?.value ?? null;
        if (input.includeRemote !== false) {
          yield* deps.remote.retainRemotePoller(
            cwd,
            input.cwd,
            cachedStatus?.remote === null || cachedStatus?.remote === undefined,
          );
        }
        const release =
          input.includeRemote === false
            ? Effect.void
            : deps.remote.releaseRemotePoller(cwd, input.cwd).pipe(Effect.ignore, Effect.asVoid);
        return Stream.concat(
          Stream.make({ _tag: "snapshot" as const, local: initialLocal, remote: initialRemote }),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((event) => event.cwd === cwd),
            Stream.map((event) => event.event),
          ),
        ).pipe(Stream.ensuring(release));
      }),
    );

  const refreshBranchStatus: VcsStatusBroadcaster["Service"]["refreshBranchStatus"] = Effect.fn(
    "VcsStatusBroadcaster.refreshBranchStatus",
  )(function* (input) {
    const cwd = yield* deps.withFileSystem(normalizeCwd(input.cwd));
    if (yield* deps.isProjectless(cwd)) return { refName: null, isRepo: false };
    if (!deps.state.detailedSubscribers.has(cwd)) {
      const { refName, isRepo } = yield* refreshBranchStatusCore(deps.state, cwd);
      return { refName, isRepo };
    }
    const { observation, refName, isRepo } = yield* readHeadBranch(deps.state, cwd);
    yield* publishBranch(deps.state, cwd, { refName, isRepo }, observation);
    yield* refreshBranchStatusCore(deps.state, cwd).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("VCS branch refresh failed", {
          cwdLength: cwd.length,
          ...remoteRefreshFailureDiagnostics(cause),
        }),
      ),
      Effect.forkIn(deps.broadcasterScope),
    );
    return { refName, isRepo };
  });

  const streamBranchStatus: VcsStatusBroadcaster["Service"]["streamBranchStatus"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const cwd = yield* deps.withFileSystem(normalizeCwd(input.cwd));
        if (yield* deps.isProjectless(cwd)) return Stream.make({ refName: null, isRepo: false });
        const subscription = yield* PubSub.subscribe(deps.state.branchChangesPubSub);
        yield* Effect.acquireRelease(headWatcher.retainHeadWatcher(cwd), () =>
          headWatcher.releaseHeadWatcher(cwd),
        );
        const branch = yield* refreshBranchStatusCore(deps.state, cwd);
        return Stream.concat(
          Stream.make({ refName: branch.refName, isRepo: branch.isRepo }),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((event) => event.cwd === cwd && event.revision > branch.revision),
            Stream.map(({ refName, isRepo }) => ({ refName, isRepo })),
          ),
        ).pipe(
          Stream.changesWith(
            (left, right) => left.refName === right.refName && left.isRepo === right.isRepo,
          ),
        );
      }),
    );

  return { streamStatus, refreshBranchStatus, streamBranchStatus };
};

/** @public */
export const make = Effect.gen(function* () {
  const automaticFetchInterval = yield* VcsAutomaticFetchInterval;
  const autoPullPolicy = yield* VcsAutoPullPolicy;
  const workflow = yield* GitWorkflowService.GitWorkflowService;
  const authority = yield* VcsStatusAuthority.VcsStatusAuthority;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scopeServices = yield* RuntimePolicy.captureProjectScopeServices();
  const nonRepoStatus = authority.merge(RuntimePolicy.NON_REPOSITORY_LOCAL_STATUS, null);
  const nonRepoSnapshot = {
    _tag: "snapshot" as const,
    local: RuntimePolicy.NON_REPOSITORY_LOCAL_STATUS,
    remote: null,
  };
  const changesPubSub = yield* Effect.acquireRelease(PubSub.unbounded<VcsStatusChange>(), (p) =>
    PubSub.shutdown(p),
  );
  const branchChangesPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<VcsBranchChange>(),
    (p) => PubSub.shutdown(p),
  );
  const broadcasterScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
    Scope.close(scope, Exit.void),
  );
  // One permit per cwd for remote reads that write the cache, preventing stale polls overwriting fresh PRs.
  const state = createCacheState(
    workflow,
    authority,
    changesPubSub,
    branchChangesPubSub,
    yield* KeyedLock.make<string>(),
    yield* KeyedLock.make<string>(),
  );
  const remote = makeVcsRemoteOperations({
    state,
    automaticFetchInterval,
    autoPullEnabled: autoPullPolicy.isEnabled,
    backgroundPolicy,
    broadcasterScope,
    pollersRef: yield* SynchronizedRef.make(new Map<string, ActiveRemotePoller>()),
  });
  const headWatcher = makeVcsHeadWatcher({
    state,
    fs,
    path,
    broadcasterScope,
    headWatchersRef: yield* SynchronizedRef.make(new Map<string, ActiveHeadWatcher>()),
    refreshRemoteStatus: remote.refreshRemoteStatus,
  });
  const readerDeps: StatusReaderDeps = {
    state,
    remote,
    automaticFetchInterval,
    broadcasterScope,
    withFileSystem: Effect.provideService(FileSystem.FileSystem, fs),
    isProjectless: (cwd) => RuntimePolicy.isProjectlessCwd(cwd, scopeServices),
    nonRepoStatus,
  };
  const shareQueuedRefreshStatus = yield* makeQueuedRefreshCoordinator(
    broadcasterScope,
    refreshStatusFor(readerDeps),
  );
  const streams = makeStatusStreams(readerDeps, headWatcher, nonRepoSnapshot);
  return VcsStatusBroadcaster.of({
    streamBranchStatus: streams.streamBranchStatus,
    refreshBranchStatus: streams.refreshBranchStatus,
    streamBranchChanges: Stream.fromPubSub(branchChangesPubSub).pipe(
      Stream.map(({ cwd, refName }) => ({ cwd, refName })),
    ),
    getStatus: getStatusFor(readerDeps),
    refreshLocalStatus: refreshLocalStatusFor(readerDeps),
    refreshAfterCheckout: refreshAfterCheckoutFor(readerDeps),
    refreshStatus: shareQueuedRefreshStatus,
    refreshPullRequestStatus: refreshPullRequestStatusFor(readerDeps),
    streamStatus: streams.streamStatus,
  });
});

export const layer = Layer.effect(VcsStatusBroadcaster, make).pipe(
  Layer.provideMerge(VcsStatusAuthority.layer),
);

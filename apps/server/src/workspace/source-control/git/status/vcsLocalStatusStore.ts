import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import type {
  GitManagerServiceError,
  VcsBranchStatus,
  VcsStatusLocalResult,
  VcsStatusStreamEvent,
} from "@exodus/contracts/workspace";
import type * as KeyedLock from "@exodus/shared/KeyedLock";

import type * as GitVcsDriver from "../driver/GitVcsDriver.ts";
import type * as GitWorkflowService from "../workflows/GitWorkflowService.ts";
import type * as VcsStatusAuthority from "./VcsStatusAuthority.ts";
import type { CachedRemoteStatus } from "./VcsStatusAuthority.ts";

export interface VcsStatusChange {
  readonly cwd: string;
  readonly event: VcsStatusStreamEvent;
}

export interface VcsBranchChange {
  readonly cwd: string;
  readonly refName: string | null;
  readonly isRepo: boolean;
  readonly revision: number;
}

export interface VcsStatusCacheState {
  readonly workflow: GitWorkflowService.GitWorkflowService["Service"];
  readonly authority: VcsStatusAuthority.VcsStatusAuthority["Service"];
  readonly changesPubSub: PubSub.PubSub<VcsStatusChange>;
  readonly branchChangesPubSub: PubSub.PubSub<VcsBranchChange>;
  readonly localRefreshLocks: KeyedLock.KeyedLock<string>;
  readonly remoteWriteLocks: KeyedLock.KeyedLock<string>;
  readonly detailedSubscribers: Map<string, number>;
  readonly branchChangesDemand: Map<string, number>;
  readonly activeRemoteReads: Map<string, number>;
  readonly localRefreshRequests: Map<string, number>;
  readonly upstreamReads: Map<string, GitVcsDriver.GitRemoteStatusDetails>;
  readonly localRefreshResults: Map<
    string,
    {
      readonly startedAt: number;
      readonly local: VcsStatusLocalResult;
      readonly includesBranchChanges: boolean;
    }
  >;
  readonly branches: Map<
    string,
    {
      readonly refName: string | null;
      readonly isRepo: boolean;
      readonly revision: number;
      readonly observation: number;
    }
  >;
  branchRevision: number;
  // A slow detailed read must not replace a newer HEAD-only observation.
  branchObservation: number;
}

const retainSnapshot = (state: VcsStatusCacheState, cwd: string) =>
  state.detailedSubscribers.has(cwd) || state.activeRemoteReads.has(cwd);

const forgetDropped = (state: VcsStatusCacheState, dropped: ReadonlyArray<string>) => {
  for (const cwd of dropped) {
    state.localRefreshResults.delete(cwd);
    state.upstreamReads.delete(cwd);
  }
};

export const trimCachedStatuses = (state: VcsStatusCacheState) =>
  state.authority
    .trim((cwd) => retainSnapshot(state, cwd))
    .pipe(
      Effect.tap((dropped) => Effect.sync(() => forgetDropped(state, dropped))),
      Effect.asVoid,
    );

export const withRemoteWriteLock = <A, E, R>(
  state: VcsStatusCacheState,
  cwd: string,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      state.activeRemoteReads.set(cwd, (state.activeRemoteReads.get(cwd) ?? 0) + 1),
    ),
    () => state.remoteWriteLocks.withLock(cwd, effect),
    () =>
      Effect.sync(() => {
        const remaining = (state.activeRemoteReads.get(cwd) ?? 1) - 1;
        if (remaining === 0) state.activeRemoteReads.delete(cwd);
        else state.activeRemoteReads.set(cwd, remaining);
      }).pipe(Effect.andThen(trimCachedStatuses(state))),
  );

const wantsBranchChanges = (state: VcsStatusCacheState, cwd: string) =>
  state.branchChangesDemand.has(cwd);

export const acquireBranchChangesDemand = (
  state: VcsStatusCacheState,
  cwd: string,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      state.branchChangesDemand.set(cwd, (state.branchChangesDemand.get(cwd) ?? 0) + 1);
    }),
    () =>
      Effect.sync(() => {
        const count = (state.branchChangesDemand.get(cwd) ?? 1) - 1;
        if (count > 0) state.branchChangesDemand.set(cwd, count);
        else state.branchChangesDemand.delete(cwd);
      }),
  );

export const publishBranch = Effect.fn("VcsStatusBroadcaster.publishBranch")(function* (
  state: VcsStatusCacheState,
  cwd: string,
  { refName, isRepo }: { readonly refName: string | null; readonly isRepo: boolean },
  observation: number,
) {
  const previous = state.branches.get(cwd);
  if (previous && previous.observation > observation) return;
  if (previous?.refName === refName && previous.isRepo === isRepo) {
    state.branches.set(cwd, { ...previous, observation });
    return;
  }
  const revision = ++state.branchRevision;
  state.branches.set(cwd, { refName, isRepo, revision, observation });
  yield* PubSub.publish(state.branchChangesPubSub, { cwd, refName, isRepo, revision });
});

export const getCachedStatus = Effect.fn("VcsStatusBroadcaster.getCachedStatus")(function* (
  state: VcsStatusCacheState,
  cwd: string,
) {
  const { snapshot, dropped } = yield* state.authority.getSnapshot(cwd, (key) =>
    retainSnapshot(state, key),
  );
  forgetDropped(state, dropped);
  return snapshot;
});

const readLocalStatus = Effect.fn("VcsStatusBroadcaster.readLocalStatus")(function* (
  state: VcsStatusCacheState,
  cwd: string,
) {
  const includeBranchChanges = wantsBranchChanges(state, cwd);
  const local = yield* state.workflow.localStatus({ cwd }, { includeBranchChanges });
  // A subscriber that shows totals arrived during the read and must not receive it without them.
  if (!includeBranchChanges && wantsBranchChanges(state, cwd)) {
    return {
      local: yield* state.workflow.localStatus({ cwd }, { includeBranchChanges: true }),
      includesBranchChanges: true,
    };
  }
  return { local, includesBranchChanges: includeBranchChanges };
});

const updateCachedLocalStatus = Effect.fn("VcsStatusBroadcaster.updateCachedLocalStatus")(
  function* (
    state: VcsStatusCacheState,
    cwd: string,
    read: { readonly local: VcsStatusLocalResult; readonly includesBranchChanges: boolean },
    observation: number,
    options?: { publish?: boolean },
  ) {
    const { local, includesBranchChanges } = read;
    const remembered = yield* state.authority.rememberLocal(
      cwd,
      local,
      includesBranchChanges,
      (key) => retainSnapshot(state, key),
      options?.publish,
    );
    forgetDropped(state, remembered.dropped);
    yield* publishBranch(state, cwd, local, observation);
    if (remembered.remoteUpdate !== null) {
      yield* PubSub.publish(state.changesPubSub, {
        cwd,
        event: { _tag: "remoteUpdated", remote: remembered.remoteUpdate.value },
      });
    }
    if (options?.publish && remembered.localChanged) {
      yield* PubSub.publish(state.changesPubSub, {
        cwd,
        event: { _tag: "localUpdated", local },
      });
    }
    return local;
  },
);

export const updateCachedRemoteStatus = Effect.fn("VcsStatusBroadcaster.updateCachedRemoteStatus")(
  function* (
    state: VcsStatusCacheState,
    cwd: string,
    remote: CachedRemoteStatus | null,
    options?: { publish?: boolean },
  ) {
    state.upstreamReads.delete(cwd);
    const remembered = yield* state.authority.rememberRemote(
      cwd,
      remote,
      (key) => retainSnapshot(state, key),
      options?.publish,
    );
    forgetDropped(state, remembered.dropped);
    if (options?.publish && remembered.changed) {
      yield* PubSub.publish(state.changesPubSub, {
        cwd,
        event: { _tag: "remoteUpdated", remote: remembered.value },
      });
    }
    return remembered.value;
  },
);

const loadLocalStatus = Effect.fn("VcsStatusBroadcaster.loadLocalStatus")(function* (
  state: VcsStatusCacheState,
  cwd: string,
  options?: { publish?: boolean },
) {
  const observation = ++state.branchObservation;
  return yield* updateCachedLocalStatus(
    state,
    cwd,
    yield* readLocalStatus(state, cwd),
    observation,
    options,
  );
});

const getOrLoadLocalStatusUnlocked = Effect.fn("VcsStatusBroadcaster.getOrLoadLocalStatus")(
  function* (state: VcsStatusCacheState, cwd: string) {
    const cached = yield* getCachedStatus(state, cwd);
    if (cached?.local) {
      if (cached.local.includesBranchChanges || !wantsBranchChanges(state, cwd)) {
        const branch = yield* state.workflow.currentBranch(cwd);
        if (branch === cached.local.value.refName) return cached.local.value;
      }
      yield* state.workflow.invalidateLocalStatusReads(cwd);
      return yield* loadLocalStatus(state, cwd, { publish: true });
    }
    return yield* loadLocalStatus(state, cwd, {
      publish: cached?.localPublicationPending === true && state.detailedSubscribers.has(cwd),
    });
  },
);

export const getOrLoadLocalStatus = (state: VcsStatusCacheState, cwd: string) =>
  state.localRefreshLocks.withLock(cwd, getOrLoadLocalStatusUnlocked(state, cwd));

export const getStatusParts = Effect.fn("VcsStatusBroadcaster.getStatusParts")(function* (
  state: VcsStatusCacheState,
  cwd: string,
) {
  const cached = yield* getCachedStatus(state, cwd);
  if (cached?.local) {
    return { local: cached.local.value, remote: cached.remote?.value ?? null };
  }
  return { local: yield* getOrLoadLocalStatus(state, cwd), remote: null };
});

export const refreshLocalStatusCore = Effect.fn("VcsStatusBroadcaster.refreshLocalStatusCore")(
  function* (state: VcsStatusCacheState, cwd: string) {
    const requestedAt = (state.localRefreshRequests.get(cwd) ?? 0) + 1;
    state.localRefreshRequests.set(cwd, requestedAt);
    return yield* state.localRefreshLocks.withLock(
      cwd,
      Effect.gen(function* () {
        const shared = state.localRefreshResults.get(cwd);
        if (
          shared !== undefined &&
          shared.startedAt >= requestedAt &&
          (shared.includesBranchChanges || !wantsBranchChanges(state, cwd))
        ) {
          return shared.local;
        }
        const startedAt = state.localRefreshRequests.get(cwd) ?? requestedAt;
        yield* state.workflow.invalidateLocalStatusReads(cwd);
        const observation = ++state.branchObservation;
        const read = yield* readLocalStatus(state, cwd);
        state.localRefreshResults.set(cwd, { startedAt, ...read });
        return yield* updateCachedLocalStatus(state, cwd, read, observation, { publish: true });
      }),
    );
  },
);

export const readHeadBranch = Effect.fn("VcsStatusBroadcaster.readHeadBranch")(function* (
  state: VcsStatusCacheState,
  cwd: string,
) {
  const observation = ++state.branchObservation;
  const refName = yield* state.workflow.currentBranch(cwd);
  // A null branch is a detached HEAD or a checkout that is gone, such as a removed worktree.
  const isRepo = refName !== null || (yield* state.workflow.repositoryRoot(cwd)) !== null;
  return { observation, refName, isRepo };
});

// Keep cache invalidation serialized with detailed reads and refreshes.
export const refreshBranchStatusCore = Effect.fn("VcsStatusBroadcaster.refreshBranchStatusCore")(
  (
    state: VcsStatusCacheState,
    cwd: string,
  ): Effect.Effect<VcsBranchStatus & { readonly revision: number }, GitManagerServiceError> =>
    state.localRefreshLocks.withLock(
      cwd,
      Effect.gen(function* () {
        if (state.detailedSubscribers.has(cwd)) {
          const local = yield* getOrLoadLocalStatusUnlocked(state, cwd);
          return (
            state.branches.get(cwd) ?? { refName: local.refName, isRepo: local.isRepo, revision: 0 }
          );
        }
        const { observation, refName, isRepo } = yield* readHeadBranch(state, cwd);
        // HEAD cannot certify working-tree totals, even when it has not moved.
        state.localRefreshResults.delete(cwd);
        yield* state.workflow.invalidateLocalStatusReads(cwd);
        yield* state.authority.clearLocalSnapshot(cwd);
        if (state.detailedSubscribers.has(cwd)) {
          const local = yield* loadLocalStatus(state, cwd, { publish: true });
          return (
            state.branches.get(cwd) ?? { refName: local.refName, isRepo: local.isRepo, revision: 0 }
          );
        }
        yield* publishBranch(state, cwd, { refName, isRepo }, observation);
        return state.branches.get(cwd) ?? { refName, isRepo, revision: 0 };
      }),
    ),
);

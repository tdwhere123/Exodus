import { CheckpointRef, type ProjectId, type ThreadId } from "@exodus/contracts/protocol/identity";
import { VcsUnsupportedOperationError, type VcsError } from "@exodus/contracts/workspace";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as RuntimePolicy from "../../project/store/WorkspaceRuntimePolicy.ts";
import type * as VcsDriver from "./driver/VcsDriver.ts";
import * as VcsDriverRegistry from "./driver/VcsDriverRegistry.ts";
import { GitCheckpointPort } from "./GitCheckpointPort.ts";
import * as GitService from "./GitService.ts";
import {
  CheckpointBaselineCaptureError,
  CheckpointCaptureError,
  executeBaselineCapture,
  executeCaptureRepositoryTurn,
  executeCaptureTurnSnapshot,
  executeMaterializeBaselineStatus,
  type CaptureExecutionCtx,
  type CaptureTurnSnapshotResult,
  type MaybeCwd,
  type RepoState,
  type RepositoryTurnCaptureResult,
} from "./gitCheckpointCapture.ts";
import {
  nestedScopePaths,
  patchBetweenCheckpoints,
  scopeRefWith,
  type CheckpointStatus,
  type ScopeFolderRef,
} from "./gitCheckpointDiff.ts";
import {
  CheckpointDeleteStaleRefsError,
  CheckpointRestoreError,
  executeAtomicRestore,
  type RestoreTarget,
} from "./gitCheckpointRestore.ts";

export { CheckpointBaselineCaptureError, CheckpointCaptureError } from "./gitCheckpointCapture.ts";
export { CheckpointDeleteStaleRefsError, CheckpointRestoreError } from "./gitCheckpointRestore.ts";
export type {
  CaptureTurnSnapshotResult,
  RepositoryTurnCaptureResult,
} from "./gitCheckpointCapture.ts";

const REPOSITORY_SCOPE_CONCURRENCY = 6;
export interface ProjectScopeHint {
  readonly projectId?: ProjectId | null | undefined;
  readonly threadId?: ThreadId | undefined;
}

export interface GitTurnCheckpointServiceShape {
  readonly isGitRepository: (
    cwd: MaybeCwd,
    hint?: ProjectScopeHint,
  ) => Effect.Effect<boolean, VcsError>;
  readonly hasCheckpointRef: (
    input: { readonly cwd: MaybeCwd; readonly checkpointRef: CheckpointRef } & ProjectScopeHint,
  ) => Effect.Effect<boolean, VcsError>;
  readonly nestedScopePaths: <Id extends string>(
    scopes: ReadonlyArray<{ readonly id: Id; readonly cwd: string }>,
  ) => Effect.Effect<ReadonlyMap<Id, ReadonlyArray<string>>>;
  readonly capturesSoFar: (cwd: string) => Effect.Effect<number>;
  readonly captureBaseline: (
    input: {
      readonly scope: { readonly id: string; readonly cwd: MaybeCwd };
      readonly ordinalWithinScope: number;
      readonly excludePaths?: ReadonlyArray<string>;
      readonly repositories?: ReadonlyArray<ScopeFolderRef>;
    } & ProjectScopeHint,
  ) => Effect.Effect<void, CheckpointBaselineCaptureError>;
  readonly materializeBaselineStatus: (
    input: {
      readonly scopeId: string;
      readonly cwd: MaybeCwd;
      readonly ordinalWithinScope: number;
      readonly forceMissing?: boolean;
    } & ProjectScopeHint,
  ) => Effect.Effect<
    { readonly ref: CheckpointRef; readonly status: "ready" | "missing" | "error" },
    CheckpointCaptureError
  >;
  readonly captureTurnSnapshot: (
    input: {
      readonly scopeId: string;
      readonly cwd: MaybeCwd;
      readonly ordinalWithinScope: number;
      readonly forceMissing?: boolean;
      readonly excludePaths?: ReadonlyArray<string>;
      readonly capturesBeforeLock?: number;
      readonly cleanHead?: string;
    } & ProjectScopeHint,
  ) => Effect.Effect<CaptureTurnSnapshotResult, CheckpointCaptureError>;
  readonly captureRepositoryTurn: (
    input: {
      readonly scopeId: string;
      readonly cwd: MaybeCwd;
      readonly ordinalWithinScope: number;
      readonly excludePaths?: ReadonlyArray<string>;
    } & ProjectScopeHint,
  ) => Effect.Effect<Option.Option<RepositoryTurnCaptureResult>, CheckpointCaptureError>;
  readonly diffCheckpoints: (
    input: Omit<VcsDriver.VcsDiffCheckpointsInput, "cwd"> & {
      readonly cwd: MaybeCwd;
    } & ProjectScopeHint,
  ) => Effect.Effect<string, VcsError>;
  readonly patchBetween: (
    input: {
      readonly cwd: MaybeCwd;
      readonly fromCheckpointRef: CheckpointRef;
      readonly toCheckpointRef: CheckpointRef;
      readonly ignoreWhitespace: boolean;
      readonly excludePaths?: ReadonlyArray<string>;
      readonly maxOutputBytes: number;
    } & ProjectScopeHint,
  ) => Effect.Effect<string, VcsError>;
  readonly restore: (
    input: {
      readonly targets: ReadonlyArray<RestoreTarget & { readonly status: CheckpointStatus }>;
      readonly scopes: ReadonlyArray<ScopeFolderRef>;
      readonly allowDirty?: boolean;
    } & ProjectScopeHint,
  ) => Effect.Effect<void, CheckpointRestoreError>;
  readonly deleteRefs: (
    input: {
      readonly scopeId?: string;
      readonly cwd: MaybeCwd;
      readonly checkpointRefs: ReadonlyArray<CheckpointRef>;
      readonly checkpointIds?: ReadonlyArray<string>;
    } & ProjectScopeHint,
  ) => Effect.Effect<void, CheckpointDeleteStaleRefsError>;
  readonly discardScopeSnapshots: (
    input: {
      readonly scopes: ReadonlyArray<ScopeFolderRef>;
      readonly ordinals: ReadonlyArray<number>;
    } & ProjectScopeHint,
  ) => Effect.Effect<void>;
}

export class GitTurnCheckpointService extends Context.Service<
  GitTurnCheckpointService,
  GitTurnCheckpointServiceShape
>()("@exodus/server/workspace/source-control/git/GitTurnCheckpointService") {}

const resolveProjectless = Effect.fn("GitTurnCheckpointService.resolveProjectless")(function* (
  scopeServices: RuntimePolicy.ProjectScopeServices,
  cwd: MaybeCwd,
  hint?: ProjectScopeHint,
) {
  if (
    cwd == null ||
    cwd.trim() === "" ||
    (yield* RuntimePolicy.isProjectlessCwd(cwd, scopeServices))
  )
    return true;
  if (hint?.projectId === undefined && hint?.threadId === undefined) return false;
  return yield* RuntimePolicy.isProjectlessSession(
    {
      cwd,
      ...(hint.projectId === undefined ? {} : { projectId: hint.projectId }),
      ...(hint.threadId === undefined ? {} : { threadId: hint.threadId }),
    },
    scopeServices,
  );
});

const probeInsideWorkTree = (
  gitServiceOpt: Option.Option<GitService.GitService["Service"]>,
  vcsRegistryOpt: Option.Option<VcsDriverRegistry.VcsDriverRegistry["Service"]>,
  cwd: string,
) => {
  if (Option.isSome(gitServiceOpt)) return gitServiceOpt.value.isInsideWorkTree(cwd);
  if (Option.isSome(vcsRegistryOpt))
    return vcsRegistryOpt.value.get("git").pipe(Effect.flatMap((d) => d.isInsideWorkTree(cwd)));
  return Effect.fail(
    new VcsUnsupportedOperationError({
      operation: "GitTurnCheckpointService.isGitRepository",
      kind: "git",
      detail: "Neither GitService nor VcsDriverRegistry is available to probe Git repositories.",
    }),
  );
};

const discardSnapshotsWith = (
  ctx: CaptureExecutionCtx,
  input: {
    readonly scopes: ReadonlyArray<ScopeFolderRef>;
    readonly ordinals: ReadonlyArray<number>;
  },
) =>
  input.scopes.length === 0 || input.ordinals.length === 0
    ? Effect.void
    : Effect.forEach(
        input.scopes,
        (scope) =>
          Effect.gen(function* () {
            if (yield* ctx.isProjectless(scope.cwd)) return;
            yield* ctx.withLock(
              scope.cwd,
              Effect.gen(function* () {
                ctx.repoStates.delete(scope.id);
                const refs = yield* Effect.forEach(input.ordinals, (o) =>
                  scopeRefWith(ctx.crypto, scope.id, `ordinal/${o}`),
                );
                yield* ctx.port.deleteCheckpointRefs({ cwd: scope.cwd, checkpointRefs: refs });
              }),
            );
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("git turn checkpoint stale snapshots kept", {
                scopeId: scope.id,
                cause: String(cause),
              }),
            ),
          ),
        { concurrency: REPOSITORY_SCOPE_CONCURRENCY, discard: true },
      );

const make = Effect.gen(function* () {
  const port = yield* GitCheckpointPort;
  const gitServiceOpt = yield* Effect.serviceOption(GitService.GitService);
  const vcsRegistryOpt = yield* Effect.serviceOption(VcsDriverRegistry.VcsDriverRegistry);
  const crypto = yield* Digest.Digest;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scopeServices = yield* RuntimePolicy.captureProjectScopeServices();
  const locks = yield* KeyedLock.make<string>();
  const timeouts = yield* Cache.make<string, number>({
    capacity: 128,
    lookup: () => Effect.succeed(0),
  });
  const lastCaptures = new Map<string, { readonly count: number; readonly timedOut: boolean }>();
  const repoStates = new Map<string, RepoState>();

  const isGitRepository: GitTurnCheckpointServiceShape["isGitRepository"] = Effect.fn(
    "GitTurnCheckpointService.isGitRepository",
  )(function* (cwd, hint) {
    if (cwd == null || cwd.trim() === "" || (yield* resolveProjectless(scopeServices, cwd, hint)))
      return false;
    return yield* probeInsideWorkTree(gitServiceOpt, vcsRegistryOpt, cwd);
  });
  const computeNested: GitTurnCheckpointServiceShape["nestedScopePaths"] = (scopes) =>
    nestedScopePaths(scopes).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  const captureCtxFor = (hint?: ProjectScopeHint): CaptureExecutionCtx => ({
    port,
    crypto,
    isProjectless: (cwd) => resolveProjectless(scopeServices, cwd, hint),
    isGitRepository: (cwd) => isGitRepository(cwd, hint),
    withLock: (cwd, effect) => locks.withLock(cwd, effect),
    computeNested,
    timeouts,
    lastCaptures,
    repoStates,
    capturesSoFar: (cwd) => lastCaptures.get(cwd)?.count ?? 0,
    noteCapture: (cwd, timedOut) =>
      Effect.sync(() => {
        lastCaptures.set(cwd, { count: (lastCaptures.get(cwd)?.count ?? 0) + 1, timedOut });
      }),
  });

  return GitTurnCheckpointService.of({
    isGitRepository,
    hasCheckpointRef: Effect.fn("GitTurnCheckpointService.hasCheckpointRef")(function* (input) {
      if (yield* resolveProjectless(scopeServices, input.cwd, input)) return false;
      return yield* port.hasCheckpointRef({
        cwd: input.cwd!,
        checkpointRef: input.checkpointRef,
      });
    }),
    nestedScopePaths: computeNested,
    capturesSoFar: Effect.fn("GitTurnCheckpointService.capturesSoFar")((cwd) =>
      Effect.sync(() => lastCaptures.get(cwd)?.count ?? 0),
    ),
    captureBaseline: Effect.fn("GitTurnCheckpointService.captureBaseline")((input) =>
      executeBaselineCapture(captureCtxFor(input), input),
    ),
    materializeBaselineStatus: Effect.fn("GitTurnCheckpointService.materializeBaselineStatus")(
      (input) => executeMaterializeBaselineStatus(captureCtxFor(input), input),
    ),
    captureTurnSnapshot: Effect.fn("GitTurnCheckpointService.captureTurnSnapshot")((input) =>
      executeCaptureTurnSnapshot(captureCtxFor(input), input),
    ),
    captureRepositoryTurn: Effect.fn("GitTurnCheckpointService.captureRepositoryTurn")((input) =>
      executeCaptureRepositoryTurn(captureCtxFor(input), input),
    ),
    diffCheckpoints: Effect.fn("GitTurnCheckpointService.diffCheckpoints")(function* (input) {
      if (yield* resolveProjectless(scopeServices, input.cwd, input)) return "";
      return yield* port.diffCheckpoints({ ...input, cwd: input.cwd! });
    }),
    patchBetween: Effect.fn("GitTurnCheckpointService.patchBetween")(function* (input) {
      if (yield* resolveProjectless(scopeServices, input.cwd, input)) return "";
      return yield* patchBetweenCheckpoints(port, { ...input, cwd: input.cwd! });
    }),
    restore: Effect.fn("GitTurnCheckpointService.restore")((input) =>
      executeAtomicRestore(
        {
          port,
          crypto,
          isProjectless: (cwd) => resolveProjectless(scopeServices, cwd, input),
          withLock: (cwd, effect) => locks.withLock(cwd, effect),
          computeNested,
          onResetScopeState: (id) => {
            repoStates.delete(id);
          },
        },
        input,
      ),
    ),
    deleteRefs: Effect.fn("GitTurnCheckpointService.deleteRefs")(function* (input) {
      if (input.checkpointRefs.length === 0) return;
      const projectless = yield* resolveProjectless(scopeServices, input.cwd, input);
      if (projectless) return;
      yield* locks
        .withLock(
          input.cwd!,
          port.deleteCheckpointRefs({
            cwd: input.cwd!,
            checkpointRefs: input.checkpointRefs,
          }),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new CheckpointDeleteStaleRefsError({
                scopeId: input.scopeId ?? input.cwd ?? "",
                checkpointIds: [...(input.checkpointIds ?? [])],
                cause,
              }),
          ),
        );
    }),
    discardScopeSnapshots: Effect.fn("GitTurnCheckpointService.discardScopeSnapshots")((input) =>
      discardSnapshotsWith(captureCtxFor(input), input),
    ),
  });
});

export const layer = Layer.effect(GitTurnCheckpointService, make);

export const layerCheckpointPortFromVcsRegistry: Layer.Layer<
  GitCheckpointPort,
  never,
  VcsDriverRegistry.VcsDriverRegistry
> = Layer.effect(
  GitCheckpointPort,
  VcsDriverRegistry.VcsDriverRegistry.use((r) =>
    r.get("git").pipe(
      Effect.map((driver) => driver.checkpoints),
      Effect.orDie,
    ),
  ),
);

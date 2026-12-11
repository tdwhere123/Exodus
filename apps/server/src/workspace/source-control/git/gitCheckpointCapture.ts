import { CheckpointRef, NonNegativeInt } from "@exodus/contracts/protocol/identity";
import type { VcsError } from "@exodus/contracts/workspace";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as VcsDriver from "./driver/VcsDriver.ts";
import {
  scopeRefWith,
  summarizeCheckpointDiffFiles,
  type ScopeFolderRef,
  type TurnDiffFileEntry,
} from "./gitCheckpointDiff.ts";

const BASELINE_CAPTURE_BUDGET = "5 seconds";
const REPOSITORY_SCOPE_CONCURRENCY = 6;

export type MaybeCwd = string | null | undefined;
export type RepoState = {
  readonly ordinal: number;
  readonly cleanHead: string | null;
  readonly seenAt: number;
};
export interface CaptureTurnSnapshotResult {
  readonly ref: CheckpointRef;
  readonly status: "ready" | "missing" | "error";
  readonly files: ReadonlyArray<TurnDiffFileEntry>;
  readonly summaryFailed: boolean;
}
export interface RepositoryTurnCaptureResult {
  readonly baselineRef: CheckpointRef;
  readonly baselineStatus: "ready" | "missing" | "error";
  readonly capture: CaptureTurnSnapshotResult;
}

export class CheckpointBaselineCaptureError extends Schema.TaggedError<CheckpointBaselineCaptureError>()(
  "CheckpointBaselineCaptureError",
  {
    scopeId: Schema.String,
    ordinalWithinScope: NonNegativeInt,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class CheckpointCaptureError extends Schema.TaggedError<CheckpointCaptureError>()(
  "CheckpointCaptureError",
  { scopeId: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export interface CaptureExecutionCtx {
  readonly port: VcsDriver.VcsCheckpointOps;
  readonly crypto: Digest.Digest["Service"];
  readonly isProjectless: (cwd: MaybeCwd) => Effect.Effect<boolean>;
  readonly isGitRepository: (cwd: MaybeCwd) => Effect.Effect<boolean, VcsError>;
  readonly withLock: <A, E, R>(
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly computeNested: <Id extends string>(
    scopes: ReadonlyArray<{ readonly id: Id; readonly cwd: string }>,
  ) => Effect.Effect<ReadonlyMap<Id, ReadonlyArray<string>>>;
  readonly timeouts: Cache.Cache<string, number, never>;
  readonly lastCaptures: Map<string, { readonly count: number; readonly timedOut: boolean }>;
  readonly repoStates: Map<string, RepoState>;
  readonly capturesSoFar: (cwd: string) => number;
  readonly noteCapture: (cwd: string, timedOut: boolean) => Effect.Effect<void>;
}

const probeRepo = (ctx: CaptureExecutionCtx, scopeId: string, cwd: string) =>
  ctx.isGitRepository(cwd).pipe(
    Effect.map((ok) => (ok ? ("repository" as const) : ("missing" as const))),
    Effect.catch((cause) =>
      Effect.logWarning("git turn checkpoint repository probe failed", {
        scopeId,
        cause: String(cause),
      }).pipe(Effect.as("error" as const)),
    ),
  );

const captureWorkspaceWithBackoff = Effect.fn(
  "GitTurnCheckpointService.captureWorkspaceCheckpoint",
)(function* (
  ctx: Pick<CaptureExecutionCtx, "port" | "timeouts" | "noteCapture">,
  input: VcsDriver.VcsCaptureCheckpointInput,
  baseline = false,
) {
  const capture = ctx.port.captureCheckpoint(input);
  yield* (baseline ? capture.pipe(Effect.timeout(BASELINE_CAPTURE_BUDGET)) : capture).pipe(
    Effect.tap(() =>
      Effect.andThen(Cache.invalidate(ctx.timeouts, input.cwd), ctx.noteCapture(input.cwd, false)),
    ),
    Effect.tapError((error) =>
      error._tag === "VcsProcessTimeoutError" || error._tag === "TimeoutError"
        ? Cache.get(ctx.timeouts, input.cwd).pipe(
            Effect.flatMap((prev) => Cache.set(ctx.timeouts, input.cwd, prev + 1)),
            Effect.andThen(ctx.noteCapture(input.cwd, !baseline)),
          )
        : Effect.andThen(
            Cache.invalidate(ctx.timeouts, input.cwd),
            ctx.noteCapture(input.cwd, false),
          ),
    ),
  );
});

const captureScopeBaseline = (
  ctx: CaptureExecutionCtx,
  scope: ScopeFolderRef,
  ordinal: number,
  excludePaths: ReadonlyArray<string> | undefined,
) =>
  ctx
    .withLock(
      scope.cwd,
      Effect.gen(function* () {
        if (!(yield* ctx.isGitRepository(scope.cwd))) return;
        const checkpointRef = yield* scopeRefWith(ctx.crypto, scope.id, `ordinal/${ordinal}`);
        if (yield* ctx.port.hasCheckpointRef({ cwd: scope.cwd, checkpointRef })) return;
        const count = yield* Cache.getOption(ctx.timeouts, scope.cwd);
        if (Option.isSome(count) && count.value >= 2) {
          return yield* Effect.logWarning(
            "git turn checkpoint baseline skipped after repeated capture timeouts",
            { scopeId: scope.id, ordinalWithinScope: ordinal },
          );
        }
        yield* captureWorkspaceWithBackoff(
          ctx,
          {
            cwd: scope.cwd,
            checkpointRef,
            ...(excludePaths === undefined ? {} : { excludePaths }),
          },
          true,
        ).pipe(Effect.catchTags({ VcsUnsupportedOperationError: () => Effect.void }));
      }),
    )
    .pipe(
      Effect.mapError(
        (cause) =>
          new CheckpointBaselineCaptureError({
            scopeId: scope.id,
            ordinalWithinScope: ordinal,
            cause,
          }),
      ),
    );

const noteRepoBaseline = (
  ctx: CaptureExecutionCtx,
  repo: ScopeFolderRef,
  ordinal: number,
  excludePaths: ReadonlyArray<string> | undefined,
) =>
  ctx
    .withLock(
      repo.cwd,
      Effect.gen(function* () {
        if (
          (yield* ctx.isProjectless(repo.cwd)) ||
          ctx.repoStates.get(repo.id)?.ordinal === ordinal
        ) {
          return;
        }
        const cleanHead = yield* ctx.port.resolveCleanHead(repo.cwd);
        if (cleanHead === null) {
          const checkpointRef = yield* scopeRefWith(ctx.crypto, repo.id, `ordinal/${ordinal}`);
          if (!(yield* ctx.port.hasCheckpointRef({ cwd: repo.cwd, checkpointRef }))) {
            yield* ctx.port.captureCheckpoint({
              cwd: repo.cwd,
              checkpointRef,
              ...(excludePaths === undefined ? {} : { excludePaths }),
            });
          }
        }
        const seenAt = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        ctx.repoStates.set(repo.id, { ordinal, cleanHead, seenAt });
      }),
    )
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("git turn checkpoint repository baseline failed", {
          scopeId: repo.id,
          cause,
        }),
      ),
    );

export const executeBaselineCapture = Effect.fn("GitTurnCheckpointService.captureBaseline")(
  function* (
    ctx: CaptureExecutionCtx,
    input: {
      readonly scope: { readonly id: string; readonly cwd: MaybeCwd };
      readonly ordinalWithinScope: number;
      readonly excludePaths?: ReadonlyArray<string>;
      readonly repositories?: ReadonlyArray<ScopeFolderRef>;
    },
  ) {
    const cwd = input.scope.cwd;
    if (cwd == null || cwd.trim() === "" || (yield* ctx.isProjectless(cwd))) return;
    const repos = input.repositories ?? [];
    const rootScope = { id: input.scope.id, cwd };
    if (repos.length === 0) {
      return yield* captureScopeBaseline(
        ctx,
        rootScope,
        input.ordinalWithinScope,
        input.excludePaths,
      );
    }
    const nested = yield* ctx.computeNested([rootScope, ...repos]);
    const [root] = yield* Effect.all(
      [
        Effect.exit(
          captureScopeBaseline(
            ctx,
            rootScope,
            input.ordinalWithinScope,
            input.excludePaths ?? nested.get(rootScope.id),
          ),
        ),
        Effect.forEach(
          repos,
          (repo) => noteRepoBaseline(ctx, repo, input.ordinalWithinScope, nested.get(repo.id)),
          { concurrency: REPOSITORY_SCOPE_CONCURRENCY, discard: true },
        ).pipe(
          Effect.timeoutOption(BASELINE_CAPTURE_BUDGET),
          Effect.tap((timed) =>
            Option.isNone(timed)
              ? Effect.logWarning(
                  "git turn checkpoint repository baselines timed out; continuing without remaining baselines",
                  { scopeCount: repos.length },
                )
              : Effect.void,
          ),
        ),
      ],
      { concurrency: 2 },
    );
    if (Exit.isFailure(root)) return yield* Effect.failCause(root.cause);
  },
);

export const executeMaterializeBaselineStatus = (
  ctx: CaptureExecutionCtx,
  input: {
    readonly scopeId: string;
    readonly cwd: MaybeCwd;
    readonly ordinalWithinScope: number;
    readonly forceMissing?: boolean;
  },
) => {
  const cwd = input.cwd;
  if (cwd == null || cwd.trim() === "") {
    return scopeRefWith(ctx.crypto, input.scopeId, `ordinal/${input.ordinalWithinScope}`).pipe(
      Effect.map((ref) => ({ ref, status: "missing" as const })),
    );
  }
  return ctx
    .withLock(
      cwd,
      Effect.gen(function* () {
        const ref = yield* scopeRefWith(
          ctx.crypto,
          input.scopeId,
          `ordinal/${input.ordinalWithinScope}`,
        );
        if (input.forceMissing === true || (yield* ctx.isProjectless(cwd))) {
          return { ref, status: "missing" as const };
        }
        const repository = yield* probeRepo(ctx, input.scopeId, cwd);
        if (repository !== "repository") return { ref, status: repository };
        const status = yield* ctx.port.hasCheckpointRef({ cwd, checkpointRef: ref }).pipe(
          Effect.map((exists) => (exists ? ("ready" as const) : ("missing" as const))),
          Effect.catch((cause) =>
            Effect.logWarning("git turn checkpoint baseline ref lookup failed", {
              scopeId: input.scopeId,
              checkpointRef: ref,
              cause: String(cause),
            }).pipe(Effect.as("error" as const)),
          ),
        );
        return { ref, status };
      }),
    )
    .pipe(
      Effect.mapError((cause) => new CheckpointCaptureError({ scopeId: input.scopeId, cause })),
    );
};

export const executeCaptureTurnSnapshot = (
  ctx: CaptureExecutionCtx,
  input: {
    readonly scopeId: string;
    readonly cwd: MaybeCwd;
    readonly ordinalWithinScope: number;
    readonly forceMissing?: boolean;
    readonly excludePaths?: ReadonlyArray<string>;
    readonly capturesBeforeLock?: number;
    readonly cleanHead?: string;
  },
) => {
  const cwd = input.cwd;
  const refEffect = scopeRefWith(ctx.crypto, input.scopeId, `ordinal/${input.ordinalWithinScope}`);
  if (input.forceMissing === true || cwd == null || cwd.trim() === "") {
    return refEffect.pipe(
      Effect.map((ref) => ({ ref, status: "missing" as const, files: [], summaryFailed: false })),
    );
  }
  return ctx
    .withLock(
      cwd,
      Effect.gen(function* () {
        const capturesBefore = input.capturesBeforeLock ?? ctx.capturesSoFar(cwd);
        const ref = yield* refEffect;
        if (yield* ctx.isProjectless(cwd))
          return { ref, status: "missing" as const, files: [], summaryFailed: false };
        const previousRef = yield* scopeRefWith(
          ctx.crypto,
          input.scopeId,
          `ordinal/${Math.max(0, input.ordinalWithinScope - 1)}`,
        );
        const repository = yield* probeRepo(ctx, input.scopeId, cwd);
        if (repository !== "repository")
          return { ref, status: repository, files: [], summaryFailed: false };
        const lastCapture = ctx.lastCaptures.get(cwd);
        const skippedOnTimeout =
          input.cleanHead === undefined &&
          lastCapture !== undefined &&
          lastCapture.timedOut &&
          lastCapture.count > capturesBefore;
        const status = skippedOnTimeout
          ? yield* Effect.logWarning(
              "git turn checkpoint capture skipped after a capture timed out in its folder",
              { scopeId: input.scopeId, checkpointRef: ref },
            ).pipe(Effect.as("error" as const))
          : yield* (
              input.cleanHead === undefined
                ? captureWorkspaceWithBackoff(ctx, {
                    cwd,
                    checkpointRef: ref,
                    ...(input.ordinalWithinScope > 0 ? { previousCheckpointRef: previousRef } : {}),
                    ...(input.excludePaths === undefined
                      ? {}
                      : { excludePaths: input.excludePaths }),
                  })
                : ctx.port.captureHeadCheckpoint({ cwd, checkpointRef: ref, head: input.cleanHead })
            ).pipe(
              Effect.as("ready" as const),
              Effect.catchTags({
                VcsUnsupportedOperationError: () => Effect.succeed("missing" as const),
              }),
              Effect.catch((cause) =>
                Effect.logWarning("git turn checkpoint capture failed", {
                  scopeId: input.scopeId,
                  checkpointRef: ref,
                  cause: String(cause),
                }).pipe(Effect.as("error" as const)),
              ),
            );
        if (status !== "ready") return { ref, status, files: [], summaryFailed: false };
        const summary = yield* summarizeCheckpointDiffFiles(ctx.port, {
          cwd,
          fromCheckpointRef: previousRef,
          toCheckpointRef: ref,
          ...(input.excludePaths === undefined ? {} : { excludePaths: input.excludePaths }),
        });
        return { ref, status: "ready" as const, ...summary };
      }),
    )
    .pipe(
      Effect.mapError((cause) => new CheckpointCaptureError({ scopeId: input.scopeId, cause })),
    );
};

export const executeCaptureRepositoryTurn = Effect.fn(
  "GitTurnCheckpointService.captureRepositoryTurn",
)(function* (
  ctx: CaptureExecutionCtx,
  input: {
    readonly scopeId: string;
    readonly cwd: MaybeCwd;
    readonly ordinalWithinScope: number;
    readonly excludePaths?: ReadonlyArray<string>;
  },
) {
  const cwd = input.cwd;
  if (cwd == null || cwd.trim() === "" || (yield* ctx.isProjectless(cwd))) return Option.none();
  const baselineOrdinal = input.ordinalWithinScope - 1;
  const capturesBeforeLock = ctx.capturesSoFar(cwd);
  const start = yield* ctx.withLock(
    cwd,
    Effect.gen(function* () {
      const cleanHead = yield* ctx.port
        .resolveCleanHead(cwd)
        .pipe(Effect.orElseSucceed(() => null));
      const stored = ctx.repoStates.get(input.scopeId);
      const known = stored?.ordinal === baselineOrdinal ? stored : undefined;
      const cleanAtStart = known?.cleanHead ?? null;
      if (cleanHead !== null && cleanAtStart === cleanHead)
        return { changed: false as const, cleanHead };
      const baselineRef = yield* scopeRefWith(
        ctx.crypto,
        input.scopeId,
        `ordinal/${baselineOrdinal}`,
      );
      if (
        !(yield* ctx.port
          .hasCheckpointRef({ cwd, checkpointRef: baselineRef })
          .pipe(Effect.orElseSucceed(() => false)))
      ) {
        if (known !== undefined && cleanAtStart !== null) {
          yield* ctx.port
            .captureHeadCheckpoint({
              cwd,
              checkpointRef: baselineRef,
              head: cleanAtStart,
              seenAt: known.seenAt,
            })
            .pipe(Effect.ignore);
        } else if (cleanHead !== null) return { changed: false as const, cleanHead };
      }
      return { changed: true as const, cleanHead };
    }),
  );
  const seenAt = Math.floor((yield* Clock.currentTimeMillis) / 1000);
  if (!start.changed) {
    ctx.repoStates.set(input.scopeId, {
      ordinal: input.ordinalWithinScope,
      cleanHead: start.cleanHead,
      seenAt,
    });
    return Option.none();
  }
  const baseline = yield* executeMaterializeBaselineStatus(ctx, {
    ...input,
    ordinalWithinScope: baselineOrdinal,
  });
  const capture = yield* executeCaptureTurnSnapshot(ctx, {
    ...input,
    capturesBeforeLock,
    ...(start.cleanHead === null ? {} : { cleanHead: start.cleanHead }),
  });
  if (capture.status !== "ready") {
    ctx.repoStates.delete(input.scopeId);
    return Option.some({ baselineRef: baseline.ref, baselineStatus: baseline.status, capture });
  }
  ctx.repoStates.set(input.scopeId, {
    ordinal: input.ordinalWithinScope,
    cleanHead: start.cleanHead,
    seenAt,
  });
  return !capture.summaryFailed && capture.files.length === 0 && baseline.status === "ready"
    ? Option.none()
    : Option.some({ baselineRef: baseline.ref, baselineStatus: baseline.status, capture });
});

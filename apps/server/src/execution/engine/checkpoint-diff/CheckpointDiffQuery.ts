import {
  OrchestrationGetTurnDiffResult,
  type OrchestrationGetFullThreadDiffInput,
  type OrchestrationGetFullThreadDiffResult,
  type OrchestrationGetTurnDiffInput,
  type OrchestrationGetTurnDiffResult as OrchestrationGetTurnDiffResultType,
  type ThreadTurnRepositoryDiff,
} from "@exodus/contracts/workspace";
import type { CheckpointRef, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { CHECKPOINT_DIFF_MAX_OUTPUT_BYTES } from "../../../workspace/source-control/git/driver/VcsDriver.ts";
import * as GitTurnCheckpointService from "../../../workspace/source-control/git/GitTurnCheckpointService.ts";
import {
  checkpointRefForScopeOrdinal,
  nestedScopePaths,
} from "../../../workspace/source-control/git/gitCheckpointDiff.ts";
import {
  type ProjectionCheckpointContext,
  ProjectionStoreV2,
} from "../projection/ProjectionStore.ts";
import {
  CheckpointDiffResultInvalidError,
  CheckpointRefUnavailableError,
  CheckpointThreadNotFoundError,
  CheckpointTurnRangeUnavailableError,
  CheckpointWorkspacePathMissingError,
  type CheckpointDiffOperation,
  type CheckpointServiceError,
} from "./Errors.ts";

const REPOSITORY_DIFF_CONCURRENCY = 6;

export class CheckpointDiffQuery extends Context.Service<
  CheckpointDiffQuery,
  {
    readonly getTurnDiff: (
      input: OrchestrationGetTurnDiffInput,
    ) => Effect.Effect<OrchestrationGetTurnDiffResultType, CheckpointServiceError>;

    readonly getFullThreadDiff: (
      input: OrchestrationGetFullThreadDiffInput,
    ) => Effect.Effect<OrchestrationGetFullThreadDiffResult, CheckpointServiceError>;
  }
>()("@exodus/server/execution/engine/checkpoint-diff/CheckpointDiffQuery") {}

const isTurnDiffResult = Schema.is(OrchestrationGetTurnDiffResult);

function buildTurnDiffResult(
  input: {
    readonly threadId: ThreadId;
    readonly fromTurnCount: number;
    readonly toTurnCount: number;
  },
  diff: string,
  repositories?: ReadonlyArray<ThreadTurnRepositoryDiff>,
): OrchestrationGetTurnDiffResultType {
  return {
    threadId: input.threadId,
    fromTurnCount: input.fromTurnCount,
    toTurnCount: input.toTurnCount,
    diff,
    ...(repositories === undefined ? {} : { repositories }),
  };
}

type ContextCheckpoint = ProjectionCheckpointContext["checkpoints"][number];

/**
 * A repository's checkpoints for a turn range. Only turns that changed it are recorded, each with
 * the baseline before it, so the range runs from its first record to its last one inside the
 * range. None when no turn in the range changed it.
 */
function repositoryDiffRange(
  checkpoints: ReadonlyArray<ContextCheckpoint>,
  range: { readonly fromTurnCount: number; readonly toTurnCount: number },
): { readonly from: ContextCheckpoint; readonly to: ContextCheckpoint } | undefined {
  const ready = checkpoints
    .filter(
      (checkpoint) =>
        checkpoint.status === "ready" &&
        checkpoint.ordinalWithinScope >= range.fromTurnCount &&
        checkpoint.ordinalWithinScope <= range.toTurnCount,
    )
    .toSorted((left, right) => left.ordinalWithinScope - right.ordinalWithinScope);
  const from = ready[0];
  const to = ready.at(-1);
  return from === undefined || to === undefined || from === to ? undefined : { from, to };
}

/** Match a pinned run by its full identity. Legacy turn ranges identify only the ordinal. */
const resolveTurnCheckpoints = Effect.fnUntraced(function* (
  projection: ProjectionCheckpointContext,
  input: { readonly threadId: ThreadId; readonly toTurnCount: number },
  target: Extract<OrchestrationGetTurnDiffInput, { readonly runId: unknown }> | null,
  operation: CheckpointDiffOperation,
) {
  const completedRunIds = new Set(
    projection.runs.filter((run) => run.status === "completed").map((run) => run.id),
  );
  // A thread folder that is not a Git repository records missing checkpoints; its turns still
  // exist, for the repositories inside it and as an empty patch while none of them changed.
  const turnCheckpoints = projection.checkpoints.filter(
    (checkpoint) =>
      (checkpoint.status === "ready" || checkpoint.status === "missing") &&
      checkpoint.appRunOrdinal !== null &&
      checkpoint.runId !== null &&
      completedRunIds.has(checkpoint.runId),
  );
  const readyCheckpoints = turnCheckpoints.filter((checkpoint) => checkpoint.status === "ready");
  const maxTurnCount = turnCheckpoints.reduce(
    (max, checkpoint) => Math.max(max, checkpoint.appRunOrdinal ?? 0),
    0,
  );
  if (input.toTurnCount > maxTurnCount) {
    return yield* new CheckpointTurnRangeUnavailableError({
      operation,
      threadId: input.threadId,
      requestedTurnCount: input.toTurnCount,
      availableTurnCount: maxTurnCount,
    });
  }

  const matches = turnCheckpoints.filter(
    (checkpoint) =>
      checkpoint.appRunOrdinal === input.toTurnCount &&
      (target === null ||
        (checkpoint.runId === target.runId &&
          (target.checkpoint === null ||
            (checkpoint.id === target.checkpoint.id &&
              checkpoint.scopeId === target.checkpoint.scopeId)))),
  );
  const toCheckpoint = target !== null && matches.length !== 1 ? undefined : matches[0];
  if (toCheckpoint === undefined) {
    return yield* new CheckpointRefUnavailableError({
      operation,
      threadId: input.threadId,
      turnCount: input.toTurnCount,
      checkpoint: "to",
    });
  }

  const toScope = projection.checkpointScopes.find((scope) => scope.id === toCheckpoint.scopeId);
  if (toScope === undefined) {
    return yield* new CheckpointWorkspacePathMissingError({
      operation,
      threadId: input.threadId,
    });
  }

  return { readyCheckpoints, toCheckpoint, toScope };
});

/** @public */
export const make = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2;
  const checkpoints = yield* GitTurnCheckpointService.GitTurnCheckpointService;
  const digest = yield* Digest.Digest;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  interface Comparison {
    readonly cwd: string;
    readonly fromCheckpointRef: CheckpointRef;
    readonly toCheckpointRef: CheckpointRef;
    readonly fallbackFromToHead: false;
    readonly ignoreWhitespace: boolean;
    readonly excludePaths?: ReadonlyArray<string>;
  }

  const patchBetween = (comparison: Comparison, maxBytes: number) =>
    checkpoints
      .patchBetween({
        cwd: comparison.cwd,
        fromCheckpointRef: comparison.fromCheckpointRef,
        toCheckpointRef: comparison.toCheckpointRef,
        ignoreWhitespace: comparison.ignoreWhitespace,
        ...(comparison.excludePaths === undefined ? {} : { excludePaths: comparison.excludePaths }),
        maxOutputBytes: maxBytes,
      })
      .pipe(Effect.withSpan("checkpoint.turnDiff.diffCheckpoints"));

  // Most tracked repositories are untouched in a turn. A numstat finds the few that changed
  // before any patch is built, and those patches then share what the thread's own patch left.
  const repositoryDiffs = Effect.fn("CheckpointDiffQuery.repositoryDiffs")(function* (input: {
    readonly projection: ProjectionCheckpointContext;
    readonly threadCwd: string;
    readonly fromTurnCount: number;
    readonly toTurnCount: number;
    readonly ignoreWhitespace: boolean;
    readonly nested: ReadonlyMap<string, ReadonlyArray<string>>;
    readonly maxBytes: number;
  }) {
    const changed = yield* Effect.forEach(
      input.projection.checkpointScopes.filter((scope) => typeof scope.repositoryPath === "string"),
      (scope) => {
        const range = repositoryDiffRange(
          input.projection.checkpoints.filter((checkpoint) => checkpoint.scopeId === scope.id),
          input,
        );
        if (range === undefined) return Effect.succeed([]);
        const excludePaths = input.nested.get(scope.id);
        const comparison: Comparison = {
          cwd: scope.cwd,
          fromCheckpointRef: range.from.ref,
          toCheckpointRef: range.to.ref,
          fallbackFromToHead: false,
          ignoreWhitespace: input.ignoreWhitespace,
          ...(excludePaths === undefined ? {} : { excludePaths }),
        };
        return checkpoints.diffCheckpoints({ ...comparison, format: "numstat" }).pipe(
          Effect.map((numstat) => (numstat === "" ? [] : [{ scope, comparison }])),
          Effect.catch((cause) =>
            Effect.logWarning("checkpoint repository diff unavailable", {
              scopeId: scope.id,
              cause: String(cause),
            }).pipe(Effect.as([])),
          ),
        );
      },
      { concurrency: REPOSITORY_DIFF_CONCURRENCY },
    );
    const repositories: Array<ThreadTurnRepositoryDiff> = [];
    let remainingBytes = input.maxBytes;
    for (const { scope, comparison } of changed.flat()) {
      const diff = yield* patchBetween(comparison, remainingBytes).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("checkpoint repository diff unavailable", {
            scopeId: scope.id,
            cause: String(cause),
          }).pipe(Effect.as("")),
        ),
      );
      if (diff === "") continue;
      remainingBytes = Math.max(0, remainingBytes - Buffer.byteLength(diff));
      repositories.push({
        name: scope.label ?? path.basename(scope.cwd),
        repositoryPath: scope.repositoryPath ?? scope.cwd,
        relativePath: path.relative(input.threadCwd, scope.cwd).split(path.sep).join("/"),
        diff,
      });
    }
    return repositories;
  });

  const getTurnDiff: CheckpointDiffQuery["Service"]["getTurnDiff"] = Effect.fn("getTurnDiff")(
    function* (request) {
      const operation = "CheckpointDiffQuery.getTurnDiff";
      const ignoreWhitespace = request.ignoreWhitespace ?? true;

      if ("fromTurnCount" in request && request.fromTurnCount === request.toTurnCount) {
        const emptyDiff = buildTurnDiffResult(request, "");
        if (!isTurnDiffResult(emptyDiff)) {
          return yield* new CheckpointDiffResultInvalidError({
            operation,
            threadId: request.threadId,
          });
        }
        return emptyDiff;
      }

      const projection = yield* projections.getCheckpointContext(request.threadId).pipe(
        Effect.mapError(
          () => new CheckpointThreadNotFoundError({ operation, threadId: request.threadId }),
        ),
        Effect.withSpan("checkpoint.turnDiff.lookupContext"),
      );
      // Resolve by run identity, never by a row index or by the current conversation binding.
      const target = "runId" in request ? request : null;
      const ordinal =
        "toTurnCount" in request
          ? request.toTurnCount
          : projection.runs.find((run) => run.id === request.runId && run.status === "completed")
              ?.ordinal;
      if (ordinal === undefined || (target !== null && ordinal < 1)) {
        return yield* new CheckpointRefUnavailableError({
          operation,
          threadId: request.threadId,
          turnCount: 0,
          checkpoint: "to",
        });
      }
      const input =
        "fromTurnCount" in request
          ? request
          : {
              threadId: request.threadId,
              fromTurnCount: ordinal - 1,
              toTurnCount: ordinal,
            };
      yield* Effect.annotateCurrentSpan({
        "checkpoint.thread_id": input.threadId,
        "checkpoint.from_turn_count": input.fromTurnCount,
        "checkpoint.to_turn_count": input.toTurnCount,
        "checkpoint.ignore_whitespace": ignoreWhitespace,
      });

      const hasRepositories = projection.checkpointScopes.some(
        (scope) => typeof scope.repositoryPath === "string",
      );
      const { readyCheckpoints, toCheckpoint, toScope } = yield* resolveTurnCheckpoints(
        projection,
        input,
        target,
        operation,
      );

      const nested = hasRepositories
        ? yield* nestedScopePaths([
            toScope,
            // A folder that became a repository after the range still belongs to the thread's patch.
            ...projection.checkpointScopes.filter(
              (scope) =>
                typeof scope.repositoryPath === "string" &&
                projection.checkpoints.some(
                  (checkpoint) =>
                    checkpoint.scopeId === scope.id &&
                    checkpoint.ordinalWithinScope <= input.toTurnCount,
                ),
            ),
          ]).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          )
        : undefined;
      const withRepositories = Effect.fnUntraced(function* (diff: string) {
        const repositories =
          nested === undefined
            ? undefined
            : yield* repositoryDiffs({
                projection,
                threadCwd: toScope.cwd,
                fromTurnCount: input.fromTurnCount,
                toTurnCount: input.toTurnCount,
                ignoreWhitespace,
                nested,
                maxBytes: Math.max(0, CHECKPOINT_DIFF_MAX_OUTPUT_BYTES - Buffer.byteLength(diff)),
              });
        const turnDiff = buildTurnDiffResult(input, diff, repositories);
        if (!isTurnDiffResult(turnDiff)) {
          return yield* new CheckpointDiffResultInvalidError({
            operation,
            threadId: input.threadId,
          });
        }
        if (target && toCheckpoint.status === "missing" && !repositories?.length) {
          return yield* new CheckpointRefUnavailableError({
            operation,
            threadId: input.threadId,
            turnCount: input.toTurnCount,
            checkpoint: "to",
          });
        }
        return target ? { ...turnDiff, runId: target.runId } : turnDiff;
      });
      if (toCheckpoint.status === "missing") return yield* withRepositories("");

      // Capture compares against the preceding scope ordinal, even when that
      // checkpoint belongs to a stopped run or has no run.
      const parentCheckpoint =
        input.fromTurnCount === input.toTurnCount - 1
          ? projection.checkpoints.find(
              (checkpoint) =>
                checkpoint.status === "ready" &&
                checkpoint.scopeId === toCheckpoint.scopeId &&
                checkpoint.ordinalWithinScope === toCheckpoint.ordinalWithinScope - 1,
            )
          : undefined;

      const firstScope =
        input.fromTurnCount === 0
          ? projection.checkpointScopes.find((scope) => scope.kind === "root_run")
          : undefined;
      // Never compare a pinned run with a different scope if its predecessor was lost.
      const fromCheckpointRef =
        target !== null
          ? parentCheckpoint?.ref
          : input.fromTurnCount === 0
            ? firstScope === undefined
              ? undefined
              : yield* checkpointRefForScopeOrdinal({
                  scopeId: firstScope.id,
                  ordinalWithinScope: 0,
                }).pipe(Effect.provideService(Digest.Digest, digest))
            : (
                parentCheckpoint ??
                readyCheckpoints.find(
                  (checkpoint) => checkpoint.appRunOrdinal === input.fromTurnCount,
                )
              )?.ref;
      if (fromCheckpointRef === undefined) {
        return yield* new CheckpointRefUnavailableError({
          operation,
          threadId: input.threadId,
          turnCount: input.fromTurnCount,
          checkpoint: "from",
        });
      }

      const excludePaths = nested?.get(toScope.id);
      const diff = yield* patchBetween(
        {
          cwd: toScope.cwd,
          fromCheckpointRef,
          toCheckpointRef: toCheckpoint.ref,
          fallbackFromToHead: false,
          ignoreWhitespace,
          ...(excludePaths === undefined ? {} : { excludePaths }),
        },
        CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
      );
      return yield* withRepositories(diff);
    },
  );

  const getFullThreadDiff: CheckpointDiffQuery["Service"]["getFullThreadDiff"] = Effect.fn(
    "CheckpointDiffQuery.getFullThreadDiff",
  )(function* (input) {
    const operation = "CheckpointDiffQuery.getFullThreadDiff";
    const ignoreWhitespace = input.ignoreWhitespace ?? true;
    yield* Effect.annotateCurrentSpan({
      "checkpoint.thread_id": input.threadId,
      "checkpoint.from_turn_count": 0,
      "checkpoint.to_turn_count": input.toTurnCount,
      "checkpoint.ignore_whitespace": ignoreWhitespace,
      "checkpoint.diff_kind": "full-thread",
    });

    if (input.toTurnCount === 0) {
      const emptyDiff = buildTurnDiffResult(
        {
          threadId: input.threadId,
          fromTurnCount: 0,
          toTurnCount: 0,
        },
        "",
      );
      if (!isTurnDiffResult(emptyDiff)) {
        return yield* new CheckpointDiffResultInvalidError({
          operation,
          threadId: input.threadId,
        });
      }
      return emptyDiff satisfies OrchestrationGetFullThreadDiffResult;
    }

    const turnDiff = yield* getTurnDiff({
      threadId: input.threadId,
      fromTurnCount: 0,
      toTurnCount: input.toTurnCount,
      ignoreWhitespace,
    });
    if (!isTurnDiffResult(turnDiff)) {
      return yield* new CheckpointDiffResultInvalidError({
        operation,
        threadId: input.threadId,
      });
    }

    return turnDiff satisfies OrchestrationGetFullThreadDiffResult;
  });

  return CheckpointDiffQuery.of({
    getTurnDiff,
    getFullThreadDiff,
  });
});

export const layer = Layer.effect(CheckpointDiffQuery, make);

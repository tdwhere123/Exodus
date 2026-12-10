import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as VcsDriver from "./driver/VcsDriver.ts";
import { scopeRefWith, type CheckpointStatus, type ScopeFolderRef } from "./gitCheckpointDiff.ts";

export class CheckpointRestoreError extends Schema.TaggedError<CheckpointRestoreError>()(
  "CheckpointRestoreError",
  {
    scopeId: Schema.String,
    checkpointId: Schema.optional(Schema.String),
    reason: Schema.optional(
      Schema.Literals(["dirty_worktree", "projectless", "invalid_checkpoint", "unexpected"]),
    ),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class CheckpointDeleteStaleRefsError extends Schema.TaggedError<CheckpointDeleteStaleRefsError>()(
  "CheckpointDeleteStaleRefsError",
  {
    scopeId: Schema.String,
    checkpointIds: Schema.Array(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isCheckpointRestoreError = Schema.is(CheckpointRestoreError);

export interface RestoreTarget {
  readonly scopeId: string;
  readonly cwd: string;
  readonly checkpointId?: string;
  readonly ordinalWithinScope: number;
  readonly ref: import("@exodus/contracts/protocol/identity").CheckpointRef;
  readonly status: CheckpointStatus;
}

export interface RestoreExecutionDeps {
  readonly port: VcsDriver.VcsCheckpointOps;
  readonly crypto: Digest.Digest["Service"];
  readonly isProjectless: (cwd: string | null | undefined) => Effect.Effect<boolean>;
  readonly withLock: <A, E, R>(
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly computeNested: <Id extends string>(
    scopes: ReadonlyArray<{ readonly id: Id; readonly cwd: string }>,
  ) => Effect.Effect<ReadonlyMap<Id, ReadonlyArray<string>>>;
  readonly onResetScopeState: (scopeId: string) => void;
}

const toRestoreError = (
  target: RestoreTarget,
  cause: unknown,
  reason?: CheckpointRestoreError["reason"],
) =>
  isCheckpointRestoreError(cause)
    ? cause
    : new CheckpointRestoreError({
        scopeId: target.scopeId,
        ...(target.checkpointId === undefined ? {} : { checkpointId: target.checkpointId }),
        ...(reason === undefined ? {} : { reason }),
        cause,
      });

const validateRestoreTargets = Effect.fn("GitTurnCheckpointService.validateRestoreTargets")(
  function* (
    deps: Pick<RestoreExecutionDeps, "port" | "isProjectless">,
    targets: ReadonlyArray<RestoreTarget>,
    allowDirty: boolean,
  ) {
    for (const target of targets) {
      if (target.cwd.trim() === "" || (yield* deps.isProjectless(target.cwd))) {
        return yield* toRestoreError(
          target,
          "Projectless workspace cannot restore Git checkpoints.",
          "projectless",
        );
      }
      if (target.status !== "ready") {
        return yield* toRestoreError(
          target,
          `Checkpoint status is ${target.status}.`,
          "invalid_checkpoint",
        );
      }
      const exists = yield* deps.port
        .hasCheckpointRef({ cwd: target.cwd, checkpointRef: target.ref })
        .pipe(Effect.mapError((cause) => toRestoreError(target, cause, "unexpected")));
      if (!exists) {
        return yield* toRestoreError(
          target,
          "Checkpoint ref is unavailable.",
          "invalid_checkpoint",
        );
      }
      if (!allowDirty) {
        const cleanHead = yield* deps.port
          .resolveCleanHead(target.cwd)
          .pipe(Effect.mapError((cause) => toRestoreError(target, cause, "unexpected")));
        if (cleanHead === null) {
          return yield* toRestoreError(
            target,
            "Working tree has uncommitted or untracked changes; resolve them or pass allowDirty to overwrite.",
            "dirty_worktree",
          );
        }
      }
    }
  },
);

const restoreSingleTarget = (
  deps: RestoreExecutionDeps,
  target: RestoreTarget,
  nested: ReadonlyMap<string, ReadonlyArray<string>>,
  snapshots: Array<Omit<VcsDriver.VcsRestoreCheckpointInput, "fallbackToHead">>,
) =>
  deps
    .withLock(
      target.cwd,
      Effect.gen(function* () {
        const excludePaths = nested.get(target.scopeId);
        const folder = { cwd: target.cwd, ...(excludePaths === undefined ? {} : { excludePaths }) };
        const preRewindRef = yield* scopeRefWith(deps.crypto, target.scopeId, "pre-rewind");
        if (
          !(yield* deps.port.hasCheckpointRef({ cwd: target.cwd, checkpointRef: preRewindRef }))
        ) {
          yield* deps.port.captureCheckpoint({ ...folder, checkpointRef: preRewindRef });
        }
        snapshots.push({ ...folder, checkpointRef: preRewindRef });
        deps.onResetScopeState(target.scopeId);
        const restored = yield* deps.port.restoreCheckpoint({
          ...folder,
          checkpointRef: target.ref,
          fallbackToHead: false,
        });
        if (!restored) return yield* Effect.fail("Checkpoint ref is unavailable.");
      }),
    )
    .pipe(Effect.mapError((cause) => toRestoreError(target, cause, "unexpected")));

export const executeAtomicRestore = Effect.fn("GitTurnCheckpointService.restore")(function* (
  deps: RestoreExecutionDeps,
  input: {
    readonly targets: ReadonlyArray<RestoreTarget>;
    readonly scopes: ReadonlyArray<ScopeFolderRef>;
    readonly allowDirty?: boolean;
  },
) {
  yield* validateRestoreTargets(deps, input.targets, input.allowDirty === true);
  const nested = yield* deps.computeNested(input.scopes);
  const snapshots: Array<Omit<VcsDriver.VcsRestoreCheckpointInput, "fallbackToHead">> = [];
  const unrecovered = new Set<string>();
  yield* Effect.forEach(input.targets, (t) => restoreSingleTarget(deps, t, nested, snapshots), {
    discard: true,
  }).pipe(
    Effect.onError(() =>
      Effect.forEach(
        snapshots.toReversed(),
        (snapshot) =>
          deps.withLock(snapshot.cwd, deps.port.restoreCheckpoint(snapshot)).pipe(
            Effect.catchCause((cause) => {
              unrecovered.add(snapshot.checkpointRef);
              return Effect.logWarning("A failed rewind left a folder partly restored", {
                cwd: snapshot.cwd,
                preRewindRef: snapshot.checkpointRef,
                cause,
              });
            }),
          ),
        { discard: true },
      ),
    ),
    Effect.ensuring(
      Effect.suspend(() =>
        Effect.forEach(
          snapshots.filter((snapshot) => !unrecovered.has(snapshot.checkpointRef)),
          (snapshot) =>
            deps.port
              .deleteCheckpointRefs({
                cwd: snapshot.cwd,
                checkpointRefs: [snapshot.checkpointRef],
              })
              .pipe(Effect.ignore),
          { discard: true },
        ),
      ),
    ),
  );
});

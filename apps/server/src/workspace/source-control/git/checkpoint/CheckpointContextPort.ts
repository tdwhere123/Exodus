import type {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface CheckpointThreadRun {
  readonly id: RunId;
  readonly ordinal: number;
  readonly status: string;
}

export interface CheckpointThreadScope {
  readonly id: CheckpointScopeId;
  readonly runId?: RunId | null;
  readonly kind?: string;
  readonly cwd: string;
  readonly label?: string | null;
  readonly repositoryPath?: string | null;
}

export interface CheckpointThreadRecord {
  readonly id?: CheckpointId;
  readonly scopeId: CheckpointScopeId;
  readonly runId: RunId | null;
  readonly ordinalWithinScope: number;
  readonly appRunOrdinal?: number | null;
  readonly status: string;
  readonly ref: CheckpointRef;
}

/** Checkpoint rows a thread recorded; owned here so Git diff does not import the engine projection. */
export interface CheckpointThreadContext {
  readonly runs: ReadonlyArray<CheckpointThreadRun>;
  readonly checkpointScopes: ReadonlyArray<CheckpointThreadScope>;
  readonly checkpoints: ReadonlyArray<CheckpointThreadRecord>;
}

export class CheckpointContextPort extends Context.Service<
  CheckpointContextPort,
  {
    readonly getCheckpointContext: (
      threadId: ThreadId,
    ) => Effect.Effect<CheckpointThreadContext, { readonly _tag: string }>;
  }
>()("@exodus/server/workspace/source-control/git/checkpoint/CheckpointContextPort") {}

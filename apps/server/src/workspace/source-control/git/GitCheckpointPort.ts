import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type { GitVcsCheckpointsDeps, VcsCheckpointOps } from "./driver/VcsDriver.ts";
import { makeGitVcsCheckpoints } from "./driver/GitVcsCheckpointCapture.ts";

export type { VcsCheckpointOps };

/** Port boundary for Git checkpoint capture, diffing, restore, and ref cleanup (T02). */
export class GitCheckpointPort extends Context.Service<GitCheckpointPort, VcsCheckpointOps>()(
  "@exodus/server/workspace/source-control/git/GitCheckpointPort",
) {}

/** Construct checkpoint operations backed by low-level Git workspace execution. */
export const makeGitCheckpointPort = Effect.fn("GitCheckpointPort.make")(function* (
  deps: GitVcsCheckpointsDeps,
) {
  return yield* makeGitVcsCheckpoints(deps);
});

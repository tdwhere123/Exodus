// @effect-diagnostics-next-line nodeBuiltinImport:off -- Bind the exact patch bytes to the peer run.
import * as NodeCrypto from "node:crypto";
import { CheckpointRef } from "@exodus/contracts/protocol/identity";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type { VcsDriver } from "../../../workspace/source-control/git/driver/VcsDriver.ts";
import type { VcsDriverRegistry } from "../../../workspace/source-control/git/driver/VcsDriverRegistry.ts";

const diffPrefix = (runId: string) => `remote-diff:${runId}:`;
export const remoteDiffRef = (runId: string, patch: string) =>
  diffPrefix(runId) + NodeCrypto.createHash("sha256").update(patch).digest("hex");

export function remoteDiffState(runId: string, ref: string | null) {
  const prefix = diffPrefix(runId);
  if (!ref?.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(ref.slice(prefix.length))) return null;
  return ref === remoteDiffRef(runId, "") ? "unchanged" : "changed";
}

export interface RemoteWorkerDiff {
  readonly baseline: string;
  readonly result: string;
  readonly patch: string;
}

// Capture the actual working tree (including pre-existing unstaged and untracked files).
// Pin tree ids before handing control to Pi. Neither HEAD nor mutable refs identify a baseline.
const captureTree = Effect.fn("RemoteWorker.captureTree")(function* (
  git: VcsDriver["Service"],
  cwd: string,
) {
  const repository = yield* git.detectRepository(cwd);
  if (repository?.rootPath !== cwd) return null;
  const checkpointRef = CheckpointRef.make(`refs/exodus/remote-workers/${uuidV4Unsafe()}`);
  yield* Effect.addFinalizer(() =>
    git.checkpoints
      .deleteCheckpointRefs({ cwd, checkpointRefs: [checkpointRef] })
      .pipe(Effect.catch(() => Effect.logWarning("Could not remove remote Worker checkpoint"))),
  );
  yield* git.checkpoints.captureCheckpoint({ cwd, checkpointRef, excludePaths: [".exodus"] });
  const tree = yield* git.execute({
    operation: "RemoteWorker.resolveTree",
    cwd,
    args: ["rev-parse", "--verify", `${checkpointRef}^{tree}`],
  });
  return tree.stdout.trim();
});

export const startRemoteDiff = Effect.fn("RemoteWorker.startDiff")(function* (
  registry: VcsDriverRegistry["Service"],
  cwd: string,
) {
  const git = yield* registry.get("git");
  const baseline = yield* captureTree(git, cwd);
  if (!baseline) return null;
  return Effect.gen(function* () {
    const result = yield* captureTree(git, cwd);
    if (!result) return null;
    // No surrounding lines from unrelated dirty edits. Refuse lossy or truncated patches.
    const diff = yield* git.execute({
      operation: "RemoteWorker.diff",
      cwd,
      args: [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-renames",
        "--binary",
        "--unified=0",
        baseline,
        result,
        "--",
        ".",
        ":(exclude).exodus",
      ],
      outputMode: "error",
    });
    if (diff.stdoutInvalidUtf8 || diff.stdoutTruncated) return null;
    // Git can put an unchanged line in the hunk heading even with zero context.
    const patch = diff.stdout.replace(/^(@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@) .+$/gm, "$1");
    return { baseline, result, patch } satisfies RemoteWorkerDiff;
  });
});

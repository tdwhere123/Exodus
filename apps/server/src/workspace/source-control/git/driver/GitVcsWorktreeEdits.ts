import { GitCommandError } from "@exodus/contracts/workspace";
import type * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import type { GitVcsDriver } from "./GitVcsDriverContract.ts";
import { REVIEW_METADATA_MAX_OUTPUT_BYTES, type GitVcsExec } from "./core/GitVcsExec.ts";
import {
  computeWorktreePathStateDigest,
  parsePorcelainV2WorktreeStates,
  type WorktreePathGitState,
} from "./core/review/gitWorktreeFileState.ts";

type Driver = GitVcsDriver["Service"];

const quoteConflictPath = (file: string) => JSON.stringify(file);

export function makeGitVcsWorktreeEdits(deps: {
  readonly exec: GitVcsExec;
  readonly path: Path.Path;
  readonly fileSystem: FileSystem.FileSystem;
  readonly digest: Digest.Digest["Service"];
}) {
  const { executeGit } = deps.exec;
  const commandError = (operation: string, cwd: string, detail: string) =>
    new GitCommandError({ operation, command: "git", cwd, detail });
  const validatePaths = (operation: string, cwd: string, paths: readonly string[]) =>
    paths.some((file) => {
      const segments = file.split(deps.path.sep === "\\" ? /[/\\]/ : "/");
      return (
        !file ||
        file.includes("\0") ||
        deps.path.isAbsolute(file) ||
        /^[a-z]:/i.test(file) ||
        segments.includes("..") ||
        segments.every((segment) => segment === "" || segment === ".") ||
        segments.some((segment) => segment.toLowerCase() === ".git")
      );
    })
      ? Effect.fail(commandError(operation, cwd, "Select paths relative to the Git worktree root."))
      : Effect.void;
  const validateRef = (operation: string, cwd: string, ref: string) =>
    ref.length === 0 || ref.startsWith("-") || ref.includes("\0")
      ? Effect.fail(
          commandError(operation, cwd, "A Git ref must be non-empty and cannot start with '-'."),
        )
      : Effect.void;
  const head = (operation: string, cwd: string) =>
    executeGit(operation, cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
      allowNonZeroExit: true,
    }).pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)));

  const stageFiles: Driver["stageFiles"] = Effect.fn("GitVcsDriver.stageFiles")(function* ({
    cwd,
    filePaths = [],
  }) {
    const operation = "GitVcsDriver.stageFiles";
    yield* validatePaths(operation, cwd, filePaths);
    yield* executeGit(
      operation,
      cwd,
      filePaths.length ? ["--literal-pathspecs", "add", "--", ...filePaths] : ["add", "-A"],
    );
  });

  const unstageFiles: Driver["unstageFiles"] = Effect.fn("GitVcsDriver.unstageFiles")(function* ({
    cwd,
    filePaths = [],
  }) {
    const operation = "GitVcsDriver.unstageFiles";
    yield* validatePaths(operation, cwd, filePaths);
    const hasHead = (yield* head(operation, cwd)) !== null;
    yield* executeGit(
      operation,
      cwd,
      hasHead
        ? ["--literal-pathspecs", "reset", "--quiet", "HEAD", "--", ...filePaths]
        : [
            "--literal-pathspecs",
            "rm",
            "--cached",
            "-rf",
            "--ignore-unmatch",
            "--",
            ...(filePaths.length ? filePaths : ["."]),
          ],
    );
  });

  const discardFiles: Driver["discardFiles"] = Effect.fn("GitVcsDriver.discardFiles")(function* ({
    cwd,
    filePaths,
    scope,
    expectedStates,
  }) {
    const operation = "GitVcsDriver.discardFiles";
    if (filePaths.length === 0) {
      return yield* commandError(operation, cwd, "Select at least one path to discard.");
    }
    yield* validatePaths(operation, cwd, filePaths);

    const requestedPaths = new Set<string>();
    for (const filePath of filePaths) {
      if (requestedPaths.has(filePath)) {
        return yield* commandError(
          operation,
          cwd,
          `Duplicate path ${quoteConflictPath(filePath)} in discard request.`,
        );
      }
      requestedPaths.add(filePath);
    }

    const expectedByPath = new Map<string, string>();
    for (const expected of expectedStates) {
      if (!requestedPaths.has(expected.path) || expectedByPath.has(expected.path)) {
        return yield* commandError(
          operation,
          cwd,
          "Expected file versions must match the selected discard paths.",
        );
      }
      expectedByPath.set(expected.path, expected.stateDigest);
    }
    if (expectedByPath.size !== requestedPaths.size) {
      return yield* commandError(
        operation,
        cwd,
        "Expected file versions are required for every path being discarded.",
      );
    }

    const rootResult = yield* executeGit(operation, cwd, ["rev-parse", "--show-toplevel"]);
    const rawRoot = rootResult.stdout.replace(/\r?\n$/, "");
    const worktreeRoot = rawRoot.length > 0 ? deps.path.normalize(rawRoot) : cwd;

    const { stdout } = yield* executeGit(
      operation,
      worktreeRoot,
      [
        "--literal-pathspecs",
        "status",
        "--porcelain=2",
        "--branch",
        "--no-renames",
        "--untracked-files=normal",
        "--no-ahead-behind",
        "-z",
        "--",
        ...filePaths,
      ],
      { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
    );
    const { headOid, entries } = parsePorcelainV2WorktreeStates(stdout);

    const verifiedStates = new Map<string, WorktreePathGitState>();
    for (const filePath of filePaths) {
      const currentState = entries.get(filePath);
      if (!currentState) {
        return yield* commandError(
          operation,
          cwd,
          `Changes in ${quoteConflictPath(filePath)} no longer match the version you viewed (they may have been staged, edited, or reverted in another window). Refresh Git status and try again.`,
        );
      }
      const liveDigest = yield* computeWorktreePathStateDigest({
        fileSystem: deps.fileSystem,
        path: deps.path,
        digest: deps.digest,
        worktreeRoot,
        filePath,
        headOid,
        state: currentState,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new GitCommandError({
              operation,
              command: "git",
              cwd,
              detail: `Could not verify the current working tree version of ${quoteConflictPath(filePath)}.`,
              cause,
            }),
        ),
      );
      if (liveDigest === undefined || liveDigest !== expectedByPath.get(filePath)) {
        return yield* commandError(
          operation,
          cwd,
          `Changes in ${quoteConflictPath(filePath)} no longer match the version you viewed (they may have been staged, edited, or committed in another window). Refresh Git status and try again.`,
        );
      }
      if (scope === "worktree") {
        if (currentState.conflicted) {
          return yield* commandError(
            operation,
            cwd,
            `Cannot discard unstaged changes for conflicted path ${quoteConflictPath(filePath)}.`,
          );
        }
        if (!currentState.unstaged && !currentState.untracked) {
          return yield* commandError(
            operation,
            cwd,
            `${quoteConflictPath(filePath)} has no unstaged working tree changes to discard.`,
          );
        }
      } else if (currentState.conflicted && headOid === null) {
        return yield* commandError(
          operation,
          cwd,
          `Cannot discard conflicted path ${quoteConflictPath(filePath)} before the initial commit.`,
        );
      }
      verifiedStates.set(filePath, currentState);
    }

    if (scope === "worktree") {
      const restoreFromIndex: string[] = [];
      const intentToAdd: string[] = [];
      const untracked: string[] = [];
      for (const [filePath, state] of verifiedStates) {
        if (state.intentToAdd) {
          intentToAdd.push(filePath);
          continue;
        }
        if (state.untracked) {
          untracked.push(filePath);
          continue;
        }
        if (state.tracked && state.worktreeCode !== ".") {
          restoreFromIndex.push(filePath);
        }
      }
      if (restoreFromIndex.length > 0) {
        yield* executeGit(operation, worktreeRoot, [
          "--literal-pathspecs",
          "restore",
          "--worktree",
          "--",
          ...restoreFromIndex,
        ]);
      }
      if (intentToAdd.length > 0) {
        yield* executeGit(operation, worktreeRoot, [
          "--literal-pathspecs",
          "rm",
          "--cached",
          "-rf",
          "--",
          ...intentToAdd,
        ]);
        yield* executeGit(operation, worktreeRoot, [
          "--literal-pathspecs",
          "clean",
          "-fdx",
          "--",
          ...intentToAdd,
        ]);
      }
      if (untracked.length > 0) {
        yield* executeGit(operation, worktreeRoot, [
          "--literal-pathspecs",
          "clean",
          "-fd",
          "--",
          ...untracked,
        ]);
      }
      return;
    }

    const trackedAll: string[] = [];
    const untrackedOnly: string[] = [];
    for (const [filePath, state] of verifiedStates) {
      if (state.tracked) {
        trackedAll.push(filePath);
      } else if (state.untracked) {
        untrackedOnly.push(filePath);
      }
    }
    if (trackedAll.length > 0) {
      if (headOid !== null) {
        yield* executeGit(operation, worktreeRoot, [
          "--literal-pathspecs",
          "restore",
          "--source=HEAD",
          "--staged",
          "--worktree",
          "--",
          ...trackedAll,
        ]);
      } else {
        yield* executeGit(operation, worktreeRoot, [
          "--literal-pathspecs",
          "rm",
          "--cached",
          "-rf",
          "--",
          ...trackedAll,
        ]);
        // Force-added ignored files were tracked before removing their index entries.
        yield* executeGit(operation, worktreeRoot, [
          "--literal-pathspecs",
          "clean",
          "-fdx",
          "--",
          ...trackedAll,
        ]);
      }
    }
    if (untrackedOnly.length > 0) {
      yield* executeGit(operation, worktreeRoot, [
        "--literal-pathspecs",
        "clean",
        "-fd",
        "--",
        ...untrackedOnly,
      ]);
    }
  }, Effect.uninterruptible);

  const hasOperationMarker = Effect.fn("GitVcsDriver.hasOperationMarker")(function* (
    operation: string,
    cwd: string,
    marker: string,
  ) {
    const markerPath = yield* deps.exec.runGitStdout(operation, cwd, [
      "rev-parse",
      "--git-path",
      marker,
    ]);
    return yield* deps.fileSystem
      .exists(deps.path.resolve(cwd, markerPath.replace(/\n$/, "")))
      .pipe(
        Effect.mapError(() =>
          commandError(operation, cwd, "Could not inspect the Git operation in progress."),
        ),
      );
  });

  const assertNoOperation = Effect.fn("GitVcsDriver.assertNoOperation")(function* (
    operation: string,
    cwd: string,
  ) {
    for (const marker of [
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "sequencer",
      "rebase-merge",
      "rebase-apply",
    ]) {
      if (yield* hasOperationMarker(operation, cwd, marker)) {
        return yield* commandError(
          operation,
          cwd,
          "Finish or abort the Git operation already in progress.",
        );
      }
    }
  });

  const runIntegration = Effect.fn("GitVcsDriver.integrateCommit")(function* (
    operation: string,
    cwd: string,
    command: "merge" | "cherry-pick",
    args: readonly string[],
  ) {
    yield* executeGit(operation, cwd, [command, ...args]).pipe(
      Effect.catchTags({
        GitCommandError: Effect.fn("GitVcsDriver.recoverIntegration")(function* (error) {
          const inProgress = yield* hasOperationMarker(
            operation,
            cwd,
            command === "merge" ? "MERGE_HEAD" : "CHERRY_PICK_HEAD",
          );
          if (!inProgress) return yield* error;
          const files = yield* deps.exec
            .runGitStdout(operation, cwd, ["diff", "--name-only", "--diff-filter=U", "-z", "--"])
            .pipe(
              Effect.map((stdout) =>
                stdout.split("\0").filter(Boolean).map(quoteConflictPath).join(", "),
              ),
              Effect.orElseSucceed(() => ""),
            );
          const conflict = files ? `Conflicting files: ${files}. ` : "";
          yield* executeGit(operation, cwd, [command, "--abort"]).pipe(
            Effect.mapError(() =>
              commandError(
                operation,
                cwd,
                `${conflict}Git ${command} failed and could not be aborted. Check the checkout before retrying.`,
              ),
            ),
          );
          return yield* commandError(
            operation,
            cwd,
            `${conflict}Git ${command} failed and was aborted.`,
          );
        }),
      }),
    );
  });

  const cherryPick: Driver["cherryPick"] = Effect.fn("GitVcsDriver.cherryPick")(function* ({
    cwd,
    commitSha,
  }) {
    const operation = "GitVcsDriver.cherryPick";
    yield* validateRef(operation, cwd, commitSha);
    const commit = yield* deps.exec.runGitStdout(operation, cwd, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${commitSha}^{commit}`,
    ]);
    yield* assertNoOperation(operation, cwd);
    yield* runIntegration(operation, cwd, "cherry-pick", ["--", commit.trim()]);
    const { stdout } = yield* executeGit(operation, cwd, [
      "log",
      "-1",
      "--format=%H%x00%s",
      "HEAD",
      "--",
    ]);
    const [sha, subject = ""] = stdout.replace(/\n$/, "").split("\0");
    if (!sha)
      return yield* commandError(operation, cwd, "Could not resolve HEAD after cherry-picking.");
    return { commitSha: sha, subject };
  }, Effect.uninterruptible);

  const mergeBranch: Driver["mergeBranch"] = Effect.fn("GitVcsDriver.mergeBranch")(function* ({
    cwd,
    sourceBranch,
    targetBranch,
  }) {
    const operation = "GitVcsDriver.mergeBranch";
    yield* validateRef(operation, cwd, sourceBranch);
    if (targetBranch !== undefined) yield* validateRef(operation, cwd, targetBranch);
    yield* executeGit(operation, cwd, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${sourceBranch}^{commit}`,
    ]);
    yield* assertNoOperation(operation, cwd);
    const current = (yield* deps.exec.runGitStdout(
      operation,
      cwd,
      ["symbolic-ref", "--quiet", "HEAD"],
      true,
    ))
      .trim()
      .replace(/^refs\/heads\//, "");
    const target = targetBranch ?? current;
    if (!target)
      return yield* commandError(operation, cwd, "Select a target branch when HEAD is detached.");
    if (target !== current) {
      const status = yield* deps.exec.runGitStdout(operation, cwd, [
        "status",
        "--porcelain=v1",
        "--untracked-files=normal",
      ]);
      if (status)
        return yield* commandError(
          operation,
          cwd,
          "The checkout must be clean to switch to the merge target.",
        );
      yield* executeGit(operation, cwd, ["switch", "--no-guess", "--", target]);
    }

    const before = yield* head(operation, cwd);
    yield* runIntegration(operation, cwd, "merge", [
      "--no-edit",
      "--no-autostash",
      "--commit",
      "--no-squash",
      "--",
      sourceBranch,
    ]);
    const commitSha = yield* head(operation, cwd);
    if (!commitSha)
      return yield* commandError(operation, cwd, "Could not resolve HEAD after merging.");
    return {
      mergedBranch: sourceBranch,
      targetBranch: target,
      commitSha,
      alreadyUpToDate: before === commitSha,
    };
  }, Effect.uninterruptible);

  return { stageFiles, unstageFiles, discardFiles, cherryPick, mergeBranch };
}

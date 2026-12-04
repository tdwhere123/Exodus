import { GitCommandError } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import type { GitVcsDriver } from "./GitVcsDriverContract.ts";
import { REVIEW_METADATA_MAX_OUTPUT_BYTES, type GitVcsExec } from "./core/GitVcsExec.ts";

type Driver = GitVcsDriver["Service"];

const quoteConflictPath = (file: string) => JSON.stringify(file);

export function makeGitVcsWorktreeEdits(deps: {
  readonly exec: GitVcsExec;
  readonly path: Path.Path;
  readonly fileSystem: FileSystem.FileSystem;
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
  }) {
    const operation = "GitVcsDriver.discardFiles";
    if (filePaths.length === 0) {
      return yield* commandError(operation, cwd, "Select at least one path to discard.");
    }
    yield* validatePaths(operation, cwd, filePaths);
    const { stdout } = yield* executeGit(
      operation,
      cwd,
      [
        "--literal-pathspecs",
        "status",
        "--porcelain=v1",
        "--no-renames",
        "--untracked-files=normal",
        "-z",
        "--",
        ...filePaths,
      ],
      { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
    );
    const tracked = new Set<string>();
    const untracked = new Set<string>();
    for (const record of stdout.split("\0")) {
      if (!record) continue;
      const file = record.slice(3);
      (record.startsWith("?? ") ? untracked : tracked).add(file);
    }
    if (tracked.size > 0) {
      if (yield* head(operation, cwd)) {
        yield* executeGit(operation, cwd, [
          "--literal-pathspecs",
          "restore",
          "--source=HEAD",
          "--staged",
          "--worktree",
          "--",
          ...tracked,
        ]);
      } else {
        yield* executeGit(operation, cwd, [
          "--literal-pathspecs",
          "rm",
          "--cached",
          "-rf",
          "--",
          ...tracked,
        ]);
        // Force-added ignored files were tracked before removing their index entries.
        yield* executeGit(operation, cwd, [
          "--literal-pathspecs",
          "clean",
          "-fdx",
          "--",
          ...tracked,
        ]);
      }
    }
    if (untracked.size > 0) {
      yield* executeGit(operation, cwd, [
        "--literal-pathspecs",
        "clean",
        "-fd",
        "--",
        ...untracked,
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

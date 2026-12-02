import * as Effect from "effect/Effect";

import { GitCommandError } from "@exodus/contracts/workspace";
import { gitCommandContext } from "../../admission/gitResourceAdmission.ts";
import * as GitVcsDriver from "../GitVcsDriverContract.ts";
import {
  classifyGitFailure,
  checkoutFailureDetail,
  refuseOptionLikeRefName,
} from "./GitVcsExecFailure.ts";
import type { GitVcsExec } from "./GitVcsExec.ts";

const GIT_CHECKOUT_PROGRESS_LINE = /Updating files:\s+(\d+)%\s+\((\d+)\/(\d+)\)/;

export function parseGitCheckoutProgressLine(
  line: string,
): { percent: number; completed: number; total: number } | null {
  const match = GIT_CHECKOUT_PROGRESS_LINE.exec(line);
  if (!match) return null;
  const percent = Number(match[1]);
  const completed = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isFinite(percent) || !Number.isFinite(completed) || !Number.isFinite(total)) {
    return null;
  }
  return { percent: Math.max(0, Math.min(100, percent)), completed, total };
}
function parseTrackingBranchByUpstreamRef(stdout: string, upstreamRef: string): string | null {
  for (const line of stdout.split("\n")) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0) {
      continue;
    }
    const [branchNameRaw, upstreamBranchRaw = ""] = trimmedLine.split("\t");
    const branchName = branchNameRaw?.trim() ?? "";
    const candidateUpstreamRef = upstreamBranchRaw.trim();
    if (branchName.length === 0 || candidateUpstreamRef.length === 0) {
      continue;
    }
    if (candidateUpstreamRef === upstreamRef) {
      return branchName;
    }
  }

  return null;
}

function deriveLocalBranchNameFromRemoteRef(branchName: string): string | null {
  const separatorIndex = branchName.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex === branchName.length - 1) {
    return null;
  }
  const localBranch = branchName.slice(separatorIndex + 1).trim();
  return localBranch.length > 0 ? localBranch : null;
}


export interface GitVcsCheckoutDeps {
  readonly exec: GitVcsExec;
  readonly retryWhileConfigLocked: <A>(
    effect: Effect.Effect<A, GitCommandError, never>,
  ) => Effect.Effect<A, GitCommandError, never>;
  readonly resolveCommit: GitVcsDriver.GitVcsDriver["Service"]["resolveCommit"];
}

export const makeGitVcsCheckout = (deps: GitVcsCheckoutDeps) => {
  const { exec, retryWhileConfigLocked, resolveCommit } = deps;
  const { executeGit, executeGitWithStableDiagnostics, runGit, runGitStdout, withSharedConfigLock } = exec;

  const branchExists = (cwd: string, refName: string): Effect.Effect<boolean, GitCommandError, never> =>
    executeGit(
      "GitVcsDriver.branchExists",
      cwd,
      ["show-ref", "--verify", "--quiet", `refs/heads/${refName}`],
      {
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0));

  const resolveAvailableBranchName = Effect.fn("resolveAvailableBranchName")(function* (
    cwd: string,
    requestedBranch: string,
  ) {
    // Exceeding the limit fails the command, so the set is never built from a partial list.
    const { stdout } = yield* executeGit(
      "GitVcsDriver.resolveAvailableBranchName",
      cwd,
      ["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"],
      { maxOutputBytes: 16 * 1024 * 1024 },
    );
    // Reserve case variants too: loose refs can live on case-insensitive filesystems.
    const branches = new Set(
      stdout
        .split("\n")
        .filter(Boolean)
        .map((name) => name.toLowerCase()),
    );
    // A branch nested under a name (`t3-fix/child`) blocks it as surely as one with the name.
    const blockedNames = new Set(branches);
    for (const branch of branches) {
      const segments = branch.split("/");
      for (let index = 1; index < segments.length; index += 1) {
        blockedNames.add(segments.slice(0, index).join("/"));
      }
    }
    // An ancestor ref blocks every suffix beneath it, so flatten to a sibling.
    const segments = requestedBranch.split("/");
    const blockedByParent = segments.some(
      (_, index) => index > 0 && branches.has(segments.slice(0, index).join("/").toLowerCase()),
    );
    const desiredBranch = blockedByParent ? segments.join("-") : requestedBranch;
    if (!blockedNames.has(desiredBranch.toLowerCase())) return desiredBranch;
    for (let suffix = 1; suffix <= 100; suffix += 1) {
      const candidate = `${desiredBranch}-${suffix}`;
      if (!blockedNames.has(candidate.toLowerCase())) return candidate;
    }

    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.renameBranch",
        cwd,
        args: ["branch", "-m", "--", desiredBranch],
      }),
      detail: `Could not find an available branch name for '${desiredBranch}'.`,
    });
  });

  const createBranchAt = Effect.fn("createBranchAt")(function* (
    operation: string,
    input: GitVcsDriver.GitCreateBranchInput,
    fallbackErrorDetail: string,
  ) {
    // `git branch` does not read a lone - as the previous checkout.
    const startPoint = input.startPoint === "-" ? "@{-1}" : input.startPoint;
    yield* executeGitWithStableDiagnostics(
      operation,
      input.cwd,
      ["branch", "--no-track", "--", input.branch, startPoint],
      { fallbackErrorDetail },
    );
    const startRef = yield* executeGit(
      `${operation}.resolveStartPoint`,
      input.cwd,
      ["rev-parse", "--symbolic-full-name", startPoint],
      { allowNonZeroExit: true },
    ).pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")));
    if (!startRef.startsWith("refs/remotes/")) return;
    yield* executeGitWithStableDiagnostics(
      `${operation}.track`,
      input.cwd,
      ["branch", `--set-upstream-to=${startRef}`, "--", input.branch],
      { writesSharedConfig: true },
    ).pipe(
      retryWhileConfigLocked,
      Effect.catch((cause) =>
        Effect.logWarning("created the branch without tracking its start point", { cause }),
      ),
    );
  });

  const createBranch: GitVcsDriver.GitVcsDriver["Service"]["createBranch"] = Effect.fn(
    "createBranch",
  )(function* (input) {
    yield* refuseOptionLikeRefName("GitVcsDriver.createBranch", input.cwd, input.startPoint);
    yield* createBranchAt("GitVcsDriver.createBranch", input, "git branch create failed");
  });
  const refreshCheckedOutBranch: GitVcsDriver.GitVcsDriver["Service"]["refreshCheckedOutBranch"] =
    Effect.fn("refreshCheckedOutBranch")(function* (input) {
      const { commitSha: headCommit } = yield* resolveCommit({ cwd: input.cwd, revision: "HEAD" });
      if (headCommit === input.targetCommit) {
        return { headCommit, moved: false, onTarget: true };
      }

      const worktreeChanges = yield* runGitStdout(
        "GitVcsDriver.refreshCheckedOutBranch.status",
        input.cwd,
        ["status", "--porcelain"],
      );
      if (worktreeChanges.trim().length > 0) {
        return { headCommit, moved: false, onTarget: false };
      }

      const isAncestor = yield* executeGit(
        "GitVcsDriver.refreshCheckedOutBranch.isAncestor",
        input.cwd,
        ["merge-base", "--is-ancestor", headCommit, input.targetCommit],
        { allowNonZeroExit: true },
      ).pipe(Effect.map((result) => result.exitCode === 0));
      // Rewritten heads require reset; allow only clean checkouts still at the pre-fetch upstream commit.
      if (!isAncestor && headCommit !== input.resetWhenHeadCommit) {
        return { headCommit, moved: false, onTarget: false };
      }

      if (!isAncestor) {
        // Retain the reset-away commit; rewritten remote heads no longer provide a path back.
        yield* executeGit(
          "GitVcsDriver.refreshCheckedOutBranch.keepPrevious",
          input.cwd,
          ["update-ref", "refs/t3code/pre-refresh", headCommit],
          { fallbackErrorDetail: "git failed to record the previous checkout commit" },
        );
      }

      yield* executeGit(
        "GitVcsDriver.refreshCheckedOutBranch.move",
        input.cwd,
        // reset --merge refuses tracked edits racing our cleanliness check, preserving work like --ff-only does.
        isAncestor
          ? ["merge", "--ff-only", input.targetCommit]
          : ["reset", "--merge", input.targetCommit],
        {
          // Killing a slow checkout partway through strands a half-updated working tree.
          timeoutMs: null,
          fallbackErrorDetail: "git failed to move the checkout onto the pull request head",
        },
      );

      return { headCommit: input.targetCommit, moved: true, onTarget: true };
    });
  const deleteLocalBranch: GitVcsDriver.GitVcsDriver["Service"]["deleteLocalBranch"] = Effect.fn(
    "deleteLocalBranch",
  )(function* (input) {
    yield* executeGit(
      "GitVcsDriver.deleteLocalBranch",
      input.cwd,
      ["branch", input.force === true ? "-D" : "-d", "--", input.refName],
      {
        timeoutMs: 10_000,
        fallbackErrorDetail: "git branch delete failed",
        // Under contention Git deletes the ref but keeps its config section.
        writesSharedConfig: true,
      },
    );
  });

  const renameBranch: GitVcsDriver.GitVcsDriver["Service"]["renameBranch"] = Effect.fn(
    "renameBranch",
  )(function* (input) {
    if (input.oldBranch === input.newBranch) {
      return { branch: input.newBranch };
    }
    // Parallel launches often generate the same name; picking it under the lock that serializes
    // the renames keeps a second launch from choosing a name the first is about to take.
    return yield* withSharedConfigLock(
      input.cwd,
      Effect.gen(function* () {
        const targetBranch = input.exactName
          ? input.newBranch
          : yield* resolveAvailableBranchName(input.cwd, input.newBranch);

        yield* executeGit(
          "GitVcsDriver.renameBranch",
          input.cwd,
          ["branch", "-m", "--", input.oldBranch, targetBranch],
          {
            timeoutMs: 10_000,
            fallbackErrorDetail: "git branch rename failed",
          },
        ).pipe(
          // Git exits non-zero after moving the ref when it cannot rewrite the locked config.
          Effect.catch((error) =>
            Effect.all(
              [branchExists(input.cwd, input.oldBranch), branchExists(input.cwd, targetBranch)],
              { concurrency: "unbounded" },
            ).pipe(
              Effect.orElseSucceed(() => [true, false] as const),
              Effect.flatMap(([oldExists, newExists]) =>
                !oldExists && newExists
                  ? Effect.logWarning(
                      "GitVcsDriver.renameBranch: renamed the branch but could not move its config entries",
                    )
                  : Effect.fail(error),
              ),
            ),
          ),
        );

        return { branch: targetBranch };
      }),
    );
  });

  const switchRef: GitVcsDriver.GitVcsDriver["Service"]["switchRef"] = Effect.fn("switchRef")(
    function* (input) {
      const [localInputExists, remoteExists] = yield* Effect.all(
        [
          executeGit(
            "GitVcsDriver.switchRef.localInputExists",
            input.cwd,
            ["show-ref", "--verify", "--quiet", `refs/heads/${input.refName}`],
            {
              timeoutMs: 5_000,
              allowNonZeroExit: true,
            },
          ).pipe(Effect.map((result) => result.exitCode === 0)),
          executeGit(
            "GitVcsDriver.switchRef.remoteExists",
            input.cwd,
            ["show-ref", "--verify", "--quiet", `refs/remotes/${input.refName}`],
            {
              timeoutMs: 5_000,
              allowNonZeroExit: true,
            },
          ).pipe(Effect.map((result) => result.exitCode === 0)),
        ],
        { concurrency: "unbounded" },
      );

      const localTrackingBranch =
        remoteExists && !localInputExists
          ? yield* executeGit(
              "GitVcsDriver.switchRef.localTrackingBranch",
              input.cwd,
              // `:short` prefixes a name a tag shares with `heads/`, so names are unambiguous here.
              ["for-each-ref", "--format=%(refname:lstrip=2)\t%(upstream)", "refs/heads"],
              {
                timeoutMs: 5_000,
                allowNonZeroExit: true,
              },
            ).pipe(
              Effect.map((result) =>
                result.exitCode === 0
                  ? parseTrackingBranchByUpstreamRef(result.stdout, `refs/remotes/${input.refName}`)
                  : null,
              ),
            )
          : null;

      const localTrackedBranchCandidate = deriveLocalBranchNameFromRemoteRef(input.refName);
      const localTrackedBranchTargetExists =
        remoteExists && !localInputExists && !localTrackingBranch && localTrackedBranchCandidate
          ? yield* executeGit(
              "GitVcsDriver.switchRef.localTrackedBranchTargetExists",
              input.cwd,
              ["show-ref", "--verify", "--quiet", `refs/heads/${localTrackedBranchCandidate}`],
              {
                timeoutMs: 5_000,
                allowNonZeroExit: true,
              },
            ).pipe(Effect.map((result) => result.exitCode === 0))
          : false;

      const newTrackingBranch =
        !localInputExists && remoteExists && !localTrackingBranch && !localTrackedBranchTargetExists
          ? localTrackedBranchCandidate
          : null;

      const checkoutArgs = localInputExists
        ? ["checkout", input.refName]
        : newTrackingBranch
          ? ["checkout", newTrackingBranch]
          : remoteExists && !localTrackingBranch
            ? ["checkout", "--track", input.refName]
            : remoteExists && localTrackingBranch
              ? ["checkout", localTrackingBranch]
              : ["checkout", input.refName];

      yield* refuseOptionLikeRefName("GitVcsDriver.switchRef", input.cwd, checkoutArgs.at(-1));

      // Created before the checkout so the shared-config lock is not held while files are written.
      // Not rolled back on failure: Git may already have switched HEAD to it (post-checkout hooks).
      if (newTrackingBranch) {
        const startRef = `refs/remotes/${input.refName}`;
        yield* executeGitWithStableDiagnostics(
          "GitVcsDriver.switchRef.createTrackingBranch",
          input.cwd,
          ["branch", "--no-track", "--", newTrackingBranch, startRef],
          { fallbackErrorDetail: "git branch create failed" },
        );
        // An untracked branch of this name would make every later switch to the remote detach.
        yield* executeGitWithStableDiagnostics(
          "GitVcsDriver.switchRef.trackRemote",
          input.cwd,
          ["branch", `--set-upstream-to=${startRef}`, "--", newTrackingBranch],
          { writesSharedConfig: true },
        ).pipe(
          retryWhileConfigLocked,
          Effect.tapError(() =>
            executeGit(
              "GitVcsDriver.switchRef.removeUntrackedBranch",
              input.cwd,
              ["update-ref", "-d", `refs/heads/${newTrackingBranch}`, startRef],
              { allowNonZeroExit: true },
            ),
          ),
        );
      }

      // A stale ref must not turn into a path checkout that discards local edits.
      const checkoutResult = yield* executeGitWithStableDiagnostics(
        "GitVcsDriver.switchRef.checkout",
        input.cwd,
        [...checkoutArgs, "--"],
        {
          // Killing a checkout midway (large or LFS repos) leaves a half-updated working tree.
          timeoutMs: null,
          allowNonZeroExit: true,
          // Creating a branch writes its upstream; Git also guesses a remote branch for a missing name.
          writesSharedConfig: checkoutArgs[1] === "--track" || (!localInputExists && !remoteExists),
        },
      );
      if (checkoutResult.exitCode !== 0) {
        const reason = classifyGitFailure(checkoutResult.stderr);
        return yield* new GitCommandError({
          ...gitCommandContext({
            operation: "GitVcsDriver.switchRef.checkout",
            cwd: input.cwd,
            args: [...checkoutArgs, "--"],
          }),
          ...(reason === null ? {} : { reason }),
          detail: checkoutFailureDetail(checkoutResult.stderr),
          ...(checkoutResult.exitCode === null ? {} : { exitCode: checkoutResult.exitCode }),
          stdoutLength: checkoutResult.stdout.length,
          stderrLength: checkoutResult.stderr.length,
        });
      }

      const refName = yield* runGitStdout("GitVcsDriver.switchRef.currentBranch", input.cwd, [
        "branch",
        "--show-current",
      ]).pipe(Effect.map((stdout) => stdout.trim() || null));

      return { refName };
    },
  );

  const createRef: GitVcsDriver.GitVcsDriver["Service"]["createRef"] = Effect.fn("createRef")(
    function* (input) {
      yield* executeGit("GitVcsDriver.createRef", input.cwd, ["branch", "--", input.refName], {
        timeoutMs: 10_000,
        fallbackErrorDetail: "git branch create failed",
        // `branch.autoSetupMerge=always` records HEAD's branch as the upstream.
        writesSharedConfig: true,
      });
      if (input.switchRef) {
        yield* switchRef({ cwd: input.cwd, refName: input.refName });
      }

      return { refName: input.refName };
    },
  );

  return {
    branchExists,
    resolveAvailableBranchName,
    createBranchAt,
    createBranch,
    refreshCheckedOutBranch,
    deleteLocalBranch,
    renameBranch,
    switchRef,
    createRef,
  };
};

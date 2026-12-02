import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { EXODUS_PROJECT_FILE_NAME, GitCommandError } from "@exodus/contracts/workspace";
import * as HostProcess from "@exodus/shared/HostProcess";
import { parseExodusProjectFile } from "@exodus/shared/exodusProjectFile";
import { resolveProjectFileBackedSetting } from "@exodus/shared/projectSettings";
import { gitCommandContext } from "../../admission/gitResourceAdmission.ts";
import { resolveWorktreesDirectory } from "../../../../files/leases/worktreesDirectory.ts";
import {
  removeEmptyDirectory,
  type RemoveEmptyDirectoryError,
} from "../../worktrees/removeEmptyDirectory.ts";
import { makeWorktreeCheckoutCache } from "../../worktrees/worktreeCheckoutCache.ts";
import { removeLinkedWorktree } from "../../worktrees/worktreeRemoval.ts";
import * as GitVcsDriver from "../GitVcsDriverContract.ts";
import { isMissingWorktreeStderr, refuseOptionLikeRefName } from "./GitVcsExecFailure.ts";
import { splitNullSeparatedPaths, type ExecuteGitOptions, type GitVcsExec } from "./GitVcsExec.ts";
import { parseGitCheckoutProgressLine } from "./GitVcsCheckout.ts";
import { branchBaseConfigKey } from "./GitVcsStatusRemote.ts";

const WORKTREE_INDEX_REFRESH_TIMEOUT_MS = Duration.toMillis(Duration.minutes(5));
const WORKTREE_REMOVE_TIMEOUT_MS = Duration.toMillis(Duration.minutes(5));

export interface GitVcsWorktreeDeps {
  readonly exec: GitVcsExec;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly digest: Digest.Digest["Service"];
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly worktreesDir: string;
  readonly worktreeCheckoutCacheDir: string;
  readonly readGitCommonDir: (cwd: string) => Effect.Effect<string | null, GitCommandError, never>;
  readonly readConfigValue: GitVcsDriver.GitVcsDriver["Service"]["readConfigValue"];
  readonly writeConfigValue: GitVcsDriver.GitVcsDriver["Service"]["writeConfigValue"];
  readonly resolveBranchBase: (
    cwd: string,
    baseRefName: string,
  ) => Effect.Effect<{ branchName: string; baseRef: string } | null, GitCommandError, never>;
  readonly createBranchAt: (
    operation: string,
    input: GitVcsDriver.GitCreateBranchInput,
    fallbackErrorDetail: string,
  ) => Effect.Effect<void, GitCommandError, never>;
  readonly deleteLocalBranch: GitVcsDriver.GitVcsDriver["Service"]["deleteLocalBranch"];
}

export const makeGitVcsWorktree = Effect.fn("makeGitVcsWorktree")(function* (
  deps: GitVcsWorktreeDeps,
) {
  const {
    exec,
    fileSystem,
    path,
    digest,
    random,
    worktreesDir,
    worktreeCheckoutCacheDir,
    readGitCommonDir,
    readConfigValue,
    writeConfigValue,
    resolveBranchBase,
    createBranchAt,
    deleteLocalBranch,
  } = deps;
  const {
    execute,
    executeGit,
    executeGitWithStableDiagnostics,
    runGit,
    runGitStdout,
    executeWorktreeList,
  } = exec;
  const checkoutCache = yield* makeWorktreeCheckoutCache({
    cacheDir: worktreeCheckoutCacheDir,
    execute,
  });

  const readWorktreeSparsePatterns = Effect.fn("readWorktreeSparsePatterns")(function* (
    cwd: string,
    refName: string,
  ) {
    // `git show` does not read a lone - as the previous checkout either.
    const ref = refName === "-" ? "@{-1}" : refName;
    const projectFile = yield* executeGit(
      "GitVcsDriver.createWorktree.readProjectFile",
      cwd,
      ["show", `${ref}:${EXODUS_PROJECT_FILE_NAME}`],
      { allowNonZeroExit: true },
    );
    if (projectFile.exitCode !== 0) return null;
    const file = parseExodusProjectFile(projectFile.stdout);
    if (file === null) {
      yield* Effect.logWarning("Invalid exodus.json. Using a full checkout.", { cwd, ref });
      return null;
    }
    if (file.worktreeSparsePatternsPath === undefined) return null;
    // Git reads <ref>:./path from the working directory, so keep the path repository-relative.
    const patternsPath = file.worktreeSparsePatternsPath.replace(/^(?:\.\/)+/, "");
    const patterns = patternsPath.split("/").includes("..")
      ? null
      : yield* executeGit(
          "GitVcsDriver.createWorktree.readSparsePatterns",
          cwd,
          ["cat-file", "blob", `${ref}:${patternsPath}`],
          { allowNonZeroExit: true },
        );
    if (patterns === null || patterns.exitCode !== 0) {
      return yield* new GitCommandError({
        operation: "GitVcsDriver.createWorktree",
        command: "git worktree add",
        cwd,
        detail: `exodus.json names the sparse-checkout pattern file "${file.worktreeSparsePatternsPath}", which is not a file in ${refName}.`,
      });
    }
    return patterns.stdout;
  });

  // A checkout stamps most files in the second it writes the index, and Git re-reads every file
  // stamped in the index's own second or later ("racily clean") on each status, diff and add.
  // T3's own git calls never rewrite a worktree's index, so refresh it once.
  const refreshNewWorktreeIndex = Effect.fn("refreshNewWorktreeIndex")(function* (
    worktreePath: string,
  ) {
    const indexPath = path.resolve(
      worktreePath,
      (yield* runGitStdout("GitVcsDriver.createWorktree.indexPath", worktreePath, [
        "rev-parse",
        "--git-path",
        "index",
      ])).trim(),
    );
    const indexSecond = fileSystem.stat(indexPath).pipe(
      Effect.map(({ mtime }) => Option.map(mtime, (date) => Math.floor(date.getTime() / 1000))),
      Effect.orElseSucceed(() => Option.none<number>()),
    );
    // Older Git (such as 2.30) skips the write when racy entries merely check out clean.
    // A refresh re-reads every checked-out file, so allow five minutes outside shared permits.
    const refresh = runGit(
      "GitVcsDriver.createWorktree.refreshIndex",
      worktreePath,
      ["update-index", "-q", "--refresh", "--force-write-index"],
      { timeoutMs: WORKTREE_INDEX_REFRESH_TIMEOUT_MS },
    );
    const checkoutSecond = yield* indexSecond;
    yield* refresh;
    const refreshedSecond = yield* indexSecond;
    if (
      Option.isNone(checkoutSecond) ||
      Option.isNone(refreshedSecond) ||
      refreshedSecond.value > checkoutSecond.value
    ) {
      return;
    }
    // The refresh finished within the checkout's second, so its index is just as racy. Wait that
    // second out (file timestamps can trail the clock by a kernel tick) and refresh again. Two
    // seconds or more means this clock does not match the file timestamps, as on a share stamped
    // by another machine, so it cannot say when that second ends.
    const delay = (checkoutSecond.value + 1) * 1000 + 50 - (yield* Clock.currentTimeMillis);
    if (delay >= 2_000) return;
    if (delay > 0) yield* Effect.sleep(Duration.millis(delay));
    yield* refresh;
  });

  // Git writes the lock reason during registration, before checkout or user hooks can run.
  const releaseWorktreeRegistration = Effect.fn("releaseWorktreeRegistration")(function* (
    cwd: string,
    reason: string,
    remove: boolean,
  ) {
    const commonDir = yield* readGitCommonDir(cwd);
    if (commonDir === null) return;
    const registrations = path.join(commonDir, "worktrees");
    const entries = yield* fileSystem.readDirectory(registrations).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
    );
    for (const entry of entries) {
      const adminDir = path.join(registrations, entry);
      const locked = yield* fileSystem
        .readFileString(path.join(adminDir, "locked"))
        .pipe(Effect.orElseSucceed(() => ""));
      if (locked.replace(/\r?\n$/, "") !== reason) continue;
      // gitdir can be relative to the registration with worktree.useRelativePaths enabled.
      const gitdir = yield* fileSystem.readFileString(path.join(adminDir, "gitdir"));
      const registered = path.dirname(path.resolve(adminDir, gitdir.replace(/\r?\n$/, "")));
      yield* runGit("GitVcsDriver.createWorktree.unlock", cwd, [
        "worktree",
        "unlock",
        "--",
        registered,
      ]);
      if (remove) yield* removeWorktree({ cwd, path: registered, force: true });
    }
  });

  const createWorktree: GitVcsDriver.GitVcsDriver["Service"]["createWorktree"] = Effect.fn(
    "createWorktree",
  )(function* (input, options) {
    yield* refuseOptionLikeRefName("GitVcsDriver.createWorktree", input.cwd, input.refName);
    yield* refuseOptionLikeRefName("GitVcsDriver.createWorktree", input.cwd, input.newRefName);
    const targetBranch = input.newRefName ?? input.refName;
    // Resolve sub/.. before taking the basename.
    const repoName = path.basename(path.resolve(input.cwd));
    let worktreePath = input.path;
    if (worktreePath == null) {
      const parentDir = resolveWorktreesDirectory(
        options?.worktreesDirectory ?? "",
        worktreesDir,
        path,
        yield* HostProcess.HomeDirectory,
      );
      if (parentDir === null) {
        return yield* new GitCommandError({
          operation: "GitVcsDriver.createWorktree",
          command: "git worktree add",
          cwd: input.cwd,
          detail: `The worktree location "${options?.worktreesDirectory}" must be an absolute folder on this machine, not a drive root. Change it in Settings → Worktrees.`,
        });
      }
      const identity = `${yield* readGitCommonDir(input.cwd)}\0${targetBranch}`;
      const hash = yield* digest.digest(Digest.sha256, new TextEncoder().encode(identity));
      // UTF-8 bytes bound UTF-16 length too, leaving room for files on Windows.
      let prefix = "";
      for (const character of targetBranch.replace(/\//g, "-")) {
        if (Buffer.byteLength(prefix + character) > 23) break;
        prefix += character;
      }
      const basePath = path.join(parentDir, repoName, `${prefix}-${Hex.encode(hash).slice(0, 16)}`);
      // The name is stable per branch, so a folder left by an earlier worktree must not block it.
      worktreePath = basePath;
      for (
        let suffix = 2;
        yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false));
        suffix++
      ) {
        worktreePath = `${basePath}-${suffix}`;
      }
    }
    // Later steps run git inside the worktree, so resolve a relative path the way worktree add does.
    worktreePath = path.resolve(input.cwd, worktreePath);
    // Read before the branch exists, so a missing pattern file leaves nothing behind.
    const sparsePatterns = yield* readWorktreeSparsePatterns(input.cwd, input.refName);
    const newRefName = input.newRefName;
    // Older Git still creates worktrees normally, but cannot prove ownership for cancellation.
    const addHelp = newRefName
      ? yield* executeGit(
          "GitVcsDriver.createWorktree.capabilities",
          input.cwd,
          ["worktree", "add", "-h"],
          { allowNonZeroExit: true },
        )
      : null;
    const lockReason =
      addHelp && `${addHelp.stdout}\n${addHelp.stderr}`.includes("--reason")
        ? `t3-create-${yield* random.uuidV4()}`
        : undefined;

    if (newRefName) {
      // Kept apart from the checkout so the shared-config lock only covers the tracking write.
      yield* createBranchAt(
        "GitVcsDriver.createWorktree.createBranch",
        { cwd: input.cwd, branch: newRefName, startPoint: input.refName },
        "git branch failed",
      );
    }
    const checkoutRef = newRefName ?? input.refName;
    const progress = options?.progress;
    const onCheckoutProgress = progress?.onCheckoutProgress;
    const checkoutProgressOptions: ExecuteGitOptions = onCheckoutProgress
      ? {
          // Git only prints checkout progress when stderr is a tty or the
          // delay elapsed. GIT_PROGRESS_DELAY=0 forces it through the pipe.
          env: { GIT_PROGRESS_DELAY: "0" },
          progress: {
            onStderrLine: (line) => {
              const parsed = parseGitCheckoutProgressLine(line);
              return parsed ? onCheckoutProgress(parsed) : Effect.void;
            },
          },
        }
      : {};

    // Both reads leave the repository alone, so they share one round trip before the checkout.
    const [configuredCheckoutWorkers, base] = yield* Effect.all(
      [
        readConfigValue(input.cwd, "checkout.workers"),
        input.newRefName && input.baseRefName
          ? resolveBranchBase(input.cwd, input.baseRefName)
          : Effect.succeed(null),
      ],
      { concurrency: "unbounded" },
    );
    const checkoutWorkers = configuredCheckoutWorkers ?? "0";
    // The cache clones a full checkout, so a sparse worktree uses Git's own checkout.
    const fastCheckout =
      checkoutCache !== undefined && options?.fastCheckout === true && sparsePatterns === null;
    const cacheGeneration = fastCheckout ? yield* checkoutCache.currentGeneration : 0;
    const stockCheckout = executeGitWithStableDiagnostics(
      "GitVcsDriver.createWorktree",
      input.cwd,
      [
        "-c",
        `checkout.workers=${checkoutWorkers}`,
        "worktree",
        "add",
        ...(sparsePatterns === null ? [] : ["--no-checkout"]),
        ...(lockReason ? ["--lock", "--reason", lockReason] : []),
        "--",
        worktreePath,
        checkoutRef,
      ],
      {
        fallbackErrorDetail: "git worktree add failed",
        // Large checkouts and post-checkout hooks can legitimately run for many
        // minutes; a fixed deadline kills them and leaves an orphaned worktree.
        timeoutMs: null,
        // Hooks and filter drivers may print without bound; only progress lines are read.
        appendTruncationMarker: true,
        keepLineCallbacksAfterTruncation: true,
        ...(sparsePatterns === null ? checkoutProgressOptions : {}),
      },
    );
    const sparseCheckout =
      sparsePatterns === null
        ? Effect.void
        : Effect.gen(function* () {
            // The first sparse-checkout in a repository enables extensions.worktreeConfig.
            yield* runGit(
              "GitVcsDriver.createWorktree.sparseCheckout",
              worktreePath,
              ["sparse-checkout", "set", "--no-cone", "--stdin"],
              { stdin: sparsePatterns, writesSharedConfig: true },
            );
            yield* executeGitWithStableDiagnostics(
              "GitVcsDriver.createWorktree.checkout",
              worktreePath,
              ["-c", `checkout.workers=${checkoutWorkers}`, "checkout"],
              {
                fallbackErrorDetail: "git checkout failed",
                timeoutMs: null,
                appendTruncationMarker: true,
                keepLineCallbacksAfterTruncation: true,
                ...checkoutProgressOptions,
              },
            );
          }).pipe(
            // A worktree without its files is no use. removeWorktree refuses a locked worktree,
            // so one that carries the lock reason is unlocked first.
            Effect.onError(() =>
              (lockReason
                ? releaseWorktreeRegistration(input.cwd, lockReason, true)
                : removeWorktree({ cwd: input.cwd, path: worktreePath, force: true })
              ).pipe(Effect.ignore),
            ),
          );
    // Set inside the claim's uninterruptible region: a pending cancel still surfaces as it ends.
    let claimed = false;
    const onWorktreeClaimed = progress?.onWorktreeClaimed;
    yield* (
      fastCheckout
        ? checkoutCache
            .create({
              cwd: input.cwd,
              worktreePath,
              refName: checkoutRef,
              checkoutWorkers,
              lockReason,
            })
            .pipe(Effect.flatMap((cloned) => (cloned ? Effect.void : stockCheckout)))
        : stockCheckout
    ).pipe(
      Effect.andThen(sparseCheckout),
      Effect.andThen(
        fastCheckout ? checkoutCache.schedule(worktreePath, cacheGeneration) : Effect.void,
      ),
      Effect.andThen(
        onWorktreeClaimed
          ? Effect.uninterruptible(
              onWorktreeClaimed(worktreePath).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    claimed = true;
                  }),
                ),
              ),
            )
          : Effect.void,
      ),
      Effect.onError((cause) =>
        newRefName && !claimed
          ? // A failed hook keeps its worktree, as Git does; only a cancel abandons it.
            (Cause.hasInterrupts(cause)
              ? lockReason
                ? releaseWorktreeRegistration(input.cwd, lockReason, true)
                : Effect.void
              : Effect.void
            ).pipe(
              Effect.andThen(
                deleteLocalBranch({ cwd: input.cwd, refName: newRefName, force: true }),
              ),
              Effect.catch((cause) =>
                Effect.logWarning("could not clean up a failed worktree or its branch", { cause }),
              ),
            )
          : Effect.void,
      ),
      Effect.onExit(() =>
        lockReason
          ? releaseWorktreeRegistration(input.cwd, lockReason, false).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("could not unlock a created worktree", { cause }),
              ),
            )
          : Effect.void,
      ),
    );

    // worktree add leaves submodules empty, potentially omitting project skills, tools or source.
    // Ask HEAD, because sparse patterns can leave .gitmodules out of the working tree.
    const hasSubmodules = yield* runGit(
      "GitVcsDriver.createWorktree.findSubmodules",
      worktreePath,
      ["cat-file", "-e", "HEAD:.gitmodules"],
    ).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    const submoduleMode = !hasSubmodules
      ? { value: "none" as const, source: "environment" as const }
      : resolveProjectFileBackedSetting(
          "worktreeSubmodules",
          options?.submodules ?? null,
          options?.submodules != null
            ? null
            : // Read HEAD for the same reason: sparse patterns can leave exodus.json out too.
              yield* executeGit(
                "GitVcsDriver.createWorktree.readProjectFile",
                worktreePath,
                ["show", `HEAD:${EXODUS_PROJECT_FILE_NAME}`],
                { allowNonZeroExit: true },
              ).pipe(
                Effect.flatMap((result) => {
                  if (result.exitCode !== 0) return Effect.succeed(null);
                  const file = parseExodusProjectFile(result.stdout);
                  return file === null
                    ? Effect.logWarning("Invalid exodus.json. Using recursive submodules.", {
                        worktreePath,
                      }).pipe(Effect.as(null))
                    : Effect.succeed(file);
                }),
                Effect.orElseSucceed(() => null),
              ),
        );
    if (hasSubmodules && submoduleMode.value === "none" && progress?.onSubmodulesDisabled) {
      yield* progress.onSubmodulesDisabled({
        source: submoduleMode.source === "exodus.json" ? "exodus.json" : "settings",
      });
    }
    if (submoduleMode.value !== "none") {
      if (progress?.onSubmodulesStarted) {
        yield* progress.onSubmodulesStarted();
      }
      const onSubmoduleLine = progress?.onSubmoduleLine;
      const updateSubmodules = (paths: readonly string[]) =>
        runGit(
          "GitVcsDriver.createWorktree.updateSubmodules",
          worktreePath,
          [
            "submodule",
            "update",
            "--init",
            ...(submoduleMode.value === "recursive" ? ["--recursive"] : []),
            // Git reports transfer progress to a pipe only when forced.
            ...(onSubmoduleLine ? ["--progress"] : []),
            // A clone left by a failed update already has HEAD at the gitlink, so Git would skip it.
            ...(paths.length > 0 ? ["--force", "--", ...paths] : []),
          ],
          {
            // Cloning scales with remote size; let it finish or be cancelled, like worktree add.
            timeoutMs: null,
            ...(onSubmoduleLine
              ? {
                  env: { LANGUAGE: "C" },
                  progress: { onStdoutLine: onSubmoduleLine, onStderrLine: onSubmoduleLine },
                  // Progress for many submodules can pass the output cap; truncate instead of failing.
                  appendTruncationMarker: true,
                  keepLineCallbacksAfterTruncation: true,
                }
              : {}),
          },
        );
      // One failed clone stops Git before it checks out any submodule, leaving the cloned ones
      // as empty working trees that read as modified; check those out on their own.
      const checkOutClonedSubmodules = Effect.gen(function* () {
        // Records are "submodule.<name>.path\n<path>".
        const submodulePaths = splitNullSeparatedPaths(
          yield* runGitStdout("GitVcsDriver.createWorktree.listSubmodules", worktreePath, [
            "config",
            "-z",
            // HEAD, not the working tree: sparse patterns can leave .gitmodules out.
            "--blob",
            "HEAD:.gitmodules",
            "--get-regexp",
            "^submodule\\..*\\.path$",
          ]),
          false,
        ).flatMap((record) => {
          const newline = record.indexOf("\n");
          return newline === -1 ? [] : [record.slice(newline + 1)];
        });
        const clonedPaths = yield* Effect.filter(submodulePaths, (submodulePath) =>
          fileSystem
            .exists(path.join(worktreePath, submodulePath, ".git"))
            .pipe(Effect.orElseSucceed(() => false)),
        );
        if (clonedPaths.length > 0) {
          yield* updateSubmodules(clonedPaths);
        }
      });
      // Registering submodule URLs writes the shared config; the clones that follow do not.
      yield* runGit(
        "GitVcsDriver.createWorktree.initSubmodules",
        worktreePath,
        ["submodule", "init"],
        { writesSharedConfig: true },
      ).pipe(
        Effect.andThen(updateSubmodules([])),
        Effect.matchEffect({
          onFailure: (cause) =>
            Effect.logWarning("worktree submodule checkout failed; submodules may be incomplete", {
              worktreePath,
              cause,
            }).pipe(
              Effect.andThen(
                checkOutClonedSubmodules.pipe(
                  Effect.catch((retryCause) =>
                    Effect.logWarning("could not check out the submodules that did clone", {
                      worktreePath,
                      cause: retryCause,
                    }),
                  ),
                ),
              ),
              Effect.andThen(
                progress?.onSubmodulesFinished
                  ? progress.onSubmodulesFinished({ ok: false, detail: cause.message })
                  : Effect.void,
              ),
            ),
          onSuccess: () =>
            progress?.onSubmodulesFinished
              ? progress.onSubmodulesFinished({ ok: true, detail: null })
              : Effect.void,
        }),
      );
    }

    // Before the worktree is returned: a refresh holds index.lock, so running it in the
    // background would race the setup script's and the agent's own git commands.
    yield* refreshNewWorktreeIndex(worktreePath).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "worktree index refresh failed; Git keeps re-reading its files until the index is rewritten",
          { worktreePath, cause },
        ),
      ),
    );

    if (newRefName && base) {
      yield* Effect.gen(function* () {
        yield* writeConfigValue({
          cwd: input.cwd,
          key: branchBaseConfigKey(newRefName),
          value: base.branchName,
        });
        if (base.baseRef.startsWith("refs/remotes/")) {
          // The base key names a branch on the host; this one keeps the remote it came from.
          yield* writeConfigValue({
            cwd: input.cwd,
            key: `branch.${newRefName}.t3-merge-base-ref`,
            value: base.baseRef,
          });
        }
      }).pipe(
        Effect.catchTags({
          GitCommandError: () =>
            Effect.logWarning("worktree base-ref configuration failed; using base-branch fallback"),
        }),
      );
    }

    return {
      worktree: {
        path: worktreePath,
        refName: targetBranch,
      },
    };
  });
  const removeLeftoverLinks = Effect.fnUntraced(function* (
    target: string,
  ): Effect.fn.Return<boolean, PlatformError.PlatformError | RemoveEmptyDirectoryError> {
    if (Option.isSome(yield* fileSystem.readLink(target).pipe(Effect.option))) {
      yield* fileSystem.remove(target);
      return true;
    }
    if ((yield* fileSystem.stat(target)).type !== "Directory") return false;
    let empty = true;
    for (const name of yield* fileSystem.readDirectory(target)) {
      if (!(yield* removeLeftoverLinks(path.join(target, name)))) empty = false;
    }
    // Only an empty directory goes, so files written since the listing stay.
    return empty && (yield* removeEmptyDirectory(target));
  });

  const removeWorktree: GitVcsDriver.GitVcsDriver["Service"]["removeWorktree"] = Effect.fn(
    "removeWorktree",
  )(function* (input) {
    // Git also matches a worktree by its short name, which can name a different
    // folder than this path. Resolving it once keeps Git, the Windows deletion
    // in removeLinkedWorktree, and the leftover cleanup below on one directory.
    const target = path.resolve(input.cwd, input.path);
    const result = yield* removeLinkedWorktree({
      operation: "GitVcsDriver.removeWorktree",
      cwd: input.cwd,
      worktreePath: target,
      force: input.force === true,
      execute,
      run: (args) =>
        executeGitWithStableDiagnostics("GitVcsDriver.removeWorktree", input.cwd, args, {
          timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
          allowNonZeroExit: true,
        }).pipe(Effect.map((result) => ({ ...result, args }))),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    if (result.exitCode === 0) {
      // Git for Windows reports success without removing NTFS junctions or their parent directories.
      // Log leftover cleanup failures: Git already unregistered the worktree, so removal cannot be retried.
      if (yield* fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false))) {
        const removed = yield* removeLeftoverLinks(target).pipe(
          Effect.catch((error) =>
            Effect.logWarning("GitVcsDriver.removeWorktree: failed to delete leftover links", {
              path: target,
              error,
            }).pipe(Effect.as(true)),
          ),
        );
        if (!removed) {
          yield* Effect.logWarning(
            "GitVcsDriver.removeWorktree: kept files written after git removed the worktree",
            { path: target },
          );
        }
      }
      return;
    }
    // Threads share paths and outside Git can remove worktrees; already-gone removals are no-ops.
    const alreadyGone =
      isMissingWorktreeStderr(result.stderr) &&
      !(yield* fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false)));
    if (alreadyGone) {
      yield* pruneWorktrees({ cwd: input.cwd });
      return;
    }
    yield* Effect.logWarning(
      `GitVcsDriver.removeWorktree: git worktree remove exited with code ${result.exitCode} for ${input.path} (stderr length ${result.stderr.length}).`,
    );
    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.removeWorktree",
        cwd: input.cwd,
        args: result.args,
      }),
      detail: "git worktree remove failed",
      ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      stdoutLength: result.stdout.length,
      stderrLength: result.stderr.length,
    });
  });

  const pruneWorktrees: GitVcsDriver.GitVcsDriver["Service"]["pruneWorktrees"] = Effect.fn(
    "pruneWorktrees",
  )(function* (input) {
    yield* executeGit("GitVcsDriver.pruneWorktrees", input.cwd, ["worktree", "prune"], {
      timeoutMs: 15_000,
      fallbackErrorDetail: "git worktree prune failed",
    });
  });
  const listWorktreePaths: GitVcsDriver.GitVcsDriver["Service"]["listWorktreePaths"] = (cwd) =>
    executeWorktreeList("GitVcsDriver.listWorktreePaths", cwd, []).pipe(
      // A `prunable` record's directory is gone; another checkout may now sit there.
      Effect.map(({ stdout }) =>
        stdout.split("\0\0").flatMap((record) => {
          const fields = record.split("\0");
          const worktree = fields.find((field) => field.startsWith("worktree "));
          return worktree === undefined || fields.some((field) => field.startsWith("prunable"))
            ? []
            : [path.resolve(cwd, worktree.slice("worktree ".length))];
        }),
      ),
    );

  return {
    createWorktree,
    removeWorktree,
    pruneWorktrees,
    listWorktreePaths,
    clearWorktreeCheckoutCache: checkoutCache?.clear ?? Effect.void,
    checkoutCache,
  };
});

import * as NodeBuffer from "node:buffer";

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import { VcsProcessExitError, type VcsError } from "@exodus/contracts/workspace";
import { PATCH_RENDER_PREFIX_ARGS } from "./GitVcsDriverCore.ts";
import * as VcsDriver from "./VcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

export interface GitVcsCheckpointRestoreDeps {
  readonly execute: VcsDriver.VcsDriver["Service"]["execute"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly vcsProcess: VcsProcess.VcsProcess["Service"];
  readonly listSubmodules: (cwd: string) => Effect.Effect<ReadonlyArray<string>, VcsError>;
  readonly longPaths: ReadonlyArray<string>;
  readonly durableWrite: ReadonlyArray<string>;
  readonly excludedPathspecs: (
    excludePaths: ReadonlyArray<string> | undefined,
  ) => ReadonlyArray<string>;
  readonly readHeadMoves: (
    cwd: string,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly at: string; readonly to: string; readonly reason: string }>,
    never
  >;
  readonly headMovesScanLimit: number;
  readonly headMarkTrailer: string;
}

export const makeGitVcsCheckpointRestore = (deps: GitVcsCheckpointRestoreDeps) => {
  const {
    execute,
    fileSystem,
    path,
    vcsProcess,
    listSubmodules,
    longPaths,
    durableWrite,
    excludedPathspecs,
    readHeadMoves,
    headMovesScanLimit,
    headMarkTrailer,
  } = deps;

const REF_MOVE_REFLOG_SUBJECT =
  /^(?:$|(?:checkout|reset|branch|clone|fetch)\b|[^:]*\((?:start|finish|abort|reset)\): |(?:merge|pull|rebase|cherry-pick)\b[^()]*: fast-forward$)/i;

function parseCheckpointReflogEntry(line: string) {
  const [commit = "", selector = "", ...subject] = line.split(" ");
  return {
    commit,
    fetched: selector.startsWith("refs/remotes/"),
    subject: subject.join(" "),
  };
}

function isLocalReflogCreation(entry: ReturnType<typeof parseCheckpointReflogEntry>) {
  return !entry.fetched && !REF_MOVE_REFLOG_SUBJECT.test(entry.subject);
}

// Trace output and deprecation warnings can precede Git's own message, so check every line.
const hasStderrLine = (stderr: string, prefixes: ReadonlyArray<string>) =>
  stderr.split("\n").some((line) => prefixes.some((prefix) => line.startsWith(prefix)));

const gitSupportsRemergeDiff = (versionOutput: string): boolean => {
  const match = /^git version (\d+)\.(\d+)/.exec(versionOutput);
  if (match === null) return false;
  const major = Number(match[1]);
  return major > 2 || (major === 2 && Number(match[2]) >= 36);
};
  let remergeDiffSupported: boolean | undefined;
  const supportsRemergeDiff = Effect.fn("GitVcsDriver.supportsRemergeDiff")(function* (
    cwd: string,
  ) {
    if (remergeDiffSupported === undefined) {
      const version = yield* execute({
        operation: "GitVcsDriver.version",
        cwd,
        args: ["version"],
      }).pipe(Effect.option);
      if (Option.isNone(version)) return false;
      remergeDiffSupported = gitSupportsRemergeDiff(version.value.stdout);
    }
    return remergeDiffSupported;
  });

  const resolveHeadCommit = (cwd: string) =>
    execute({
      operation: "GitVcsDriver.checkpoints.resolveHeadCommit",
      cwd,
      args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) => {
        if (result.exitCode !== 0) {
          return null;
        }
        const commit = result.stdout.trim();
        return commit.length > 0 ? commit : null;
      }),
    );

  const resolveCheckpointCommit = (cwd: string, checkpointRef: string) =>
    execute({
      operation: "GitVcsDriver.checkpoints.resolveCheckpointCommit",
      cwd,
      args: ["rev-parse", "--verify", "--quiet", `${checkpointRef}^{commit}`],
      env: { LC_ALL: "C" },
      allowNonZeroExit: true,
    }).pipe(
      Effect.flatMap((result) => {
        // --quiet reports an absent ref as exit 1 with no error; an unreadable object also exits 1
        // but reports an error line.
        if (result.exitCode === 1 && !hasStderrLine(result.stderr, ["error:", "fatal:"])) {
          return Effect.succeed(null);
        }
        if (result.exitCode !== 0) {
          return Effect.fail(
            new VcsProcessExitError({
              operation: "GitVcsDriver.checkpoints.resolveCheckpointCommit",
              command: "git rev-parse",
              cwd,
              exitCode: result.exitCode,
              detail: result.stderr.trim() || "git rev-parse failed",
            }),
          );
        }
        const commit = result.stdout.trim();
        return Effect.succeed(commit.length > 0 ? commit : null);
      }),
    );

  // A checkpoint taken after a branch switch has a second parent: the checkpoint before it with
  // the switch applied, which is where that turn started. Other ranges start at `from` itself.
  const resolveTurnStart = (input: VcsDriver.VcsListAuthoredPathsInput) =>
    execute({
      operation: "GitVcsDriver.checkpoints.resolveTurnStart",
      cwd: input.cwd,
      args: [
        "-c",
        "log.showSignature=false",
        "log",
        "--no-walk=unsorted",
        "--format=%H %P",
        `${input.fromCheckpointRef}^{commit}`,
        `${input.toCheckpointRef}^2`,
      ],
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result): string => {
        const [fromLine = "", startLine = ""] = result.stdout.trimEnd().split("\n");
        const [start = "", , startedFrom] = startLine.split(" ");
        return result.exitCode === 0 && startedFrom === fromLine.split(" ")[0]
          ? start
          : input.fromCheckpointRef;
      }),
    );

  const checkpointIdentity: NodeJS.ProcessEnv = {
    GIT_AUTHOR_NAME: "T3 Code",
    GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
    GIT_COMMITTER_NAME: "T3 Code",
    GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
  };
  const unflaggedIndexes = new Map<string, string>();
  const hasFlaggedIndexEntries = Effect.fn("GitVcsDriver.hasFlaggedIndexEntries")(function* (
    cwd: string,
  ) {
    const indexStat = yield* fileSystem.stat(path.join(cwd, ".git", "index")).pipe(
      Effect.map((info) =>
        Option.isSome(info.mtime) ? `${info.mtime.value.getTime()}:${info.size}` : null,
      ),
      Effect.orElseSucceed(() => null),
    );
    if (indexStat !== null && unflaggedIndexes.get(cwd) === indexStat) return false;
    let flagged = false;
    let recordStart = true;
    yield* vcsProcess.run({
      operation: "GitVcsDriver.checkpoints.resolveCleanHead",
      command: "git",
      cwd,
      args: ["ls-files", "-v", "-z"],
      maxOutputBytes: 1,
      outputMode: "truncate",
      onStdoutChunk: (chunk) => {
        let start = 0;
        while (start < chunk.length && !flagged) {
          if (recordStart) {
            const tag = chunk[start]!;
            flagged = (tag >= 97 && tag <= 122) || tag === 83;
          }
          const end = chunk.indexOf(0, start);
          recordStart = end !== -1;
          if (!recordStart) break;
          start = end + 1;
        }
      },
    });
    if (flagged) unflaggedIndexes.delete(cwd);
    else if (indexStat !== null) unflaggedIndexes.set(cwd, indexStat);
    return flagged;
  });

  const ops: Pick<
    VcsDriver.VcsCheckpointOps,
    | "resolveCleanHead"
    | "captureHeadCheckpoint"
    | "hasCheckpointRef"
    | "restoreCheckpoint"
    | "diffCheckpoints"
    | "listAuthoredPaths"
    | "deleteCheckpointRefs"
  > = {
    resolveCleanHead: Effect.fn("GitVcsDriver.checkpoints.resolveCleanHead")(function* (cwd) {
      const status = yield* execute({
        operation: "GitVcsDriver.checkpoints.resolveCleanHead",
        cwd,
        args: [
          "-c",
          "core.fsmonitor=false",
          "status",
          "--porcelain=v2",
          "--branch",
          "--untracked-files=normal",
          "--ignore-submodules=none",
        ],
        env: { GIT_OPTIONAL_LOCKS: "0" },
        maxOutputBytes: 4_096,
        outputMode: "truncate",
      });
      if (status.stdoutTruncated) return null;
      const lines = status.stdout.split("\n").filter((line) => line.length > 0);
      if (lines.some((line) => !line.startsWith("# "))) return null;
      const head = lines.find((line) => line.startsWith("# branch.oid "))?.slice(13);
      if (head === undefined || !/^[0-9a-f]{40,64}$/.test(head)) return null;
      return (yield* hasFlaggedIndexEntries(cwd)) ? null : head;
    }),

    captureHeadCheckpoint: Effect.fn("GitVcsDriver.checkpoints.captureHeadCheckpoint")(
      function* (input) {
        const operation = VcsProcess.CHECKPOINT_CAPTURE_OPERATION;
        const seenAt = input.seenAt;
        const headMoves = (yield* readHeadMoves(input.cwd)).filter(
          (move) => seenAt === undefined || Number(move.at) <= seenAt,
        );
        const lastMove = headMoves.at(0);
        const headMark =
          lastMove !== undefined && lastMove.to === input.head
            ? `${lastMove.at} ${headMoves.filter((move) => move.at === lastMove.at).length}`
            : undefined;
        const commit = yield* execute({
          operation,
          cwd: input.cwd,
          args: [
            ...durableWrite,
            "commit-tree",
            `${input.head}^{tree}`,
            "-p",
            input.head,
            "-m",
            `t3 checkpoint ref=${input.checkpointRef}${
              headMark === undefined ? "" : `\n\n${headMarkTrailer}: ${headMark}`
            }`,
          ],
          env:
            input.seenAt === undefined
              ? checkpointIdentity
              : { ...checkpointIdentity, GIT_COMMITTER_DATE: `@${input.seenAt} +0000` },
        });
        yield* execute({
          operation,
          cwd: input.cwd,
          args: [...durableWrite, "update-ref", input.checkpointRef, commit.stdout.trim()],
        });
      },
    ),

    hasCheckpointRef: (input) =>
      resolveCheckpointCommit(input.cwd, input.checkpointRef).pipe(
        Effect.map((commit) => commit !== null),
      ),

    restoreCheckpoint: Effect.fn("GitVcsDriver.checkpoints.restoreCheckpoint")(function* (input) {
      const operation = "GitVcsDriver.checkpoints.restoreCheckpoint";

      let commitOid = yield* resolveCheckpointCommit(input.cwd, input.checkpointRef);

      if (!commitOid && input.fallbackToHead === true) {
        commitOid = yield* resolveHeadCommit(input.cwd);
      }

      if (!commitOid) {
        return false;
      }
      // Folders with checkpoints of their own are another restore's to change.
      const scope = [".", ...excludedPathspecs(input.excludePaths)];

      const tracked = yield* execute({
        operation,
        cwd: input.cwd,
        args: ["ls-files", "--cached", `--with-tree=${commitOid}`, "-z", "--", ...scope],
      });
      const sparseConfig =
        tracked.stdout.length > 0
          ? yield* execute({
              operation,
              cwd: input.cwd,
              args: ["config", "--bool", "core.sparseCheckout"],
              allowNonZeroExit: true,
            })
          : null;
      const sparseCheckout = sparseConfig?.stdout.trim() === "true";
      // Restoring away the last tracked file can remove a nested workspace directory.
      const recreateWorkspace = fileSystem.makeDirectory(input.cwd, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new VcsProcessExitError({
              operation,
              command: "git restore",
              cwd: input.cwd,
              exitCode: 0,
              detail: `Could not recreate the checkpoint workspace: ${cause.message}`,
            }),
        ),
      );
      const resetIndex = Effect.gen(function* () {
        // On Windows clean can remove './' and exit 0.
        yield* recreateWorkspace;
        yield* execute({
          operation,
          cwd: input.cwd,
          args: [...longPaths, "reset", "--quiet", "--", ...scope],
        });
      });
      let mutationStarted = false;
      const onSpawn = () => {
        mutationStarted = true;
      };
      // Queued commands preserve user staging; spawned children stop before this scope resets it.
      yield* Effect.addFinalizer((exit) =>
        mutationStarted && Exit.hasInterrupts(exit) ? resetIndex.pipe(Effect.ignore) : Effect.void,
      );
      // An empty index and checkpoint have nothing for git restore's pathspec to match.
      if (tracked.stdout.length > 0) {
        const restore = [...longPaths, "restore", "--source", commitOid, "--worktree", "--staged"];
        // restore leaves skip-worktree paths alone. Outside a sparse checkout every such bit was
        // set by hand and capture recorded the file, so override them all.
        yield* execute({
          operation,
          cwd: input.cwd,
          args: [
            ...restore,
            ...(sparseCheckout ? [] : ["--ignore-skip-worktree-bits"]),
            "--",
            ...scope,
          ],
          onSpawn,
        });
        if (sparseCheckout) {
          // Sparse exclusions stay excluded; only skip-worktree paths the rules select are manual.
          const manual = yield* Effect.gen(function* () {
            const skipped: string[] = [];
            let recordStart = true;
            let keep = false;
            let record: Uint8Array[] = [];
            yield* vcsProcess.run({
              operation,
              command: "git",
              cwd: input.cwd,
              args: ["ls-files", "--full-name", "--sparse", "-v", "-z", "--", ...scope],
              maxOutputBytes: 4_096,
              outputMode: "truncate",
              // The index can be huge; keep only the "S "/"s " records of the NUL-delimited list.
              onStdoutChunk: (chunk) => {
                let start = 0;
                while (start < chunk.length) {
                  const end = chunk.indexOf(0, start);
                  if (recordStart) {
                    keep = chunk[start] === 83 || chunk[start] === 115;
                    record = [];
                  }
                  if (keep) {
                    record.push(Buffer.from(chunk.subarray(start, end === -1 ? undefined : end)));
                    if (end !== -1) {
                      const entry = Buffer.concat(record).subarray(2);
                      record = [];
                      // Sparse directory entries are exclusions; stdin cannot carry non-UTF-8.
                      if (entry.at(-1) !== 47 && NodeBuffer.isUtf8(entry))
                        skipped.push(entry.toString("utf8"));
                    }
                  }
                  recordStart = end !== -1;
                  if (!recordStart) break;
                  start = end + 1;
                }
              },
            });
            if (skipped.length === 0) return skipped;
            const stdin = skipped.join("\0") + "\0";
            // check-rules echoes a subset of its input, so the input size bounds its output.
            const rules = yield* execute({
              operation,
              cwd: input.cwd,
              args: ["sparse-checkout", "check-rules", "-z"],
              stdin,
              maxOutputBytes: Buffer.byteLength(stdin),
              outputMode: "error",
            });
            return rules.stdout.split("\0").filter((entry) => entry.length > 0);
          }).pipe(
            // A Git without ls-files --sparse or check-rules keeps the plain restore's result.
            Effect.orElseSucceed((): string[] => []),
          );
          if (manual.length > 0) {
            yield* execute({
              operation,
              cwd: input.cwd,
              args: [
                ...restore,
                "--ignore-skip-worktree-bits",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
              ],
              stdin: manual.map((entry) => `:(top,literal)${entry}\0`).join(""),
            });
          }
        }
      }
      yield* recreateWorkspace;
      const clean = execute({
        operation,
        cwd: input.cwd,
        args: [...longPaths, "clean", "-fd", "--", ...scope],
        env: { LC_ALL: "C" },
        allowNonZeroExit: true,
        onSpawn,
      });
      let cleaned = yield* clean;
      // Removing a new .gitignore exposes the files it hid; clean again until nothing is left.
      for (
        let pass = 1;
        pass < 4 && cleaned.exitCode === 0 && /^Removing /m.test(cleaned.stdout);
        pass++
      ) {
        yield* recreateWorkspace;
        cleaned = yield* clean;
      }
      if (cleaned.exitCode === 0 && /^Removing /m.test(cleaned.stdout)) {
        yield* recreateWorkspace;
        const remaining = yield* execute({
          operation,
          cwd: input.cwd,
          args: [...longPaths, "clean", "-dn", "--", ...scope],
          env: { LC_ALL: "C" },
        });
        if (/^Would remove /m.test(remaining.stdout)) {
          yield* resetIndex;
          return yield* new VcsProcessExitError({
            operation,
            command: "git clean",
            cwd: input.cwd,
            exitCode: 0,
            detail: "Could not clean the checkpoint workspace: untracked files remain.",
          });
        }
      }
      if (cleaned.exitCode !== 0) {
        // Git can remove every child, then fail trying to remove './' itself.
        const emptiedWorkspace =
          cleaned.exitCode === 1 &&
          /^warning: failed to remove \.\/: [^\n]+$/.test(cleaned.stderr.trim()) &&
          (yield* fileSystem.readDirectory(input.cwd).pipe(
            Effect.map((entries) => entries.length === 0),
            Effect.orElseSucceed(() => false),
          ));
        if (!emptiedWorkspace) {
          yield* resetIndex;
          return yield* new VcsProcessExitError({
            operation,
            command: "git clean",
            cwd: input.cwd,
            exitCode: cleaned.exitCode,
            detail: cleaned.stderr.trim() || "Could not clean the checkpoint workspace.",
          });
        }
      }
      yield* resetIndex;

      // A submodule without this ref was not captured, and restoring it to HEAD would lose edits.
      // The root is already restored, so a failing submodule must not hide that from the caller.
      yield* listSubmodules(input.cwd).pipe(
        Effect.flatMap((submodules) =>
          Effect.forEach(
            submodules,
            (cwd) =>
              ops.restoreCheckpoint({
                  cwd,
                  checkpointRef: input.checkpointRef,
                  fallbackToHead: false,
                })
                .pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning("submodule checkpoint restore failed", { cwd, cause }),
                  ),
                ),
            { discard: true },
          ),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("submodule checkpoint restore failed", { cwd: input.cwd, cause }),
        ),
      );

      return true;
    }, Effect.scoped),

    diffCheckpoints: Effect.fn("GitVcsDriver.checkpoints.diffCheckpoints")(function* (input) {
      const operation = "GitVcsDriver.checkpoints.diffCheckpoints";
      if (input.filePaths?.length === 0) return "";
      yield* Effect.annotateCurrentSpan({
        "checkpoint.cwd": input.cwd,
        "checkpoint.from_ref": input.fromCheckpointRef,
        "checkpoint.to_ref": input.toCheckpointRef,
        "checkpoint.ignore_whitespace": input.ignoreWhitespace,
        "checkpoint.format": input.format ?? "patch",
        "checkpoint.fallback_from_to_head": input.fallbackFromToHead,
      });

      const diffExclusions = excludedPathspecs(input.excludePaths);
      let fromRevision = yield* resolveTurnStart(input);
      if (input.fallbackFromToHead === true) {
        const resolvedFromCommit = yield* resolveCheckpointCommit(
          input.cwd,
          input.fromCheckpointRef,
        );
        if (!resolvedFromCommit) {
          const headCommit = yield* resolveHeadCommit(input.cwd);
          if (!headCommit) {
            return yield* new VcsProcessExitError({
              operation,
              command: "git diff",
              cwd: input.cwd,
              exitCode: 1,
              detail: "Checkpoint ref is unavailable for diff operation.",
            });
          }
          fromRevision = headCommit;
        }
      }

      const result = yield* execute({
        operation,
        cwd: input.cwd,
        args: [
          // Not --no-relative, which Git before 2.28 rejects.
          "-c",
          "diff.relative=false",
          "-c",
          "diff.suppressBlankEmpty=false",
          "diff",
          ...(input.format === "numstat" ? ["--numstat", "-z"] : ["--patch"]),
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--submodule=short",
          ...PATCH_RENDER_PREFIX_ARGS,
          ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
          `${fromRevision}^{commit}`,
          `${input.toCheckpointRef}^{commit}`,
          // Paths are repository-relative, while cwd can be a subdirectory.
          ...(input.filePaths
            ? ["--", ...input.filePaths.map((file) => `:(top,literal)${file}`), ...diffExclusions]
            : diffExclusions.length > 0
              ? ["--", ":(top)", ...diffExclusions]
              : []),
        ],
        allowNonZeroExit: true,
        maxOutputBytes: input.maxOutputBytes ?? VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
        outputMode: input.format === "numstat" ? "error" : "truncate",
      });

      if (result.exitCode !== 0) {
        return yield* new VcsProcessExitError({
          operation,
          command: "git diff",
          cwd: input.cwd,
          exitCode: result.exitCode,
          detail: result.stderr.trim() || "Checkpoint ref is unavailable for diff operation.",
        });
      }

      return result.stdout;
    }),

    listAuthoredPaths: Effect.fn("GitVcsDriver.checkpoints.listAuthoredPaths")(function* (input) {
      const operation = "GitVcsDriver.checkpoints.listAuthoredPaths";
      const turnStart = yield* resolveTurnStart(input);
      const heads = yield* execute({
        operation,
        cwd: input.cwd,
        args: [
          "log",
          "--no-walk=unsorted",
          "--format=%ct %P",
          `${turnStart}^{commit}`,
          `${input.toCheckpointRef}^{commit}`,
        ],
      });
      const [fromLine = "", toLine = ""] = heads.stdout.trimEnd().split("\n");
      const [capturedAt = "", startHead = ""] = fromLine.split(" ");
      const [, endHead = ""] = toLine.split(" ");
      if (startHead === "" || endHead === "" || startHead === endHead) {
        return null;
      }

      const listLines = (args: ReadonlyArray<string>, stdin?: string, timeoutMs?: number) =>
        execute({
          operation,
          cwd: input.cwd,
          // log.showSignature prints verification text into the output.
          args: ["-c", "log.showSignature=false", ...args],
          ...(stdin === undefined ? {} : { stdin }),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          maxOutputBytes: VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
          outputMode: "error",
        }).pipe(Effect.map((result) => result.stdout.split("\n").filter((line) => line !== "")));
      const listPaths = (args: ReadonlyArray<string>, stdin?: string) =>
        execute({
          operation,
          cwd: input.cwd,
          args: [
            "-c",
            "diff.relative=false",
            // log.showSignature prints verification text into the path list.
            "-c",
            "log.showSignature=false",
            ...args,
            "--name-only",
            "-z",
            "--no-renames",
            "--no-ext-diff",
          ],
          ...(stdin === undefined ? {} : { stdin }),
          maxOutputBytes: VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
          outputMode: "error",
        }).pipe(Effect.map((result) => result.stdout.split("\0")));

      // A commit is an import when a fetch delivered it since the previous checkpoint and no
      // reflog in any worktree shows this repository creating it. --all covers every worktree's
      // HEAD, and with --walk-reflogs --max-age compares each entry's own time. --since would
      // guess at a date, and reads a timestamp before 1973 as the current time.
      const listImportedCommits = Effect.gen(function* () {
        const entries = (yield* listLines([
          "log",
          "--walk-reflogs",
          "--all",
          `--max-age=${capturedAt}`,
          "--format=%H %gD %gs",
        ])).map(parseCheckpointReflogEntry);
        // A push records commits this repository already had.
        const fetchedTips = new Set(
          entries
            .filter((entry) => entry.fetched && entry.subject !== "update by push")
            .map((entry) => entry.commit),
        );
        if (fetchedTips.size === 0) return fetchedTips;
        // Fetching another branch can deliver a commit that was made here and pushed.
        const createdHere = new Set(
          entries.filter(isLocalReflogCreation).map((entry) => entry.commit),
        );
        const fetched = yield* listLines(
          ["rev-list", `--max-age=${capturedAt}`, "--stdin"],
          `${[...fetchedTips, `^${startHead}`].join("\n")}\n`,
        );
        return new Set(fetched.filter((commit) => !createdHere.has(commit)));
      });

      // Remerge diffs retain merge conflict fixes while excluding clean upstream changes.
      // Older Git gets dense combined diffs, which miss a conflict resolved to one side's
      // version, so it also keeps every path more than one parent changed since the merge base.
      const remerge = yield* supportsRemergeDiff(input.cwd);
      const listMergeSharedPaths = (args: ReadonlyArray<string>, stdin?: string) =>
        listLines(["rev-list", "--merges", "--parents", ...args], stdin).pipe(
          Effect.flatMap((merges) =>
            Effect.forEach(
              merges,
              Effect.fnUntraced(function* (merge) {
                const parents = merge.split(" ").slice(1);
                const [base] = yield* listLines(["merge-base", "--octopus", ...parents]).pipe(
                  // Unrelated histories have no merge base; the combined diff still applies.
                  Effect.orElseSucceed((): ReadonlyArray<string> => []),
                );
                if (base === undefined) return [];
                const changed = yield* Effect.forEach(
                  parents,
                  (parent) => listPaths(["diff", base, parent]),
                  { concurrency: "unbounded" },
                );
                const counts = new Map<string, number>();
                for (const path of changed.flatMap((paths) => [...new Set(paths)])) {
                  if (path === "") continue;
                  counts.set(path, (counts.get(path) ?? 0) + 1);
                }
                return [...counts].flatMap(([path, count]) => (count > 1 ? [path] : []));
              }),
              { concurrency: 4 },
            ),
          ),
          Effect.map((lists) => lists.flat()),
        );
      const listCommitPaths = (args: ReadonlyArray<string>, stdin?: string) =>
        remerge
          ? listPaths(["log", ...args, "--format=", "--diff-merges=remerge"], stdin)
          : Effect.all(
              [
                listPaths(["log", ...args, "--format=", "--cc"], stdin),
                listMergeSharedPaths(args, stdin),
              ],
              { concurrency: "unbounded" },
            ).pipe(Effect.map((lists) => lists.flat()));
      const [recentCommits, ...pathLists] = yield* Effect.all(
        [
          listLines(["rev-list", `--max-age=${capturedAt}`, `${startHead}..${endHead}`]),
          listPaths(["diff", startHead, `${turnStart}^{commit}`]),
          listPaths(["diff", endHead, `${input.toCheckpointRef}^{commit}`]),
          listCommitPaths([`${endHead}..${startHead}`]),
        ],
        { concurrency: "unbounded" },
      );
      // Local creation evidence already overrides fetched history in the full scan.
      const unprovenCommits = new Set(recentCommits);
      if (recentCommits.length > 0 && recentCommits.length <= headMovesScanLimit) {
        yield* listLines(
          [
            "log",
            "--walk-reflogs",
            `--max-count=${headMovesScanLimit}`,
            "HEAD",
            `--since=@${capturedAt}`,
            "--format=%H %gD %gs",
          ],
          undefined,
          1_000,
        ).pipe(
          Effect.map((lines) => {
            for (const line of lines) {
              const entry = parseCheckpointReflogEntry(line);
              if (isLocalReflogCreation(entry)) unprovenCommits.delete(entry.commit);
            }
          }),
          Effect.catch((error) =>
            Effect.logDebug("local authorship probe failed; using full reflogs", {
              operation,
              errorTag: error._tag,
            }),
          ),
        );
      }
      // Without readable reflogs every recent commit stays attributed, as before.
      const importedCommits =
        unprovenCommits.size === 0
          ? new Set<string>()
          : yield* listImportedCommits.pipe(Effect.orElseSucceed(() => new Set<string>()));
      const ownCommits = recentCommits.filter((commit) => !importedCommits.has(commit));
      const ownCommitPaths =
        ownCommits.length === 0
          ? []
          : yield* listCommitPaths(["--no-walk=unsorted", "--stdin"], `${ownCommits.join("\n")}\n`);
      return new Set([...pathLists.flat(), ...ownCommitPaths].filter((path) => path.length > 0));
    }),

    deleteCheckpointRefs: Effect.fn("GitVcsDriver.checkpoints.deleteCheckpointRefs")(
      function* (input) {
        yield* Effect.forEach(
          input.checkpointRefs,
          (checkpointRef) =>
            execute({
              operation: "GitVcsDriver.checkpoints.deleteCheckpointRefs",
              cwd: input.cwd,
              args: ["update-ref", "-d", checkpointRef],
              allowNonZeroExit: true,
            }),
          { discard: true },
        );
        const submodules = yield* listSubmodules(input.cwd).pipe(Effect.orElseSucceed(() => []));
        for (const cwd of submodules) {
          yield* ops.deleteCheckpointRefs({ cwd, checkpointRefs: input.checkpointRefs });
        }
      },
    ),
  };
  return ops;
};

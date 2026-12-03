import * as NodeBuffer from "node:buffer";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import {
  VcsCheckpointStorageError,
  VcsProcessExitError,
  VcsUnsupportedOperationError,
} from "@exodus/contracts/workspace";
import * as HostProcess from "@exodus/shared/HostProcess";
import { quoteGitPatchPath } from "@exodus/shared/gitPatchPath";
import { splitNullSeparatedGitStdoutPaths } from "./GitVcsDriverCore.ts";
import * as VcsDriver from "./VcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";
import { WORKSPACE_FILES_MAX_OUTPUT_BYTES } from "./GitVcsWorkspace.ts";
import * as CheckpointUntrackedBlobs from "../worktrees/checkpointUntrackedBlobs.ts";

const FLAGGED_INDEX_ENTRIES_MAX_BYTES = 1024 * 1024;
const CHECKPOINT_RECOVERY_MAX_CANDIDATES = 64;
const CHECKPOINT_RECOVERY_TIMEOUT = "5 seconds";
export const HEAD_MOVES_SCAN_LIMIT = 512;
export const HEAD_MARK_TRAILER = "T3-Head-Moved-At";
const HEAD_MARK_TRAILER_PATTERN = new RegExp(`^${HEAD_MARK_TRAILER}: (\\d+) (\\d+)$`, "m");

export interface GitVcsCheckpointCaptureDeps {
  readonly execute: VcsDriver.VcsDriver["Service"]["execute"];
  readonly filterIgnoredPaths: VcsDriver.VcsDriver["Service"]["filterIgnoredPaths"];
  readonly excludedPathspecs: (
    excludePaths: ReadonlyArray<string> | undefined,
  ) => ReadonlyArray<string>;
  readonly resolveCaptureRepository: (cwd: string) => Effect.Effect<
    {
      readonly gitCommonDir: string;
      readonly indexPath: string | undefined;
      readonly topLevel: string | undefined;
      readonly prefix: string;
      readonly headExists: boolean;
      readonly head: string | undefined;
    },
    VcsProcessExitError | import("@exodus/contracts/workspace").VcsError
  >;
  readonly readHeadMoves: (
    cwd: string,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly at: string; readonly to: string; readonly reason: string }>,
    never
  >;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly path: Path.Path["Service"];
  readonly fileSystem: FileSystem.FileSystem["Service"];
  readonly vcsProcess: VcsProcess.VcsProcess["Service"];
  readonly untrackedBlobs: ReturnType<typeof CheckpointUntrackedBlobs.make>;
  readonly durableWrite: ReadonlyArray<string>;
  readonly longPaths: ReadonlyArray<string>;
  readonly hasHeadCommit: (
    cwd: string,
    env?: NodeJS.ProcessEnv,
  ) => Effect.Effect<boolean, VcsProcessExitError>;
  readonly listSubmodules: (
    cwd: string,
  ) => Effect.Effect<ReadonlyArray<string>, VcsProcessExitError>;
  readonly deleteCheckpointRefs: VcsDriver.VcsCheckpointOps["deleteCheckpointRefs"];
}

export const makeGitVcsCheckpointCapture = (deps: GitVcsCheckpointCaptureDeps) => {
  const captureCheckpoint: VcsDriver.VcsCheckpointOps["captureCheckpoint"] = Effect.fn(
    "GitVcsDriver.checkpoints.captureCheckpoint",
  )(function* (input) {
    const operation = VcsProcess.CHECKPOINT_CAPTURE_OPERATION;
    // git add rejects a pathspec naming an ignored folder, and skips that folder anyway.
    const exclusionPathspecs = deps.excludedPathspecs(
      input.excludePaths === undefined || input.excludePaths.length === 0
        ? undefined
        : yield* deps.filterIgnoredPaths(input.cwd, input.excludePaths),
    );
    // Scratch split-index writes can expire sharedindex files still used by the real index.
    const indexConfig = [
      "-c",
      "core.fsmonitor=false",
      "-c",
      "sparse.expectFilesOutsideOfPatterns=false",
      "-c",
      "core.splitIndex=false",
      "-c",
      "splitIndex.sharedIndexExpire=never",
    ];
    const { gitCommonDir, indexPath, topLevel, prefix, headExists, head } =
      yield* deps.resolveCaptureRepository(input.cwd);
    // Read before the snapshot and pinned to the same HEAD: a switch that lands while files are
    // being staged then belongs to the next checkpoint instead of being applied to this one.
    const headMoves = head === undefined ? [] : yield* deps.readHeadMoves(input.cwd);
    const lastMove = headMoves.at(0);
    // Moves share a second, so the mark also counts how many of that second it has seen.
    const headMark =
      lastMove !== undefined && lastMove.to === head
        ? `${lastMove.at} ${headMoves.filter((move) => move.at === lastMove.at).length}`
        : undefined;
    const startedAt = yield* Clock.currentTimeMillis;
    const indexId = yield* deps.random.uuidV4();
    const tempIndexPath = deps.path.join(gitCommonDir, `t3-checkpoint-index-${indexId}`);
    const hostEnv = yield* HostProcess.Environment;
    // VcsProcess clears inherited object selectors, so every other command uses this store.
    const sharedObjects = deps.path.join(gitCommonDir, "objects");
    const quotedObjects = quoteGitPatchPath(sharedObjects);
    // Isolate bulk-checkin packs so cleanup cannot remove another Git writer's objects.
    const privateObjects = yield* Effect.acquireRelease(
      deps.fileSystem
        .makeTempDirectory({ directory: sharedObjects, prefix: "tmp_objdir-t3-checkpoint-" })
        .pipe(
          Effect.mapError(
            (cause) =>
              new VcsCheckpointStorageError({
                operation,
                cwd: input.cwd,
                stage: "isolate",
                cause,
              }),
          ),
        ),
      (directory) =>
        deps.fileSystem.remove(directory, { recursive: true, force: true }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not remove private checkpoint objects", {
              reason: cause.reason._tag,
            }),
          ),
        ),
    );
    const commitEnv: NodeJS.ProcessEnv = {
      GIT_INDEX_FILE: tempIndexPath,
      GIT_OBJECT_DIRECTORY: privateObjects,
      // A filter must not publish refs that depend on our disposable store.
      GIT_QUARANTINE_PATH: privateObjects,
      // Git accepts C-quoted alternate paths, including path-list separators.
      GIT_ALTERNATE_OBJECT_DIRECTORIES: quotedObjects.startsWith('"')
        ? quotedObjects
        : `"${quotedObjects}"`,
      GIT_AUTHOR_NAME: "T3 Code",
      GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
      GIT_COMMITTER_NAME: "T3 Code",
      GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
    };

    const cleanupTempIndex = Effect.forEach(
      [tempIndexPath, `${tempIndexPath}.lock`],
      (indexFile) => deps.fileSystem.remove(indexFile, { force: true }).pipe(Effect.ignore),
      { discard: true },
    );

    yield* Effect.gen(function* () {
      const sparseConfig = yield* deps.execute({
        operation,
        cwd: input.cwd,
        args: ["config", "--bool", "core.sparseCheckout"],
        allowNonZeroExit: true,
      });
      let sparseCheckout = sparseConfig.stdout.trim() === "true";
      if (sparseCheckout) {
        const help = yield* deps.execute({
          operation,
          cwd: input.cwd,
          args: ["add", "-h"],
          allowNonZeroExit: true,
        });
        sparseCheckout = /--(?:\[no-\])?sparse\b/.test(`${help.stdout}${help.stderr}`);
      }
      if (headExists) {
        const reusedIndex = yield* Effect.gen(function* () {
          const userIndexPath =
            indexPath ??
            (yield* deps.execute({
              operation,
              cwd: input.cwd,
              args: ["rev-parse", "--path-format=absolute", "--git-path", "index"],
            })).stdout.trim();
          const { mtime } = yield* deps.fileSystem.stat(userIndexPath);
          if (Option.isNone(mtime)) return false;
          // Stay below the source timestamp even if Date rounded up, preserving Git's racy check.
          const indexTime = Math.floor((mtime.value.getTime() - 1) / 1000);
          if (indexTime <= 0) return false;
          yield* deps.fileSystem.copyFile(userIndexPath, tempIndexPath);
          yield* deps.execute({
            operation,
            cwd: input.cwd,
            args: [...indexConfig, "read-tree", "--reset", "HEAD"],
            env: commitEnv,
          });
          // read-tree can rewrite the index, so restore its racy timestamp afterward.
          yield* deps.fileSystem.utimes(tempIndexPath, indexTime, indexTime);
          // Manually flagged entries hide edits from add -A, so they are re-added below
          // with no stat cache. Every other entry keeps its stat data and is not rehashed.
          let fallback = false;
          let flaggedBytes = 0;
          let recordStart = true;
          let collect: "flagged" | "skipped" | undefined;
          let record: Uint8Array[] = [];
          const flagged: string[] = [];
          const skipped: string[] = [];
          yield* deps.vcsProcess.run({
            operation,
            command: "git",
            cwd: input.cwd,
            args: [...indexConfig, "ls-files", "--full-name", "--sparse", "--stage", "-v", "-z"],
            env: commitEnv,
            maxOutputBytes: 4_096,
            outputMode: "truncate",
            // Only tags and flagged or skip-worktree records matter; scan NUL-delimited records.
            onStdoutChunk: (chunk) => {
              let start = 0;
              while (start < chunk.length && !fallback) {
                const end = chunk.indexOf(0, start);
                if (recordStart) {
                  const tag = chunk[start]!;
                  record = [];
                  // Sparse skip-worktree bits are expected; only in-cone ones are manual.
                  collect =
                    tag === 83 && sparseCheckout
                      ? "skipped"
                      : (tag >= 97 && tag <= 122) || tag === 83
                        ? "flagged"
                        : undefined;
                  // index-info cannot keep skip-worktree while dropping assume-unchanged.
                  if (tag === 115 && sparseCheckout) fallback = true;
                }
                if (collect !== undefined && !fallback) {
                  const piece = chunk.subarray(start, end === -1 ? undefined : end);
                  record.push(Buffer.from(piece));
                  if (
                    collect === "flagged" &&
                    (flaggedBytes += piece.length) > FLAGGED_INDEX_ENTRIES_MAX_BYTES
                  )
                    fallback = true;
                  if (end !== -1 && !fallback) {
                    const full = Buffer.concat(record);
                    record = [];
                    // Sparse directory entries stay collapsed.
                    if (collect === "flagged" || full.at(-1) !== 47) {
                      // Drop the "<tag> " prefix, leaving index-info's "<mode> <oid> <stage>\t<path>".
                      const entry = full.subarray(2);
                      if (!NodeBuffer.isUtf8(entry)) fallback = true;
                      else (collect === "flagged" ? flagged : skipped).push(entry.toString("utf8"));
                    }
                  }
                }
                recordStart = end !== -1;
                if (!recordStart) break;
                start = end + 1;
              }
            },
          });
          if (fallback) return false;
          if (skipped.length > 0) {
            const paths = skipped.map((entry) => entry.slice(entry.indexOf("\t") + 1));
            const stdin = paths.join("\0") + "\0";
            // check-rules echoes a subset of its input, so the input size bounds its output.
            const rules = yield* deps.execute({
              operation,
              cwd: input.cwd,
              args: [...indexConfig, "sparse-checkout", "check-rules", "-z"],
              stdin,
              env: commitEnv,
              maxOutputBytes: Buffer.byteLength(stdin),
              outputMode: "error",
            });
            const selected = new Set(rules.stdout.split("\0"));
            skipped.forEach((entry, index) => {
              if (selected.has(paths[index]!)) flagged.push(entry);
            });
          }
          if (flagged.length > 0) {
            // Flagged gitlinks keep the fresh-index behaviour rather than a guessed one.
            if (flagged.some((entry) => entry.startsWith("160000 "))) return false;
            yield* deps.execute({
              operation,
              cwd: input.cwd,
              // core.ignorestat would mark these assume-unchanged, hiding edits from add -A.
              args: [
                ...indexConfig,
                "-c",
                "core.ignorestat=false",
                "update-index",
                "-z",
                "--index-info",
              ],
              stdin: flagged.join("\0") + "\0",
              env: commitEnv,
            });
            yield* deps.fileSystem.utimes(tempIndexPath, indexTime, indexTime);
          }
          return true;
        }).pipe(Effect.orElseSucceed(() => false));
        if (!reusedIndex) {
          if (sparseCheckout) {
            const cone = yield* deps.execute({
              operation,
              cwd: input.cwd,
              args: ["config", "--bool", "core.sparseCheckoutCone"],
              allowNonZeroExit: true,
            });
            // Rebuilding a non-cone index loses exclusions; do not publish false deletions.
            if (cone.stdout.trim() !== "true") {
              return yield* new VcsProcessExitError({
                operation,
                command: "git read-tree",
                cwd: input.cwd,
                exitCode: 1,
                detail: "Cannot rebuild a checkpoint index for non-cone sparse checkout.",
              });
            }
          }
          yield* cleanupTempIndex;
          yield* deps.execute({
            operation,
            cwd: input.cwd,
            args: sparseCheckout
              ? [...indexConfig, "-c", "index.sparse=true", "read-tree", "--reset", "HEAD"]
              : [...indexConfig, "read-tree", "HEAD"],
            env: commitEnv,
          });
        }
      }

      // The working-tree root is never ignored. Probe a subdirectory without the trailing slash
      // Git adds to ".", which a blank or whitespace-only ignore line matches as an empty pattern.
      const workspaceIgnored =
        prefix !== "" &&
        (yield* deps.filterIgnoredPaths(input.cwd, [`../${prefix.slice(0, -1).split("/").at(-1)}`]))
          .length === 0;
      if (workspaceIgnored) {
        // HEAD omits staged-only paths. Seed just this workspace's additions, keeping
        // unrelated staged changes and the scratch index's sparse flags untouched.
        const additions = yield* deps.execute({
          operation,
          cwd: input.cwd,
          args: [
            "-c",
            "core.quotePath=true",
            "diff",
            "--cached",
            "--raw",
            "--no-abbrev",
            "--no-renames",
            "--no-relative",
            "--ignore-submodules=none",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--ita-visible-in-index",
            "--diff-filter=A",
            "--",
            ".",
          ],
          maxOutputBytes: WORKSPACE_FILES_MAX_OUTPUT_BYTES,
          outputMode: "error",
        });
        if (additions.stdout.length > 0) {
          // Git's quoted paths round-trip through index-info, including non-UTF-8 names.
          yield* deps.execute({
            operation,
            cwd: input.cwd,
            args: [...indexConfig, "-c", "index.sparse=false", "update-index", "--index-info"],
            stdin: additions.stdout.replace(/^:000000 ([0-7]{6}) 0+ ([0-9a-f]+) A\t/gm, "$1 $2\t"),
            env: commitEnv,
          });
        }
        const tracked = yield* deps.execute({
          operation,
          cwd: input.cwd,
          args: [...indexConfig, "ls-files", "--cached", "-z", "--", "."],
          env: commitEnv,
          maxOutputBytes: 1,
          outputMode: "truncate",
        });
        if (tracked.stdout.length === 0) {
          return yield* new VcsUnsupportedOperationError({
            operation,
            kind: "git",
            detail: "The workspace directory is ignored by its Git repository.",
          });
        }
      }

      // Untracked files have no stat data in a new index, so git add would rehash every one.
      const untracked =
        topLevel === undefined || head === undefined || sparseCheckout || workspaceIgnored
          ? undefined
          : { cwd: input.cwd, topLevel, head, env: commitEnv };
      const { reused, before } =
        untracked === undefined
          ? CheckpointUntrackedBlobs.NOTHING
          : yield* deps.untrackedBlobs.reuse({ ...untracked, indexConfig });

      const stageFiles = (exclusions: ReadonlyArray<string>, ignoreErrors = false) =>
        deps
          .execute({
            operation,
            cwd: input.cwd,
            args: [
              ...indexConfig,
              ...deps.durableWrite,
              ...deps.longPaths,
              // safecrlf=true refuses LF files under CRLF conversion; capture them as Git's default does.
              "-c",
              "core.safecrlf=false",
              "add",
              // Unreadable files keep their indexed version and unreadable new files are left out.
              ...(ignoreErrors ? ["--ignore-errors"] : []),
              ...(sparseCheckout ? ["--sparse"] : []),
              // add -A rejects ignored directories even when they contain tracked files.
              workspaceIgnored ? "-u" : "-A",
              "--",
              ".",
              ...exclusionPathspecs,
              ...exclusions,
            ],
            env: commitEnv,
          })
          .pipe(
            // With --ignore-errors, exit 1 only reports the files it skipped.
            Effect.catchIf(
              (error) =>
                ignoreErrors && error._tag === "VcsProcessExitError" && error.exitCode === 1,
              () => Effect.void,
            ),
          );
      const stagingAt = yield* Clock.currentTimeMillis;
      yield* stageFiles([]).pipe(
        Effect.catchTags({
          VcsProcessExitError: (error) =>
            Effect.gen(function* () {
              // Git cannot stage uncommitted embedded repos; scan for them only after staging fails.
              const untracked = yield* deps.execute({
                operation,
                cwd: input.cwd,
                args: [
                  ...deps.longPaths,
                  "ls-files",
                  "--others",
                  "--exclude-standard",
                  "-z",
                  "--",
                  ".",
                ],
                env: commitEnv,
                maxOutputBytes: WORKSPACE_FILES_MAX_OUTPUT_BYTES,
              });
              if (untracked.stdoutTruncated) return yield* error;
              const candidates = splitNullSeparatedGitStdoutPaths(untracked).filter((entry) =>
                entry.endsWith("/"),
              );
              if (candidates.length > CHECKPOINT_RECOVERY_MAX_CANDIDATES) return yield* error;
              const nestedRepoEnv: NodeJS.ProcessEnv = {
                ...hostEnv,
                GIT_DIR: undefined,
                GIT_WORK_TREE: undefined,
                GIT_COMMON_DIR: undefined,
                GIT_INDEX_FILE: undefined,
                GIT_OBJECT_DIRECTORY: undefined,
                GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
                GIT_QUARANTINE_PATH: undefined,
              };
              const exclusions: Array<string> = [];
              for (const entry of candidates) {
                const nestedCwd = deps.path.join(input.cwd, entry);
                if (
                  (yield* deps.fileSystem
                    .exists(deps.path.join(nestedCwd, ".git"))
                    .pipe(Effect.mapError(() => error))) &&
                  !(yield* deps.hasHeadCommit(nestedCwd, nestedRepoEnv))
                ) {
                  exclusions.push(`:(exclude,literal)${entry}`);
                }
              }
              return yield* stageFiles(exclusions, true);
            }).pipe(
              Effect.timeoutOrElse({
                duration: CHECKPOINT_RECOVERY_TIMEOUT,
                orElse: () => Effect.fail(error),
              }),
            ),
        }),
      );

      const stagingMs = (yield* Clock.currentTimeMillis) - stagingAt;

      const writeTreeResult = yield* deps.execute({
        operation,
        cwd: input.cwd,
        args: [...indexConfig, ...deps.durableWrite, "write-tree"],
        env: commitEnv,
      });
      const treeOid = writeTreeResult.stdout.trim();
      if (treeOid.length === 0) {
        return yield* new VcsProcessExitError({
          operation,
          command: "git write-tree",
          cwd: input.cwd,
          exitCode: 0,
          detail: "git write-tree returned an empty tree oid.",
        });
      }

      // Switching branches rewrites files the turn never wrote, and only HEAD's reflog tells a
      // switch from a reset. The trailer marks where that reflog stood for the next checkpoint.
      const turnStart =
        headMark === undefined || input.previousCheckpointRef === undefined
          ? null
          : yield* Effect.gen(function* () {
              const previous = yield* deps.execute({
                operation,
                cwd: input.cwd,
                args: [
                  "-c",
                  "log.showSignature=false",
                  "log",
                  "--no-walk",
                  "--format=%H %T %ct %P%n%B",
                  `${input.previousCheckpointRef}^{commit}`,
                ],
                allowNonZeroExit: true,
              });
              if (previous.exitCode !== 0) return null;
              const [commit = "", tree = "", capturedAt = "", previousHead = ""] = previous.stdout
                .slice(0, previous.stdout.indexOf("\n"))
                .split(" ");
              const [, markedAt, markedCount] =
                HEAD_MARK_TRAILER_PATTERN.exec(previous.stdout) ?? [];
              const oldestMarked = headMoves.findLastIndex((move) => move.at === markedAt);
              // -1 when the scan ended inside the marked second, so the count cannot be placed.
              const since =
                oldestMarked === HEAD_MOVES_SCAN_LIMIT - 1
                  ? -1
                  : oldestMarked - Number(markedCount) + 1;
              if (headMoves[since]?.to !== previousHead) return null;
              const switches = headMoves
                .slice(0, since)
                .map((move, index) => ({ ...move, from: headMoves[index + 1]!.to }))
                .filter(
                  (move) =>
                    move.reason.startsWith("checkout: moving from ") && move.from !== move.to,
                )
                .toReversed();
              const landedOn = switches.at(-1)?.to;
              if (landedOn === undefined) return null;

              yield* deps.execute({
                operation,
                cwd: input.cwd,
                args: [...indexConfig, "-c", "index.sparse=false", "read-tree", tree],
                env: commitEnv,
              });
              for (const { from, to } of switches) {
                const changes = yield* deps.execute({
                  operation,
                  cwd: input.cwd,
                  args: ["-c", "core.quotePath=true", "diff-tree", "-r", "--no-renames", from, to],
                  maxOutputBytes: VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
                  outputMode: "error",
                });
                // A switch succeeds only where the files it replaces were unmodified, so each
                // changed path takes the destination's version. Mode 000000 drops the path.
                const entries = changes.stdout
                  .split("\n")
                  // A switch leaves a submodule's own checkout where it was.
                  .filter((line) => line !== "" && !/^:(?:160000 |[0-7]{6} 160000 )/.test(line))
                  .map((line) =>
                    line.replace(/^:[0-7]{6} ([0-7]{6}) [0-9a-f]+ ([0-9a-f]+) [A-Z]\t/, "$1 $2\t"),
                  );
                if (entries.length === 0) continue;
                yield* deps.execute({
                  operation,
                  cwd: input.cwd,
                  args: [
                    ...indexConfig,
                    "-c",
                    "index.sparse=false",
                    "update-index",
                    "--index-info",
                  ],
                  stdin: `${entries.join("\n")}\n`,
                  env: commitEnv,
                });
              }
              const startTree = (yield* deps.execute({
                operation,
                cwd: input.cwd,
                args: [...indexConfig, ...deps.durableWrite, "write-tree"],
                env: commitEnv,
              })).stdout.trim();
              if (startTree === "" || startTree === tree) return null;
              const startCommit = yield* deps.execute({
                operation,
                cwd: input.cwd,
                args: [
                  ...deps.durableWrite,
                  "commit-tree",
                  startTree,
                  "-p",
                  landedOn,
                  "-p",
                  commit,
                  "-m",
                  `t3 checkpoint turn start ref=${input.checkpointRef}`,
                ],
                // listAuthoredPaths reads commits newer than the start as the turn's own.
                env: { ...commitEnv, GIT_COMMITTER_DATE: `${capturedAt} +0000` },
              });
              return startCommit.stdout.trim() || null;
            }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("checkpoint branch switch turn start failed", {
                  cwd: input.cwd,
                  checkpointRef: input.checkpointRef,
                  cause: String(cause),
                }).pipe(Effect.as(null)),
              ),
            );

      const message = `t3 checkpoint ref=${input.checkpointRef}${
        headMark === undefined ? "" : `\n\n${HEAD_MARK_TRAILER}: ${headMark}`
      }`;
      // HEAD is the first parent so listAuthoredPaths can see how HEAD moved between checkpoints.
      const commitTreeResult = yield* deps.execute({
        operation,
        cwd: input.cwd,
        args: [
          ...deps.durableWrite,
          "commit-tree",
          treeOid,
          ...(headExists ? ["-p", head ?? "HEAD"] : []),
          ...(turnStart === null ? [] : ["-p", turnStart]),
          "-m",
          message,
        ],
        env: commitEnv,
      });
      const commitOid = commitTreeResult.stdout.trim();
      if (commitOid.length === 0) {
        return yield* new VcsProcessExitError({
          operation,
          command: "git commit-tree",
          cwd: input.cwd,
          exitCode: 0,
          detail: "git commit-tree returned an empty commit oid.",
        });
      }

      // Git writers have exited; bound publication by fanout directory.
      yield* deps.fileSystem.readDirectory(privateObjects).pipe(
        Effect.flatMap((directories) =>
          Effect.forEach(
            directories.filter(
              (directory) => directory === "pack" || /^[0-9a-f]{2}$/.test(directory),
            ),
            (directory) =>
              Effect.gen(function* () {
                const source = deps.path.join(privateObjects, directory);
                const destination = deps.path.join(sharedObjects, directory);
                // Most fanouts already exist; avoid constructing an EEXIST error
                // for each of them on every capture. mkdir still handles the race.
                if (!(yield* deps.fileSystem.exists(destination)))
                  yield* deps.fileSystem.makeDirectory(destination).pipe(
                    Effect.andThen(
                      Effect.gen(function* () {
                        // Git has already applied core.sharedRepository to the source.
                        // chmod bypasses umask, but never changes a pre-existing bucket.
                        const { mode } = yield* deps.fileSystem.stat(source);
                        yield* deps.fileSystem.chmod(destination, mode & 0o7777);
                      }),
                    ),
                    Effect.catchIf(
                      (cause) => cause.reason._tag === "AlreadyExists",
                      () => Effect.void,
                    ),
                    Effect.uninterruptible,
                  );
                const names = yield* deps.fileSystem.readDirectory(source);
                // Per-object spans would swamp the capture span for large workspaces.
                const linkObject = Effect.fnUntraced(function* (name: string) {
                  const from = deps.path.join(source, name);
                  const to = deps.path.join(destination, name);
                  yield* deps.fileSystem.link(from, to).pipe(
                    Effect.catchIf(
                      (cause) =>
                        cause.reason._tag === "PermissionDenied" || cause.reason._tag === "Unknown",
                      () =>
                        Effect.gen(function* () {
                          if (yield* deps.fileSystem.exists(to)) return;
                          // Git also falls back to rename without hardlinks; identical object names are interchangeable.
                          yield* deps.fileSystem.rename(from, to);
                        }),
                    ),
                    Effect.catchIf(
                      (cause) => cause.reason._tag === "AlreadyExists",
                      () => Effect.void,
                    ),
                  );
                });
                if (directory !== "pack") {
                  yield* Effect.forEach(
                    names.filter((name) => /^(?:[0-9a-f]{38}|[0-9a-f]{62})$/.test(name)),
                    linkObject,
                    { discard: true },
                  );
                  return;
                }
                const files = new Set(names);
                for (const name of names) {
                  if (!/^pack-(?:[0-9a-f]{40}|[0-9a-f]{64})\.pack$/.test(name)) continue;
                  const base = name.slice(0, -5);
                  if (!files.has(`${base}.idx`)) continue;
                  // Link metadata before the pack so an I/O error cannot strand a
                  // large unindexed pack. Defer cancellation across this short group
                  // of links. Never roll back shared links: a concurrent writer may
                  // already depend on them. Ref publication still happens last.
                  yield* Effect.forEach(
                    [".keep", ".promisor", ".rev", ".idx", ".pack"]
                      .map((extension) => `${base}${extension}`)
                      .filter((file) => files.has(file)),
                    linkObject,
                    { discard: true },
                  ).pipe(Effect.uninterruptible);
                }
              }),
            { concurrency: 16, discard: true },
          ),
        ),
        Effect.mapError(
          (cause) =>
            new VcsCheckpointStorageError({ operation, cwd: input.cwd, stage: "publish", cause }),
        ),
      );

      yield* deps.execute({
        operation,
        cwd: input.cwd,
        args: [...deps.durableWrite, "update-ref", input.checkpointRef, commitOid],
      });
      if (untracked !== undefined) {
        yield* deps.untrackedBlobs.remember({
          ...untracked,
          tree: treeOid,
          startedAt,
          stagingMs,
          reused,
          before,
        });
      }
    }).pipe(Effect.ensuring(cleanupTempIndex));

    // The tree records only each submodule's HEAD, so submodules keep their own ref.
    const hasSubmodules =
      topLevel === undefined ||
      (yield* deps.fileSystem
        .exists(deps.path.join(topLevel, ".gitmodules"))
        .pipe(Effect.orElseSucceed(() => true)));
    if (!hasSubmodules) return;
    // A submodule that cannot be captured drops its ref, so restore leaves it alone.
    yield* deps.listSubmodules(input.cwd).pipe(
      Effect.flatMap((submodules) =>
        Effect.forEach(
          submodules,
          (cwd) =>
            captureCheckpoint({ cwd, checkpointRef: input.checkpointRef }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("submodule checkpoint capture failed", { cwd, cause }).pipe(
                  Effect.andThen(
                    deps
                      .deleteCheckpointRefs({ cwd, checkpointRefs: [input.checkpointRef] })
                      .pipe(Effect.ignore),
                  ),
                ),
              ),
            ),
          { discard: true },
        ),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("submodule checkpoint capture failed", { cwd: input.cwd, cause }),
      ),
    );
  }, Effect.scoped);

  return captureCheckpoint;
};

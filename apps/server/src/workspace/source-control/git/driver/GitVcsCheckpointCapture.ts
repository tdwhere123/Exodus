import * as NodeBuffer from "node:buffer";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";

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
import {
  WORKSPACE_FILES_MAX_OUTPUT_BYTES,
  type GitVcsWorkspace,
} from "./GitVcsWorkspace.ts";
import { makeGitVcsCheckpointRestore } from "./GitVcsCheckpointRestore.ts";
import * as CheckpointUntrackedBlobs from "../worktrees/checkpointUntrackedBlobs.ts";

const FLAGGED_INDEX_ENTRIES_MAX_BYTES = 1024 * 1024;
const CHECKPOINT_RECOVERY_MAX_CANDIDATES = 64;
const CHECKPOINT_RECOVERY_TIMEOUT = "5 seconds";
export const HEAD_MOVES_SCAN_LIMIT = 512;
export const HEAD_MARK_TRAILER = "T3-Head-Moved-At";
const HEAD_MARK_TRAILER_PATTERN = new RegExp(`^${HEAD_MARK_TRAILER}: (\\d+) (\\d+)$`, "m");

export const excludedPathspecs = (excludePaths: ReadonlyArray<string> | undefined) =>
  (excludePaths ?? []).map((relativePath) => `:(exclude,literal)${relativePath}`);

export const makeGitVcsCheckpoints = Effect.fn("makeGitVcsCheckpoints")(function* (
  workspace: GitVcsWorkspace,
) {
  const { execute, filterIgnoredPaths, fileSystem, path, vcsProcess } = workspace;
  const random = yield* SecureRandom.SecureRandom;
  const hostPlatform = yield* HostProcess.Platform;
  const untrackedBlobs = CheckpointUntrackedBlobs.make(execute, fileSystem);
  const durableWrite = [
    "-c", "core.fsync=objects,reference", "-c", "core.fsyncMethod=fsync",
    ...(hostPlatform === "darwin" || hostPlatform === "win32" ? ["-c", "core.fsyncMethod=batch"] : []),
  ] as const;
  const longPaths = hostPlatform === "win32" ? ["-c", "core.longpaths=true"] : [];
  const hasHeadCommit = (cwd: string, env?: NodeJS.ProcessEnv) =>
    execute({
      operation: "GitVcsDriver.checkpoints.hasHeadCommit",
      cwd,
      args: ["rev-parse", "--verify", "HEAD"],
      allowNonZeroExit: true,
      ...(env !== undefined ? { env } : {}),
    }).pipe(Effect.map((result) => result.exitCode === 0));
  const resolveGitCommonDir = Effect.fn("GitVcsDriver.resolveGitCommonDir")(function* (cwd: string) {
    const result = yield* execute({
      operation: "GitVcsDriver.checkpoints.resolveGitCommonDir",
      cwd,
      args: ["rev-parse", "--git-common-dir"],
    });
    const gitCommonDir = result.stdout.trim();
    if (path.isAbsolute(gitCommonDir)) return gitCommonDir;
    const physicalCwd = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    return path.resolve(physicalCwd, gitCommonDir);
  });
  const resolveCaptureRepository = Effect.fn("GitVcsDriver.resolveCaptureRepository")(function* (
    cwd: string,
  ) {
    const result = yield* execute({
      operation: VcsProcess.CHECKPOINT_CAPTURE_OPERATION,
      cwd,
      args: [
        "rev-parse", "--path-format=absolute", "--git-common-dir", "--git-path", "index",
        "--show-toplevel", "--show-prefix", "--verify", "--quiet", "HEAD",
      ],
      allowNonZeroExit: true,
    });
    const headExists = result.exitCode === 0;
    const headChecked = headExists || result.exitCode === 1;
    const lines = result.stdout.split("\n");
    const [gitCommonDir = "", indexPath = "", topLevel = "", prefix = "", head = ""] = lines;
    if (headChecked && lines.length === (headExists ? 6 : 5) && lines.at(-1) === "") {
      return {
        gitCommonDir: gitCommonDir.trim(),
        indexPath: indexPath.trim(),
        topLevel: topLevel.trim(),
        prefix,
        headExists,
        head: headExists ? head : undefined,
      };
    }
    const fallbackCommonDir = yield* resolveGitCommonDir(cwd);
    const prefixResult = yield* execute({
      operation: VcsProcess.CHECKPOINT_CAPTURE_OPERATION,
      cwd,
      args: ["rev-parse", "--show-prefix"],
    });
    return {
      gitCommonDir: fallbackCommonDir,
      indexPath: undefined,
      topLevel: undefined,
      prefix: prefixResult.stdout.replace(/\n$/, ""),
      headExists: headChecked ? headExists : yield* hasHeadCommit(cwd),
      head: undefined,
    };
  });
  const listSubmodules = Effect.fn("GitVcsDriver.listSubmodules")(function* (cwd: string) {
    const result = yield* execute({
      operation: "GitVcsDriver.checkpoints.listSubmodules",
      cwd,
      args: ["submodule", "foreach", "--quiet", 'printf "%s\\0" "$displaypath"'],
    });
    return result.stdout
      .split("\0")
      .filter((entry) => entry !== "" && !entry.startsWith("../"))
      .map((entry) => path.join(cwd, entry));
  });
  const readHeadMoves = (cwd: string) =>
    execute({
      operation: VcsProcess.CHECKPOINT_CAPTURE_OPERATION,
      cwd,
      args: [
        "-c", "log.showSignature=false", "log", "--walk-reflogs", "-n",
        String(HEAD_MOVES_SCAN_LIMIT), "--date=unix", "--format=%H %gd %gs", "HEAD", "--",
      ],
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) =>
        result.exitCode !== 0
          ? []
          : result.stdout.split("\n").flatMap((line) => {
              const [, to, at, reason] = /^([0-9a-f]+) HEAD@\{(\d+)\} (.*)$/.exec(line) ?? [];
              return to === undefined || at === undefined || reason === undefined
                ? []
                : [{ to, at, reason }];
            }),
      ),
      Effect.orElseSucceed(() => []),
    );

  const captureCheckpoint: VcsDriver.VcsCheckpointOps["captureCheckpoint"] = Effect.fn(
    "GitVcsDriver.checkpoints.captureCheckpoint",
  )(function* (input) {
    const operation = VcsProcess.CHECKPOINT_CAPTURE_OPERATION;
    const exclusionPathspecs = excludedPathspecs(
      input.excludePaths === undefined || input.excludePaths.length === 0
        ? undefined
        : yield* filterIgnoredPaths(input.cwd, input.excludePaths),
    );
    const indexConfig = [
      "-c", "core.fsmonitor=false", "-c", "sparse.expectFilesOutsideOfPatterns=false",
      "-c", "core.splitIndex=false", "-c", "splitIndex.sharedIndexExpire=never",
    ];
    const { gitCommonDir, indexPath, topLevel, prefix, headExists, head } =
      yield* resolveCaptureRepository(input.cwd);
    const headMoves = head === undefined ? [] : yield* readHeadMoves(input.cwd);
    const lastMove = headMoves.at(0);
    const headMark =
      lastMove !== undefined && lastMove.to === head
        ? `${lastMove.at} ${headMoves.filter((move) => move.at === lastMove.at).length}`
        : undefined;
    const startedAt = yield* Clock.currentTimeMillis;
    const indexId = yield* random.uuidV4();
    const tempIndexPath = path.join(gitCommonDir, `t3-checkpoint-index-${indexId}`);
    const hostEnv = yield* HostProcess.Environment;
    const sharedObjects = path.join(gitCommonDir, "objects");
    const quotedObjects = quoteGitPatchPath(sharedObjects);
    const privateObjects = yield* Effect.acquireRelease(
      fileSystem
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
        fileSystem.remove(directory, { recursive: true, force: true }).pipe(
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
      GIT_QUARANTINE_PATH: privateObjects,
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
      (indexFile) => fileSystem.remove(indexFile, { force: true }).pipe(Effect.ignore),
      { discard: true },
    );

    yield* Effect.gen(function* () {
      const sparseConfig = yield* execute({
        operation,
        cwd: input.cwd,
        args: ["config", "--bool", "core.sparseCheckout"],
        allowNonZeroExit: true,
      });
      let sparseCheckout = sparseConfig.stdout.trim() === "true";
      if (sparseCheckout) {
        const help = yield* execute({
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
            (yield* execute({
              operation,
              cwd: input.cwd,
              args: ["rev-parse", "--path-format=absolute", "--git-path", "index"],
            })).stdout.trim();
          const { mtime } = yield* fileSystem.stat(userIndexPath);
          if (Option.isNone(mtime)) return false;
          const indexTime = Math.floor((mtime.value.getTime() - 1) / 1000);
          if (indexTime <= 0) return false;
          yield* fileSystem.copyFile(userIndexPath, tempIndexPath);
          yield* execute({
            operation,
            cwd: input.cwd,
            args: [...indexConfig, "read-tree", "--reset", "HEAD"],
            env: commitEnv,
          });
          yield* fileSystem.utimes(tempIndexPath, indexTime, indexTime);
          let fallback = false;
          let flaggedBytes = 0;
          let recordStart = true;
          let collect: "flagged" | "skipped" | undefined;
          let record: Uint8Array[] = [];
          const flagged: string[] = [];
          const skipped: string[] = [];
          yield* vcsProcess.run({
            operation,
            command: "git",
            cwd: input.cwd,
            args: [...indexConfig, "ls-files", "--full-name", "--sparse", "--stage", "-v", "-z"],
            env: commitEnv,
            maxOutputBytes: 4_096,
            outputMode: "truncate",
            onStdoutChunk: (chunk) => {
              let start = 0;
              while (start < chunk.length && !fallback) {
                const end = chunk.indexOf(0, start);
                if (recordStart) {
                  const tag = chunk[start]!;
                  record = [];
                  collect =
                    tag === 83 && sparseCheckout
                      ? "skipped"
                      : (tag >= 97 && tag <= 122) || tag === 83
                        ? "flagged"
                        : undefined;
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
                    if (collect === "flagged" || full.at(-1) !== 47) {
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
            const rules = yield* execute({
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
            if (flagged.some((entry) => entry.startsWith("160000 "))) return false;
            yield* execute({
              operation,
              cwd: input.cwd,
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
            yield* fileSystem.utimes(tempIndexPath, indexTime, indexTime);
          }
          return true;
        }).pipe(Effect.orElseSucceed(() => false));
        if (!reusedIndex) {
          if (sparseCheckout) {
            const cone = yield* execute({
              operation,
              cwd: input.cwd,
              args: ["config", "--bool", "core.sparseCheckoutCone"],
              allowNonZeroExit: true,
            });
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
          yield* execute({
            operation,
            cwd: input.cwd,
            args: sparseCheckout
              ? [...indexConfig, "-c", "index.sparse=true", "read-tree", "--reset", "HEAD"]
              : [...indexConfig, "read-tree", "HEAD"],
            env: commitEnv,
          });
        }
      }

      const workspaceIgnored =
        prefix !== "" &&
        (yield* filterIgnoredPaths(input.cwd, [`../${prefix.slice(0, -1).split("/").at(-1)}`]))
          .length === 0;
      if (workspaceIgnored) {
        const additions = yield* execute({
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
          yield* execute({
            operation,
            cwd: input.cwd,
            args: [...indexConfig, "-c", "index.sparse=false", "update-index", "--index-info"],
            stdin: additions.stdout.replace(/^:000000 ([0-7]{6}) 0+ ([0-9a-f]+) A\t/gm, "$1 $2\t"),
            env: commitEnv,
          });
        }
        const tracked = yield* execute({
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

      const untracked =
        topLevel === undefined || head === undefined || sparseCheckout || workspaceIgnored
          ? undefined
          : { cwd: input.cwd, topLevel, head, env: commitEnv };
      const { reused, before } =
        untracked === undefined
          ? CheckpointUntrackedBlobs.NOTHING
          : yield* untrackedBlobs.reuse({ ...untracked, indexConfig });

      const stageFiles = (exclusions: ReadonlyArray<string>, ignoreErrors = false) =>
        execute({
          operation,
          cwd: input.cwd,
          args: [
            ...indexConfig, ...durableWrite, ...longPaths, "-c", "core.safecrlf=false", "add",
            ...(ignoreErrors ? ["--ignore-errors"] : []),
            ...(sparseCheckout ? ["--sparse"] : []),
            workspaceIgnored ? "-u" : "-A", "--", ".", ...exclusionPathspecs, ...exclusions,
          ],
          env: commitEnv,
        })
          .pipe(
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
              const untracked = yield* execute({
                operation,
                cwd: input.cwd,
                args: [...longPaths, "ls-files", "--others", "--exclude-standard", "-z", "--", "."],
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
                const nestedCwd = path.join(input.cwd, entry);
                if (
                  (yield* fileSystem
                    .exists(path.join(nestedCwd, ".git"))
                    .pipe(Effect.mapError(() => error))) &&
                  !(yield* hasHeadCommit(nestedCwd, nestedRepoEnv))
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

      const writeTreeResult = yield* execute({
        operation,
        cwd: input.cwd,
        args: [...indexConfig, ...durableWrite, "write-tree"],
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

      const turnStart =
        headMark === undefined || input.previousCheckpointRef === undefined
          ? null
          : yield* Effect.gen(function* () {
              const previous = yield* execute({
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

              yield* execute({
                operation,
                cwd: input.cwd,
                args: [...indexConfig, "-c", "index.sparse=false", "read-tree", tree],
                env: commitEnv,
              });
              for (const { from, to } of switches) {
                const changes = yield* execute({
                  operation,
                  cwd: input.cwd,
                  args: ["-c", "core.quotePath=true", "diff-tree", "-r", "--no-renames", from, to],
                  maxOutputBytes: VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
                  outputMode: "error",
                });
                const entries = changes.stdout
                  .split("\n")
                  .filter((line) => line !== "" && !/^:(?:160000 |[0-7]{6} 160000 )/.test(line))
                  .map((line) =>
                    line.replace(/^:[0-7]{6} ([0-7]{6}) [0-9a-f]+ ([0-9a-f]+) [A-Z]\t/, "$1 $2\t"),
                  );
                if (entries.length === 0) continue;
                yield* execute({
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
              const startTree = (yield* execute({
                operation,
                cwd: input.cwd,
                args: [...indexConfig, ...durableWrite, "write-tree"],
                env: commitEnv,
              })).stdout.trim();
              if (startTree === "" || startTree === tree) return null;
              const startCommit = yield* execute({
                operation,
                cwd: input.cwd,
                args: [
                  ...durableWrite,
                  "commit-tree",
                  startTree,
                  "-p",
                  landedOn,
                  "-p",
                  commit,
                  "-m",
                  `t3 checkpoint turn start ref=${input.checkpointRef}`,
                ],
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
      const commitTreeResult = yield* execute({
        operation,
        cwd: input.cwd,
        args: [
          ...durableWrite,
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

      yield* fileSystem.readDirectory(privateObjects).pipe(
        Effect.flatMap((directories) =>
          Effect.forEach(
            directories.filter(
              (directory) => directory === "pack" || /^[0-9a-f]{2}$/.test(directory),
            ),
            (directory) =>
              Effect.gen(function* () {
                const source = path.join(privateObjects, directory);
                const destination = path.join(sharedObjects, directory);
                if (!(yield* fileSystem.exists(destination)))
                  yield* fileSystem.makeDirectory(destination).pipe(
                    Effect.andThen(
                      Effect.gen(function* () {
                        const { mode } = yield* fileSystem.stat(source);
                        yield* fileSystem.chmod(destination, mode & 0o7777);
                      }),
                    ),
                    Effect.catchIf(
                      (cause) => cause.reason._tag === "AlreadyExists",
                      () => Effect.void,
                    ),
                    Effect.uninterruptible,
                  );
                const names = yield* fileSystem.readDirectory(source);
                const linkObject = Effect.fnUntraced(function* (name: string) {
                  const from = path.join(source, name);
                  const to = path.join(destination, name);
                  yield* fileSystem.link(from, to).pipe(
                    Effect.catchIf(
                      (cause) =>
                        cause.reason._tag === "PermissionDenied" || cause.reason._tag === "Unknown",
                      () =>
                        Effect.gen(function* () {
                          if (yield* fileSystem.exists(to)) return;
                          yield* fileSystem.rename(from, to);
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

      yield* execute({
        operation,
        cwd: input.cwd,
        args: [...durableWrite, "update-ref", input.checkpointRef, commitOid],
      });
      if (untracked !== undefined) {
        yield* untrackedBlobs.remember({
          ...untracked,
          tree: treeOid,
          startedAt,
          stagingMs,
          reused,
          before,
        });
      }
    }).pipe(Effect.ensuring(cleanupTempIndex));

    const hasSubmodules =
      topLevel === undefined ||
      (yield* fileSystem
        .exists(path.join(topLevel, ".gitmodules"))
        .pipe(Effect.orElseSucceed(() => true)));
    if (!hasSubmodules) return;
    yield* listSubmodules(input.cwd).pipe(
      Effect.flatMap((submodules) =>
        Effect.forEach(
          submodules,
          (cwd) =>
            captureCheckpoint({ cwd, checkpointRef: input.checkpointRef }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("submodule checkpoint capture failed", { cwd, cause }).pipe(
                  Effect.andThen(
                    checkpoints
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

  let checkpoints!: VcsDriver.VcsCheckpointOps;
  const restore = makeGitVcsCheckpointRestore({
    execute,
    fileSystem,
    path,
    vcsProcess,
    listSubmodules,
    longPaths,
    durableWrite,
    excludedPathspecs,
    readHeadMoves,
    headMovesScanLimit: HEAD_MOVES_SCAN_LIMIT,
    headMarkTrailer: HEAD_MARK_TRAILER,
  });
  checkpoints = { captureCheckpoint, ...restore };
  return checkpoints;
});

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { VcsProcessExitError } from "@exodus/contracts/workspace";
import { isMissingExecutable } from "@exodus/source-control-core/server/discovery";
import { makeGitCheckpointPort } from "../GitCheckpointPort.ts";
import {
  splitNullSeparatedGitStdoutPaths,
  WORKSPACE_FILES_MAX_OUTPUT_BYTES,
} from "./core/GitVcsExec.ts";
import {
  AwaitStatusFetch,
  BackgroundGitWork,
  GitNothingToCommitError,
  GitVcsDriver,
  type CreateWorktreeOptions,
  type CreateWorktreeProgress,
  type ExecuteGitInput,
  type ExecuteGitProgress,
  type ExecuteGitResult,
  type GitCommitOptions,
  type GitCommitProgress,
  type GitCreateBranchInput,
  type GitDeleteLocalBranchInput,
  type GitEnsureRemoteInput,
  type GitFetchRefInput,
  type GitFetchRemoteBranchInput,
  type GitFetchRemoteInput,
  type GitFetchRemoteTrackingBranchInput,
  type GitFetchWorktreeBaseCommitInput,
  type GitLocalStatusOptions,
  type GitPreparedCommitContext,
  type GitPushResult,
  type GitPushTarget,
  type GitRangeContext,
  type GitRefreshCheckedOutBranchInput,
  type GitRefreshCheckedOutBranchResult,
  type GitRemoteBranchExistsInput,
  type GitRemoteExistsInput,
  type GitRemoteStatusDetails,
  type GitRemoteStatusOptions,
  type GitRenameBranchInput,
  type GitRenameBranchResult,
  type GitResolveCommitInput,
  type GitResolveCommitResult,
  type GitResolveRemoteTrackingCommitInput,
  type GitResolveRemoteTrackingCommitResult,
  type GitSetBranchUpstreamInput,
  type GitStatusDetails,
  type GitWorktreeBaseRemote,
  type GitWriteConfigValueInput,
} from "./GitVcsDriverContract.ts";
import { makeGitVcsDriverCore } from "./GitVcsDriverCore.ts";
import * as VcsDriver from "./VcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

/** Operation of the error raised when Git cannot say whether a cwd is a work tree. */
export const WORK_TREE_PROBE_OPERATION = "GitVcsDriver.probeWorkTree";

const GIT_CHECK_IGNORE_MAX_STDIN_BYTES = 256 * 1024;
const WORKSPACE_GIT_HARDENED_CONFIG_ARGS = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
] as const;

export {
  AwaitStatusFetch,
  BackgroundGitWork,
  GitNothingToCommitError,
  GitVcsDriver,
  type CreateWorktreeOptions,
  type CreateWorktreeProgress,
  type ExecuteGitInput,
  type ExecuteGitProgress,
  type ExecuteGitResult,
  type GitCommitOptions,
  type GitCommitProgress,
  type GitCreateBranchInput,
  type GitDeleteLocalBranchInput,
  type GitEnsureRemoteInput,
  type GitFetchRefInput,
  type GitFetchRemoteBranchInput,
  type GitFetchRemoteInput,
  type GitFetchRemoteTrackingBranchInput,
  type GitFetchWorktreeBaseCommitInput,
  type GitLocalStatusOptions,
  type GitPreparedCommitContext,
  type GitPushResult,
  type GitPushTarget,
  type GitRangeContext,
  type GitRefreshCheckedOutBranchInput,
  type GitRefreshCheckedOutBranchResult,
  type GitRemoteBranchExistsInput,
  type GitRemoteExistsInput,
  type GitRemoteStatusDetails,
  type GitRemoteStatusOptions,
  type GitRenameBranchInput,
  type GitRenameBranchResult,
  type GitResolveCommitInput,
  type GitResolveCommitResult,
  type GitResolveRemoteTrackingCommitInput,
  type GitResolveRemoteTrackingCommitResult,
  type GitSetBranchUpstreamInput,
  type GitStatusDetails,
  type GitWorktreeBaseRemote,
  type GitWriteConfigValueInput,
};

const nowFreshness = Effect.fn("GitVcsDriver.nowFreshness")(function* () {
  return {
    source: "live-local" as const,
    observedAt: yield* DateTime.now,
    expiresAt: Option.none(),
  };
});

function chunkPathsForGitCheckIgnore(relativePaths: ReadonlyArray<string>): string[][] {
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let chunkBytes = 0;

  for (const relativePath of relativePaths) {
    const relativePathBytes = Buffer.byteLength(relativePath) + 1;
    if (chunk.length > 0 && chunkBytes + relativePathBytes > GIT_CHECK_IGNORE_MAX_STDIN_BYTES) {
      chunks.push(chunk);
      chunk = [];
      chunkBytes = 0;
    }
    chunk.push(relativePath);
    chunkBytes += relativePathBytes;
    if (chunkBytes >= GIT_CHECK_IGNORE_MAX_STDIN_BYTES) {
      chunks.push(chunk);
      chunk = [];
      chunkBytes = 0;
    }
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks;
}

function parseGitRemoteVerboseOutput(
  output: string,
): Map<string, { url?: string; pushUrl?: string }> {
  const remotes = new Map<string, { url?: string; pushUrl?: string }>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^(\S+)\t(.+) \((fetch|push)\)(?:\s+\[[^\]]+\])?$/.exec(line);
    const name = match?.[1];
    const url = match?.[2];
    const direction = match?.[3];
    if (!name || !url || !direction) continue;
    const remote = remotes.get(name) ?? {};
    if (direction === "fetch") remote.url = url;
    else remote.pushUrl = url;
    remotes.set(name, remote);
  }
  return remotes;
}

const hasStderrLine = (stderr: string, prefixes: ReadonlyArray<string>) =>
  stderr.split("\n").some((line) => prefixes.some((prefix) => line.startsWith(prefix)));

const gitCommand = (
  process: VcsProcess.VcsProcess["Service"],
  operation: string,
  cwd: string,
  args: ReadonlyArray<string>,
  options?: Omit<VcsProcess.VcsProcessInput, "operation" | "command" | "args" | "cwd" | "spawnCwd">,
) =>
  process.run({
    operation,
    command: "git",
    args: ["-C", cwd, ...args],
    cwd,
    spawnCwd: globalThis.process.cwd(),
    ...options,
  });

export const makeGitWorkspaceOps = Effect.fn("GitVcsDriver.makeWorkspaceOps")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcsProcess = yield* VcsProcess.VcsProcess;

  const probeWorkTree = Effect.fn("GitVcsDriver.probeWorkTree")(function* (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    maxOutputBytes: number,
  ) {
    const result = yield* gitCommand(vcsProcess, operation, cwd, args, {
      env: { LC_ALL: "C" },
      allowNonZeroExit: true,
      timeoutMs: 5_000,
      maxOutputBytes,
    }).pipe(Effect.catchIf(isMissingExecutable, () => Effect.succeed(null)));
    if (result === null) return null;
    if (result.exitCode === 0) return result.stdout;
    if (
      result.stdout.startsWith("false") ||
      hasStderrLine(result.stderr, [
        "fatal: not a git repository",
        "fatal: cannot use bare repository",
      ]) ||
      !(yield* fileSystem.exists(cwd).pipe(Effect.orElseSucceed(() => true)))
    ) {
      return null;
    }
    return yield* new VcsProcessExitError({
      operation: WORK_TREE_PROBE_OPERATION,
      command: "git rev-parse",
      cwd,
      exitCode: result.exitCode,
      detail: result.stderr.trim() || "git rev-parse failed",
    });
  });

  const execute: VcsDriver.VcsDriver["Service"]["execute"] = (input) =>
    gitCommand(vcsProcess, input.operation, input.cwd, input.args, {
      ...(input.stdin !== undefined ? { stdin: input.stdin } : {}),
      ...(input.onSpawn !== undefined ? { onSpawn: input.onSpawn } : {}),
      ...(input.env !== undefined ? { env: input.env } : {}),
      ...(input.allowNonZeroExit !== undefined ? { allowNonZeroExit: input.allowNonZeroExit } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.maxOutputBytes !== undefined ? { maxOutputBytes: input.maxOutputBytes } : {}),
      ...(input.outputMode !== undefined ? { outputMode: input.outputMode } : {}),
      ...(input.appendTruncationMarker !== undefined
        ? { appendTruncationMarker: input.appendTruncationMarker }
        : {}),
    });

  const isInsideWorkTree: VcsDriver.VcsDriver["Service"]["isInsideWorkTree"] = (cwd) =>
    probeWorkTree(
      "GitVcsDriver.isInsideWorkTree",
      cwd,
      ["rev-parse", "--is-inside-work-tree"],
      4_096,
    ).pipe(Effect.map((stdout) => stdout?.trim() === "true"));

  const detectRepository: VcsDriver.VcsDriver["Service"]["detectRepository"] = Effect.fn(
    "detectRepository",
  )(function* (cwd) {
    const stdout = yield* probeWorkTree(
      "GitVcsDriver.detectRepository",
      cwd,
      ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--git-common-dir"],
      16_384,
    );
    if (stdout === null) return null;
    const lines = stdout.replace(/\r?\n$/u, "").split(/\r?\n/u);
    if (lines[0]?.trim() !== "true") return null;
    if (lines.length !== 3) {
      const root = yield* gitCommand(vcsProcess, "GitVcsDriver.detectRepository", cwd, [
        "rev-parse",
        "--show-toplevel",
      ]);
      const gitCommonDir = yield* gitCommand(vcsProcess, "GitVcsDriver.detectRepository", cwd, [
        "rev-parse",
        "--git-common-dir",
      ]).pipe(Effect.orElseSucceed(() => null));
      return {
        kind: "git" as const,
        rootPath: root.stdout.trim(),
        metadataPath: gitCommonDir?.stdout.trim() || null,
        freshness: yield* nowFreshness(),
      };
    }
    return {
      kind: "git" as const,
      rootPath: lines[1]!.trim(),
      metadataPath: lines[2]!.trim() || null,
      freshness: yield* nowFreshness(),
    };
  });

  const listWorkspaceFiles: VcsDriver.VcsDriver["Service"]["listWorkspaceFiles"] = (cwd) =>
    gitCommand(
      vcsProcess,
      "GitVcsDriver.listWorkspaceFiles",
      cwd,
      [
        ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
      ],
      {
        allowNonZeroExit: true,
        timeoutMs: 20_000,
        maxOutputBytes: WORKSPACE_FILES_MAX_OUTPUT_BYTES,
        appendTruncationMarker: true,
      },
    ).pipe(
      Effect.flatMap((result) =>
        result.exitCode === 0
          ? Effect.map(nowFreshness(), (freshness) => ({
              paths: splitNullSeparatedGitStdoutPaths(result),
              truncated: result.stdoutTruncated,
              freshness,
            }))
          : Effect.fail(
              new VcsProcessExitError({
                operation: "GitVcsDriver.listWorkspaceFiles",
                command: "git ls-files",
                cwd,
                exitCode: result.exitCode,
                detail: result.stderr.trim() || "git ls-files failed",
              }),
            ),
      ),
    );

  const listRemotes: VcsDriver.VcsDriver["Service"]["listRemotes"] = Effect.fn("listRemotes")(
    function* (cwd) {
      const result = yield* gitCommand(
        vcsProcess,
        "GitVcsDriver.listRemotes",
        cwd,
        ["remote", "-v"],
        {
          allowNonZeroExit: true,
          timeoutMs: 5_000,
          maxOutputBytes: 64 * 1024,
        },
      );
      if (result.exitCode !== 0) {
        return yield* new VcsProcessExitError({
          operation: "GitVcsDriver.listRemotes",
          command: "git remote -v",
          cwd,
          exitCode: result.exitCode,
          detail: result.stderr.trim() || "git remote -v failed",
        });
      }
      const remotes = Array.from(parseGitRemoteVerboseOutput(result.stdout).entries()).flatMap(
        ([name, remote]) =>
          remote.url
            ? [
                {
                  name,
                  url: remote.url,
                  pushUrl: remote.pushUrl ? Option.some(remote.pushUrl) : Option.none(),
                  isPrimary: name === "origin",
                },
              ]
            : [],
      );
      return { remotes, freshness: yield* nowFreshness() };
    },
  );

  const filterIgnoredPaths: VcsDriver.VcsDriver["Service"]["filterIgnoredPaths"] = Effect.fn(
    "filterIgnoredPaths",
  )(function* (cwd, relativePaths) {
    if (relativePaths.length === 0) return relativePaths;
    const ignoredPaths = new Set<string>();
    for (const chunk of chunkPathsForGitCheckIgnore(relativePaths)) {
      const result = yield* gitCommand(
        vcsProcess,
        "GitVcsDriver.filterIgnoredPaths",
        cwd,
        [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "check-ignore", "--no-index", "-z", "--stdin"],
        {
          stdin: `${chunk.join("\0")}\0`,
          allowNonZeroExit: true,
          timeoutMs: 20_000,
          maxOutputBytes: WORKSPACE_FILES_MAX_OUTPUT_BYTES,
          appendTruncationMarker: true,
        },
      );
      if (result.exitCode !== 0 && result.exitCode !== 1) {
        return yield* new VcsProcessExitError({
          operation: "GitVcsDriver.filterIgnoredPaths",
          command: "git check-ignore",
          cwd,
          exitCode: result.exitCode,
          detail: result.stderr.trim() || "git check-ignore failed",
        });
      }
      for (const ignoredPath of splitNullSeparatedGitStdoutPaths(result)) {
        ignoredPaths.add(ignoredPath);
      }
    }
    return ignoredPaths.size === 0
      ? relativePaths
      : relativePaths.filter((relativePath) => !ignoredPaths.has(relativePath));
  });

  const initRepository: VcsDriver.VcsDriver["Service"]["initRepository"] = (input) =>
    gitCommand(vcsProcess, "GitVcsDriver.initRepository", input.cwd, ["init"], {
      timeoutMs: 10_000,
      maxOutputBytes: 64 * 1024,
    }).pipe(Effect.asVoid);

  return {
    fileSystem,
    path,
    vcsProcess,
    execute,
    detectRepository,
    isInsideWorkTree,
    listWorkspaceFiles,
    listRemotes,
    filterIgnoredPaths,
    initRepository,
  };
});

export const makeVcsDriverShape = Effect.fn("makeGitVcsDriverShape")(function* () {
  const workspace = yield* makeGitWorkspaceOps();
  const checkpoints = yield* makeGitCheckpointPort(workspace);
  return {
    execute: workspace.execute,
    checkpoints,
    detectRepository: workspace.detectRepository,
    isInsideWorkTree: workspace.isInsideWorkTree,
    listWorkspaceFiles: workspace.listWorkspaceFiles,
    listRemotes: workspace.listRemotes,
    filterIgnoredPaths: workspace.filterIgnoredPaths,
    initRepository: workspace.initRepository,
  };
});

export const makeVcsDriver = Effect.gen(function* () {
  return VcsDriver.VcsDriver.of(yield* makeVcsDriverShape());
});

export const make = Effect.gen(function* () {
  return GitVcsDriver.of(yield* makeGitVcsDriverCore());
});

export const layerVcs = Layer.effect(VcsDriver.VcsDriver, makeVcsDriver);
export const layer = Layer.effect(GitVcsDriver, make);

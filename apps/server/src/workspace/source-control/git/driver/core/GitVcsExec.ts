import { isDesktopManagedPlatform } from "../../../../../platform/process/scope/desktopWorkspace.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { GitCommandError } from "@exodus/contracts/workspace";
import * as HostProcess from "@exodus/shared/HostProcess";
import { scrubNonModelSubprocessEnvironment } from "@exodus/shared/host/env";
import {
  gitCommandDuration,
  gitCommandsTotal,
  withMetrics,
} from "../../../../../platform/observability/Metrics.ts";
import {
  ManagedLaunchError,
  prepareManagedLaunch,
  type ManagedLaunch,
} from "../../../../../host/admission/managedLaunch.ts";
import { PhysicalResourceAdmission } from "../../../../../host/admission/resourceAdmission.ts";
import {
  gitCommandContext,
  isHeavyGitCommand,
  spawnGit,
} from "../../admission/gitResourceAdmission.ts";
import { restoreIsolatedGitStdout } from "../../admission/isolatedGit.ts";
import * as GitVcsDriver from "../GitVcsDriverContract.ts";
import { explicitBareRepositoryEnv, unsetInheritedRepositoryEnv } from "../VcsProcess.ts";
import { classifyGitFailure, gitFailureDetail } from "./GitVcsExecFailure.ts";
import { createTrace2Monitor } from "./exec/GitVcsTrace2.ts";
import { windowsLongPathConfigEnv } from "./exec/GitVcsExecParse.ts";

export {
  splitNullSeparatedPaths,
  splitNullSeparatedGitStdoutPaths,
  windowsLongPathConfigEnv,
  sanitizeRemoteName,
  parseRemoteFetchUrls,
  privateObjectDirectoryEnv,
} from "./exec/GitVcsExecParse.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const gitProcesses = Semaphore.makeUnsafe(8);
const backgroundGitProcesses = Semaphore.makeUnsafe(2);
const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;
export const WORKSPACE_FILES_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const REF_SNAPSHOT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const REVIEW_METADATA_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const OUTPUT_TRUNCATED_MARKER = "\n\n[truncated]";
export interface ExecuteGitOptions {
  stdin?: string | undefined;
  timeoutMs?: number | null | undefined;
  allowNonZeroExit?: boolean | undefined;
  fallbackErrorDetail?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  maxOutputBytes?: number | undefined;
  appendTruncationMarker?: boolean | undefined;
  decodeStdout?: GitVcsDriver.ExecuteGitInput["decodeStdout"];
  keepLineCallbacksAfterTruncation?: boolean | undefined;
  progress?: GitVcsDriver.ExecuteGitProgress | undefined;
  writesSharedConfig?: boolean | undefined;
}
const OUTPUT_LINE_SEPARATOR = /\r\n|\r|\n/;

const collectOutput = Effect.fnUntraced(function* (
  input: Pick<GitVcsDriver.ExecuteGitInput, "operation" | "cwd" | "args">,
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  maxOutputBytes: number,
  appendTruncationMarker: boolean,
  onLine: ((line: string) => Effect.Effect<void, never>) | undefined,
  keepLineCallbacksAfterTruncation = false,
  decodeOutput?: GitVcsDriver.ExecuteGitInput["decodeStdout"],
): Effect.fn.Return<{ readonly text: string; readonly truncated: boolean }, GitCommandError> {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const lineDecoder = keepLineCallbacksAfterTruncation && onLine ? new TextDecoder() : null;
  const rawChunks: Uint8Array[] = [];
  let bytes = 0;
  let text = "";
  let lineBuffer = "";
  let truncated = false;
  // Bound newline-free output; oversized lines are not useful to callbacks.
  const maxPendingLineBytes = 64 * 1024;

  // Git redraws progress with bare CR; treat it as a line break.
  const emitCompleteLines = Effect.fnUntraced(function* (flush: boolean) {
    let separator = OUTPUT_LINE_SEPARATOR.exec(lineBuffer);
    while (separator) {
      const line = lineBuffer.slice(0, separator.index);
      lineBuffer = lineBuffer.slice(separator.index + separator[0].length);
      if (line.length > 0 && onLine) {
        yield* onLine(line);
      }
      separator = OUTPUT_LINE_SEPARATOR.exec(lineBuffer);
    }

    if (flush) {
      const trailing = lineBuffer;
      lineBuffer = "";
      if (trailing.length > 0 && onLine) {
        yield* onLine(trailing);
      }
    }
  });

  const processChunk = Effect.fnUntraced(function* (chunk: Uint8Array) {
    if (appendTruncationMarker && truncated) {
      if (lineDecoder) {
        lineBuffer += lineDecoder.decode(chunk, { stream: true });
        yield* emitCompleteLines(false);
        if (lineBuffer.length > maxPendingLineBytes) lineBuffer = "";
      }
      return;
    }
    const nextBytes = bytes + chunk.byteLength;
    if (!appendTruncationMarker && nextBytes > maxOutputBytes) {
      return yield* new GitCommandError({
        ...gitCommandContext(input),
        detail: `Git output exceeded ${maxOutputBytes} bytes and was truncated.`,
        outputLength: nextBytes,
      });
    }

    const chunkToDecode =
      appendTruncationMarker && nextBytes > maxOutputBytes
        ? chunk.subarray(0, Math.max(0, maxOutputBytes - bytes))
        : chunk;
    bytes += chunkToDecode.byteLength;
    truncated = appendTruncationMarker && nextBytes > maxOutputBytes;

    if (decodeOutput) rawChunks.push(chunkToDecode);
    if (decodeOutput && !onLine) return;
    const decoded = decoder.decode(chunkToDecode, { stream: !truncated });
    if (!decodeOutput) text += decoded;
    if (onLine) {
      lineBuffer += lineDecoder ? lineDecoder.decode(chunk, { stream: true }) : decoded;
      yield* emitCompleteLines(false);
    }
  });

  yield* Stream.runForEach(stream, processChunk).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        new GitCommandError({
          ...gitCommandContext(input),
          detail: "Failed to read Git process output.",
          cause,
        }),
    }),
  );

  const remainder = truncated ? "" : decoder.decode();
  if (decodeOutput) {
    text = yield* Effect.try({
      try: () => {
        const raw = new Uint8Array(bytes);
        let position = 0;
        for (const part of rawChunks) {
          raw.set(part, position);
          position += part.length;
        }
        return decodeOutput(raw, truncated);
      },
      catch: (cause) =>
        new GitCommandError({
          ...gitCommandContext(input),
          detail: "Cannot expand binary file as text.",
          cause,
        }),
    });
  } else text += remainder;
  if (onLine) {
    lineBuffer += remainder;
    if (lineDecoder) lineBuffer += lineDecoder.decode();
    yield* emitCompleteLines(true);
  }
  return {
    text,
    truncated,
  };
});

export interface GitVcsRepositoryPaths {
  readonly gitCommonDir: string;
  readonly worktreeRoot: string | null;
  readonly isAtRepositoryRoot: boolean | undefined;
}

export type ExecuteGit = (
  operation: string,
  cwd: string,
  args: readonly string[],
  options?: ExecuteGitOptions,
) => Effect.Effect<GitVcsDriver.ExecuteGitResult, GitCommandError, never>;

export type RunGit = (
  operation: string,
  cwd: string,
  args: readonly string[],
  options?: ExecuteGitOptions,
) => Effect.Effect<void, GitCommandError, never>;

export type RunGitStdout = (
  operation: string,
  cwd: string,
  args: readonly string[],
  allowNonZeroExit?: boolean,
) => Effect.Effect<string, GitCommandError, never>;

export type RunGitStdoutWithOptions = (
  operation: string,
  cwd: string,
  args: readonly string[],
  options?: ExecuteGitOptions,
) => Effect.Effect<string, GitCommandError, never>;

export interface GitVcsExec {
  readonly execute: GitVcsDriver.GitVcsDriver["Service"]["execute"];
  readonly executeGit: ExecuteGit;
  readonly executeGitWithStableDiagnostics: ExecuteGit;
  readonly runGit: RunGit;
  readonly runGitStdout: RunGitStdout;
  readonly runGitStdoutWithOptions: RunGitStdoutWithOptions;
  readonly executeWorktreeList: (
    operation: string,
    cwd: string,
    gitArgs: readonly string[],
    options?: ExecuteGitOptions,
  ) => Effect.Effect<GitVcsDriver.ExecuteGitResult, GitCommandError, never>;
  readonly withSharedConfigLock: <A, E = never, R = never>(
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

export interface GitVcsExecDeps {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly commandSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly hostPlatform: NodeJS.Platform;
  readonly configuredAdmission: Option.Option<PhysicalResourceAdmission["Service"]>;
  readonly resolveRepositoryPaths: (
    cwd: string,
    refresh?: boolean,
  ) => Effect.Effect<GitVcsRepositoryPaths | null, GitCommandError, never>;
}

export const makeGitVcsExec = (deps: GitVcsExecDeps): GitVcsExec => {
  const {
    fileSystem,
    path,
    commandSpawner,
    hostPlatform,
    configuredAdmission,
    resolveRepositoryPaths,
  } = deps;

  const executeRaw = Effect.fnUntraced(function* (
    input: GitVcsDriver.ExecuteGitInput,
    managed?: ManagedLaunch,
    canonicalCwd?: string,
  ) {
    const commandInput = {
      ...input,
      args: [...input.args],
    } as const;
    const timeoutMs = input.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : input.timeoutMs;
    const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const appendTruncationMarker = input.appendTruncationMarker ?? false;
    const isolatedExec = managed?.isolatedExec;

    const runGitCommand = Effect.fn("runGitCommand")(function* () {
      const hostEnv = yield* HostProcess.Environment;
      let trace2Monitor: { readonly env: NodeJS.ProcessEnv; readonly flush: Effect.Effect<void> };
      let child: ChildProcessSpawner.ChildProcessHandle;
      if (isolatedExec !== undefined) {
        // Host OS temp files are outside the container's /workspace mount.
        trace2Monitor = { env: {}, flush: Effect.void };
        const explicitBaseEnv: NodeJS.ProcessEnv = {
          GIT_OPTIONAL_LOCKS: "0",
          ...input.env,
        };
        const explicitWithBare: NodeJS.ProcessEnv = {
          ...explicitBaseEnv,
          ...explicitBareRepositoryEnv(explicitBaseEnv, "linux"),
        };
        const containerEnv: NodeJS.ProcessEnv = {
          ...explicitWithBare,
          ...windowsLongPathConfigEnv(hostPlatform, explicitWithBare),
        };
        child = yield* spawnGit(commandSpawner, commandInput, hostPlatform, hostEnv, managed, {
          canonicalCwd,
          containerEnv,
        });
      } else {
        trace2Monitor = yield* createTrace2Monitor(commandInput, input.progress).pipe(
          Effect.provideService(Path.Path, path),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                ...gitCommandContext(commandInput),
                detail: "Failed to create Git trace monitor.",
                cause,
              }),
          ),
        );
        const baseEnv = {
          ...scrubNonModelSubprocessEnvironment(hostEnv),
          ...unsetInheritedRepositoryEnv(hostEnv, hostPlatform),
          GIT_OPTIONAL_LOCKS: "0",
          ...input.env,
          ...trace2Monitor.env,
        };
        const env = { ...baseEnv, ...explicitBareRepositoryEnv(baseEnv, hostPlatform) };
        const spawnEnv = { ...env, ...windowsLongPathConfigEnv(hostPlatform, env) };
        child = yield* spawnGit(commandSpawner, commandInput, hostPlatform, spawnEnv, managed);
      }

      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          collectOutput(
            commandInput,
            child.stdout,
            maxOutputBytes,
            appendTruncationMarker,
            input.progress?.onStdoutLine,
            input.keepLineCallbacksAfterTruncation,
            input.decodeStdout,
          ),
          collectOutput(
            commandInput,
            child.stderr,
            maxOutputBytes,
            appendTruncationMarker,
            input.progress?.onStderrLine,
            input.keepLineCallbacksAfterTruncation,
          ),
          child.exitCode.pipe(
            Effect.mapError(
              (cause) =>
                new GitCommandError({
                  ...gitCommandContext(commandInput),
                  detail: "Failed to read Git process exit code.",
                  cause,
                }),
            ),
          ),
          input.stdin === undefined
            ? Effect.void
            : Stream.run(Stream.encodeText(Stream.make(input.stdin)), child.stdin).pipe(
                Effect.mapError(
                  (cause) =>
                    new GitCommandError({
                      ...gitCommandContext(commandInput),
                      detail: "Failed to write Git process input.",
                      cause,
                    }),
                ),
              ),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.map(([stdout, stderr, exitCode]) => [stdout, stderr, exitCode] as const));
      yield* trace2Monitor.flush;

      const restoredStdout =
        isolatedExec !== undefined
          ? restoreIsolatedGitStdout(
              commandInput.args,
              stdout.text,
              canonicalCwd ?? commandInput.cwd,
              hostPlatform,
            )
          : stdout.text;

      if (!input.allowNonZeroExit && exitCode !== 0) {
        const reason = classifyGitFailure(stderr.text);
        return yield* new GitCommandError({
          ...gitCommandContext(commandInput),
          ...(reason === null ? {} : { reason }),
          detail: gitFailureDetail(reason),
          exitCode,
          stdoutLength: restoredStdout.length,
          stderrLength: stderr.text.length,
        });
      }

      return {
        exitCode,
        stdout: restoredStdout,
        stderr: stderr.text,
        stdoutTruncated: stdout.truncated,
        stderrTruncated: stderr.truncated,
      } satisfies GitVcsDriver.ExecuteGitResult;
    });

    const execution = runGitCommand().pipe(Effect.scoped);
    if (timeoutMs === null) {
      return yield* execution;
    }

    return yield* execution.pipe(
      Effect.timeoutOption(timeoutMs),
      Effect.flatMap((result) =>
        Effect.fromOption(
          result,
          () =>
            new GitCommandError({
              ...gitCommandContext(commandInput),
              detail: "Git command timed out.",
            }),
        ),
      ),
    );
  });

  const sharedConfigLocks = new Map<string, Semaphore.Semaphore>();
  const withSharedConfigLockKey = <A, E = never, R = never>(
    lockKey: string | null,
    effect: Effect.Effect<A, E, R>,
  ) => {
    if (lockKey === null) return effect;
    let lock = sharedConfigLocks.get(lockKey);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      sharedConfigLocks.set(lockKey, lock);
    }
    return lock.withPermit(effect);
  };
  const withSharedConfigLock = <A, E = never, R = never>(
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ) =>
    resolveRepositoryPaths(cwd).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap((repositoryPaths) =>
        withSharedConfigLockKey(repositoryPaths?.gitCommonDir ?? null, effect),
      ),
    );

  // Untraced: Effect.withSpan(input.operation, ...) below establishes the operation span.
  const execute: GitVcsDriver.GitVcsDriver["Service"]["execute"] = Effect.fnUntraced(
    function* (input) {
      const unmanaged = executeRaw(input);
      const lockExecution = <A, E, R>(work: Effect.Effect<A, E, R>) =>
        input.writesSharedConfig ? withSharedConfigLock(input.cwd, work) : work;
      const admission = Option.isSome(configuredAdmission)
        ? configuredAdmission
        : yield* Effect.serviceOption(PhysicalResourceAdmission);
      if (isDesktopManagedPlatform(hostPlatform)) {
        if (Option.isNone(admission))
          return yield* new ManagedLaunchError({ reason: "containment_unavailable" });
        const canonicalCwd = yield* fileSystem.realPath(input.cwd).pipe(
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                ...gitCommandContext(input),
                detail: "Cannot resolve the Git working directory.",
                cause,
              }),
          ),
        );
        // Resolve the shared-config lock key before acquiring the container lease so rev-parse
        // does not contend for the same workspace lease inside managed.supervise.
        const sharedConfigKey = input.writesSharedConfig
          ? ((yield* resolveRepositoryPaths(input.cwd).pipe(Effect.orElseSucceed(() => null)))
              ?.gitCommonDir ?? canonicalCwd)
          : null;
        const managed = yield* prepareManagedLaunch(admission.value, fileSystem, path, {
          cwd: input.cwd,
          runId: `native:${input.operation}`,
        });
        if (managed.isolatedExec === undefined) {
          return yield* new ManagedLaunchError({ reason: "containment_unavailable" });
        }
        return yield* managed.supervise(
          withSharedConfigLockKey(
            sharedConfigKey,
            Effect.gen(function* () {
              const currentCwd = yield* fileSystem
                .realPath(input.cwd)
                .pipe(Effect.orElseSucceed(() => null));
              if (currentCwd !== canonicalCwd) {
                return yield* new GitCommandError({
                  ...gitCommandContext(input),
                  detail:
                    "The Git target changed while waiting for host resources. Retry the operation.",
                });
              }
              return yield* executeRaw(input, managed, canonicalCwd);
            }),
          ),
        );
      }
      if (isHeavyGitCommand(input.args) && Option.isSome(admission)) {
        const canonicalCwd = yield* fileSystem.realPath(input.cwd).pipe(
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                ...gitCommandContext(input),
                detail: "Cannot resolve the Git working directory.",
                cause,
              }),
          ),
        );
        const target = yield* resolveRepositoryPaths(input.cwd, true);
        const managed = yield* prepareManagedLaunch(admission.value, fileSystem, path, {
          cwd: input.cwd,
          runId: `native:${input.operation}`,
        });
        return yield* managed.supervise(
          lockExecution(
            Effect.gen(function* () {
              const currentCwd = yield* fileSystem
                .realPath(input.cwd)
                .pipe(Effect.orElseSucceed(() => null));
              const current = yield* resolveRepositoryPaths(input.cwd, true);
              if (
                currentCwd !== canonicalCwd ||
                current?.gitCommonDir !== target?.gitCommonDir ||
                current?.worktreeRoot !== target?.worktreeRoot
              ) {
                return yield* new GitCommandError({
                  ...gitCommandContext(input),
                  detail:
                    "The Git target changed while waiting for host resources. Retry the operation.",
                });
              }
              return yield* executeRaw(input, managed);
            }),
          ),
        );
      }
      if (input.timeoutMs === null || (input.timeoutMs ?? DEFAULT_TIMEOUT_MS) > DEFAULT_TIMEOUT_MS)
        return yield* lockExecution(unmanaged);
      const lane = (yield* GitVcsDriver.BackgroundGitWork) ? backgroundGitProcesses : gitProcesses;
      return yield* lockExecution(lane.withPermits(1)(unmanaged));
    },
    (effect, input) =>
      effect.pipe(
        Effect.scoped,
        Effect.catchTags({
          ManagedLaunchError: (cause) =>
            Effect.fail(
              new GitCommandError({ ...gitCommandContext(input), detail: cause.message, cause }),
            ),
        }),
        withMetrics({
          counter: gitCommandsTotal,
          timer: gitCommandDuration,
          attributes: { operation: input.operation },
        }),
        Effect.withSpan(input.operation, {
          kind: "client",
          attributes: {
            "git.operation": input.operation,
            "git.cwd": input.cwd,
            "git.args_count": input.args.length,
          },
        }),
      ),
  );
  const executeGit = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<GitVcsDriver.ExecuteGitResult, GitCommandError, never> =>
    execute({
      operation,
      cwd,
      args,
      ...(options.decodeStdout ? { decodeStdout: options.decodeStdout } : {}),
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      allowNonZeroExit: true,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
      ...(options.appendTruncationMarker !== undefined
        ? { appendTruncationMarker: options.appendTruncationMarker }
        : {}),
      ...(options.keepLineCallbacksAfterTruncation
        ? { keepLineCallbacksAfterTruncation: true }
        : {}),
      ...(options.progress ? { progress: options.progress } : {}),
      ...(options.writesSharedConfig ? { writesSharedConfig: true } : {}),
    }).pipe(
      Effect.flatMap((result) => {
        if (options.allowNonZeroExit || result.exitCode === 0) {
          return Effect.succeed(result);
        }
        const reason = classifyGitFailure(result.stderr);
        return Effect.fail(
          new GitCommandError({
            ...gitCommandContext({ operation, cwd, args }),
            ...(reason === null ? {} : { reason }),
            detail: options.fallbackErrorDetail ?? gitFailureDetail(reason),
            ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
            stdoutLength: result.stdout.length,
            stderrLength: result.stderr.length,
          }),
        );
      }),
    );

  const executeGitWithStableDiagnostics = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<GitVcsDriver.ExecuteGitResult, GitCommandError, never> =>
    executeGit(operation, cwd, args, {
      ...options,
      env: {
        ...options.env,
        // English diagnostics without overriding LC_CTYPE, which hooks inherit.
        LANGUAGE: "C",
      },
    });

  const runGit = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<void, GitCommandError, never> =>
    executeGit(operation, cwd, args, options).pipe(Effect.asVoid);

  const runGitStdout = (
    operation: string,
    cwd: string,
    args: readonly string[],
    allowNonZeroExit = false,
  ): Effect.Effect<string, GitCommandError, never> =>
    executeGit(operation, cwd, args, { allowNonZeroExit }).pipe(
      Effect.map((result) => result.stdout),
    );

  // Pre-2.36 Git rejects worktree list -z; normalize its line fallback to NUL records.
  const executeWorktreeList = Effect.fn("executeWorktreeList")(function* (
    operation: string,
    cwd: string,
    gitArgs: readonly string[],
    options: ExecuteGitOptions = {},
  ) {
    const args = [...gitArgs, "worktree", "list", "--porcelain"];
    const result = yield* executeGit(operation, cwd, [...args, "-z"], {
      ...options,
      allowNonZeroExit: true,
    });
    if (result.exitCode === 0) return result;
    const lineResult = yield* executeGit(operation, cwd, args, options);
    return { ...lineResult, stdout: lineResult.stdout.replaceAll("\n", "\0") };
  });
  const runGitStdoutWithOptions = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<string, GitCommandError, never> =>
    executeGit(operation, cwd, args, options).pipe(
      Effect.map((result) =>
        result.stdoutTruncated ? `${result.stdout}${OUTPUT_TRUNCATED_MARKER}` : result.stdout,
      ),
    );

  return {
    execute,
    executeGit,
    executeGitWithStableDiagnostics,
    runGit,
    runGitStdout,
    runGitStdoutWithOptions,
    executeWorktreeList,
    withSharedConfigLock,
  };
};

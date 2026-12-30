import {
  CONTAINER_WORKSPACE_ROOT,
  mapHostPathToContainer,
} from "../../../platform/process/scope/desktopWorkspace.ts";

import { splitsSurrogatePair } from "@exodus/shared/assistantCitations";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import {
  isolatedCliEnvironment,
  ManagedLaunchError,
  prepareManagedLaunch,
  type ManagedLaunch,
} from "../../../host/admission/managedLaunch.ts";
import type { PhysicalResourceAdmission } from "../../../host/admission/resourceAdmission.ts";

const OUTPUT_LINE_MAX_LENGTH = 400;
const PARTIAL_LINE_MAX_LENGTH = 4_096;

function buildIsolatedProjectScriptInvocation(input: {
  readonly isolatedExec: NonNullable<ManagedLaunch["isolatedExec"]>;
  readonly hostPlatform: NodeJS.Platform;
  readonly hostCwd: string;
  readonly canonicalCwd: string | undefined;
  readonly projectRoot: string;
  readonly scriptCommand: string;
}): { readonly command: string; readonly args: ReadonlyArray<string> } {
  const containerEnv = [
    "NO_COLOR=1",
    "FORCE_COLOR=0",
    "COLORTERM=",
    `EXODUS_WORKTREE_PATH=${input.isolatedExec.cwd ?? CONTAINER_WORKSPACE_ROOT}`,
  ];
  const mappedProjectRoot = mapHostPathToContainer(
    input.projectRoot,
    input.hostCwd,
    input.canonicalCwd,
    input.hostPlatform,
  );
  if (mappedProjectRoot.ok) {
    containerEnv.push(`EXODUS_PROJECT_ROOT=${mappedProjectRoot.value}`);
  }
  const payloadArgs =
    input.hostPlatform === "win32"
      ? ["pwsh", "-NoProfile", "-NonInteractive", "-Command", input.scriptCommand]
      : ["/bin/bash", "-c", input.scriptCommand.replaceAll("\r\n", "\n")];
  return {
    command: input.isolatedExec.command,
    args: [...input.isolatedExec.args, "env", ...containerEnv, ...payloadArgs],
  };
}

function emitSanitizedOutputLine(
  rawLine: string,
  stripControl: (text: string) => string,
  onOutputLine: ((line: string) => Effect.Effect<void>) | undefined,
): Effect.Effect<void> {
  if (onOutputLine === undefined) return Effect.void;
  const cleaned = stripControl(rawLine).trimEnd();
  if (cleaned.length === 0) return Effect.void;
  return onOutputLine(
    cleaned.slice(
      0,
      splitsSurrogatePair(cleaned, OUTPUT_LINE_MAX_LENGTH)
        ? OUTPUT_LINE_MAX_LENGTH - 1
        : OUTPUT_LINE_MAX_LENGTH,
    ),
  );
}

const streamProcessOutputLines = Effect.fn("ProjectSetupScriptRunner.streamProcessOutputLines")(
  function* (
    stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
    stripControl: (text: string) => string,
    onOutputLine: ((line: string) => Effect.Effect<void>) | undefined,
  ) {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let lineBuffer = "";
    yield* Stream.runForEach(stream, (chunk) => {
      if (onOutputLine === undefined) return Effect.void;
      lineBuffer += decoder.decode(chunk, { stream: true });
      const lines = lineBuffer.split(/\r\n|\r|\n/);
      lineBuffer = lines.pop() ?? "";
      if (lineBuffer.length > PARTIAL_LINE_MAX_LENGTH) {
        const start = lineBuffer.length - PARTIAL_LINE_MAX_LENGTH;
        lineBuffer = lineBuffer.slice(splitsSurrogatePair(lineBuffer, start) ? start + 1 : start);
      }
      return Effect.forEach(
        lines,
        (line) => emitSanitizedOutputLine(line, stripControl, onOutputLine),
        { discard: true },
      );
    });
    if (onOutputLine === undefined) return;
    lineBuffer += decoder.decode();
    if (lineBuffer.length > 0) {
      yield* emitSanitizedOutputLine(lineBuffer, stripControl, onOutputLine);
    }
  },
);

export const startIsolatedProjectSetupScript = Effect.fn(
  "ProjectSetupScriptRunner.startIsolatedProjectSetupScript",
)(function* (input: {
  readonly admission: PhysicalResourceAdmission["Service"] | undefined;
  readonly fs: FileSystem.FileSystem | undefined;
  readonly path: Path.Path | undefined;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"] | undefined;
  readonly serviceScope: Scope.Scope;
  readonly hostPlatform: NodeJS.Platform;
  readonly hostEnv: NodeJS.ProcessEnv;
  readonly threadId: string;
  readonly terminalId: string;
  readonly cwd: string;
  readonly projectRoot: string;
  readonly scriptCommand: string;
  readonly errorContext: Record<string, unknown>;
  readonly stripControl: (text: string) => string;
  readonly onOutputLine: ((line: string) => Effect.Effect<void>) | undefined;
}) {
  const startedAtMs = yield* Clock.currentTimeMillis;
  const done = yield* Deferred.make<{
    readonly exitCode: number | null;
    readonly durationMs: number;
  }>();
  let settled = false;
  const settle = (exitCode: number | null) =>
    Effect.suspend(() => {
      if (settled) return Effect.void;
      settled = true;
      return Clock.currentTimeMillis.pipe(
        Effect.flatMap((nowMs) =>
          Deferred.succeed(done, { exitCode, durationMs: nowMs - startedAtMs }),
        ),
        Effect.asVoid,
      );
    });

  yield* Effect.gen(function* () {
    let observedExitCode: number | null = null;
    const runIsolated = Effect.gen(function* () {
      if (!input.admission || !input.fs || !input.path || !input.spawner) {
        return yield* new ManagedLaunchError({ reason: "setup_containment_unavailable" });
      }
      const admission = input.admission;
      const fs = input.fs;
      const path = input.path;
      const spawner = input.spawner;
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const launch = yield* prepareManagedLaunch(admission, fs, path, {
            cwd: input.cwd,
            runId: `native:project-script:${input.threadId}`,
          });
          const isolatedExec = launch.isolatedExec;
          if (isolatedExec === undefined) {
            return yield* new ManagedLaunchError({ reason: "setup_containment_unavailable" });
          }
          const canonicalCwd = yield* fs
            .realPath(input.cwd)
            .pipe(Effect.orElseSucceed(() => input.cwd));
          const invocation = buildIsolatedProjectScriptInvocation({
            isolatedExec,
            hostPlatform: input.hostPlatform,
            hostCwd: input.cwd,
            canonicalCwd,
            projectRoot: input.projectRoot,
            scriptCommand: input.scriptCommand,
          });
          const child = yield* spawner.spawn(
            ChildProcess.make(invocation.command, [...invocation.args], {
              cwd: input.cwd,
              env: isolatedCliEnvironment(input.hostEnv),
              extendEnv: false,
              forceKillAfter: "1 second",
              ...(input.hostPlatform === "win32" ? { windowsHide: true } : {}),
            }),
          );
          yield* launch.confirm();
          return yield* launch.supervise(
            Effect.gen(function* () {
              const [, , exitCode] = yield* Effect.all(
                [
                  streamProcessOutputLines(child.stdout, input.stripControl, input.onOutputLine),
                  streamProcessOutputLines(child.stderr, input.stripControl, input.onOutputLine),
                  child.exitCode,
                ],
                { concurrency: "unbounded" },
              );
              const numericCode = Number(exitCode);
              observedExitCode = Number.isFinite(numericCode) ? numericCode : null;
              return observedExitCode;
            }),
          );
        }),
      );
    });

    const exitCode = yield* runIsolated.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("project script execution could not be confirmed", {
          ...input.errorContext,
          terminalId: input.terminalId,
          cause,
        }).pipe(
          Effect.as(observedExitCode !== null && observedExitCode !== 0 ? observedExitCode : null),
        ),
      ),
    );
    yield* settle(exitCode);
  }).pipe(Effect.ensuring(settle(null)), Effect.forkIn(input.serviceScope));

  return Deferred.await(done);
});

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  isCommandMissingCause,
  isWindowsCommandNotFound,
  spawnAndCollect,
} from "../../../src/host/process/spawnAndCollect.ts";

describe("CommandNotFoundError", () => {
  it.effect("retains safe failed-command diagnostics without process output", () => {
    const stderr = "'codex' is not recognized: secret-token-value";
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(9009)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.encodeText(Stream.make(stderr)),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );
    return Effect.gen(function* () {
      const error = yield* spawnAndCollect(
        "C:\\tools\\codex.cmd",
        ChildProcess.make("codex", ["--version"]),
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.flip,
      );

      if (error._tag !== "CommandNotFoundError") {
        throw new Error(`Unexpected error: ${error._tag}`);
      }

      expect(error.binaryPath).toBe("C:\\tools\\codex.cmd");
      expect(error.exitCode).toBe(9009);
      expect(error.stdoutLength).toBe(0);
      expect(error.stderrLength).toBe(stderr.length);
      expect(error.message).toBe("Command C:\\tools\\codex.cmd was not found (exit code 9009).");
      expect(isCommandMissingCause(error)).toBe(true);
      expect(error).not.toHaveProperty("stdout");
      expect(error).not.toHaveProperty("stderr");
      expect(error.message).not.toContain("secret-token-value");
    });
  });

  it("classifies PlatformError NotFound as missing cause and ignores unrelated errors", () => {
    const notFound = PlatformError.systemError({
      _tag: "NotFound",
      module: "ChildProcess",
      method: "spawn",
    });
    const permissionDenied = PlatformError.systemError({
      _tag: "PermissionDenied",
      module: "ChildProcess",
      method: "spawn",
    });

    expect(isCommandMissingCause(notFound)).toBe(true);
    expect(isCommandMissingCause(permissionDenied)).toBe(false);
    expect(isCommandMissingCause(new Error("boom"))).toBe(false);
  });
});

describe("isWindowsCommandNotFound", () => {
  it.effect("returns false on non-win32 even when exit code is 9009", () =>
    Effect.gen(function* () {
      const detected = yield* isWindowsCommandNotFound(
        9009,
        "'foo' is not recognized as an internal or external command",
      ).pipe(Effect.provideService(HostProcess.Platform, "linux"));
      expect(detected).toBe(false);
    }),
  );

  it.effect("detects localized cmd.exe error messages on win32", () =>
    Effect.gen(function* () {
      const detected = yield* isWindowsCommandNotFound(
        1,
        "wird nicht als interner oder externer Befehl erkannt",
      ).pipe(Effect.provideService(HostProcess.Platform, "win32"));
      expect(detected).toBe(true);
    }),
  );
});

describe("spawnAndCollect", () => {
  it.effect("collects stdout, stderr, and exit code for completed commands", () => {
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.encodeText(Stream.make("ok\n")),
          stderr: Stream.encodeText(Stream.make("warn\n")),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );
    return Effect.gen(function* () {
      const result = yield* spawnAndCollect(
        "fixture-cli",
        ChildProcess.make("fixture-cli", ["--version"]),
      ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      expect(result).toEqual({
        stdout: "ok\n",
        stderr: "warn\n",
        code: 0,
      });
    });
  });

  it.effect.each(["stdout", "stderr"] as const)(
    "rejects oversized %s after draining the process streams",
    (stream) =>
      Effect.gen(function* () {
        let drainedChunks = 0;
        const chunk = new Uint8Array(1024 * 1024).fill(120);
        const output = Stream.fromIterable(Array.from({ length: 9 }, () => chunk)).pipe(
          Stream.tap(() =>
            Effect.sync(() => {
              drainedChunks += 1;
            }),
          ),
        );
        const spawner = ChildProcessSpawner.make(() =>
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: stream === "stdout" ? output : Stream.empty,
              stderr: stream === "stderr" ? output : Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          ),
        );
        const result = yield* spawnAndCollect(
          "fixture-cli",
          ChildProcess.make("fixture-cli", ["--version"]),
        ).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.result,
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure).toMatchObject({
            _tag: "CommandOutputLimitError",
            stream,
            maxBytes: 8 * 1024 * 1024,
          });
        }
        expect(drainedChunks).toBe(9);
      }),
  );

  // regression: #35262 - without forceKillAfter a timed-out probe whose CLI ignores
  // SIGTERM waits for it to exit, so the caller's timeout never returns.
  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "lets a timed-out probe return when the CLI ignores SIGTERM",
    () =>
      Effect.gen(function* () {
        const result = yield* spawnAndCollect(
          "sh",
          ChildProcess.make("sh", ["-c", 'trap "" TERM; sleep 30']),
        ).pipe(Effect.timeoutOption("200 millis"));
        expect(Option.isNone(result)).toBe(true);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

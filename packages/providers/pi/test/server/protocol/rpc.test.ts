import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makePiRpcConnection } from "../../../src/server/protocol/rpc.ts";

/** Deliberately outside the valid pid range so a group-kill can never land. */
const FAKE_PID = 999_999_999;

const leader = `
const { spawn } = require("node:child_process");
process.stdin.once("data", () => {
  const descendant = spawn(process.execPath, ["-e", "setTimeout(() => {}, 3000)"], {
    stdio: ["ignore", 1, "ignore"],
  });
  descendant.unref();
  process.stdout.write('{"type":"buffered"}\\n', () => process.exit(0));
});
`;

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "drains buffered frames and fails pending consumers when the exited leader's stdout stays open",
  () =>
    Effect.gen(function* () {
      const connection = yield* makePiRpcConnection({
        command: process.execPath,
        args: ["-e", leader],
        cwd: undefined,
        env: {},
      });
      const request = yield* connection
        .request({ type: "prompt" })
        .pipe(Effect.result, Effect.forkChild);
      expect(yield* Queue.take(connection.events)).toEqual({ type: "buffered" });
      expect(yield* connection.exited).toBe(0);

      const eventError = yield* Queue.take(connection.events).pipe(Effect.flip);
      expect(eventError).toMatchObject({
        _tag: "PiRpcError",
        operation: "read",
        detail: "pi process exited with code 0",
      });
      const requestResult = yield* Fiber.join(request);
      expect(Result.isFailure(requestResult) ? requestResult.failure : undefined).toBe(eventError);
    }).pipe(Effect.timeout("2 seconds"), Effect.scoped, Effect.provide(NodeServices.layer)),
);

describe("PiRpc framing", () => {
  it.effect("reassembles records and warns when dropping oversized records", () => {
    const warnings: Array<ReadonlyArray<unknown>> = [];
    const warned = Deferred.makeUnsafe<void>();
    const logCapture = Logger.make<unknown, void>(({ logLevel, message }) => {
      if (logLevel === "Warn" && Array.isArray(message)) {
        warnings.push(message);
        Deferred.doneUnsafe(warned, Effect.void);
      }
    });
    return Effect.gen(function* () {
      const stdout = yield* Queue.unbounded<Uint8Array>();
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(FAKE_PID),
            exitCode: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.fromQueue(stdout),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
      const connection = yield* makePiRpcConnection({
        command: "pi",
        args: ["--mode", "rpc"],
        cwd: undefined,
        env: {},
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      const push = (text: string) =>
        Queue.offer(stdout, new TextEncoder().encode(text)).pipe(Effect.asVoid);
      yield* push('{"type":"agent_');
      yield* push('start"}\r\n{"type":"agent_settled"}\nnot json\n{"type":"queue_update"}\n');

      const head = '{"type":"must_not_emit","text":"';
      yield* push(head);
      const chunk = new TextEncoder().encode("x".repeat(8 * 1024 * 1024));
      for (let index = 0; index < 32; index++) yield* Queue.offer(stdout, chunk);
      yield* Deferred.await(warned);
      yield* push('"}\n{"type":"after_oversized"}\n');

      const first = yield* Queue.take(connection.events);
      assert.equal(first["type"], "agent_start");
      const second = yield* Queue.take(connection.events);
      assert.equal(second["type"], "agent_settled");
      const third = yield* Queue.take(connection.events);
      assert.equal(third["type"], "queue_update");
      assert.equal((yield* Queue.take(connection.events))["type"], "after_oversized");
      assert.lengthOf(warnings, 1);
      const [text, annotations] = warnings[0] ?? [];
      assert.equal(text, "Dropping oversized pi stdout record.");
      assert.deepEqual(annotations, {
        recordLength: head.length + 28 * chunk.length,
        maxRecordLength: 232084864,
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(NodeServices.layer, Logger.layer([logCapture], { mergeWithExisting: false })),
      ),
    );
  });
});

describe("PiRpc early process exit", () => {
  const makeHandle = (options: {
    readonly exitCode: Effect.Effect<ChildProcessSpawner.ExitCode>;
    readonly stderr: Stream.Stream<Uint8Array>;
  }) =>
    ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(FAKE_PID),
      exitCode: options.exitCode,
      isRunning: Effect.succeed(true),
      kill: () => Effect.void,
      unref: Effect.succeed(Effect.void),
      stdin: Sink.drain,
      stdout: Stream.empty,
      stderr: options.stderr,
      all: Stream.empty,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
    });

  it.effect("reports a nonzero exit code instead of an unexplained stdout close", () =>
    Effect.gen(function* () {
      const secret = "API_KEY=super-secret\n";
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          makeHandle({
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
            stderr: Stream.fromIterable([new TextEncoder().encode(secret)]),
          }),
        ),
      );
      const connection = yield* makePiRpcConnection({
        command: "pi",
        args: ["--mode", "rpc"],
        cwd: undefined,
        env: {},
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      const error = yield* Queue.take(connection.events).pipe(Effect.flip);
      assert.equal(error._tag, "PiRpcError");
      assert.equal(error.operation, "read");
      assert.equal(error.detail, "pi process exited with code 1");
      assert.isFalse((error.detail ?? "").includes("API_KEY"));
      assert.isFalse((error.detail ?? "").includes("super-secret"));
      assert.isFalse(error.message.includes("API_KEY"));
      assert.isFalse(error.message.includes("super-secret"));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("PiRpc teardown", () => {
  // Like pi, quits once stdin ends; it survives SIGTERM, so teardown's SIGKILL ends it otherwise.
  const recordShutdownCues = `
const fs = require("node:fs");
const note = (cue) => fs.appendFileSync(process.argv[1], cue + "\\n");
process.on("SIGTERM", () => note("SIGTERM"));
process.stdin.on("end", () => note("stdin end")).resume();
process.stdout.write('{"type":"ready"}\\n');
`;

  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "signals pi before its stdin reaches EOF",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const cuesPath = `${yield* fileSystem.makeTempDirectoryScoped()}/cues`;
        yield* Effect.gen(function* () {
          const connection = yield* makePiRpcConnection({
            command: process.execPath,
            args: ["-e", recordShutdownCues, cuesPath],
            cwd: undefined,
            env: {},
          });
          assert.equal((yield* Queue.take(connection.events))["type"], "ready");
        }).pipe(Effect.scoped);

        const cues = (yield* fileSystem.readFileString(cuesPath)).split("\n").filter(Boolean);
        assert.deepEqual(cues, ["SIGTERM"]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "returns once the pi process group exits instead of waiting out the grace",
    () =>
      Effect.gen(function* () {
        const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const childExit = yield* Deferred.make<
          ChildProcessSpawner.ExitCode,
          PlatformError.PlatformError
        >();
        const spawner = ChildProcessSpawner.make((command) =>
          realSpawner
            .spawn(command)
            .pipe(
              Effect.tap((handle) =>
                handle.exitCode.pipe(Deferred.into(childExit), Effect.forkDetach),
              ),
            ),
        );
        const scope = yield* Scope.make();
        const connection = yield* makePiRpcConnection({
          command: process.execPath,
          args: [
            "-e",
            'process.on("SIGTERM",()=>process.exit(0));process.stdin.resume();' +
              'process.stdout.write(\'{"type":"ready"}\\n\');',
          ],
          cwd: undefined,
          env: {},
        }).pipe(
          Scope.provide(scope),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        assert.equal((yield* Queue.take(connection.events))["type"], "ready");

        const closing = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
        yield* Deferred.await(childExit);
        yield* TestClock.adjust(Duration.millis(999));
        const closedBeforeGrace = closing.pollUnsafe() !== undefined;

        yield* TestClock.adjust(Duration.seconds(1));
        yield* Fiber.join(closing);
        assert.isTrue(closedBeforeGrace);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

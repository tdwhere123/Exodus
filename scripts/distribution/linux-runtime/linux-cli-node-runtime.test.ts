import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import pins from "../../../pins.json" with { type: "json" };

import { resolveLinuxCliNodeSource } from "./linux-cli-node-runtime.ts";

const nativeHost = <A, E, R>(self: Effect.Effect<A, E, R>, binary: string) =>
  self.pipe(
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.Architecture, "x64"),
    Effect.provideService(HostProcess.LinuxLibc, "gnu"),
    Effect.provideService(HostProcess.IsExecutable, false),
    Effect.provideService(HostProcess.ExecutablePath, binary),
  );

const makeNodeFixture = Effect.fn("linuxNodeFixture")(function* (machine = 62) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "wsl-cli-node-test-" });
  const bin = path.join(root, "bin");
  const binary = path.join(bin, "node");
  const license = path.join(root, "LICENSE");
  yield* fs.makeDirectory(bin);
  const header = new Uint8Array(20);
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  header[18] = machine;
  yield* fs.writeFile(binary, header);
  yield* fs.writeFileString(license, "test-only license");
  return { binary, license };
});

function probeFixture(version: string, commands: Array<ChildProcess.Command>) {
  return ChildProcessSpawner.make((command) => {
    commands.push(command);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(version)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
}

it.layer(NodeServices.layer)("Linux CLI Node runtime provenance", (it) => {
  it.effect("requires a same-platform same-arch glibc build under a plain Node host", () =>
    Effect.gen(function* () {
      const source = yield* makeNodeFixture();
      for (const probe of [
        nativeHost(resolveLinuxCliNodeSource("arm64"), source.binary),
        nativeHost(
          resolveLinuxCliNodeSource("x64").pipe(
            Effect.provideService(HostProcess.IsExecutable, true),
          ),
          source.binary,
        ),
        nativeHost(
          resolveLinuxCliNodeSource("x64").pipe(
            Effect.provideService(HostProcess.LinuxLibc, "musl"),
          ),
          source.binary,
        ),
      ]) {
        const error = yield* probe.pipe(Effect.flip);
        assert.include(error.message, "same-architecture glibc Linux with plain Node");
      }
    }),
  );

  it.effect("requires the expected ELF machine and adjacent Node license", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const wrong = yield* makeNodeFixture(183);
      const machine = yield* nativeHost(resolveLinuxCliNodeSource("x64"), wrong.binary).pipe(
        Effect.flip,
      );
      assert.include(machine.message, "not a native 64-bit");
      const source = yield* makeNodeFixture();
      yield* fs.remove(source.license);
      const license = yield* nativeHost(resolveLinuxCliNodeSource("x64"), source.binary).pipe(
        Effect.flip,
      );
      assert.include(license.message, "LICENSE was not found");
    }),
  );

  it.effect("probes the exact absolute binary with empty PATH and rejects the wrong version", () =>
    Effect.gen(function* () {
      const source = yield* makeNodeFixture();
      const commands: Array<ChildProcess.Command> = [];
      const probe = nativeHost(resolveLinuxCliNodeSource("x64"), source.binary);
      const rejected = yield* probe.pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          probeFixture("v0.0.0\n", commands),
        ),
        Effect.flip,
      );
      assert.include(rejected.message, "got v0.0.0");
      const actual = yield* probe.pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          probeFixture(`v${pins.exodus.engines.node}\n`, commands),
        ),
      );
      assert.deepEqual(actual, source);
      assert.lengthOf(commands, 2);
      for (const command of commands) {
        assert.isTrue(ChildProcess.isStandardCommand(command));
        if (ChildProcess.isStandardCommand(command)) {
          assert.equal(command.command, source.binary);
          assert.deepEqual(command.options.env, { PATH: "" });
          assert.equal(command.options.extendEnv, false);
        }
      }
    }),
  );
});

import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  ManagedLaunchError,
  prepareManagedLaunch,
} from "../../../../../src/host/admission/managedLaunch.ts";
import {
  gitCommandContext,
  isHeavyGitCommand,
  spawnGit,
} from "../../../../../src/workspace/source-control/git/admission/gitResourceAdmission.ts";
import { makeLaunchBroker } from "../../../../host/admission/resourceAdmission.testkit.ts";

const isManagedLaunchError = Schema.is(ManagedLaunchError);

it("distinguishes expensive Git launches from lookups and help probes", () => {
  for (const args of [
    ["fetch"],
    ["fetch", "--", "-h"],
    ["clone", "remote"],
    ["gc"],
    ["repack"],
    ["checkout", "branch"],
    ["switch", "branch"],
    ["pull"],
    ["maintenance", "run"],
    ["-c", "checkout.workers=2", "worktree", "add", "path"],
    ["-C", "/repo", "submodule", "update", "--init"],
    ["reset", "--hard"],
    ["reset", "--merge"],
    ["read-tree", "-u", "HEAD"],
    ["sparse-checkout", "set", "apps/server"],
    ["sparse-checkout", "reapply"],
  ])
    assert.isTrue(isHeavyGitCommand(args));
  for (const args of [
    [],
    ["status"],
    ["diff"],
    ["rev-parse", "HEAD"],
    ["worktree", "list"],
    ["worktree", "add", "-h"],
    ["submodule", "status"],
    ["reset", "--soft", "HEAD~1"],
    ["read-tree", "HEAD"],
    ["sparse-checkout", "list"],
  ])
    assert.isFalse(isHeavyGitCommand(args));
});

it.effect.each([{ allow: true }, { allow: false }])(
  "wraps managed Git spawns and preserves ManagedLaunchError on confirm failure (confirm=$allow)",
  ({ allow }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawned: Array<{ readonly command: string; readonly args: ReadonlyArray<string> }> = [];
      const input = { operation: "git.clone", cwd: "/repo", args: ["clone", "remote"] };
      assert.deepEqual(gitCommandContext(input), {
        operation: "git.clone",
        command: "git",
        cwd: "/repo",
        argumentCount: 2,
      });
      const { broker, requests } = yield* makeLaunchBroker({
        confirm: () =>
          Effect.succeed(
            allow
              ? { status: 200, reason: "confirmed" }
              : { status: 409, reason: "containment_unavailable" },
          ),
      });
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (!ChildProcess.isStandardCommand(command) || typeof command.args[4] !== "string") {
            return yield* Effect.die("Expected a managed launch staging path");
          }
          spawned.push({ command: command.command, args: command.args.map(String) });
          yield* fs.writeFileString(path.join(command.args[4], "pid"), "4321").pipe(Effect.orDie);
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(4321),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );
      const state = yield* Effect.scoped(
        Effect.gen(function* () {
          const managed = yield* prepareManagedLaunch(broker, fs, path, {
            cwd: input.cwd,
            runId: "native:git.clone",
          });
          const [, , , , , stateDir] = managed.command("git", input.args);
          assert.exists(stateDir);
          if (allow) {
            const child = yield* spawnGit(spawner, input, "linux", {}, managed);
            assert.strictEqual(Number(child.pid), 4321);
            assert.isTrue(yield* fs.exists(path.join(stateDir!, "go")));
          } else {
            const failure = yield* spawnGit(spawner, input, "linux", {}, managed).pipe(Effect.flip);
            assert.strictEqual(failure.operation, input.operation);
            assert.strictEqual(failure.command, "git");
            assert.strictEqual(failure.cwd, input.cwd);
            assert.strictEqual(failure.argumentCount, 2);
            if (!isManagedLaunchError(failure.cause))
              return yield* Effect.die("Expected ManagedLaunchError cause");
            assert.strictEqual(failure.cause.reason, "containment_unavailable");
            assert.isFalse(yield* fs.exists(path.join(stateDir!, "go")));
          }
          return stateDir!;
        }),
      );
      assert.strictEqual(spawned.length, 1);
      assert.strictEqual(spawned[0]?.command, "/bin/sh");
      assert.deepEqual(spawned[0]?.args.slice(-3), ["git", "clone", "remote"]);
      assert.isFalse(yield* fs.exists(state));
      assert.deepEqual(
        requests.map(({ action }) => action),
        ["reserve", "launch", "confirm", "finish"],
      );
      assert.strictEqual(requests[2]?.pid, 4321);
    }).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(NodeServices.layer),
    ),
);

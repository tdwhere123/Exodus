import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { VcsProcessSpawnError } from "@exodus/contracts/workspace";
import { ManagedLaunchError } from "../../../../../../src/host/admission/managedLaunch.ts";
import { PhysicalResourceAdmission } from "../../../../../../src/host/admission/resourceAdmission.ts";
import * as ProcessRunner from "../../../../../../src/platform/process/processRunner.ts";
import { makeGitVcsExec } from "../../../../../../src/workspace/source-control/git/driver/core/GitVcsExec.ts";
import * as VcsProcess from "../../../../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import { makeLaunchBroker } from "../../../../../host/admission/resourceAdmission.testkit.ts";

const isManagedLaunchError = Schema.is(ManagedLaunchError);

const makeStubHandle = (stdout: string, stderr = "", exitCode = 0) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(4242),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(new TextEncoder().encode(stdout)),
    stderr: stderr.length > 0 ? Stream.make(new TextEncoder().encode(stderr)) : Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

const makeDesktopBroker = (command: string, args: readonly string[], containerId: string) =>
  makeLaunchBroker({
    launch: () =>
      Effect.succeed({
        status: 200,
        directory: "exodus-op-test",
        containerId,
        reason: "launching",
      }),
    confirm: () =>
      Effect.succeed({
        status: 200,
        reason: "running",
        isolatedExec: { command, args },
      }),
  });

describe("Desktop isolated structured Git (GitVcsExec + VcsProcess)", () => {
  it.effect.each([
    {
      platform: "win32" as const,
      cwd: "C:\\Users\\dev\\repo",
      dockerCommand: "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
      containerId: "win-ctr",
      dockerArgs: ["--host", "npipe:////./pipe/dockerDesktopLinuxEngine", "exec", "-i", "win-ctr"],
      expectedRoot: "C:\\Users\\dev\\repo",
      expectedGitDir: "C:\\Users\\dev\\repo\\.git",
      gitDirArg: "C:\\Users\\dev\\repo\\.git",
    },
    {
      platform: "darwin" as const,
      cwd: "/Users/dev/repo",
      dockerCommand: "/Applications/Docker.app/Contents/Resources/bin/docker",
      containerId: "mac-ctr",
      dockerArgs: ["--host", "unix:///Users/dev/.docker/run/docker.sock", "exec", "-i", "mac-ctr"],
      expectedRoot: "/Users/dev/repo",
      expectedGitDir: "/Users/dev/repo/.git",
      gitDirArg: "/Users/dev/repo/.git",
    },
  ])(
    "routes light and heavy GitVcsExec commands through isolatedExec on $platform and restores repo paths",
    ({
      platform,
      cwd,
      dockerCommand,
      containerId,
      dockerArgs,
      expectedRoot,
      expectedGitDir,
      gitDirArg,
    }) =>
      Effect.gen(function* () {
        const spawned: Array<{
          readonly command: string;
          readonly args: ReadonlyArray<string>;
          readonly env: { readonly [key: string]: unknown } | undefined;
        }> = [];
        const { broker, requests } = yield* makeDesktopBroker(
          dockerCommand,
          dockerArgs,
          containerId,
        );
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.sync(() => {
            if (!ChildProcess.isStandardCommand(command)) {
              throw new Error("Expected standard command");
            }
            const args = command.args.map(String);
            spawned.push({ command: command.command, args, env: command.options.env });
            if (args.includes("rev-parse")) {
              return makeStubHandle("/workspace/.git\n/workspace\n");
            }
            return makeStubHandle("ok\n");
          }),
        );
        const fs = FileSystem.makeNoop({
          makeTempDirectoryScoped: () => Effect.succeed("/stage"),
          realPath: (target) => Effect.succeed(target),
        });
        const path = yield* Path.Path;
        const exec = makeGitVcsExec({
          fileSystem: fs,
          path,
          commandSpawner: spawner,
          hostPlatform: platform,
          configuredAdmission: Option.some(broker),
          resolveRepositoryPaths: () => Effect.succeed(null),
        });

        // Light command (rev-parse) must also go through prepareManagedLaunch on desktop.
        const revParse = yield* exec
          .execute({
            operation: "test.revParse",
            cwd,
            args: ["--git-dir", gitDirArg, "rev-parse", "--git-common-dir", "--show-toplevel"],
            env: {
              LANGUAGE: "C",
              GITHUB_TOKEN: "must-be-dropped",
            },
          })
          .pipe(
            Effect.provideService(HostProcess.Environment, {
              PATH: "/usr/bin",
              HOME: "/Users/dev",
              SystemRoot: "C:\\Windows",
              DOCKER_HOST: "tcp://evil:2375",
              DOCKER_CONFIG: "/Users/dev/.docker",
              OPENAI_API_KEY: "sk-host-secret",
              GITHUB_TOKEN: "ghp_host_secret",
            }),
          );
        assert.strictEqual(revParse.stdout, `${expectedGitDir}\n${expectedRoot}\n`);

        // Heavy command with writesSharedConfig must also succeed through isolatedExec.
        const fetchResult = yield* exec
          .execute({
            operation: "test.fetch",
            cwd,
            args: ["fetch", "origin"],
            writesSharedConfig: true,
            env: { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "" },
          })
          .pipe(
            Effect.provideService(HostProcess.Environment, {
              PATH: "/usr/bin",
              HOME: "/Users/dev",
              SystemRoot: "C:\\Windows",
              DOCKER_HOST: "tcp://evil:2375",
              DOCKER_CONFIG: "/Users/dev/.docker",
              OPENAI_API_KEY: "sk-host-secret",
            }),
          );
        assert.strictEqual(fetchResult.stdout, "ok\n");

        assert.deepEqual(
          requests.map(({ action }) => action),
          ["reserve", "launch", "confirm", "finish", "reserve", "launch", "confirm", "finish"],
        );
        assert.strictEqual(spawned.length, 2);
        for (const call of spawned) {
          assert.strictEqual(call.command, dockerCommand);
          assert.deepEqual(call.args.slice(0, dockerArgs.length), dockerArgs);
          assert.include(call.args, "git");
          assert.isUndefined(call.env?.PATH);
          assert.isUndefined(call.env?.DOCKER_HOST);
          assert.isUndefined(call.env?.DOCKER_CONFIG);
          assert.isUndefined(call.env?.OPENAI_API_KEY);
          assert.isUndefined(call.env?.GITHUB_TOKEN);
          assert.isFalse(call.args.some((arg) => arg.includes("sk-host-secret")));
          assert.isFalse(call.args.some((arg) => arg.includes("ghp_host_secret")));
          assert.isFalse(call.args.some((arg) => arg.includes("must-be-dropped")));
        }
        assert.include(spawned[0]!.args, "/workspace/.git");
        assert.include(spawned[0]!.args, "GIT_OPTIONAL_LOCKS=0");
        assert.include(spawned[0]!.args, "GIT_CONFIG_KEY_0=safe.bareRepository");
        assert.include(spawned[0]!.args, "GIT_CONFIG_VALUE_0=explicit");
        assert.include(spawned[1]!.args, "GIT_TERMINAL_PROMPT=0");
        assert.include(spawned[1]!.args, "GIT_ASKPASS=");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "fails closed in GitVcsExec on desktop when admission denies, omits isolatedExec, or path escapes cwd",
    () =>
      Effect.gen(function* () {
        let spawnCount = 0;
        const spawner = ChildProcessSpawner.make(() =>
          Effect.sync(() => {
            spawnCount += 1;
            return makeStubHandle("");
          }),
        );
        const fs = FileSystem.makeNoop({
          makeTempDirectoryScoped: () => Effect.succeed("/stage"),
          realPath: (target) => Effect.succeed(target),
        });
        const path = yield* Path.Path;

        // Case 1: launch denied with containment_unavailable.
        const { broker: deniedBroker } = yield* makeLaunchBroker({
          launch: () => Effect.succeed({ status: 503, reason: "containment_unavailable" }),
        });
        const deniedExec = makeGitVcsExec({
          fileSystem: fs,
          path,
          commandSpawner: spawner,
          hostPlatform: "darwin",
          configuredAdmission: Option.some(deniedBroker),
          resolveRepositoryPaths: () => Effect.succeed(null),
        });
        const denied = yield* deniedExec
          .execute({ operation: "test.status", cwd: "/Users/dev/repo", args: ["status"] })
          .pipe(Effect.flip);
        assert.isTrue(isManagedLaunchError(denied.cause));
        assert.strictEqual(spawnCount, 0);

        // Case 2: launch succeeds without containerId / isolatedExec (Linux-style response on desktop).
        const { broker: noIsolatedBroker } = yield* makeLaunchBroker();
        const noIsolatedExec = makeGitVcsExec({
          fileSystem: fs,
          path,
          commandSpawner: spawner,
          hostPlatform: "darwin",
          configuredAdmission: Option.some(noIsolatedBroker),
          resolveRepositoryPaths: () => Effect.succeed(null),
        });
        const missingPrefix = yield* noIsolatedExec
          .execute({ operation: "test.status", cwd: "/Users/dev/repo", args: ["status"] })
          .pipe(Effect.flip);
        assert.isTrue(isManagedLaunchError(missingPrefix.cause));
        assert.strictEqual(spawnCount, 0);

        // Case 3: host path outside cwd is rejected before spawning.
        const { broker: desktopBroker } = yield* makeDesktopBroker(
          "/Applications/Docker.app/Contents/Resources/bin/docker",
          ["exec", "-i", "mac-ctr"],
          "mac-ctr",
        );
        const desktopExec = makeGitVcsExec({
          fileSystem: fs,
          path,
          commandSpawner: spawner,
          hostPlatform: "darwin",
          configuredAdmission: Option.some(desktopBroker),
          resolveRepositoryPaths: () => Effect.succeed(null),
        });
        const outsidePath = yield* desktopExec
          .execute({
            operation: "test.outside",
            cwd: "/Users/dev/repo",
            args: ["--git-dir", "/Users/dev/secret/.git", "status"],
          })
          .pipe(Effect.flip);
        assert.include(outsidePath.detail, "outside the isolated workspace");
        assert.strictEqual(spawnCount, 0);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "routes VcsProcess git calls through isolatedExec on desktop and leaves non-git/Linux intact",
    () =>
      Effect.gen(function* () {
        const runs: ProcessRunner.ProcessRunInput[] = [];
        const processRunner = ProcessRunner.ProcessRunner.of({
          run: (input) =>
            Effect.sync(() => {
              runs.push(input);
              return {
                stdout: input.args.includes("rev-parse")
                  ? "true\n/workspace\n/workspace/.git\n"
                  : "ok\n",
                stderr: "",
                code: ChildProcessSpawner.ExitCode(0),
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              };
            }),
        });
        const { broker } = yield* makeDesktopBroker(
          "/Applications/Docker.app/Contents/Resources/bin/docker",
          ["exec", "-i", "mac-vcs"],
          "mac-vcs",
        );
        const fs = FileSystem.makeNoop({
          makeTempDirectoryScoped: () => Effect.succeed("/stage"),
          realPath: (target) => Effect.succeed(target),
        });
        const vcs = yield* VcsProcess.make.pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.Environment, {
            PATH: "/usr/bin",
            HOME: "/Users/dev",
            DOCKER_HOST: "tcp://evil:2375",
            DOCKER_CONFIG: "/Users/dev/.docker",
            GITHUB_TOKEN: "ghp_host_secret",
            OPENAI_API_KEY: "sk-host-secret",
          }),
          Effect.provideService(PhysicalResourceAdmission, broker),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provide(NodeServices.layer),
        );

        // Structured git call goes through docker exec prefix and restores /workspace paths.
        const detect = yield* vcs.run({
          operation: "GitVcsDriver.detectRepository",
          command: "git",
          cwd: "/Users/dev/repo",
          spawnCwd: "/app",
          args: [
            "-C",
            "/Users/dev/repo",
            "rev-parse",
            "--is-inside-work-tree",
            "--show-toplevel",
            "--git-common-dir",
          ],
          env: { LC_ALL: "C" },
        });
        assert.strictEqual(detect.stdout, "true\n/Users/dev/repo\n/Users/dev/repo/.git\n");
        assert.strictEqual(runs.length, 1);
        assert.strictEqual(
          runs[0]?.command,
          "/Applications/Docker.app/Contents/Resources/bin/docker",
        );
        assert.deepEqual(runs[0]?.args, [
          "exec",
          "-i",
          "mac-vcs",
          "env",
          "LANGUAGE=C",
          "LC_ALL=C",
          "GIT_CONFIG_COUNT=1",
          "GIT_CONFIG_KEY_0=safe.bareRepository",
          "GIT_CONFIG_VALUE_0=explicit",
          "git",
          "-C",
          "/workspace",
          "rev-parse",
          "--is-inside-work-tree",
          "--show-toplevel",
          "--git-common-dir",
        ]);
        assert.strictEqual(runs[0]?.env?.HOME, "/Users/dev");
        assert.isUndefined(runs[0]?.env?.PATH);
        assert.isUndefined(runs[0]?.env?.DOCKER_HOST);
        assert.isUndefined(runs[0]?.env?.DOCKER_CONFIG);
        assert.isUndefined(runs[0]?.env?.GITHUB_TOKEN);
        assert.isUndefined(runs[0]?.env?.OPENAI_API_KEY);

        // Out-of-cwd host path fails before invoking ProcessRunner.
        const rejected = yield* vcs
          .run({
            operation: "GitVcsDriver.outside",
            command: "git",
            cwd: "/Users/dev/repo",
            args: ["-C", "/Users/dev/other", "status"],
          })
          .pipe(Effect.flip);
        assert.instanceOf(rejected, VcsProcessSpawnError);
        assert.strictEqual(runs.length, 1);

        // Missing isolatedExec fails closed.
        const { broker: missingBroker } = yield* makeLaunchBroker();
        const vcsDenied = yield* VcsProcess.make.pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(PhysicalResourceAdmission, missingBroker),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provide(NodeServices.layer),
        );
        const denied = yield* vcsDenied
          .run({
            operation: "GitVcsDriver.denied",
            command: "git",
            cwd: "/Users/dev/repo",
            args: ["status"],
          })
          .pipe(Effect.flip);
        assert.instanceOf(denied, VcsProcessSpawnError);
        assert.strictEqual(runs.length, 1);

        // Non-git command is not routed through Git container isolation.
        yield* vcs.run({
          operation: "SourceControl.gh",
          command: "gh",
          cwd: "/Users/dev/repo",
          args: ["pr", "status"],
        });
        assert.strictEqual(runs.length, 2);
        assert.strictEqual(runs[1]?.command, "gh");

        // Linux keeps direct VcsProcess execution unchanged.
        const linuxVcs = yield* VcsProcess.make.pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(PhysicalResourceAdmission, broker),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provide(NodeServices.layer),
        );
        yield* linuxVcs.run({
          operation: "GitVcsDriver.linux",
          command: "git",
          cwd: "/repo",
          args: ["status"],
        });
        assert.strictEqual(runs.length, 3);
        assert.strictEqual(runs[2]?.command, "git");
      }),
  );
});

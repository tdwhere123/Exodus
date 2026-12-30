import { assert, it, describe } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { ManagedLaunchError } from "../../../../../../src/host/admission/managedLaunch.ts";
import { makeGitVcsExec } from "../../../../../../src/workspace/source-control/git/driver/core/GitVcsExec.ts";
import { makeLaunchBroker } from "../../../../../host/admission/resourceAdmission.testkit.ts";

import {
  isNonRepositoryGitStderr,
  makeGitVcsDriverCore,
  splitNullSeparatedGitStdoutPaths,
  windowsLongPathConfigEnv,
} from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriverCore.ts";
import { gitConfigEnv } from "../../../../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as ServerConfig from "../../../../../../src/platform/config/ServerConfig.ts";
import * as GitVcsDriver from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess } from "effect/process";
import {
  foreignGitEnvironment,
  initRepoWithCommit,
  layerTest,
  makeNonRepositoryHandle,
  makeSuccessfulHandle,
  makeTmpDir,
} from "../GitVcsDriverCoreHarness.ts";

const isManagedLaunchError = Schema.is(ManagedLaunchError);
const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-git-vcs-exec-test-",
});

describe("isNonRepositoryGitStderr", () => {
  it.each([
    "fatal: not a git repository (or any of the parent directories): .git",
    "fatal: not a git repository: /missing-git-directory",
    // Git 2.56+ wording for a `.git` gitfile that points at a missing directory.
    "fatal: gitfile does not point to a valid repository: /tmp/worktrees/feature/.git",
    "FATAL: GITFILE DOES NOT POINT TO A VALID REPOSITORY: /tmp/x/.git",
  ])("classifies %j as a non-repository", (stderr) => {
    assert.isTrue(isNonRepositoryGitStderr(stderr));
  });

  it.each([
    "",
    "fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree.",
    "fatal: Unable to create '/repo/.git/index.lock': File exists.",
    "fatal: invalid gitfile format: /repo/.git",
  ])("does not classify %j as a non-repository", (stderr) => {
    assert.isFalse(isNonRepositoryGitStderr(stderr));
  });
});

describe("splitNullSeparatedGitStdoutPaths", () => {
  it("drops an unterminated path from truncated NUL-separated git output", () => {
    const paths = splitNullSeparatedGitStdoutPaths({
      stdout: "complete.txt\0partial",
      stdoutTruncated: true,
    });

    assert.deepStrictEqual(paths, ["complete.txt"]);
  });
});

describe("Windows long path configuration helpers", () => {
  it("extends the per-command count when inherited and per-command casings differ", () => {
    assert.deepStrictEqual(
      windowsLongPathConfigEnv("win32", { GIT_CONFIG_COUNT: "0", git_config_count: "1" }),
      {
        GIT_CONFIG_COUNT: "2",
        git_config_count: "2",
        GIT_CONFIG_KEY_1: "core.longpaths",
        GIT_CONFIG_VALUE_1: "true",
      },
    );
  });

  it("reads only the exact count name outside Windows", () => {
    assert.deepStrictEqual(
      gitConfigEnv({ git_config_count: "3" }, "safe.bareRepository", "explicit", "linux"),
      {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "safe.bareRepository",
        GIT_CONFIG_VALUE_0: "explicit",
      },
    );
  });

  it("appends after inherited entries, parsing the count as Git does", () => {
    for (const [count, next] of [
      [undefined, 0],
      ["", 0],
      ["0", 0],
      ["-0", 0],
      ["2", 2],
      [" 2", 2],
      ["+2", 2],
      ["02", 2],
    ] as const) {
      assert.deepStrictEqual(
        windowsLongPathConfigEnv("win32", count === undefined ? {} : { GIT_CONFIG_COUNT: count }),
        {
          GIT_CONFIG_COUNT: String(next + 1),
          [`GIT_CONFIG_KEY_${next}`]: "core.longpaths",
          [`GIT_CONFIG_VALUE_${next}`]: "true",
        },
        `GIT_CONFIG_COUNT=${JSON.stringify(count)}`,
      );
    }
  });

  it("leaves a count Git would reject for Git to report", () => {
    for (const count of ["nope", "2x", "-1", "1.5", "  ", "1 "]) {
      assert.deepStrictEqual(
        windowsLongPathConfigEnv("win32", { GIT_CONFIG_COUNT: count }),
        {},
        `GIT_CONFIG_COUNT=${JSON.stringify(count)}`,
      );
    }
  });
});

describe("Git output collection", () => {
  // Git writes in arbitrary chunk sizes; one byte per chunk splits every
  // multibyte character across reads.
  const byteChunks = (text: string) =>
    Stream.fromIterable(Array.from(new TextEncoder().encode(text), (byte) => Uint8Array.of(byte)));
  const makeDriver = (output: { stdout?: string; stderr?: string }) =>
    makeGitVcsDriverCore().pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              ...makeSuccessfulHandle(""),
              stdout: byteChunks(output.stdout ?? ""),
              stderr: byteChunks(output.stderr ?? ""),
            }),
          ),
        ),
      ),
    );

  it.effect("returns the same split UTF-8 and NUL output with and without line callbacks", () =>
    Effect.gen(function* () {
      const stdout = "a\\b\0雪\nlast ";
      const stderr = "Receiving é\r\nUpdating 雪\rdone";
      const driver = yield* makeDriver({ stdout, stderr });
      const input = { operation: "test.chunkedGitOutput", cwd: "/repo", args: ["status"] };
      const expected = {
        exitCode: 0,
        stdout,
        stderr,
        stdoutTruncated: false,
        stderrTruncated: false,
      };

      assert.deepEqual(yield* driver.execute(input), expected);

      const stdoutLines: string[] = [];
      const stderrLines: string[] = [];
      const withCallbacks = yield* driver.execute({
        ...input,
        progress: {
          onStdoutLine: (line) => Effect.sync(() => void stdoutLines.push(line)),
          onStderrLine: (line) => Effect.sync(() => void stderrLines.push(line)),
        },
      });
      assert.deepEqual(withCallbacks, expected);
      assert.deepEqual(stdoutLines, ["a\\b\0雪", "last "]);
      assert.deepEqual(stderrLines, ["Receiving é", "Updating 雪", "done"]);
    }).pipe(
      Effect.provide(
        layerServerConfig.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("caps output without line callbacks", () =>
    Effect.gen(function* () {
      const driver = yield* makeDriver({ stderr: "é雪\rdone" });
      const input = {
        operation: "test.cappedGitOutput",
        cwd: "/repo",
        args: ["status"],
        maxOutputBytes: 3,
      };

      const truncated = yield* driver.execute({ ...input, appendTruncationMarker: true });
      assert.equal(truncated.stderr, "é\uFFFD");
      assert.isTrue(truncated.stderrTruncated);

      const error = yield* driver.execute(input).pipe(Effect.flip);
      assert.equal(error.outputLength, 4);
      assert.include(error.detail, "exceeded 3 bytes");
    }).pipe(
      Effect.provide(
        layerServerConfig.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});

it.effect("keeps host credentials out of Git subprocesses", () =>
  Effect.gen(function* () {
    const spawned: Array<{
      readonly env: { readonly [key: string]: unknown } | undefined;
      readonly extendEnv: boolean | undefined;
    }> = [];
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (!ChildProcess.isStandardCommand(command))
          return yield* Effect.die("expected Git command");
        if (command.args[0] === "fetch") {
          spawned.push({ env: command.options.env, extendEnv: command.options.extendEnv });
          return makeSuccessfulHandle("");
        }
        return makeNonRepositoryHandle();
      }),
    );
    const hostEnv = yield* HostProcess.Environment;
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const cwd = yield* makeTmpDir();
    yield* driver.fetchRemote({ cwd, remoteName: "origin" }).pipe(
      Effect.provideService(HostProcess.Environment, {
        ...hostEnv,
        ...foreignGitEnvironment,
      }),
    );
    assert.isNotEmpty(spawned);
    for (const spawn of spawned) {
      assert.equal(spawn.extendEnv, false);
      assert.equal(spawn.env?.LANGUAGE, "C");
      assert.equal(spawn.env?.GIT_TERMINAL_PROMPT, "0");
      for (const key of Object.keys(foreignGitEnvironment)) {
        assert.equal(spawn.env?.[key], undefined);
      }
    }
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("keeps host credentials out of Git subprocesses and their shell commands", () =>
  Effect.gen(function* () {
    const hostEnv = yield* HostProcess.Environment;
    const driver = yield* makeGitVcsDriverCore();
    const cwd = yield* makeTmpDir();
    const result = yield* driver
      .execute({
        operation: "test.printGitEnvironmentKeys",
        cwd,
        args: ["-c", "alias.exodus-test-env=!env | cut -d= -f1", "exodus-test-env"],
      })
      .pipe(
        Effect.provideService(HostProcess.Environment, {
          ...hostEnv,
          ...foreignGitEnvironment,
          EXODUS_GIT_ENV_SENTINEL: "app-fixture",
          GIT_ENV_SENTINEL: "git-fixture",
        }),
      );
    const keys = result.stdout.trim().split(/\r?\n/);
    assert.include(keys, "GIT_ENV_SENTINEL");
    for (const key of [...Object.keys(foreignGitEnvironment), "EXODUS_GIT_ENV_SENTINEL"]) {
      assert.notInclude(keys, key);
    }
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.layer(layerTest)("GitVcsDriver exec integration", (it) => {
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "kills a timed-out git command that ignores SIGTERM",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const pathService = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;
        const markerPath = pathService.join(yield* makeTmpDir(), "outlived-timeout");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const trapped = yield* Deferred.make<void>();

        const command = yield* driver
          .execute({
            operation: "GitVcsDriver.test.ignoresSigterm",
            cwd,
            args: [
              "-c",
              `alias.hang=!trap '' TERM; echo trapped; sleep 3; touch '${markerPath}'`,
              "hang",
            ],
            progress: {
              onStdoutLine: (line) =>
                line === "trapped" ? Deferred.succeed(trapped, undefined) : Effect.void,
            },
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(trapped);
        // The driver's timeout ends a command the same way: by interrupting it.
        yield* Fiber.interrupt(command);

        assert.isFalse(
          yield* fileSystem.exists(markerPath),
          "the timed-out git command kept running until it finished on its own",
        );
      }),
  );

  it.effect(
    "executes real heavy Git commands natively under admission and blocks execution on denial",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const hostPlatform = yield* HostProcess.Platform;

        const { broker: nativeBroker, requests: nativeRequests } = yield* makeLaunchBroker({
          launch: () =>
            Effect.succeed({
              status: 200,
              directory: "native-git-op",
              native: true as const,
              reason: "launching",
            }),
          confirm: () => Effect.succeed({ status: 200, reason: "running" }),
        });
        const exec = makeGitVcsExec({
          fileSystem,
          path: pathService,
          commandSpawner,
          hostPlatform,
          configuredAdmission: Option.some(nativeBroker),
          resolveRepositoryPaths: () =>
            Effect.succeed({
              gitCommonDir: pathService.join(cwd, ".git"),
              worktreeRoot: cwd,
              isAtRepositoryRoot: true,
            }),
        });

        // Heavy Git command goes through native admission and executes the real system git binary.
        const checkout = yield* exec.execute({
          operation: "GitVcsDriverTest.nativeCheckout",
          cwd,
          args: ["checkout", "-b", "native-admitted"],
        });
        assert.equal(checkout.exitCode, 0);
        assert.deepEqual(
          nativeRequests.map(({ action }) => action),
          ["reserve", "launch", "confirm", "finish"],
        );
        assert.isUndefined(nativeRequests[2]?.pid);

        // Light Git read runs directly without taking a heavy admission lease.
        const branchAfterSuccess = yield* exec.execute({
          operation: "GitVcsDriverTest.readBranch",
          cwd,
          args: ["rev-parse", "--abbrev-ref", "HEAD"],
        });
        assert.equal(branchAfterSuccess.stdout.trim(), "native-admitted");
        assert.equal(nativeRequests.length, 4);

        // Denied heavy Git command fails with ManagedLaunchError and never mutates the repository.
        const { broker: deniedBroker, requests: deniedRequests } = yield* makeLaunchBroker({
          launch: () =>
            Effect.succeed({
              status: 200,
              directory: "native-git-denied",
              native: true as const,
              reason: "launching",
            }),
          confirm: () => Effect.succeed({ status: 409, reason: "membership_unverified" }),
        });
        const deniedExec = makeGitVcsExec({
          fileSystem,
          path: pathService,
          commandSpawner,
          hostPlatform,
          configuredAdmission: Option.some(deniedBroker),
          resolveRepositoryPaths: () =>
            Effect.succeed({
              gitCommonDir: pathService.join(cwd, ".git"),
              worktreeRoot: cwd,
              isAtRepositoryRoot: true,
            }),
        });
        const denied = yield* deniedExec
          .execute({
            operation: "GitVcsDriverTest.deniedCheckout",
            cwd,
            args: ["checkout", "-b", "should-not-exist"],
          })
          .pipe(Effect.flip);
        assert.isTrue(isManagedLaunchError(denied.cause));
        assert.deepEqual(
          deniedRequests.map(({ action }) => action),
          ["reserve", "launch", "confirm", "finish"],
        );

        const branchAfterDenial = yield* exec.execute({
          operation: "GitVcsDriverTest.readBranchAfterDenial",
          cwd,
          args: ["rev-parse", "--abbrev-ref", "HEAD"],
        });
        assert.equal(branchAfterDenial.stdout.trim(), "native-admitted");
      }),
  );
});

describe("Windows long path configuration", () => {
  const readGitConfig = Effect.fn("readGitConfig")(function* (
    platform: NodeJS.Platform,
    key: string,
  ) {
    const layer = GitVcsDriver.layer.pipe(
      Layer.provide(layerServerConfig),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provide(Layer.succeed(HostProcess.Platform, platform)),
    );
    return yield* Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const cwd = yield* makeTmpDir("git-longpath-test-");
      const result = yield* driver.execute({
        operation: "GitVcsDriverTest.readGitConfig",
        cwd,
        args: ["config", "--get", key],
        env: {
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "user.name",
          GIT_CONFIG_VALUE_0: "inherited-name",
          GIT_CONFIG_KEY_1: "core.longpaths",
          GIT_CONFIG_VALUE_1: "false",
          GIT_CONFIG_KEY_2: "user.name",
          GIT_CONFIG_VALUE_2: "outside-count",
        },
      });
      return result.stdout.trim();
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

  it.effect("enables long paths for every Git command on Windows", () =>
    Effect.gen(function* () {
      assert.equal(yield* readGitConfig("win32", "core.longpaths"), "true");
      assert.equal(yield* readGitConfig("win32", "user.name"), "inherited-name");
    }),
  );
});

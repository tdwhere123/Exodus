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
  type ManagedLaunch,
} from "../../../../../src/host/admission/managedLaunch.ts";
import {
  gitCommandContext,
  isHeavyGitCommand,
  spawnGit,
} from "../../../../../src/workspace/source-control/git/admission/gitResourceAdmission.ts";
import {
  buildIsolatedGitEnvAssignments,
  mapIsolatedGitArgs,
  prepareIsolatedGitInvocation,
  restoreIsolatedGitStdout,
} from "../../../../../src/workspace/source-control/git/admission/isolatedGit.ts";
import { makeLaunchBroker } from "../../../../host/admission/resourceAdmission.testkit.ts";

const isManagedLaunchError = Schema.is(ManagedLaunchError);

it("preserves registered checkout paths across add, review and removal on both desktops", () => {
  for (const platform of ["win32", "darwin"] as const) {
    const separator = platform === "win32" ? "\\" : "/";
    const root = platform === "win32" ? "C:\\project" : "/Users/dev/project";
    const tail = ".exodus-worktrees/project/topic-0123456789abcdef";
    const checkout = root + separator + tail.replaceAll("/", separator);
    const guest = "/workspace/" + tail;
    const emptyTree = ["hash-object", "-t", "tree", "/dev/null"];
    assert.deepEqual(mapIsolatedGitArgs(emptyTree, root, undefined, platform), {
      ok: true,
      value: emptyTree,
    });
    const index = [root, ".git", "worktrees", "topic", "temp", "index"].join(separator);
    for (const action of ["add", "remove"]) {
      const args = ["worktree", action, "--", checkout];
      assert.deepEqual(mapIsolatedGitArgs(args, root, undefined, platform), {
        ok: true,
        value: ["worktree", action, "--", guest],
      });
    }
    assert.deepEqual(
      buildIsolatedGitEnvAssignments({ GIT_INDEX_FILE: index }, checkout, undefined, platform),
      { ok: true, value: ["GIT_INDEX_FILE=/workspace/.git/worktrees/topic/temp/index"] },
    );
    assert.isFalse(
      mapIsolatedGitArgs(["add", "--", root + separator + "sibling"], checkout, undefined, platform)
        .ok,
    );
    assert.equal(
      restoreIsolatedGitStdout(["rev-parse", "--show-toplevel"], guest, checkout, platform),
      checkout,
    );
  }
});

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

it("maps in-cwd host paths, rejects out-of-cwd paths, filters env, and restores container paths", () => {
  // Windows path mapping (backslashes, forward slashes, case-insensitive drive).
  const winMapped = mapIsolatedGitArgs(
    [
      "-C",
      "C:\\Users\\dev\\repo",
      "--git-dir",
      "c:/users/dev/repo/.git",
      "log",
      "--",
      "C:\\Users\\dev\\repo\\src\\index.ts",
    ],
    "C:\\Users\\dev\\repo",
    undefined,
    "win32",
  );
  assert.deepEqual(winMapped, {
    ok: true,
    value: [
      "-C",
      "/workspace",
      "--git-dir",
      "/workspace/.git",
      "log",
      "--",
      "/workspace/src/index.ts",
    ],
  });

  // macOS symlink canonical cwd mapping + free-text commit message starting with '/'.
  const macMapped = mapIsolatedGitArgs(
    ["--git-dir=/private/var/folders/ab/repo/.git", "commit", "-m", "/fix: /etc/hosts parser"],
    "/var/folders/ab/repo",
    "/private/var/folders/ab/repo",
    "darwin",
  );
  assert.deepEqual(macMapped, {
    ok: true,
    value: ["--git-dir=/workspace/.git", "commit", "-m", "/fix: /etc/hosts parser"],
  });

  // Reject out-of-cwd absolute paths, parent traversal, UNC paths, and file:// URLs.
  for (const [platform, cwd, args] of [
    ["win32", "C:\\Users\\dev\\repo", ["-C", "C:\\Users\\dev\\other", "status"]],
    ["win32", "C:\\Users\\dev\\repo", ["worktree", "add", "--", "C:\\Users\\dev\\wt", "main"]],
    ["win32", "C:\\Users\\dev\\repo", ["diff", "--", "\\\\server\\share\\secret"]],
    ["win32", "C:\\Users\\dev\\repo", ["diff", "--", "/etc/passwd"]],
    ["darwin", "/Users/dev/repo", ["--git-dir", "/Users/dev/other/.git", "status"]],
    ["darwin", "/Users/dev/repo", ["worktree", "add", "--", "../outside", "main"]],
    ["darwin", "/Users/dev/repo", ["clone", "file:///Users/dev/secret", "dest"]],
  ] as const) {
    const result = mapIsolatedGitArgs(args, cwd, undefined, platform);
    assert.isFalse(result.ok, `expected rejection for ${platform} ${JSON.stringify(args)}`);
  }

  // Env allowlist, Windows alternate separator conversion, credential drop, and path rejection.
  const winEnv = buildIsolatedGitEnvAssignments(
    {
      GIT_OPTIONAL_LOCKS: "0",
      LANGUAGE: "C",
      GIT_ASKPASS: "",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "safe.bareRepository",
      GIT_CONFIG_VALUE_0: "explicit",
      GIT_INDEX_FILE: "C:\\Users\\dev\\repo\\.git\\t3-index",
      GIT_ALTERNATE_OBJECT_DIRECTORIES:
        '"C:\\\\Users\\\\dev\\\\repo\\\\.git\\\\objects";C:\\Users\\dev\\repo\\.git\\alt',
      GITHUB_TOKEN: "ghp_secret",
      OPENAI_API_KEY: "sk-secret",
      SSH_AUTH_SOCK: "/tmp/ssh.sock",
    },
    "C:\\Users\\dev\\repo",
    undefined,
    "win32",
  );
  assert.deepEqual(winEnv, {
    ok: true,
    value: [
      "GIT_OPTIONAL_LOCKS=0",
      "LANGUAGE=C",
      "GIT_ASKPASS=",
      "GIT_TERMINAL_PROMPT=0",
      "GIT_CONFIG_COUNT=1",
      "GIT_CONFIG_KEY_0=safe.bareRepository",
      "GIT_CONFIG_VALUE_0=explicit",
      "GIT_INDEX_FILE=/workspace/.git/t3-index",
      "GIT_ALTERNATE_OBJECT_DIRECTORIES=/workspace/.git/objects:/workspace/.git/alt",
    ],
  });
  assert.isFalse(
    buildIsolatedGitEnvAssignments(
      { GIT_INDEX_FILE: "/tmp/outside-index" },
      "/Users/dev/repo",
      undefined,
      "darwin",
    ).ok,
  );
  assert.isFalse(
    buildIsolatedGitEnvAssignments(
      { GIT_ASKPASS: "/usr/bin/askpass" },
      "/Users/dev/repo",
      undefined,
      "darwin",
    ).ok,
  );

  // Restore container paths in rev-parse, worktree list, and count-objects without touching diff.
  assert.strictEqual(
    restoreIsolatedGitStdout(
      ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--git-common-dir"],
      "true\n/workspace\n/workspace/.git\n",
      "C:\\Users\\dev\\repo",
      "win32",
    ),
    "true\nC:\\Users\\dev\\repo\nC:\\Users\\dev\\repo\\.git\n",
  );
  assert.strictEqual(
    restoreIsolatedGitStdout(
      ["worktree", "list", "--porcelain", "-z"],
      "worktree /workspace\0HEAD abc\0\0worktree /workspace/.wt\0HEAD def\0\0",
      "/Users/dev/repo",
      "darwin",
    ),
    "worktree /Users/dev/repo\0HEAD abc\0\0worktree /Users/dev/repo/.wt\0HEAD def\0\0",
  );
  assert.strictEqual(
    restoreIsolatedGitStdout(
      ["--git-dir", "/Users/dev/repo/.git", "count-objects", "-v"],
      "count: 0\nalternate: /workspace/.git/objects\n",
      "/Users/dev/repo",
      "darwin",
    ),
    "count: 0\nalternate: /Users/dev/repo/.git/objects\n",
  );
  assert.strictEqual(
    restoreIsolatedGitStdout(
      ["diff", "HEAD"],
      "+WORKDIR /workspace\n",
      "/Users/dev/repo",
      "darwin",
    ),
    "+WORKDIR /workspace\n",
  );

  const invocation = prepareIsolatedGitInvocation({
    isolatedExec: { command: "/usr/local/bin/docker", args: ["exec", "-i", "cid123"] },
    hostCwd: "/Users/dev/repo",
    hostPlatform: "darwin",
    args: ["status", "--short"],
    gitEnv: { GIT_OPTIONAL_LOCKS: "0" },
  });
  assert.deepEqual(invocation, {
    ok: true,
    value: {
      command: "/usr/local/bin/docker",
      args: ["exec", "-i", "cid123", "env", "GIT_OPTIONAL_LOCKS=0", "git", "status", "--short"],
    },
  });
});

it.effect("spawns desktop isolated Git via isolatedExec prefix without resolving host git", () =>
  Effect.gen(function* () {
    const spawned: Array<{
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: { readonly [key: string]: unknown } | undefined;
      readonly extendEnv: boolean | undefined;
    }> = [];
    let confirmCalls = 0;
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        if (!ChildProcess.isStandardCommand(command)) {
          throw new Error("Expected standard command");
        }
        spawned.push({
          command: command.command,
          args: command.args.map(String),
          env: command.options.env,
          extendEnv: command.options.extendEnv,
        });
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(9001),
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
    const managed: ManagedLaunch = {
      command: () => {
        throw new Error("Linux managed.command must not be called for desktop isolatedExec");
      },
      writeScript: () => Effect.die("unused"),
      confirm: (expectedPid) =>
        Effect.sync(() => {
          assert.isUndefined(expectedPid);
          confirmCalls += 1;
        }),
      supervise: (work) => work,
      isolatedExec: {
        command: "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
        args: ["--host", "npipe:////./pipe/dockerDesktopLinuxEngine", "exec", "-i", "abc123"],
      },
    };
    const input = {
      operation: "git.status",
      cwd: "C:\\Users\\dev\\repo",
      args: ["-C", "C:\\Users\\dev\\repo", "status"],
    };
    yield* spawnGit(
      spawner,
      input,
      "win32",
      {
        PATH: "C:\\Windows\\System32",
        SystemRoot: "C:\\Windows",
        DOCKER_HOST: "tcp://evil:2375",
        DOCKER_CONFIG: "C:\\Users\\dev\\.docker",
        GITHUB_TOKEN: "ghp_host_secret",
        OPENAI_API_KEY: "sk-host-secret",
      },
      managed,
      {
        containerEnv: {
          GIT_OPTIONAL_LOCKS: "0",
          LANGUAGE: "C",
          GITHUB_TOKEN: "must-not-enter-container",
        },
      },
    );
    assert.strictEqual(spawned.length, 1);
    assert.strictEqual(
      spawned[0]?.command,
      "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
    );
    assert.deepEqual(spawned[0]?.args, [
      "--host",
      "npipe:////./pipe/dockerDesktopLinuxEngine",
      "exec",
      "-i",
      "abc123",
      "env",
      "GIT_OPTIONAL_LOCKS=0",
      "LANGUAGE=C",
      "git",
      "-C",
      "/workspace",
      "status",
    ]);
    assert.strictEqual(spawned[0]?.extendEnv, false);
    assert.strictEqual(spawned[0]?.env?.SystemRoot, "C:\\Windows");
    assert.isUndefined(spawned[0]?.env?.PATH);
    assert.isUndefined(spawned[0]?.env?.DOCKER_HOST);
    assert.isUndefined(spawned[0]?.env?.DOCKER_CONFIG);
    assert.isUndefined(spawned[0]?.env?.GITHUB_TOKEN);
    assert.isUndefined(spawned[0]?.env?.OPENAI_API_KEY);
    assert.strictEqual(confirmCalls, 1);

    // Fail closed if desktop managed launch lacks isolatedExec.
    const withoutIsolated: ManagedLaunch = {
      command: managed.command,
      writeScript: managed.writeScript,
      confirm: managed.confirm,
      supervise: managed.supervise,
    };
    const missing = yield* spawnGit(spawner, input, "darwin", {}, withoutIsolated).pipe(
      Effect.flip,
    );
    assert.isTrue(isManagedLaunchError(missing.cause));
    assert.strictEqual(spawned.length, 1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

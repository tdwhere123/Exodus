import { assert, describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import type { TerminalOpenInput } from "@exodus/contracts/workspace";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { PhysicalResourceAdmission } from "../../../../src/host/admission/resourceAdmission.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as ProjectService from "../../../../src/workspace/project/store/ProjectService.ts";
import { WorkspaceThreadRecords } from "../../../../src/workspace/project/store/workspaceThreadPorts.ts";
import * as ProjectSetupScriptRunner from "../../../../src/workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as TerminalManager from "../../../../src/workspace/terminal/Manager.ts";
import { makeLaunchBroker } from "../../../host/admission/resourceAdmission.testkit.ts";

const makeDesktopHarness = Effect.fn(function* (options: {
  readonly platform: "win32" | "darwin";
  readonly command: string;
  readonly worktreePath: string;
  readonly workspaceRoot: string;
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly omitAdmission?: boolean;
  readonly decisions?: Parameters<typeof makeLaunchBroker>[0];
}) {
  const opens: TerminalOpenInput[] = [];
  const spawned: Array<{
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env: { readonly [key: string]: unknown } | undefined;
    readonly extendEnv: boolean | undefined;
  }> = [];
  const outputLines: string[] = [];
  const { broker, requests } = yield* makeLaunchBroker(options.decisions);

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
        pid: ChildProcessSpawner.ProcessId(777),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(options.exitCode ?? 0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout:
          options.stdout !== undefined
            ? Stream.make(new TextEncoder().encode(options.stdout))
            : Stream.empty,
        stderr:
          options.stderr !== undefined
            ? Stream.make(new TextEncoder().encode(options.stderr))
            : Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );

  const terminals = Layer.mock(TerminalManager.TerminalManager)({
    open: (input) =>
      Effect.sync(() => {
        opens.push(input);
        throw new Error("Host terminal must not be opened for desktop isolated project scripts");
      }),
    getShell: () => Effect.die("unused"),
    subscribe: () => Effect.die("unused"),
    write: () => Effect.die("unused"),
    closeIdle: () => Effect.void,
    closeOnSettle: () => Effect.void,
  });

  const runner = yield* ProjectSetupScriptRunner.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        terminals,
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(WorkspaceThreadRecords)({
          getThreadShell: () => Effect.succeed(null),
        }),
        ServerSettings.layerTest(),
        NodeCrypto.layer,
        NodeServices.layer,
        FileSystem.layerNoop({
          makeTempDirectoryScoped: () => Effect.succeed("/stage"),
          realPath: (target) => Effect.succeed(target),
        }),
        options.omitAdmission ? Layer.empty : Layer.succeed(PhysicalResourceAdmission, broker),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HostProcess.Platform, options.platform),
        Layer.succeed(HostProcess.Environment, {
          PATH: "/usr/bin",
          HOME: "/Users/dev",
          SystemRoot: "C:\\Windows",
          DOCKER_HOST: "tcp://evil:2375",
          DOCKER_CONFIG: "/Users/dev/.docker",
          GITHUB_TOKEN: "ghp_secret",
          OPENAI_API_KEY: "sk-secret",
        }),
      ),
    ),
  );

  const result = yield* runner.runForThread({
    threadId: "thread-1",
    worktreePath: options.worktreePath,
    observeCompletion: {
      onOutputLine: (line) => Effect.sync(() => void outputLines.push(line)),
    },
    project: {
      id: ProjectId.make("project-1"),
      workspaceRoot: options.workspaceRoot,
      scripts: [
        {
          id: "setup",
          name: "Setup",
          command: options.command,
          icon: "configure",
          runOnWorktreeCreate: true,
        },
      ],
    },
  });

  if (result.status !== "started" || !result.completion) {
    return yield* Effect.die("setup did not start an observed run");
  }
  const completion = yield* result.completion;
  return { completion, opens, spawned, requests, lines: outputLines };
});

describe("ProjectSetupScriptRunner desktop isolated execution", () => {
  it.effect(
    "runs Windows setup scripts via isolatedExec with pwsh -NoProfile -NonInteractive -Command and streams output",
    () =>
      Effect.gen(function* () {
        const script = 'Write-Host "hello"\r\nWrite-Host \'ready\'';
        const { completion, opens, spawned, requests, lines } = yield* makeDesktopHarness({
          platform: "win32",
          command: script,
          worktreePath: "C:\\Users\\dev\\repo",
          workspaceRoot: "C:\\Users\\dev\\repo",
          stdout: "\x1b[32mhello\x1b[0m\r\nready\r\n",
          decisions: {
            launch: () =>
              Effect.succeed({
                status: 200,
                directory: "exodus-op-win",
                containerId: "win-setup-ctr",
                reason: "launching",
              }),
            confirm: () =>
              Effect.succeed({
                status: 200,
                reason: "running",
                isolatedExec: {
                  command: "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
                  args: [
                    "--host",
                    "npipe:////./pipe/dockerDesktopLinuxEngine",
                    "exec",
                    "-i",
                    "win-setup-ctr",
                  ],
                },
              }),
          },
        });

        expect(completion.exitCode).toBe(0);
        expect(opens).toEqual([]);
        expect(requests.map(({ action }) => action)).toEqual([
          "reserve",
          "launch",
          "confirm",
          "finish",
        ]);
        expect(lines).toEqual(["hello", "ready"]);
        expect(spawned).toHaveLength(1);
        expect(spawned[0]?.command).toBe(
          "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
        );
        expect(spawned[0]?.args).toEqual([
          "--host",
          "npipe:////./pipe/dockerDesktopLinuxEngine",
          "exec",
          "-i",
          "win-setup-ctr",
          "env",
          "NO_COLOR=1",
          "FORCE_COLOR=0",
          "COLORTERM=",
          "EXODUS_WORKTREE_PATH=/workspace",
          "EXODUS_PROJECT_ROOT=/workspace",
          "pwsh",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          script,
        ]);
        expect(spawned[0]?.extendEnv).toBe(false);
        expect(spawned[0]?.env?.SystemRoot).toBe("C:\\Windows");
        expect(spawned[0]?.env?.PATH).toBeUndefined();
        expect(spawned[0]?.env?.DOCKER_HOST).toBeUndefined();
        expect(spawned[0]?.env?.DOCKER_CONFIG).toBeUndefined();
        expect(spawned[0]?.env?.GITHUB_TOKEN).toBeUndefined();
        expect(spawned[0]?.env?.OPENAI_API_KEY).toBeUndefined();
      }),
  );

  it.effect(
    "runs macOS setup scripts via isolatedExec with /bin/bash -c and omits out-of-cwd project root",
    () =>
      Effect.gen(function* () {
        const { completion, opens, spawned, lines } = yield* makeDesktopHarness({
          platform: "darwin",
          command: "echo one\r\necho two",
          worktreePath: "/Users/dev/worktrees/feature",
          workspaceRoot: "/Users/dev/repo",
          stdout: "one\ntwo\n",
          decisions: {
            launch: () =>
              Effect.succeed({
                status: 200,
                directory: "exodus-op-mac",
                containerId: "mac-setup-ctr",
                reason: "launching",
              }),
            confirm: () =>
              Effect.succeed({
                status: 200,
                reason: "running",
                isolatedExec: {
                  command: "/Applications/Docker.app/Contents/Resources/bin/docker",
                  args: ["exec", "-i", "mac-setup-ctr"],
                },
              }),
          },
        });

        expect(completion.exitCode).toBe(0);
        expect(opens).toEqual([]);
        expect(lines).toEqual(["one", "two"]);
        expect(spawned).toHaveLength(1);
        expect(spawned[0]?.args).toEqual([
          "exec",
          "-i",
          "mac-setup-ctr",
          "env",
          "NO_COLOR=1",
          "FORCE_COLOR=0",
          "COLORTERM=",
          "EXODUS_WORKTREE_PATH=/workspace",
          "/bin/bash",
          "-c",
          "echo one\necho two",
        ]);
      }),
  );

  it.effect.each([
    { status: 200, code: 0, expected: 0 },
    { status: 409, code: 0, expected: null },
    { status: 409, code: 7, expected: 7 },
  ])(
    "checks drain before reporting setup success and preserves non-zero failures (exit $code, finish $status)",
    ({ status, code, expected }) =>
      Effect.gen(function* () {
        const { completion } = yield* makeDesktopHarness({
          platform: "darwin",
          command: "exit 0",
          worktreePath: "/Users/dev/repo",
          workspaceRoot: "/Users/dev/repo",
          exitCode: code,
          decisions: {
            launch: () =>
              Effect.succeed({
                status: 200,
                directory: "exodus-op-drain",
                containerId: "mac-drain-ctr",
                reason: "launching",
              }),
            confirm: () =>
              Effect.succeed({
                status: 200,
                reason: "running",
                isolatedExec: {
                  command: "/Applications/Docker.app/Contents/Resources/bin/docker",
                  args: ["exec", "-i", "mac-drain-ctr"],
                },
              }),
            finish: () =>
              Effect.succeed({
                status,
                reason: status === 200 ? "released" : "cleanup_unknown",
              }),
          },
        });
        assert.strictEqual(completion.exitCode, expected);
      }),
  );

  it.effect.each(["win32", "darwin"] as const)(
    "refuses any unprotected fallback on %s when admission is missing, containment is unavailable, or isolatedExec is missing",
    (platform) =>
      Effect.gen(function* () {
        const missingAdmission = yield* makeDesktopHarness({
          platform,
          command: "echo should-never-run",
          worktreePath: platform === "win32" ? "C:\\Users\\dev\\repo" : "/Users/dev/repo",
          workspaceRoot: platform === "win32" ? "C:\\Users\\dev\\repo" : "/Users/dev/repo",
          omitAdmission: true,
        });
        expect(missingAdmission.completion.exitCode).toBeNull();
        expect(missingAdmission.opens).toEqual([]);
        expect(missingAdmission.spawned).toEqual([]);

        const denied = yield* makeDesktopHarness({
          platform,
          command: "echo should-never-run",
          worktreePath: platform === "win32" ? "C:\\Users\\dev\\repo" : "/Users/dev/repo",
          workspaceRoot: platform === "win32" ? "C:\\Users\\dev\\repo" : "/Users/dev/repo",
          decisions: {
            launch: () => Effect.succeed({ status: 503, reason: "containment_unavailable" }),
          },
        });
        expect(denied.completion.exitCode).toBeNull();
        expect(denied.opens).toEqual([]);
        expect(denied.spawned).toEqual([]);

        const missingPrefix = yield* makeDesktopHarness({
          platform,
          command: "echo should-never-run",
          worktreePath: platform === "win32" ? "C:\\Users\\dev\\repo" : "/Users/dev/repo",
          workspaceRoot: platform === "win32" ? "C:\\Users\\dev\\repo" : "/Users/dev/repo",
        });
        expect(missingPrefix.completion.exitCode).toBeNull();
        expect(missingPrefix.opens).toEqual([]);
        expect(missingPrefix.spawned).toEqual([]);
      }),
  );
});

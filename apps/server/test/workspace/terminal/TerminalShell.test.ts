import { WorkspaceThreadRecords } from "../../../src/workspace/project/store/workspaceThreadPorts.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_TERMINAL_ID,
  TerminalCwdNotFoundError,
  retainedTerminalHistory,
  TerminalProviderInstanceNotFoundError,
  type TerminalAttachStreamEvent,
  type TerminalEvent,
  type TerminalOpenInput,
} from "@exodus/contracts/workspace";
import { ProjectId, ThreadId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import * as HostProcess from "@exodus/shared/HostProcess";
import { SpawnExecutableResolution } from "@exodus/shared/shell";
import { foreignSubprocessEnvironment } from "@exodus/shared/testing/subprocessEnvironment";
import * as NodePtyAdapter from "../../../src/workspace/terminal/NodePtyAdapter.ts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as ProcessRunner from "../../../src/platform/process/processRunner.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../../src/workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import { terminalProviderEnvironment } from "../../../src/composition/drivers/providerTerminalEnvironment.ts";
import * as TerminalManager from "../../../src/workspace/terminal/Manager.ts";
import { resolveProviderInstanceTerminalEnvironment } from "../../../src/workspace/terminal/providerInstanceEnvironment.ts";
import * as GitWorkflowService from "../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import { makePrepareTerminalLaunch } from "../../../src/workspace/files/leases/restoreMissingWorktree.ts";
import { layerNoTaskFolders } from "../../testkit/execution/ProviderTurnStartService.testkit.ts";
import { withWorkspaceLease } from "../../../src/workspace/files/leases/workspaceLease.ts";
import { terminalOutputStream } from "../../../src/workspace/terminal/OutputProtocol.ts";
import * as PtyAdapter from "@exodus/shared/PtyAdapter";
import packageJson from "../../../package.json" with { type: "json" };

vi.mock("effect/SynchronizedRef", async (importOriginal) => {
  const original = await importOriginal<typeof SynchronizedRef>();
  return { ...original, make: vi.fn(original.make) };
});

// The server omits DOM types, which include TypeScript's WebAssembly declarations.

import {
  FakePtyAdapter,
  FakePtyProcess,
  GatedPtyAdapter,
  POWERSHELL_ARGS,
  createManager,
  historyLogPath,
  layerWithHostPlatform,
  openInput,
  pathExists,
  publishPastOutputBudget,
  readFileString,
  writeFileString,
} from "./TerminalManagerHarness.ts";

it.layer(
  Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    ProcessRunner.layer.pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  ),
  { excludeTestServices: true },
)("TerminalManager", (it) => {
  it.effect("keeps a startup failure in the snapshot every later attachment receives", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      ptyAdapter.spawnFailures.push(new Error("forkpty(3) failed."));
      const startupFailure = {
        type: "snapshot",
        snapshot: {
          status: "error",
          error: expect.stringContaining("Failed to spawn PTY process"),
        },
      };
      const record = (events: TerminalAttachStreamEvent[]) => (event: TerminalAttachStreamEvent) =>
        Effect.sync(() => events.push(event));

      const creating: TerminalAttachStreamEvent[] = [];
      (yield* manager.attachStream(openInput(), record(creating)))();
      const resumed: TerminalAttachStreamEvent[] = [];
      (yield* manager.attachStream({ ...openInput(), resume: true }, record(resumed)))();
      const observed: TerminalAttachStreamEvent[] = [];
      (yield* manager.observeStream(
        { threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID },
        record(observed),
      ))();
      expect([creating, resumed, observed]).toMatchObject([
        [startupFailure],
        [startupFailure],
        [startupFailure],
      ]);

      const restarted = yield* manager.open(openInput());
      expect(restarted.status).toBe("running");
      expect(restarted).not.toHaveProperty("error");
    }),
  );

  it.effect("retries with fallback shells when preferred shell spawn fails", () =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      const missingShell =
        platform === "win32" ? "C:\\definitely\\missing-shell.exe" : "/definitely/missing-shell -l";
      const { manager, ptyAdapter } = yield* createManager(5, {
        shellResolver: () => missingShell,
      });
      ptyAdapter.spawnFailures.push(new Error("posix_spawnp failed."));

      const snapshot = yield* manager.open(openInput());

      assert.equal(snapshot.status, "running");
      expect(ptyAdapter.spawnInputs.length).toBeGreaterThanOrEqual(2);
      expect(ptyAdapter.spawnInputs[0]?.shell).toBe(
        platform === "win32" ? missingShell : "/definitely/missing-shell",
      );

      if (platform === "win32") {
        expect(
          ptyAdapter.spawnInputs.some(
            (input) =>
              input.shell === "pwsh.exe" ||
              input.shell === "powershell.exe" ||
              input.shell === "cmd.exe",
          ),
        ).toBe(true);
      } else {
        expect(
          ptyAdapter.spawnInputs
            .slice(1)
            .some((input) => input.shell !== "/definitely/missing-shell"),
        ).toBe(true);
      }
    }),
  );

  it.effect("starts an existing $SHELL whose path contains spaces before a dash", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { join } = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-shell-path-" });
      const bin = join(root, "Jane -Doe Smith", ".local", "bin");
      yield* fs.makeDirectory(bin, { recursive: true });
      yield* fs.writeFileString(join(bin, "fish"), "");
      // Temp dirs are not POSIX-absolute on Windows, so stat maps a fixed POSIX prefix onto them.
      const fixtureFs = FileSystem.FileSystem.of({
        ...fs,
        stat: (filePath) =>
          fs.stat(
            filePath.startsWith("/shell-fixture/")
              ? join(root, filePath.slice("/shell-fixture/".length))
              : filePath,
          ),
      });
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: { SHELL: "/shell-fixture/Jane -Doe Smith/.local/bin/fish -l" },
      }).pipe(
        Effect.provide(layerWithHostPlatform("darwin")),
        Effect.provideService(FileSystem.FileSystem, fixtureFs),
      );

      yield* manager.open(openInput());

      expect(ptyAdapter.spawnInputs.map((input) => input.shell)).toEqual([
        "/shell-fixture/Jane -Doe Smith/.local/bin/fish",
      ]);
    }),
  );

  it.effect("keeps missing or quoted $SHELL paths that contain spaces", () =>
    Effect.gen(function* () {
      for (const [shell, expected] of [
        ["/Users/Jane Doe/.local/bin/fish", "/Users/Jane Doe/.local/bin/fish"],
        ['"/opt/my -shell/fish" -l', "/opt/my -shell/fish"],
      ]) {
        const { manager, ptyAdapter } = yield* createManager(5, {
          env: { SHELL: shell },
        }).pipe(Effect.provide(layerWithHostPlatform("darwin")));

        yield* manager.open(openInput());

        expect(
          ptyAdapter.spawnInputs.map((input) => input.shell),
          shell,
        ).toEqual([expected]);
      }
    }),
  );

  it.effect(
    "writes completion syntax for the fallback shell instead of the configured fish shell",
    () =>
      Effect.gen(function* () {
        const env = { SHELL: "/missing/fish" };
        const { manager, ptyAdapter, baseDir } = yield* createManager(5, { env }).pipe(
          Effect.provide(layerWithHostPlatform("linux")),
        );
        ptyAdapter.spawnFailures.push(new Error("spawn fish ENOENT"));
        const written = yield* Deferred.make<void>();
        const terminals = TerminalManager.TerminalManager.of({
          ...manager,
          write: (input) =>
            manager.write(input).pipe(Effect.tap(() => Deferred.succeed(written, undefined))),
        });
        const runner = yield* ProjectSetupScriptRunner.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(TerminalManager.TerminalManager, terminals),
              Layer.mock(ProjectService.ProjectService)({}),
              Layer.mock(WorkspaceThreadRecords)({
                getThreadShell: () => Effect.succeed(null),
              }),
              ServerSettings.layerTest(),
              Layer.succeed(HostProcess.Platform, "linux"),
              Layer.succeed(HostProcess.Environment, env),
            ),
          ),
        );
        yield* runner.runForThread({
          threadId: "thread-setup-fallback",
          worktreePath: baseDir,
          project: {
            id: ProjectId.make("project-setup-fallback"),
            workspaceRoot: baseDir,
            scripts: [
              {
                id: "setup",
                name: "Setup",
                command: "echo setup-ready",
                icon: "play",
                runOnWorktreeCreate: true,
              },
            ],
          },
          observeCompletion: {},
        });
        const process = ptyAdapter.processes[0]!;
        process.emitData("\x1b[?2004h");
        yield* Deferred.await(written);
        const command = process.writes[0]!;
        expect(command).toContain('"$?"');
      }),
  );

  it.effect.each([
    { platform: "win32", shell: String.raw`C:\Program Files\Git\bin\bash.exe` },
    { platform: "linux", shell: "/opt/custom shell/bin/bash" },
  ] as const)("prefers the configured terminal shell on $platform: $shell", ({ platform, shell }) =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: { EXODUS_TERMINAL_SHELL: ` ${shell} `, SHELL: "/bin/zsh" },
      }).pipe(Effect.provide(layerWithHostPlatform(platform)));

      yield* manager.open(openInput());

      expect(ptyAdapter.spawnInputs[0]?.shell).toBe(shell);
    }),
  );

  it.effect("lets script terminals keep the default shell without changing other terminals", () =>
    Effect.gen(function* () {
      const gitBash = String.raw`C:\Program Files\Git\bin\bash.exe`;
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: { EXODUS_TERMINAL_SHELL: gitBash },
      }).pipe(Effect.provide(layerWithHostPlatform("win32")));

      yield* manager.open(openInput({ env: { EXODUS_TERMINAL_SHELL: "" } }));
      yield* manager.open(openInput({ terminalId: "interactive" }));

      expect(ptyAdapter.spawnInputs.map((input) => input.shell)).toEqual(["pwsh.exe", gitBash]);
    }),
  );

  // POSIX exec failures are asynchronous in node-pty; ConPTY has a separate readiness protocol.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "resolves configured shells and falls back from invalid paths with the real PTY adapter",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-real-shell-" });
        const nonExecutable = path.join(baseDir, "not-executable");
        yield* fs.writeFileString(nonExecutable, "#!/bin/sh\nexit 0\n");
        yield* fs.chmod(nonExecutable, 0o644);
        const ptyAdapter = yield* PtyAdapter.PtyAdapter.pipe(Effect.provide(NodePtyAdapter.layer));
        const toolsDir = path.join(baseDir, "tools");
        const customShell = path.join(toolsDir, "custom-shell");
        yield* fs.makeDirectory(toolsDir);
        yield* fs.writeFileString(customShell, "#!/bin/sh\nexec /bin/sh\n");
        yield* fs.chmod(customShell, 0o755);
        const spacedDir = path.join(baseDir, "shells ");
        const spacedShell = path.join(spacedDir, "custom-shell");
        yield* fs.makeDirectory(spacedDir);
        yield* fs.writeFileString(spacedShell, "#!/bin/sh\nexec /bin/sh\n");
        yield* fs.chmod(spacedShell, 0o755);
        for (const { shell, searchPath, cwd, expectedShell } of [
          { shell: path.join(baseDir, "missing"), searchPath: "/bin", expectedShell: "/bin/sh" },
          { shell: nonExecutable, searchPath: "/bin", expectedShell: "/bin/sh" },
          { shell: "custom-shell", searchPath: "./tools", expectedShell: customShell },
          { shell: "custom-shell", searchPath: toolsDir, expectedShell: customShell },
          { shell: "custom-shell", searchPath: '"./tools"', expectedShell: customShell },
          { shell: "custom-shell", searchPath: ":/bin", cwd: toolsDir, expectedShell: customShell },
          { shell: "custom-shell", searchPath: `${spacedDir}:/bin`, expectedShell: spacedShell },
        ] as ReadonlyArray<{
          shell: string;
          searchPath: string;
          cwd?: string;
          expectedShell: string;
        }>) {
          const spawnedShells: string[] = [];
          const manager = yield* TerminalManager.makeWithOptions({
            logsDir: path.join(baseDir, "logs"),
            ptyAdapter: {
              spawn: (input) => {
                spawnedShells.push(input.shell);
                return ptyAdapter.spawn(input);
              },
            },
            shellResolver: () => "/bin/sh",
            env: { ...process.env, EXODUS_TERMINAL_SHELL: shell, PATH: searchPath },
          });
          const snapshot = yield* manager.open(openInput({ cwd: cwd ?? baseDir }));
          expect(spawnedShells).toEqual([expectedShell]);
          expect(snapshot.status).toBe("running");
          yield* manager.close({ threadId: "thread-1" });
        }
      }),
  );

  it.effect("falls back to built-in PowerShell by absolute path on Windows", () =>
    Effect.gen(function* () {
      const ptyAdapter = new FakePtyAdapter();
      const { manager } = yield* createManager(5, {
        ptyAdapter,
        env: {
          EXODUS_TERMINAL_SHELL: "C:\\missing\\custom-shell.exe",
          ComSpec: "C:\\Windows\\System32\\cmd.exe",
          PATH: "C:\\Windows\\System32",
          SystemRoot: "C:\\Windows",
        },
      }).pipe(Effect.provide(layerWithHostPlatform("win32")));
      ptyAdapter.spawnFailures.push(
        new Error("spawn custom-shell.exe ENOENT"),
        new Error("spawn pwsh.exe ENOENT"),
      );

      yield* manager.open(openInput());

      expect(ptyAdapter.spawnInputs.map((input) => input.shell)).toEqual([
        "C:\\missing\\custom-shell.exe",
        "pwsh.exe",
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ]);
      expect(ptyAdapter.spawnInputs[1]?.args).toEqual(POWERSHELL_ARGS);
      expect(ptyAdapter.spawnInputs[2]?.args).toEqual(POWERSHELL_ARGS);
    }),
  );

  it.effect("closes an idle cmd fallback before rejecting its completion wrapper", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter, baseDir } = yield* createManager(5, {
        env: { SystemRoot: "C:\\Windows" },
        subprocessInspector: () =>
          Effect.succeed({
            hasRunningSubprocess: false,
            childCommand: null,
            processIds: [],
          }),
      }).pipe(Effect.provide(layerWithHostPlatform("win32")));
      ptyAdapter.spawnFailures.push(
        new Error("spawn pwsh ENOENT"),
        new Error("spawn WindowsPowerShell ENOENT"),
        new Error("spawn powershell ENOENT"),
      );
      const runner = yield* ProjectSetupScriptRunner.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(TerminalManager.TerminalManager, manager),
            Layer.mock(ProjectService.ProjectService)({}),
            Layer.mock(WorkspaceThreadRecords)({
              getThreadShell: () => Effect.succeed(null),
            }),
            ServerSettings.layerTest(),
          ),
        ),
      );
      const error = yield* runner
        .runForThread({
          threadId: "thread-cmd-fallback",
          worktreePath: baseDir,
          project: {
            id: ProjectId.make("project-cmd-fallback"),
            workspaceRoot: baseDir,
            scripts: [
              {
                id: "setup",
                name: "Setup",
                command: "echo setup-ready",
                icon: "play",
                runOnWorktreeCreate: true,
              },
            ],
          },
          observeCompletion: {},
        })
        .pipe(Effect.flip);

      expect(error._tag).toBe("ProjectSetupScriptUnsupportedShellError");
      expect(ptyAdapter.spawnInputs.at(-1)?.shell).toBe("C:\\Windows\\System32\\cmd.exe");
      expect(ptyAdapter.processes[0]?.writes).toEqual([]);
      expect(ptyAdapter.processes[0]?.killed).toBe(true);
    }),
  );

  it.effect("turns off fish terminal queries unless the user chose query-term", () =>
    Effect.gen(function* () {
      for (const [platform, env, runtimeEnv, expected] of [
        ["linux", {}, {}, { fish_features: "no-query-term" }],
        [
          "linux",
          { fish_features: "qmark-noglob" },
          {},
          { fish_features: "qmark-noglob,no-query-term" },
        ],
        [
          "linux",
          { fish_features: "qmark-noglob,query-term" },
          {},
          { fish_features: "qmark-noglob,query-term" },
        ],
        [
          "linux",
          { fish_features: "qmark-noglob,no-query-term" },
          {},
          { fish_features: "qmark-noglob,no-query-term" },
        ],
        [
          "linux",
          { fish_features: "query-term" },
          { fish_features: "qmark-noglob" },
          { fish_features: "qmark-noglob,no-query-term" },
        ],
        [
          "win32",
          { FISH_FEATURES: "qmark-noglob" },
          {},
          { FISH_FEATURES: "qmark-noglob,no-query-term" },
        ],
        [
          "win32",
          { Fish_Features: "qmark-noglob,query-term" },
          {},
          { Fish_Features: "qmark-noglob,query-term" },
        ],
        [
          "win32",
          { FISH_FEATURES: "qmark-noglob,no-query-term" },
          {},
          { FISH_FEATURES: "qmark-noglob,no-query-term" },
        ],
        [
          "win32",
          { Fish_Features: "query-term" },
          { fish_features: "qmark-noglob" },
          { Fish_Features: "qmark-noglob,no-query-term" },
        ],
        [
          "win32",
          { FISH_FEATURES: "no-query-term" },
          { fish_features: "qmark-noglob,query-term" },
          { FISH_FEATURES: "qmark-noglob,query-term" },
        ],
      ] as const) {
        const { manager, ptyAdapter } = yield* createManager(5, {
          env,
        }).pipe(Effect.provide(layerWithHostPlatform(platform)));
        yield* manager.open(openInput({ env: runtimeEnv }));
        const fishFeatures = Object.fromEntries(
          Object.entries(ptyAdapter.spawnInputs[0]!.env).filter(
            ([key]) => key.toLowerCase() === "fish_features",
          ),
        );
        expect.soft(fishFeatures, JSON.stringify({ platform, env, runtimeEnv })).toEqual(expected);
      }
    }),
  );

  it.effect.each([
    {
      platform: "linux",
      parentEnv: { TERM_PROGRAM: "Apple_Terminal", TERM_PROGRAM_VERSION: "455" },
      runtimeEnv: { TERM_PROGRAM: "", TERM_PROGRAM_VERSION: "custom-version" },
    },
    {
      platform: "win32",
      parentEnv: { term_program: "Apple_Terminal", Term_Program_Version: "455" },
      runtimeEnv: { Term_Program: "", term_program_version: "custom-version" },
    },
  ] as const)(
    "identifies as T3 Code unless the terminal env overrides it on $platform",
    ({ platform, parentEnv, runtimeEnv }) =>
      Effect.gen(function* () {
        const originalEnv = { ...parentEnv };
        const env = Object.freeze(parentEnv);
        const { manager, ptyAdapter } = yield* createManager(5, { env }).pipe(
          Effect.provide(layerWithHostPlatform(platform)),
        );

        yield* manager.open(openInput());
        yield* manager.open(openInput({ terminalId: "override", env: runtimeEnv }));

        expect(ptyAdapter.spawnInputs).toHaveLength(2);
        for (const [index, expected] of [
          { TERM_PROGRAM: "t3code", TERM_PROGRAM_VERSION: packageJson.version },
          { TERM_PROGRAM: "", TERM_PROGRAM_VERSION: "custom-version" },
        ].entries()) {
          const spawnEnv = ptyAdapter.spawnInputs[index]!.env;
          for (const [key, value] of Object.entries(expected)) {
            expect
              .soft(
                Object.entries(spawnEnv)
                  .filter(([candidate]) => candidate.toUpperCase() === key)
                  .map(([, entryValue]) => entryValue),
                `${index === 0 ? "default" : "override"} ${key}`,
              )
              .toEqual([value]);
          }
        }
        expect(env).toEqual(originalEnv);
      }),
  );

});

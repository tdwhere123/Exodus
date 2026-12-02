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
  it.effect("filters app runtime env variables from terminal sessions", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: {
          ...foreignSubprocessEnvironment,
          PORT: "5173",
          EXODUS_PORT: "3773",
          EXODUS_THREAD_ID: "server-thread",
          VITE_DEV_SERVER_URL: "http://localhost:5173",
          TEST_TERMINAL_KEEP: "keep-me",
          TMUX: "/tmp/tmux-1000/default,1234,0",
          TMUX_PANE: "%3",
          ZELLIJ_SESSION_NAME: "work",
          ZELLIJ_CONFIG_DIR: "/home/user/.config/zellij",
          t3code_dev_auth_token: "lowercase-host-token",
          exodus_secret: "lowercase-exodus-secret",
        },
      });
      yield* manager.open(openInput());
      yield* manager.open(
        openInput({
          terminalId: "explicit",
          env: { TMUX_PANE: "%9", EXODUS_THREAD_ID: "client-thread" },
        }),
      );
      const spawnInput = ptyAdapter.spawnInputs[0];
      expect(spawnInput).toBeDefined();
      if (!spawnInput) return;

      expect(spawnInput.env.PORT).toBeUndefined();
      expect(spawnInput.env.EXODUS_PORT).toBeUndefined();
      for (const key of Object.keys(foreignSubprocessEnvironment)) {
        expect(spawnInput.env).not.toHaveProperty(key);
      }
      expect(spawnInput.env.t3code_dev_auth_token).toBeUndefined();
      expect(spawnInput.env.exodus_secret).toBeUndefined();
      expect(spawnInput.env.EXODUS_THREAD_ID).toBe("thread-1");
      expect(ptyAdapter.spawnInputs[1]?.env.EXODUS_THREAD_ID).toBe("thread-1");
      expect(spawnInput.env.VITE_DEV_SERVER_URL).toBeUndefined();
      expect(spawnInput.env.TEST_TERMINAL_KEEP).toBe("keep-me");
      expect(spawnInput.env.TMUX).toBeUndefined();
      expect(spawnInput.env.TMUX_PANE).toBeUndefined();
      expect(spawnInput.env.ZELLIJ_SESSION_NAME).toBeUndefined();
      expect(spawnInput.env.ZELLIJ_CONFIG_DIR).toBe("/home/user/.config/zellij");
      expect(ptyAdapter.spawnInputs[1]?.env.TMUX_PANE).toBe("%9");
    }),
  );

  it.effect("strips AppImage runtime env from terminal sessions", () =>
    Effect.gen(function* () {
      const appDir = "/tmp/.mount_T3Codeabc123";
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: {
          APPIMAGE: "/home/user/T3-Code.AppImage",
          APPDIR: appDir,
          ARGV0: "/home/user/T3-Code.AppImage",
          OWD: "/home/user/project",
          PATH: `${appDir}/usr/bin:${appDir}:/usr/local/bin:/usr/bin:/bin`,
          LD_LIBRARY_PATH: `${appDir}/usr/lib:/home/user/.local/lib`,
          XDG_DATA_DIRS: `${appDir}/usr/share:/usr/local/share:/usr/share`,
          GSETTINGS_SCHEMA_DIR: `${appDir}/usr/share/glib-2.0/schemas`,
          TEST_TERMINAL_KEEP: "keep-me",
        },
      });
      yield* manager.open(openInput());
      const spawnInput = ptyAdapter.spawnInputs[0];
      expect(spawnInput).toBeDefined();
      if (!spawnInput) return;

      expect(spawnInput.env.APPIMAGE).toBeUndefined();
      expect(spawnInput.env.APPDIR).toBeUndefined();
      expect(spawnInput.env.ARGV0).toBeUndefined();
      expect(spawnInput.env.OWD).toBeUndefined();
      expect(spawnInput.env.PATH).toBe("/usr/local/bin:/usr/bin:/bin");
      expect(spawnInput.env.LD_LIBRARY_PATH).toBe("/home/user/.local/lib");
      expect(spawnInput.env.XDG_DATA_DIRS).toBe("/usr/local/share:/usr/share");
      expect(spawnInput.env.GSETTINGS_SCHEMA_DIR).toBeUndefined();
      expect(spawnInput.env.TEST_TERMINAL_KEEP).toBe("keep-me");
    }),
  );

  it.effect("resolves a provider instance environment before spawning", () =>
    Effect.gen(function* () {
      const providerInstanceId = ProviderInstanceId.make("pi_work");
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: { EXODUS_SECRET: "server-only" },
        resolveProviderInstanceEnvironment: (requestedId, env) =>
          Effect.succeed({
            ...env,
            PROVIDER_SECRET: requestedId === providerInstanceId ? "secret-value" : "wrong",
            PI_HOME: "/accounts/pi-work",
          }),
      });

      const snapshot = yield* manager.open(
        openInput({ providerInstanceId, env: { CLIENT_FLAG: "1" } }),
      );

      expect(ptyAdapter.spawnInputs[0]?.env.PROVIDER_SECRET).toBe("secret-value");
      expect(ptyAdapter.spawnInputs[0]?.env.PI_HOME).toBe("/accounts/pi-work");
      expect(ptyAdapter.spawnInputs[0]?.env.CLIENT_FLAG).toBe("1");
      expect(ptyAdapter.spawnInputs[0]?.env.EXODUS_SECRET).toBeUndefined();
      expect(snapshot).not.toHaveProperty("env");
      expect(snapshot).not.toHaveProperty("providerInstanceId");
    }),
  );

  it.effect("keeps ambient and reserved app variables out of Pi terminal spawns", () => {
    const providerInstanceId = ProviderInstanceId.make("pi_fixture");
    return Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-pi-terminal-" });
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const ambient = {
        ...foreignSubprocessEnvironment,
        EXODUS_AUTH_TOKEN: "host-auth-fixture",
        EXODUS_HOME: "/other-instance",
        PORT: "5173",
        VITE_DEV_SERVER_URL: "http://localhost:5173",
        TMUX: "host-tmux-fixture",
        TERM_PROGRAM: "host-terminal-fixture",
        PI_CODING_AGENT_DIR: "/other-agent",
        PI_CODING_AGENT_SESSION_DIR: "/other-sessions",
      };
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: ambient,
        resolveProviderInstanceEnvironment: (rawProviderInstanceId, env) =>
          resolveProviderInstanceTerminalEnvironment({
            providerEnvironment: terminalProviderEnvironment,
            serverSettings,
            path,
            baseDir,
            rawProviderInstanceId,
            env,
          }).pipe(Effect.provideService(HostProcess.Environment, ambient)),
      });
      yield* manager.open(openInput({ providerInstanceId }));
      yield* manager.open(
        openInput({
          providerInstanceId,
          terminalId: "explicit",
          env: {
            ...foreignSubprocessEnvironment,
            exodus_auth_token: "reserved-auth-fixture",
            PORT: "6543",
            VITE_DEV_SERVER_URL: "http://localhost:6543",
            TERM_PROGRAM: "explicit-terminal",
            TMUX_PANE: "%9",
            PI_CODING_AGENT_DIR: path.join(baseDir, "alternate"),
          },
        }),
      );

      expect(ptyAdapter.spawnInputs).toHaveLength(2);
      for (const [index, spawn] of ptyAdapter.spawnInputs.entries()) {
        const agentDir =
          index === 0 ? path.join(baseDir, "pi", "agent") : path.join(baseDir, "alternate");
        for (const key of [
          ...Object.keys(foreignSubprocessEnvironment),
          "EXODUS_AUTH_TOKEN",
          "exodus_auth_token",
          "EXODUS_HOME",
          "PORT",
          "VITE_DEV_SERVER_URL",
          "TMUX",
        ]) {
          expect(spawn.env).not.toHaveProperty(key);
        }
        expect(spawn.env.PI_CODING_AGENT_DIR).toBe(agentDir);
        expect(spawn.env.PI_CODING_AGENT_SESSION_DIR).toBe(path.join(agentDir, "sessions"));
      }
      expect(ptyAdapter.spawnInputs[0]?.env.TERM_PROGRAM).toBe("t3code");
      expect(ptyAdapter.spawnInputs[1]?.env.TERM_PROGRAM).toBe("explicit-terminal");
      expect(ptyAdapter.spawnInputs[1]?.env.TMUX_PANE).toBe("%9");
    }).pipe(
      Effect.provide(
        ServerSettings.layerTest({
          providerInstances: { [providerInstanceId]: { driver: PI_DRIVER_KIND, environment: [] } },
        }),
      ),
    );
  });

  it.effect("expands a provider home named in any case on Windows", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const home = yield* HostProcess.HomeDirectory;
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: { GROK_HOME: "C:\\inherited-grok" },
      });

      yield* manager.open(openInput({ env: { grok_home: "~/.grok-work" } }));

      expect(ptyAdapter.spawnInputs[0]?.env.GROK_HOME).toBe(path.join(home, ".grok-work"));
    }).pipe(Effect.provide(layerWithHostPlatform("win32"))),
  );

  it.effect("fails closed when a provider instance is missing", () =>
    Effect.gen(function* () {
      const providerInstanceId = ProviderInstanceId.make("deleted_instance");
      const { manager, ptyAdapter } = yield* createManager(5, {
        resolveProviderInstanceEnvironment: (requestedId) =>
          Effect.fail(
            new TerminalProviderInstanceNotFoundError({
              providerInstanceId: ProviderInstanceId.make(requestedId),
            }),
          ),
      });

      const error = yield* manager.open(openInput({ providerInstanceId })).pipe(Effect.flip);

      assert.deepStrictEqual(
        error,
        new TerminalProviderInstanceNotFoundError({ providerInstanceId }),
      );
      expect(ptyAdapter.spawnInputs).toHaveLength(0);
    }),
  );

  it.effect("restarts a running terminal when the resolved provider environment changes", () =>
    Effect.gen(function* () {
      const providerInstanceId = ProviderInstanceId.make("pi_work");
      let providerSecret = "first-secret";
      const { manager, ptyAdapter } = yield* createManager(5, {
        resolveProviderInstanceEnvironment: () =>
          Effect.succeed({ PROVIDER_SECRET: providerSecret }),
      });

      yield* manager.open(openInput({ providerInstanceId }));
      providerSecret = "second-secret";
      yield* manager.open(openInput({ providerInstanceId }));

      expect(ptyAdapter.processes[0]?.killed).toBe(true);
      expect(ptyAdapter.spawnInputs).toHaveLength(2);
      expect(ptyAdapter.spawnInputs[1]?.env.PROVIDER_SECRET).toBe("second-secret");
    }),
  );

});

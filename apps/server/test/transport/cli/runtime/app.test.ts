// @effect-diagnostics nodeBuiltinImport:off -- The integration fixture binds the same platform socket or named pipe as the CLI.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { DesktopAppActivationRequest } from "@exodus/contracts/host";
import { resolveDesktopAppControlAddress } from "@exodus/shared/desktopAppControl";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as TestConsole from "effect/testing/TestConsole";
import { Command, TerminalCapabilities } from "effect/cli";
import { describe, expect } from "vite-plus/test";

import { layerCliRuntime, makeCli } from "../../../../src/composition/startup/binCli.ts";
import { acquireServerOwnership } from "../../../../src/host/connection/service/serverOwnership.ts";
import * as ProcessRunner from "../../../../src/platform/process/processRunner.ts";

const decodeLogLines = Schema.decodeUnknownEffect(Schema.Array(Schema.String));

const liveProcess = Effect.acquireRelease(
  Effect.promise(async () => {
    const child = NodeChildProcess.spawn(process.execPath, ["-e", "process.stdin.resume()"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    await NodeEvents.EventEmitter.once(child, "spawn");
    return child;
  }),
  (child) =>
    Effect.promise(async () => {
      const exited = NodeEvents.EventEmitter.once(child, "exit");
      child.kill();
      await exited;
    }),
);

const acquireOwnership = (baseDir: string) =>
  acquireServerOwnership(NodePath.join(baseDir, "userdata", "server-runtime.json")).pipe(
    Effect.provide(
      Layer.mergeAll(
        ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
        NodeCrypto.layer,
        NodeServices.layer,
      ),
    ),
    Effect.provideService(HostProcess.HomeDirectory, baseDir),
    Effect.provideService(HostProcess.Environment, {}),
  );

// Node reads this variable itself, so the test must set the real process environment.
const setProcessEnv = (name: string, value: string) => {
  const previous = process.env[name];
  process.env[name] = value;
  return () => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  };
};

const runCli = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  Command.runWith(makeCli(), { version: "0.0.0" })(args).pipe(
    Effect.provide(
      Layer.mergeAll(layerCliRuntime, ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
    ),
  );

const pathExists = (path: string) =>
  Effect.promise(() =>
    NodeFSP.stat(path).then(
      () => true,
      () => false,
    ),
  );

async function startFakeDesktop(input: {
  readonly baseDir: string;
  readonly stateSubdirectory?: "userdata" | "dev";
  readonly platform: NodeJS.Platform;
  readonly userId: number | undefined;
  readonly reply?: (request: DesktopAppActivationRequest) => unknown;
}) {
  const target = resolveDesktopAppControlAddress({
    stateDir: NodePath.join(input.baseDir, input.stateSubdirectory ?? "userdata"),
    platform: input.platform,
    tempDir: NodeOS.tmpdir(),
    userId: input.userId,
    joinPath: NodePath.join,
  });
  if (target.directory !== null) {
    await NodeFSP.mkdir(target.directory, { recursive: true, mode: 0o700 });
    await NodeFSP.unlink(target.address).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  const received: DesktopAppActivationRequest[] = [];
  const server = NodeNet.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const request = JSON.parse(buffer.slice(0, newline)) as DesktopAppActivationRequest;
      received.push(request);
      const response = input.reply
        ? input.reply(request)
        : {
            version: 1,
            requestId: request.requestId,
            ok: true,
            projectId: "project-1",
            threadId: `thread-${received.length}`,
          };
      socket.end(`${JSON.stringify(response)}\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(target.address, resolve);
  });

  return {
    directory: target.directory,
    received,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (target.directory !== null) {
        await NodeFSP.unlink(target.address).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    },
  };
}

const fakeDesktop = Effect.fn(function* (
  input: Omit<Parameters<typeof startFakeDesktop>[0], "platform" | "userId">,
) {
  const platform = yield* HostProcess.Platform;
  const userId = yield* HostProcess.UserId;
  return yield* Effect.acquireRelease(
    Effect.promise(() => startFakeDesktop({ ...input, platform, userId })),
    (server) => Effect.promise(() => server.close()),
  );
});

const withTempDirectory = <A, E, R>(
  prefix: string,
  use: (root: string) => Effect.Effect<A, E, R>,
  tempDir = NodeOS.tmpdir(),
) =>
  Effect.acquireUseRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(tempDir, prefix))),
    use,
    (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
  );

describe("t3 server command safety", () => {
  it.effect("rejects unknown command words without creating a home or project", () =>
    withTempDirectory("t3-cli-unknown-", (root) =>
      Effect.gen(function* () {
        const baseDir = NodePath.join(root, "home");
        for (const word of [
          "account",
          "login",
          "clients",
          "conenct",
          "package.json",
          "C:new-project",
        ]) {
          const error = yield* runCli([word, "--base-dir", baseDir]).pipe(
            Effect.provideService(HostProcess.Platform, "linux"),
            Effect.flip,
          );
          expect(String(error)).toContain(`Unknown command "${word}"`);
          expect(yield* pathExists(word)).toBe(word === "package.json");
          expect(yield* pathExists(baseDir)).toBe(false);
        }
      }),
    ),
  );

  it.effect("does not offer auto-bootstrap in serve help, since serve never bootstraps", () =>
    Effect.gen(function* () {
      yield* runCli(["serve", "--help"]);
      const help = (yield* TestConsole.logLines).join("\n");
      expect(help).toContain("--no-browser");
      expect(help).not.toContain("--auto-bootstrap-project-from-cwd");
    }).pipe(Effect.provide(Layer.fresh(TestConsole.layer))),
  );

  it.effect("refuses manual startup over a live server before creating directories", () =>
    withTempDirectory("t3-cli-running-", (root) =>
      Effect.gen(function* () {
        const baseDir = NodePath.join(root, "home");
        const stateDir = NodePath.join(baseDir, "userdata");
        const statePath = NodePath.join(stateDir, "server-runtime.json");
        const child = yield* liveProcess;
        assert(child.pid !== undefined);
        const owner = yield* acquireOwnership(baseDir);
        yield* owner.publish({
          version: 1,
          pid: child.pid,
          port: 3773,
          origin: "http://127.0.0.1:3773",
          startedAt: "2026-10-01T00:00:00.000Z",
        });
        const record = yield* Effect.promise(() => NodeFSP.readFile(statePath, "utf8"));
        const newDirectory = NodePath.join(root, "new-project");
        const platform = yield* HostProcess.Platform;
        for (const args of [
          [],
          ["start"],
          ["."],
          ["node_modules"],
          ["C:new-project"],
          [newDirectory],
          ["start", newDirectory],
        ]) {
          const error = yield* runCli(args, { EXODUS_HOME: baseDir }).pipe(
            Effect.provideService(
              HostProcess.Platform,
              args[0] === "C:new-project" ? "win32" : platform,
            ),
            Effect.flip,
          );
          expect(String(error)).toContain("An Exodus server is already running");
          expect(yield* Effect.promise(() => NodeFSP.readFile(statePath, "utf8"))).toBe(record);
          expect(yield* pathExists(newDirectory)).toBe(false);
          expect(yield* Effect.promise(() => NodeFSP.readdir(stateDir))).toEqual(
            expect.arrayContaining(["server-runtime.json", "server-owner.sqlite"]),
          );
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );
});

describe("t3 app", () => {
  it.effect.each([
    {
      name: "non-TTY",
      env: {},
      stdinIsTerminal: false,
      stdoutIsTerminal: false,
      capabilities: { canColor: false, canAnimate: false, canPrompt: false },
      ansi: false,
    },
    {
      name: "forced-color",
      env: { FORCE_COLOR: "1" },
      stdinIsTerminal: false,
      stdoutIsTerminal: false,
      capabilities: { canColor: true, canAnimate: false, canPrompt: false },
      ansi: true,
    },
    {
      name: "TTY + TERM=dumb",
      env: { TERM: "dumb" },
      stdinIsTerminal: true,
      stdoutIsTerminal: true,
      capabilities: { canColor: false, canAnimate: false, canPrompt: false },
      ansi: false,
    },
  ] as const)(
    "reports version for $name",
    ({ env, stdinIsTerminal, stdoutIsTerminal, capabilities, ansi }) =>
      Effect.gen(function* () {
        yield* Command.runWith(makeCli(), { version: "0.0.0" })(["--version"]);
        expect(yield* TerminalCapabilities.TerminalCapabilities).toEqual(capabilities);
        const lines = yield* decodeLogLines(yield* TestConsole.logLines);
        if (ansi) {
          expect(lines.some((line) => line.includes("\u001B") && line.includes("0.0.0"))).toBe(
            true,
          );
        } else {
          expect(lines).toContain("exodus v0.0.0");
          expect(lines.some((line) => line.includes("\u001B"))).toBe(false);
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            layerCliRuntime,
            TerminalCapabilities.layer.pipe(
              Layer.provideMerge(
                Stdio.layerTest({
                  stdinIsTerminal: Effect.succeed(stdinIsTerminal),
                  stdoutIsTerminal: Effect.succeed(stdoutIsTerminal),
                }),
              ),
            ),
            Layer.fresh(TestConsole.layer),
          ),
        ),
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
      ),
  );

  it.live.each(["permissions", "owner", "symlink", "missing owner"] as const)(
    "rejects unsafe %s on the socket directory before sending",
    (unsafe) =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform === "win32") return;
        yield* withTempDirectory(
          "t3-app-unsafe-",
          (root) =>
            Effect.gen(function* () {
              yield* Effect.acquireRelease(
                Effect.sync(() => setProcessEnv("TMPDIR", root)),
                (restore) => Effect.sync(restore),
              );
              const baseDir = NodePath.join(root, ".exodus-release");
              const userId = yield* HostProcess.UserId;
              assert(userId !== undefined);
              const expectedUserId =
                unsafe === "missing owner" ? undefined : unsafe === "owner" ? userId + 1 : userId;
              const desktop = yield* fakeDesktop({ baseDir }).pipe(
                Effect.provideService(HostProcess.UserId, expectedUserId),
              );
              const directory = desktop.directory;
              assert(directory !== null);
              if (unsafe === "permissions") {
                yield* Effect.promise(() => NodeFSP.chmod(directory, 0o755));
              } else if (unsafe === "symlink") {
                const moved = NodePath.join(root, "moved");
                yield* Effect.promise(() => NodeFSP.rename(directory, moved));
                yield* Effect.promise(() => NodeFSP.symlink(moved, directory));
              }
              const result = yield* runCli(["app"]).pipe(
                Effect.provideService(HostProcess.HomeDirectory, root),
                Effect.provideService(HostProcess.UserId, expectedUserId),
                Effect.result,
              );
              expect(desktop.received).toEqual([]);
              expect(result).toMatchObject({
                _tag: "Failure",
                failure: { _tag: "DesktopAppUnreachableError" },
              });
            }).pipe(Effect.scoped),
          "/tmp",
        );
      }),
  );

  it.effect("uses EXODUS_HOME or --base-dir and sends the default or explicit path", () =>
    withTempDirectory("t3-app-command-test-", (root) =>
      Effect.gen(function* () {
        const baseDir = NodePath.join(root, "t3-home");
        const explicitPath = NodePath.join(root, "project");
        const platform = yield* HostProcess.Platform;
        const workingDirectory = yield* HostProcess.WorkingDirectory;
        const desktop = yield* fakeDesktop({ baseDir });

        yield* runCli(["app"], { EXODUS_HOME: baseDir });
        yield* runCli(["app", explicitPath, "--base-dir", baseDir]);

        expect(desktop.received.map((request) => request.workspaceRoot)).toEqual([
          workingDirectory,
          explicitPath,
        ]);
        expect(desktop.received.every((request) => request.platform === platform)).toBe(true);
      }).pipe(Effect.scoped),
    ),
  );

  it.effect("prefers the installed desktop app when a dev desktop is also running", () =>
    withTempDirectory("t3-app-preferred-test-", (root) =>
      Effect.gen(function* () {
        const baseDir = NodePath.join(root, ".exodus-release");
        const desktop = yield* fakeDesktop({ baseDir });
        const development = yield* fakeDesktop({ baseDir, stateSubdirectory: "dev" });

        yield* runCli(["app"]);

        expect(desktop.received).toHaveLength(1);
        expect(development.received).toHaveLength(0);
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, root), Effect.scoped),
    ),
  );

  it.effect("finds the dev desktop when the default desktop socket is absent", () =>
    withTempDirectory("t3-app-dev-test-", (root) =>
      Effect.gen(function* () {
        const baseDir = NodePath.join(root, ".exodus-release");
        const development = yield* fakeDesktop({ baseDir, stateSubdirectory: "dev" });

        yield* runCli(["app"]);
        yield* runCli(["app"], { EXODUS_HOME: "   " });

        expect(development.received).toHaveLength(2);
        expect(yield* pathExists(baseDir)).toBe(false);
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, root), Effect.scoped),
    ),
  );

  it.effect("never searches a dev state directory for an explicit Exodus home", () =>
    withTempDirectory("t3-app-explicit-test-", (root) =>
      Effect.gen(function* () {
        const baseDir = NodePath.join(root, ".exodus-release");
        const development = yield* fakeDesktop({ baseDir, stateSubdirectory: "dev" });

        const flagError = yield* runCli(["app", "--base-dir", baseDir]).pipe(Effect.flip);
        const envError = yield* runCli(["app"], { EXODUS_HOME: baseDir }).pipe(Effect.flip);

        expect(flagError).toMatchObject({ _tag: "DesktopAppUnreachableError" });
        expect(envError).toMatchObject({ _tag: "DesktopAppUnreachableError" });
        expect(development.received).toHaveLength(0);
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, root), Effect.scoped),
    ),
  );

  it.effect.each(["failure", "invalid"] as const)(
    "never falls back after the default desktop sends a %s response",
    (responseKind) =>
      withTempDirectory("t3-app-response-test-", (root) =>
        Effect.gen(function* () {
          const baseDir = NodePath.join(root, ".exodus-release");
          const desktop = yield* fakeDesktop({
            baseDir,
            reply: (request) =>
              responseKind === "failure"
                ? {
                    version: 1,
                    requestId: request.requestId,
                    ok: false,
                    code: "project-create-failed",
                    message: "The project path is not available.",
                  }
                : { invalid: true },
          });
          const development = yield* fakeDesktop({ baseDir, stateSubdirectory: "dev" });

          const error = yield* runCli(["app"]).pipe(Effect.flip);

          expect(desktop.received).toHaveLength(1);
          expect(development.received).toHaveLength(0);
          if (responseKind === "failure") {
            expect(error).toMatchObject({
              _tag: "DesktopAppRequestFailedError",
              code: "project-create-failed",
              requestId: desktop.received[0]?.requestId,
              workspaceRoot: yield* HostProcess.WorkingDirectory,
              message: expect.stringContaining("project-create-failed"),
              cause: {
                ok: false,
                code: "project-create-failed",
                message: "The project path is not available.",
              },
            });
          } else {
            expect(error).toMatchObject({
              _tag: "DesktopAppUnreachableError",
              cause: { message: "The desktop app response is invalid." },
            });
          }
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, root), Effect.scoped),
      ),
  );
});

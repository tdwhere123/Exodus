import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BindingId,
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import {
  preparePiTransportGuard,
  resolveLinuxArchivePiNode,
  resolveArchivePiNode,
} from "../../../src/server/protocol/transportGuard.ts";
import { PI_EXECUTION_GUARD_ENV } from "../../../src/server/protocol/transportGuardSource.ts";

const session: McpProviderSessionConfig = {
  environmentId: EnvironmentId.make("guard-fixture"),
  threadId: ThreadId.make("guard-fixture-thread"),
  providerSessionId: "guard-fixture-session",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: "http://127.0.0.1:41721/mcp",
  authorizationHeader: "Bearer only-a-fixture",
  browserToolsAvailable: false,
  execution: {
    bindingId: BindingId.make("guard-fixture-binding"),
    bindingGeneration: 1,
    runId: RunId.make("guard-fixture-run"),
    barrierEndpoint: "http://127.0.0.1:41721/mcp/execution-permit",
    barrierToken: "only-a-fixture",
  },
};

const attempt = (
  platform: NodeJS.Platform,
  credential: McpProviderSessionConfig,
  binary = "pi",
  arch: NodeJS.Architecture = "x64",
) =>
  preparePiTransportGuard({
    binary,
    bridge: "no-fixture-bridge-is-needed",
    session: credential,
    model: "deepseek/deepseek-chat",
    effort: "high",
    skillPaths: [],
  }).pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Architecture, arch),
    Effect.provide(Layer.merge(FileSystem.layerNoop({}), Path.layer)),
    Effect.scoped,
    Effect.result,
  );

it.effect("requires the bundled Pi runtime for custom paths on supported native desktops", () =>
  Effect.gen(function* () {
    for (const [platform, architecture] of [
      ["win32", "x64"],
      ["darwin", "x64"],
      ["darwin", "arm64"],
    ] as const) {
      const result = yield* attempt(platform, session, "/private/custom/pi", architecture);
      if (result._tag !== "Failure" || result.failure._tag !== "PiTransportGuardUnavailable") {
        return assert.fail("Expected PiTransportGuardUnavailable");
      }
      assert.equal(result.failure.reason, "bundled_runtime_required");
      assert.include(result.failure.message, "require the bundled Pi runtime");
      assert.include(result.failure.message, 'default ("pi" or empty) in Provider Settings');
      assert.notInclude(result.failure.message, "/private/custom/pi");
      assert.notInclude(result.failure.message, "WSL2");
      assert.isUndefined(result.failure.platform);
      assert.isUndefined(result.failure.architecture);
    }
  }),
);

it.effect("reports unsupported host targets before trying either bundled or custom Pi", () =>
  Effect.gen(function* () {
    for (const [platform, architecture] of [
      ["win32", "arm64"],
      ["darwin", "arm"],
      ["linux", "arm64"],
      ["freebsd", "x64"],
    ] as const) {
      for (const binary of ["pi", "/private/custom/pi"]) {
        const result = yield* attempt(platform, session, binary, architecture);
        if (result._tag !== "Failure" || result.failure._tag !== "PiTransportGuardUnavailable") {
          return assert.fail("Expected PiTransportGuardUnavailable");
        }
        assert.equal(result.failure.reason, "unsupported_host");
        assert.equal(result.failure.platform, platform);
        assert.equal(result.failure.architecture, architecture);
        assert.equal(
          result.failure.message,
          `Protected local Pi sessions are not available on ${platform}/${architecture}. Connect to a supported Host.`,
        );
      }
    }
  }),
);

it.effect("keeps missing Run credentials closed and separate from host or binary settings", () =>
  Effect.gen(function* () {
    const { execution: _execution, ...withoutRun } = session;
    for (const result of [
      yield* attempt("win32", withoutRun),
      yield* attempt("darwin", withoutRun),
    ]) {
      if (result._tag !== "Failure" || result.failure._tag !== "PiTransportGuardUnavailable") {
        return assert.fail("Expected PiTransportGuardUnavailable");
      }
      assert.isUndefined(result.failure.reason);
      assert.equal(
        result.failure.message,
        "Pi execution has no supported pinned guard or Run credential.",
      );
    }
  }),
);

it.effect("requires a real bundled Node executable adjacent to a Linux archive server", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-pi-archive-" });
    const server = paths.join(root, "t3");
    yield* fs.writeFileString(server, "SEA fixture");
    const missing = yield* Effect.result(resolveLinuxArchivePiNode(server));
    assert.equal(missing._tag, "Failure");
    if (missing._tag === "Failure") {
      assert.equal(missing.failure._tag, "PiBundledNodeUnavailable");
    }

    const runtime = paths.join(root, "runtime");
    const childNode = paths.join(runtime, "node");
    yield* fs.makeDirectory(runtime);
    yield* fs.makeDirectory(childNode);
    const directory = yield* Effect.result(resolveLinuxArchivePiNode(server));
    assert.equal(directory._tag, "Failure");
    yield* fs.remove(childNode, { recursive: true });
    yield* fs.writeFileString(childNode, "regular Node fixture");
    assert.equal(yield* resolveLinuxArchivePiNode(server), yield* fs.realPath(childNode));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("uses only the private node.exe for a staged Windows archive", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-win-pi-" });
    const server = path.join(dir, "t3.exe");
    const runtime = path.join(dir, "runtime");
    const staged = path.join(runtime, "node.exe");
    yield* fs.writeFileString(server, "test server");
    yield* fs.makeDirectory(runtime);
    assert.equal((yield* Effect.result(resolveArchivePiNode(server, "win32")))._tag, "Failure");
    yield* fs.writeFileString(staged, "test interpreter");
    assert.equal(yield* resolveArchivePiNode(server, "win32"), yield* fs.realPath(staged));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("rejects a resolved archive Node path outside the expected runtime", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-node-link-" });
    const server = path.join(dir, "t3");
    const runtime = path.join(dir, "runtime");
    yield* fs.writeFileString(server, "archive");
    yield* fs.makeDirectory(runtime);
    yield* fs.symlink(server, path.join(runtime, "node"));
    assert.equal((yield* Effect.result(resolveArchivePiNode(server, "linux")))._tag, "Failure");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.effect("prepares only the verified Windows conversation runtime without ambient Node", () =>
  Effect.gen(function* () {
    const root = "C:\\Exodus Test";
    const server = root + "\\t3.exe";

    const fs = FileSystem.layerNoop({
      realPath: (file) => {
        return Effect.succeed(file);
      },
      stat: () => Effect.succeed({ type: "File" } as FileSystem.File.Info),
      makeTempDirectoryScoped: () => Effect.succeed(root),
      writeFileString: () => Effect.void,
    });
    const path = yield* Path.Path;
    const windowsPath = {
      ...path,
      join: (...parts: string[]) => parts.join("\\"),
      dirname: (file: string) => file.slice(0, file.lastIndexOf("\\")),
    };
    const plan = yield* preparePiTransportGuard({
      binary: "pi",
      bridge: "bridge.ts",
      session,
      model: "test/local",
      effort: "off",
      skillPaths: [],
    }).pipe(
      Effect.provide(fs),
      Effect.provideService(Path.Path, windowsPath),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Architecture, "x64"),
      Effect.provideService(HostProcess.IsExecutable, false),
      Effect.provideService(HostProcess.ExecutablePath, server),
    );
    const launch = plan({
      args: ["--mode", "rpc"],
      env: { Node_Options: "discard", Node_Path: "discard" },
    });
    assert.equal(launch.command, server);
    assert.equal(launch.args[1], "file:///C:/Exodus%20Test/guard.mjs");
    assert.isFalse("Node_Options" in launch.env || "Node_Path" in launch.env);
  }).pipe(Effect.provide(Path.layer), Effect.scoped),
);

it.effect("uses the host interpreter and pinned guard for both macOS desktop architectures", () =>
  Effect.gen(function* () {
    for (const arch of ["x64", "arm64"] as const) {
      const plan = yield* preparePiTransportGuard({
        binary: "pi",
        bridge: "bridge.ts",
        session,
        model: "test/local",
        effort: "off",
        skillPaths: [],
      }).pipe(
        Effect.provide(
          FileSystem.layerNoop({
            realPath: (file) => Effect.succeed(file),
            makeTempDirectoryScoped: () => Effect.succeed("/test dir"),
            writeFileString: () => Effect.void,
          }),
        ),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Architecture, arch),
        Effect.provideService(HostProcess.IsExecutable, false),
        Effect.provideService(HostProcess.ExecutablePath, "/test/Exodus"),
      );
      const launch = plan({ args: ["--mode", "rpc"], env: { NODE_PATH: "discard" } });
      assert.equal(launch.command, "/test/Exodus");
      assert.deepEqual(launch.args.slice(0, 2), ["--import", "file:///test%20dir/guard.mjs"]);
      assert.isUndefined(launch.env.NODE_PATH);
    }
  }).pipe(Effect.provide(Path.layer), Effect.scoped),
);

it.effect(
  "passes only validated explicit text skill files into the desktop transport guard context",
  () =>
    Effect.gen(function* () {
      for (const [platform, arch, root, allowed, rejected] of [
        [
          "win32",
          "x64",
          "C:\\Exodus Test",
          "C:\\Exodus Skills\\guide\\SKILL.md",
          ["C:\\Exodus Skills\\dir\\", "relative.md", "\\\\server\\share\\SKILL.md"],
        ],
        [
          "darwin",
          "arm64",
          "/test dir",
          "/tmp/exodus-skills/guide.md",
          ["/tmp/exodus-skills/dir", "/tmp/exodus-skills/entry.ts", "relative.md"],
        ],
      ] as const) {
        const plan = yield* preparePiTransportGuard({
          binary: "pi",
          bridge: "bridge.ts",
          session,
          model: "test/local",
          effort: "off",
          skillPaths: [allowed, allowed, ...rejected],
        }).pipe(
          Effect.provide(
            FileSystem.layerNoop({
              realPath: (file) => Effect.succeed(file),
              makeTempDirectoryScoped: () => Effect.succeed(root),
              writeFileString: () => Effect.void,
            }),
          ),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(HostProcess.Architecture, arch),
          Effect.provideService(HostProcess.IsExecutable, false),
          Effect.provideService(HostProcess.ExecutablePath, "/test/Exodus"),
        );
        const launch = plan({ args: ["--mode", "rpc"], env: {} });
        const context = JSON.parse(launch.env[PI_EXECUTION_GUARD_ENV]!) as {
          readonly skillPaths: ReadonlyArray<string>;
        };
        assert.deepEqual(context.skillPaths, [allowed]);
      }
    }).pipe(Effect.provide(Path.layer), Effect.scoped),
);

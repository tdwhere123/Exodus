import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeURL from "node:url";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import { foreignSubprocessEnvironment } from "@exodus/shared/testing/subprocessEnvironment";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import { checkPiProviderStatus } from "../../../src/server/session/status.ts";

vi.mock("node:url", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeURL>();
  return { ...actual, fileURLToPath: vi.fn(actual.fileURLToPath) };
});

const encoder = new TextEncoder();
const decodeRpcRequest = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String, type: Schema.String })),
);
const encodeJsonLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const STARTUP_DIALOG = `${encodeJsonLine({
  type: "extension_ui_request",
  id: "ui-1",
  method: "select",
  title: "Allow project MCP server “github”?",
  options: ["Don't allow", "Allow"],
})}\n`;

function processHandle(input: {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
  /** Holds stdout and the exit back until it completes, like a CLI slow to answer. */
  readonly answered?: Effect.Effect<void>;
}) {
  const answered = input.answered ?? Effect.void;
  const bytes = (value: string | undefined) =>
    value === undefined || value.length === 0
      ? Stream.empty
      : Stream.succeed(encoder.encode(value));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(900_000_001),
    exitCode: Effect.as(answered, ChildProcessSpawner.ExitCode(input.exitCode ?? 0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.unwrap(Effect.as(answered, bytes(input.stdout))),
    stderr: bytes(input.stderr),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

function piProbeSpawner(version: string) {
  return ChildProcessSpawner.make((command) => {
    const args = ChildProcess.isStandardCommand(command) ? command.args : [];
    return Effect.succeed(
      args.includes("--version")
        ? processHandle({ stdout: `pi ${version}\n` })
        : processHandle({ stderr: "RPC startup failed", exitCode: 1 }),
    );
  });
}

const piRpcProcess = (
  inventory: unknown,
  onModelRequest: Effect.Effect<void> = Effect.void,
  state: unknown = {},
) =>
  Effect.gen(function* () {
    const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    let stdinBuffer = "";
    const stdin = Sink.forEach((chunk: Uint8Array) =>
      Effect.gen(function* () {
        stdinBuffer += new TextDecoder().decode(chunk);
        while (true) {
          const newline = stdinBuffer.indexOf("\n");
          if (newline === -1) return;
          const line = stdinBuffer.slice(0, newline);
          stdinBuffer = stdinBuffer.slice(newline + 1);
          if (line.length === 0) continue;
          const request = decodeRpcRequest(line);
          if (request.type === "get_available_models") {
            yield* onModelRequest;
            if (inventory === null) continue;
          }
          const data =
            request.type === "get_available_models"
              ? inventory
              : request.type === "get_commands"
                ? { commands: [] }
                : request.type === "get_state"
                  ? state
                  : {};
          yield* Queue.offer(
            stdout,
            encoder.encode(
              `${encodeJsonLine({ type: "response", id: request.id, command: request.type, success: true, data })}\n`,
            ),
          );
        }
      }),
    );
    return ChildProcessSpawner.makeHandle({
      ...processHandle({}),
      exitCode: Effect.never,
      isRunning: Effect.succeed(true),
      stdin,
      stdout: Stream.fromQueue(stdout),
    });
  });

/** Makes the extension-free launch exit before answering, like launch args naming an extension provider. */
const exitsWithoutExtensions = Symbol("exitsWithoutExtensions");

// Text generation lists models with --no-extensions, so its inventory can differ.
const piDiscoverySpawner = (
  inventory: unknown,
  extensionFreeInventory: unknown = inventory,
  onExtensionFreeModelRequest: Effect.Effect<void> = Effect.void,
  options: {
    readonly version?: string;
    readonly state?: unknown;
    readonly authCheck?: string | undefined;
    readonly onSpawn?: (command: ChildProcess.StandardCommand) => void;
    /** Without `--no-approve`, print a project-trust dialog and exit 0 as Pi 1.x does. */
    readonly startupDialog?: boolean;
    /** What `--no-approve` lists once project-local extensions are skipped. */
    readonly declinedProjectInventory?: unknown;
  } = {},
) =>
  Effect.succeed(
    ChildProcessSpawner.make((command) => {
      if (!ChildProcess.isStandardCommand(command)) return Effect.die("Unexpected pipeline");
      options.onSpawn?.(command);
      const [entry] = command.args;
      const args =
        typeof entry === "string" && entry.endsWith("cli.js")
          ? command.args.slice(1)
          : command.args;
      if (args.includes("--version")) {
        return Effect.succeed(processHandle({ stdout: `pi ${options.version ?? "0.84.3"}\n` }));
      }
      if (args[0] === "auth") {
        const expected = ["auth", "check", "--provider", "openai", "--json", "--no-refresh"];
        return options.authCheck === undefined || args.join(" ") !== expected.join(" ")
          ? Effect.die(`Unexpected pi ${args.join(" ")}`)
          : Effect.succeed(processHandle({ stdout: options.authCheck, exitCode: 1 }));
      }
      if (
        options.startupDialog === true &&
        !args.includes("--no-extensions") &&
        !args.includes("--no-approve")
      ) {
        return Effect.succeed(processHandle({ stdout: STARTUP_DIALOG }));
      }
      if (args.includes("--no-extensions") && extensionFreeInventory === exitsWithoutExtensions) {
        return Effect.succeed(
          processHandle({ stderr: 'Error: Unknown provider "demo".', exitCode: 1 }),
        );
      }
      return piRpcProcess(
        args.includes("--no-extensions")
          ? extensionFreeInventory
          : args.includes("--no-approve") && options.declinedProjectInventory !== undefined
            ? options.declinedProjectInventory
            : inventory,
        args.includes("--no-extensions") ? onExtensionFreeModelRequest : Effect.void,
        options.state,
      );
    }),
  );

const settings = {
  enabled: true,
  binaryPath: "pi",
  launchArgs: "",
  customModels: [],
} as const;

const BROKEN_ADVISORY = {
  status: "broken",
  message: null,
  recommendedVersion: null,
  recommendedRange: ">=1.0.0",
} as const;

describe("PiProvider", () => {
  it.effect.each(["unresolvable entry", "missing executable"])(
    "reports a bundled Pi provider error without spawning for %s",
    (failure) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped();
        vi.mocked(NodeURL.fileURLToPath).mockImplementationOnce(() => {
          if (failure === "unresolvable entry") throw new Error("unresolvable bundled Pi entry");
          return `${directory}/missing-cli.js`;
        });
        const snapshot = yield* checkPiProviderStatus(settings).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make(() => Effect.die("Pi must not spawn when resolution fails")),
          ),
        );
        assert.equal(snapshot.status, "error");
        assert.isFalse(snapshot.installed);
        assert.isNull(snapshot.version);
        assert.equal(
          snapshot.message,
          "Could not resolve the bundled Pi executable. Check the Exodus installation.",
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a version the policy rates broken as an error", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkPiProviderStatus(settings, undefined, undefined, () =>
        Effect.succeed(BROKEN_ADVISORY),
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, piProbeSpawner("0.84.2")),
      );
      assert.equal(snapshot.status, "error");
      assert.equal(snapshot.version, "0.84.2");
      assert.include(snapshot.message ?? "", "Pi 0.84.2 does not work");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps compatible Pi selectable when optional discovery fails", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, piProbeSpawner("0.84.3")),
      );
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "unknown");
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default"],
      );
      assert.include(snapshot.message ?? "", "could not refresh its models and commands");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    {
      label: "answers after 6 s",
      versionDelay: "6 seconds",
      status: "ready",
      version: "0.84.3",
      message: "could not refresh its models and commands",
      probesAfterVersion: true,
    },
    {
      label: "never answers",
      versionDelay: "Infinity",
      status: "error",
      version: null,
      message: "Pi CLI is installed but timed out while running `pi --version`.",
      probesAfterVersion: false,
    },
  ] as const)("gives `pi --version` 10 s when it $label", (row) =>
    Effect.gen(function* () {
      const spawned: Array<string> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        const args = ChildProcess.isStandardCommand(command) ? command.args : [];
        spawned.push(args.join(" "));
        return Effect.succeed(
          args.includes("--version")
            ? processHandle({ stdout: "pi 0.84.3\n", answered: Effect.sleep(row.versionDelay) })
            : processHandle({ stderr: "RPC startup failed", exitCode: 1 }),
        );
      });
      const fiber = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.forkChild,
      );
      yield* TestClock.adjust("10 seconds");
      const snapshot = yield* Fiber.join(fiber);
      assert.equal(snapshot.status, row.status);
      assert.equal(snapshot.version, row.version);
      assert.include(snapshot.message ?? "", row.message);
      assert.equal(spawned.length > 1, row.probesAfterVersion);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { environment: {}, agentDir: "~/.exodus/pi/agent" },
    {
      environment: { PI_CODING_AGENT_DIR: "/tmp/exodus-home/pi/agent" },
      agentDir: "/tmp/exodus-home/pi/agent",
    },
  ])("reports unauthenticated inventory and points to $agentDir", ({ environment, agentDir }) =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner({ models: [] });
      const snapshot = yield* checkPiProviderStatus(settings, environment).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      assert.equal(snapshot.status, "warning");
      assert.equal(snapshot.auth.status, "unauthenticated");
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default"],
      );
      assert.include(snapshot.message ?? "", `PI_CODING_AGENT_DIR=${agentDir} pi`);
      assert.include(snapshot.message ?? "", "/login");
      assert.notInclude(snapshot.message ?? "", "~/.pi/agent");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    {
      label: "a pinned model without credentials",
      kind: "credentials_missing" as const,
      reason: "Credentials missing.",
      version: "1.4.0",
      activeModel: { provider: "openai", id: "gpt-5" },
      authCheck: '{"status":"not_ready","provider":"openai","reason":"credentials_not_configured"}',
      agentDir: "/tmp/exodus home/pi/agent",
      message:
        "Pi default (openai/gpt-5) has no credentials configured for openai. Choose another model, run `PI_CODING_AGENT_DIR='/tmp/exodus home/pi/agent' pi` in a terminal and use /login",
    },
    {
      label: "a pinned model with a runtime --api-key",
      kind: "no_models" as const,
      reason: "No available models.",
      version: "1.4.0",
      launchArgs: "--provider openai --model gpt-5 --api-key fake-key",
      activeModel: { provider: "openai", id: "gpt-5" },
      authCheck: undefined,
      message: "Pi default (openai/gpt-5) uses openai, which has no available models in Pi.",
    },
    {
      label: "a pinned model whose provider auth check cannot find",
      kind: "no_models" as const,
      reason: "No available models.",
      version: "1.4.0",
      activeModel: { provider: "openai", id: "gpt-5" },
      authCheck: '{"status":"not_ready","provider":"openai","reason":"provider_not_found"}',
      message: "Pi default (openai/gpt-5) uses openai, which has no available models in Pi.",
    },
    {
      label: "an uncatalogued model id of a provider with credentials",
      version: "1.4.0",
      activeModel: { provider: "anthropic", id: "claude-next" },
      authCheck: undefined,
      message: undefined,
    },
    {
      label: "an extension model Pi lists as available",
      version: "1.4.0",
      activeModel: { provider: "router", id: "auto" },
      authCheck: undefined,
      message: undefined,
    },
  ])("diagnoses Pi's active model readiness for $label", (row) =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner(
        {
          models: [
            { provider: "anthropic", id: "claude-sonnet-4" },
            { provider: "router", id: "auto" },
          ],
        },
        undefined,
        Effect.void,
        { version: row.version, state: { model: row.activeModel }, authCheck: row.authCheck },
      );
      const snapshot = yield* checkPiProviderStatus(
        {
          ...settings,
          launchArgs: row.launchArgs ?? "",
        },
        { PI_CODING_AGENT_DIR: row.agentDir },
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Architecture, "x64"),
      );
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "authenticated");
      assert.deepEqual(snapshot.subProviders, [
        { name: "anthropic" },
        { name: "router" },
        ...(row.reason
          ? [{ name: "openai", unavailableKind: row.kind, unavailableReason: row.reason }]
          : []),
      ]);
      if (row.message === undefined) assert.isUndefined(snapshot.message);
      else assert.include(snapshot.message ?? "", row.message);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("isolates version, catalog, and auth probes from ambient host credentials", () =>
    Effect.gen(function* () {
      const launches: ChildProcess.StandardCommand[] = [];
      const spawner = yield* piDiscoverySpawner(
        { models: [{ provider: "anthropic", id: "claude-sonnet-4" }] },
        undefined,
        Effect.void,
        {
          version: "1.4.0",
          state: { model: { provider: "openai", id: "gpt-5" } },
          authCheck:
            '{"status":"not_ready","provider":"openai","reason":"credentials_not_configured"}',
          onSpawn: (launch) => launches.push(launch),
        },
      );
      yield* checkPiProviderStatus(settings, {
        ...foreignSubprocessEnvironment,
        PATH: "/fixture/bin",
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      assert.isTrue(launches.some(({ args }) => args.includes("--version")));
      assert.isTrue(launches.some(({ args }) => args.includes("--mode")));
      assert.isTrue(launches.some(({ args }) => args[1] === "auth"));
      for (const { command, args, options } of launches) {
        assert.equal(command, process.execPath);
        assert.match(String(args[0] ?? ""), /[/\\]dist[/\\]bundle[/\\]cli\.js$/);
        assert.isFalse(options.extendEnv);
        assert.deepEqual(options.env, { PATH: "/fixture/bin", MISE_OFFLINE: "1" });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("uses the Electron executable and Node-mode environment for every bundled probe", () =>
    Effect.gen(function* () {
      const launches: ChildProcess.StandardCommand[] = [];
      const execPath = "/fixture/Exodus";
      const spawner = yield* piDiscoverySpawner(
        { models: [{ provider: "xai", id: "grok-4.3" }] },
        undefined,
        Effect.void,
        {
          state: { model: { provider: "openai", id: "gpt-5" } },
          authCheck: '{"reason":"credentials_not_configured"}',
          onSpawn: (launch) => launches.push(launch),
        },
      );
      const runStatus = (binaryPath: string) =>
        checkPiProviderStatus({ ...settings, binaryPath }, { PATH: "" }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.ExecutablePath, execPath),
        );

      yield* Effect.acquireUseRelease(
        Effect.sync(() =>
          vi.stubGlobal(
            "process",
            Object.create(process, {
              versions: { value: { ...process.versions, electron: "44.10.1" } },
            }),
          ),
        ),
        () =>
          Effect.gen(function* () {
            yield* runStatus("pi");
            assert.isTrue(launches.some(({ args }) => args.includes("--version")));
            assert.isTrue(launches.some(({ args }) => args.includes("--mode")));
            assert.isTrue(launches.some(({ args }) => args[1] === "auth"));
            for (const launch of launches.splice(0)) {
              assert.equal(launch.command, execPath);
              assert.equal(launch.options.env?.ELECTRON_RUN_AS_NODE, "1");
            }

            yield* runStatus("/fixture/custom-pi");
            assert.isTrue(launches.some(({ args }) => args[0] === "auth"));
            for (const launch of launches) {
              assert.equal(launch.command, "/fixture/custom-pi");
              assert.isUndefined(launch.options.env?.ELECTRON_RUN_AS_NODE);
            }
          }),
        () => Effect.sync(() => vi.unstubAllGlobals()),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("marks models that only load with Pi extensions as unusable for text generation", () =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner(
        {
          models: [
            { provider: "anthropic", id: "claude-sonnet-4" },
            { provider: "demo", id: "demo-model" },
          ],
        },
        { models: [{ provider: "anthropic", id: "claude-sonnet-4" }] },
      );
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      assert.deepEqual(
        snapshot.models.map((model) => [model.slug, model.supportsTextGeneration]),
        [
          ["default", undefined],
          ["anthropic/claude-sonnet-4", undefined],
          ["demo/demo-model", false],
        ],
      );
      assert.equal(snapshot.supportsTextGeneration, undefined);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { label: "exits before answering", extensionFreeInventory: exitsWithoutExtensions },
    { label: "lists no models", extensionFreeInventory: { models: [] } },
  ])("makes Pi unusable for text generation when Pi without extensions $label", (row) =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner(
        { models: [{ provider: "demo", id: "extension-model" }] },
        row.extensionFreeInventory,
      );
      const snapshot = yield* checkPiProviderStatus({
        ...settings,
        launchArgs: "--provider demo --model extension-model",
        customModels: ["local/custom-alias"],
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "authenticated");
      // Pi default and custom models still run in chat, so the picker keeps them.
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default", "demo/extension-model", "local/custom-alias"],
      );
      assert.equal(snapshot.supportsTextGeneration, false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("shows the Windows conversation tier in the actual provider settings snapshot", () =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner({
        models: [{ provider: "demo", id: "demo-model" }],
      });
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Architecture, "x64"),
      );
      assert.include(snapshot.message ?? "", "Native Windows supports protected chat");
      assert.include(
        snapshot.message ?? "",
        "managed file reads, directory listings, local search, authorized edits and writes, and native PowerShell commands with explicit Run authorization",
      );
      assert.include(snapshot.message ?? "", "authorized text skills");
      assert.include(
        snapshot.message ?? "",
        "Worker dispatch and extension requests remain subject to Host admission.",
      );
      assert.include(
        snapshot.message ?? "",
        "Executable Pi packages and custom Pi extensions are unavailable.",
      );
      assert.include(snapshot.message ?? "", "Select a WSL2 environment explicitly");
      assert.notInclude(snapshot.message ?? "", "Docker");
      assert.notInclude(snapshot.message ?? "", "container");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["arm64", "x64"] as const)(
    "describes unavailable capabilities in the native macOS %s conversation tier",
    (architecture) =>
      Effect.gen(function* () {
        const spawner = yield* piDiscoverySpawner({
          models: [{ provider: "demo", id: "demo-model" }],
        });
        const snapshot = yield* checkPiProviderStatus(settings).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.Architecture, architecture),
        );
        assert.include(snapshot.message ?? "", "Native macOS supports protected chat");
        assert.include(
          snapshot.message ?? "",
          "managed file reads, directory listings, local search, authorized edits and writes, and native Bash commands with explicit Run authorization",
        );
        assert.include(snapshot.message ?? "", "authorized text skills");
        assert.include(
          snapshot.message ?? "",
          "Worker dispatch and extension requests remain subject to Host admission.",
        );
        assert.include(
          snapshot.message ?? "",
          "Executable Pi packages and custom Pi extensions are unavailable.",
        );
        assert.notInclude(snapshot.message ?? "", "Docker");
        assert.notInclude(snapshot.message ?? "", "container");
        assert.notInclude(snapshot.message ?? "", "WSL2");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["arm64", "x64"] as const)(
    "keeps model diagnostics alongside macOS %s capability guidance",
    (architecture) =>
      Effect.gen(function* () {
        const spawner = yield* piDiscoverySpawner(
          { models: [{ provider: "anthropic", id: "claude-sonnet-4" }] },
          undefined,
          Effect.void,
          {
            version: "1.4.0",
            state: { model: { provider: "openai", id: "gpt-5" } },
            authCheck: '{"status":"not_ready","provider":"openai","reason":"provider_not_found"}',
          },
        );
        const snapshot = yield* checkPiProviderStatus(settings).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.Architecture, architecture),
        );
        assert.equal(snapshot.status, "ready");
        assert.include(
          snapshot.message ?? "",
          "Pi default (openai/gpt-5) uses openai, which has no available models in Pi.",
        );
        assert.include(snapshot.message ?? "", "Native macOS supports protected chat");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves normal discovery when the extension-free model listing times out", () =>
    Effect.gen(function* () {
      const modelRequested = yield* Deferred.make<void>();
      const spawner = yield* piDiscoverySpawner(
        { models: [{ provider: "demo", id: "demo-model" }] },
        null,
        Deferred.succeed(modelRequested, undefined).pipe(Effect.asVoid),
      );
      const fiber = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.forkChild,
      );
      yield* Deferred.await(modelRequested);
      yield* TestClock.adjust("5 seconds");
      const snapshot = yield* Fiber.join(fiber);
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "authenticated");
      assert.deepEqual(
        snapshot.models.map((model) => [model.slug, model.supportsTextGeneration]),
        [
          ["default", undefined],
          ["demo/demo-model", undefined],
        ],
      );
      assert.equal(snapshot.supportsTextGeneration, undefined);
      assert.include(
        snapshot.slashCommands.map((command) => command.name),
        "compact",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("advertises a model's service tiers beside its thinking levels", () =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner({
        models: [
          {
            provider: "columbia-codex",
            id: "gpt-6.1-sol",
            reasoning: true,
            serviceTiers: [
              { id: "priority", name: "Fast", description: "2x speed, increased usage" },
              { id: "ultrafast", name: "Ultrafast" },
            ],
          },
          { provider: "anthropic", id: "claude-sonnet-4", reasoning: true },
        ],
      });
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const descriptors = (slug: string) =>
        snapshot.models.find((model) => model.slug === slug)?.capabilities?.optionDescriptors ?? [];
      assert.deepEqual(
        descriptors("columbia-codex/gpt-6.1-sol").map((descriptor) => descriptor.id),
        ["thinking", "serviceTier"],
      );
      assert.deepEqual(descriptors("columbia-codex/gpt-6.1-sol")[1], {
        id: "serviceTier",
        label: "Service Tier",
        type: "select",
        options: [
          { id: "default", label: "Standard", isDefault: true },
          { id: "priority", label: "Fast", description: "2x speed, increased usage" },
          { id: "ultrafast", label: "Ultrafast" },
        ],
        currentValue: "default",
      });
      assert.deepEqual(
        descriptors("anthropic/claude-sonnet-4").map((descriptor) => descriptor.id),
        ["thinking"],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { launchArgs: "", startupDialog: true, models: ["default", "anthropic/claude-opus"] },
    { launchArgs: "--approve", startupDialog: true, models: ["default"] },
    {
      launchArgs: "",
      startupDialog: false,
      models: ["default", "anthropic/claude-opus", "project/local-model"],
    },
  ])(
    "keeps project trust unless a startup dialog blocks discovery (dialog: $startupDialog, launch args '$launchArgs')",
    (row) =>
      Effect.gen(function* () {
        const spawner = yield* piDiscoverySpawner(
          {
            models: [
              { provider: "anthropic", id: "claude-opus" },
              { provider: "project", id: "local-model" },
            ],
          },
          undefined,
          undefined,
          {
            startupDialog: row.startupDialog,
            declinedProjectInventory: { models: [{ provider: "anthropic", id: "claude-opus" }] },
          },
        );
        const snapshot = yield* checkPiProviderStatus({
          ...settings,
          launchArgs: row.launchArgs,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        assert.deepEqual(
          snapshot.models.map((model) => model.slug),
          row.models,
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  // regression: #18498 a malformed model inventory must not restore stale Pi models
  it.effect.each([
    ["missing models", {}],
    ["missing model id", { models: [{ provider: "anthropic" }] }],
    [
      "mixed valid and invalid models",
      { models: [{ provider: "anthropic", id: "claude-sonnet-4" }, { provider: "openrouter" }] },
    ],
  ] as const)("reports unknown authentication when Pi discovery returns %s", (_label, inventory) =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner(inventory);
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "unknown");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["x64", "arm64"] as const)("reports Pi login availability on Windows/%s", (arch) =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner({ models: [] });
      const snapshot = yield* checkPiProviderStatus(settings, {}).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const powerShell = `$env:PI_CODING_AGENT_DIR="$HOME\\.exodus\\pi\\agent"; pi`;
      if (arch === "x64") {
        assert.include(snapshot.message ?? "", powerShell);
      } else {
        assert.equal(snapshot.status, "error");
        assert.include(snapshot.message ?? "", "win32/arm64");
        assert.notInclude(snapshot.message ?? "", powerShell);
      }
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, arch),
        ),
      ),
    ),
  );
});

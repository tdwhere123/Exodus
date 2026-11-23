import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { PiAdapterV2Driver } from "@t3tools/provider-pi/server";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import pins from "../../../../../pins.json" with { type: "json" };
import { startLocalModelEndpoint, type ModelReply } from "./localModelEndpoint.ts";

const artifact = pins.pi.artifacts["linux-x64"];
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const piTestExecutable = process.env.EXODUS_TEST_PI_EXECUTABLE || artifact.executablePath;

export const piTestServices = Layer.mergeAll(
  NodeServices.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
);

export const makePiTestHarness = Effect.fn("PiTestHarness.make")(function* (
  options: {
    readonly replies?: ReadonlyArray<ModelReply>;
    readonly extensionSource?: string;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-pi-test-" });
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(root, "sessions");
  for (const directory of [home, cwd, agentDir, sessionDir]) {
    yield* fs.makeDirectory(directory);
  }
  // Start Pi with an allowlisted environment so no provider credentials or host Pi config carry over.
  const environment = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_STATE_HOME: path.join(home, "state"),
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
  };
  const executable = yield* fs.readFile(piTestExecutable);
  const digest = Buffer.from(
    yield* Effect.promise(() => crypto.subtle.digest("SHA-256", executable)),
  ).toString("hex");
  if (digest !== artifact.sha256) {
    return yield* Effect.die(new Error(`Pi executable SHA-256 mismatch: ${digest}`));
  }
  const version = yield* spawner.string(
    ChildProcess.make(piTestExecutable, ["--version"], { cwd, env: environment, extendEnv: false }),
  );
  if (version.trim() !== pins.pi.version) {
    return yield* Effect.die(new Error(`Expected Pi ${pins.pi.version}, got ${version.trim()}`));
  }
  const endpoint = yield* Effect.acquireDisposable(
    Effect.promise(() => startLocalModelEndpoint(...(options.replies ?? []))),
  );
  const modelProvider = "local-contract";
  const apiKey = "fixture-only";
  const model = "deliberate";
  const models = [
    { id: "baseline", contextWindow: 32_768 },
    { id: model, contextWindow: 65_536, reasoning: true },
  ];
  yield* fs.writeFileString(
    path.join(agentDir, "models.json"),
    encodeJson({
      providers: {
        [modelProvider]: {
          baseUrl: endpoint.baseUrl,
          apiKey,
          api: "openai-completions",
          compat: { supportsReasoningEffort: true, thinkingFormat: "openai" },
          models,
        },
      },
    }),
  );
  const extension = path.join(root, "contract-tools.ts");
  if (options.extensionSource !== undefined) {
    yield* fs.writeFileString(extension, options.extensionSource);
  }
  const instanceId = ProviderInstanceId.make("pi-local-contract");
  const host = yield* Layer.build(TestProviderHost.layer({ cwd, runBackgroundWork: false }));
  const launches: Array<{ command: ChildProcess.Command; pid: number }> = [];
  const recordingSpawner = ChildProcessSpawner.make((command) =>
    spawner
      .spawn(command)
      .pipe(
        Effect.tap((child) =>
          Effect.sync(() => launches.push({ command, pid: Number(child.pid) })),
        ),
      ),
  );
  const adapter = yield* PiAdapterV2Driver.create({
    instanceId,
    displayName: "Local Pi",
    environment: [],
    enabled: true,
    config: {
      ...PiAdapterV2Driver.defaultConfig(),
      binaryPath: piTestExecutable,
      launchArgs: [
        "--offline --no-context-files --no-extensions --no-skills --no-prompt-templates --no-themes",
        `--provider ${modelProvider} --model baseline`,
        ...(options.extensionSource === undefined ? [] : [`--extension ${encodeJson(extension)}`]),
      ].join(" "),
    },
  }).pipe(
    Effect.provide(host),
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recordingSpawner),
  );

  return {
    adapter,
    cwd,
    home,
    agentDir,
    sessionDir,
    endpoint,
    instanceId,
    model: `${modelProvider}/${model}`,
    apiKey,
    launches,
  };
});

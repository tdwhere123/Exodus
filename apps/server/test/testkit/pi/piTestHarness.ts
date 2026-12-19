import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { runtimePorts } from "../provider/ProviderMcpCredentials.testkit.ts";
import { ResourceTrackerPort } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import { resolvePinnedPiExecutable } from "@exodus/provider-pi/testkit";
import * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import * as TestProviderHost from "@exodus/provider-testing/TestProviderHost";
import * as HostProcess from "@exodus/shared/HostProcess";
import { AGENT_THREAD_ENV } from "@exodus/shared/host/env";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import pins from "../../../../../pins.json" with { type: "json" };
import { BUILT_IN_DRIVERS } from "../../../src/composition/drivers/providerBuiltInDrivers.ts";
import { startLocalModelEndpoint, type ModelReply } from "../model/localModelEndpoint.ts";

type PiArtifact = (typeof pins.pi.artifacts)[keyof typeof pins.pi.artifacts];
const hostPlatform = Effect.runSync(HostProcess.Platform);
const hostArchitecture = Effect.runSync(HostProcess.Architecture);
const artifactKey = `${hostPlatform}-${hostArchitecture}` as keyof typeof pins.pi.artifacts;
// Desktop Darwin uses exactly the same npm JS entry and chunk digests as the Linux pin.
const bridgeOnlyDarwin =
  hostPlatform === "darwin" && (hostArchitecture === "arm64" || hostArchitecture === "x64");
const piTestArtifact: PiArtifact | undefined = bridgeOnlyDarwin
  ? pins.pi.artifacts["linux-x64"]
  : pins.pi.artifacts[artifactKey];
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const explicitPiTestExecutable = HostProcess.Environment.defaultValue().EXODUS_TEST_PI_EXECUTABLE;
export const piTestExecutable =
  explicitPiTestExecutable || Effect.runSync(resolvePinnedPiExecutable);

export const requirePinnedPiExecutable = (exists: (path: string) => boolean): void => {
  if (!exists(piTestExecutable)) {
    throw new Error(`Pinned Pi ${pins.pi.version} is not installed at ${piTestExecutable}.`);
  }
};

export const piTestServices = Layer.mergeAll(
  NodeServices.layer,
  IdAllocator.layer,
  runtimePorts,
  ProviderLatestVersions.layer,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected HTTP")),
  ),
);

export const makePiTestHarness = Effect.fn("PiTestHarness.make")(function* (
  options: {
    readonly replies?: ReadonlyArray<ModelReply>;
    readonly bundledDefaults?: boolean;
    readonly extensionSource?: string;
    readonly modelOptions?: Readonly<Record<string, unknown>>;
    readonly codexBaseUrl?: string;
    readonly anthropicFederation?: boolean;
    readonly anthropicThreads?: boolean;
    readonly azureEndpoint?: boolean;
    readonly googleEndpoint?: {
      readonly baseUrlPath: string;
      readonly vertexAi?: boolean;
    };
    readonly contextFiles?: boolean;
    readonly discoverSkills?: boolean;
    readonly trackLocalPiRoot?: ResourceTrackerPort["Service"]["trackLocalPiRoot"];
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = yield* fs.makeTempDirectoryScoped({ directory: "/tmp", prefix: "exodus-pi-test-" });
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(root, "sessions");
  for (const directory of [home, cwd, agentDir, sessionDir]) {
    yield* fs.makeDirectory(directory);
  }
  const identityTokenPath = path.join(root, "identity-token");
  if (options.anthropicFederation) {
    yield* fs.writeFileString(identityTokenPath, "fixture.identity.token");
  }
  const endpoint = yield* Effect.acquireDisposable(
    Effect.promise(() => startLocalModelEndpoint(...(options.replies ?? []))),
  );
  // Start Pi with an allowlisted environment so no provider credentials or host Pi config carry over.
  const environment = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_STATE_HOME: path.join(home, "state"),
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PATH: [path.dirname(yield* HostProcess.ExecutablePath), "/usr/bin", "/bin"].join(":"),
    ...(options.anthropicFederation
      ? {
          ANTHROPIC_FEDERATION_RULE_ID: "fixture-rule",
          ANTHROPIC_ORGANIZATION_ID: "fixture-org",
          ANTHROPIC_IDENTITY_TOKEN_FILE: identityTokenPath,
        }
      : {}),
    ...(options.azureEndpoint
      ? {
          AZURE_OPENAI_BASE_URL: new URL("/openai/v1", endpoint.baseUrl).toString(),
          AZURE_OPENAI_API_KEY: "fixture-azure-key",
        }
      : {}),
    ...(options.googleEndpoint?.vertexAi ? { GOOGLE_GENAI_USE_VERTEXAI: "true" } : {}),
  };
  if (piTestArtifact === undefined) {
    return yield* Effect.die(
      new Error(`No pinned Pi artifact for ${hostPlatform}-${hostArchitecture}.`),
    );
  }
  const executable = yield* fs.readFile(piTestExecutable);
  const digest = Buffer.from(
    yield* Effect.promise(() => crypto.subtle.digest("SHA-256", executable)),
  ).toString("hex");
  if (digest !== piTestArtifact.sha256) {
    return yield* Effect.die(new Error(`Pi executable SHA-256 mismatch: ${digest}`));
  }
  const version = yield* spawner.string(
    ChildProcess.make(piTestExecutable, ["--version"], { cwd, env: environment, extendEnv: false }),
  );
  if (version.trim() !== pins.pi.version) {
    return yield* Effect.die(new Error(`Expected Pi ${pins.pi.version}, got ${version.trim()}`));
  }
  const modelProvider = options.anthropicFederation
    ? "anthropic"
    : options.azureEndpoint
      ? "azure"
      : options.googleEndpoint !== undefined
        ? "google"
        : "local-contract";
  const apiKey =
    options.codexBaseUrl === undefined
      ? "fixture-only"
      : `fixture.${Buffer.from(encodeJson({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64")}.fixture`;
  const model = options.azureEndpoint
    ? "deepseek-v4-pro"
    : options.googleEndpoint !== undefined
      ? "gemini-2.5-flash"
      : "deliberate";
  const models = [
    { id: "baseline", contextWindow: 32_768 },
    { id: model, contextWindow: 65_536, reasoning: true, ...options.modelOptions },
  ];
  if (!options.azureEndpoint) {
    yield* fs.writeFileString(
      path.join(agentDir, "models.json"),
      encodeJson({
        providers: {
          [modelProvider]: options.anthropicFederation
            ? {
                baseUrl: new URL(endpoint.baseUrl).origin,
                api: "anthropic-messages",
                ...(options.anthropicThreads ? { compat: { supportsMessageThreads: true } } : {}),
                models,
              }
            : options.googleEndpoint !== undefined
              ? {
                  baseUrl: `${new URL(endpoint.baseUrl).origin}${options.googleEndpoint.baseUrlPath}`,
                  apiKey: "fixture-google-key",
                  api: "google-generative-ai",
                  models,
                }
              : {
                  baseUrl: options.codexBaseUrl ?? endpoint.baseUrl,
                  apiKey,
                  api:
                    options.codexBaseUrl === undefined
                      ? "openai-completions"
                      : "openai-codex-responses",
                  ...(options.codexBaseUrl === undefined
                    ? { compat: { supportsReasoningEffort: true, thinkingFormat: "openai" } }
                    : {}),
                  models,
                },
        },
      }),
    );
  }
  const extension = path.join(root, "contract-tools.ts");
  if (options.extensionSource !== undefined) {
    yield* fs.writeFileString(extension, options.extensionSource);
  }
  const instanceId = ProviderInstanceId.make("pi-local-contract");
  const driver = BUILT_IN_DRIVERS.find((item) => item.driverKind === "pi");
  if (driver === undefined) {
    return yield* Effect.die(new Error("Pi driver is not registered"));
  }
  const host = yield* Layer.build(
    TestProviderHost.layer({
      cwd,
      settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
      runBackgroundWork: false,
    }),
  );
  const launches: Array<{ command: ChildProcess.Command; pid: number }> = [];
  const recordingSpawner = ChildProcessSpawner.make((command) =>
    spawner.spawn(command).pipe(
      Effect.tap((child) =>
        Effect.sync(() => {
          // Production driver create probes version and status; count only session processes.
          if (
            ChildProcess.isStandardCommand(command) &&
            command.options.env?.[AGENT_THREAD_ENV] !== undefined
          ) {
            launches.push({ command, pid: Number(child.pid) });
          }
        }),
      ),
    ),
  );
  const tracker = yield* ResourceTrackerPort;
  const instance = yield* driver
    .create({
      instanceId,
      displayName: "Local Pi",
      environment: [
        { name: "HOME", value: home, sensitive: false },
        { name: "XDG_CONFIG_HOME", value: environment.XDG_CONFIG_HOME, sensitive: false },
        { name: "XDG_DATA_HOME", value: environment.XDG_DATA_HOME, sensitive: false },
        { name: "XDG_CACHE_HOME", value: environment.XDG_CACHE_HOME, sensitive: false },
        { name: "XDG_STATE_HOME", value: environment.XDG_STATE_HOME, sensitive: false },
        { name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false },
        { name: "PI_CODING_AGENT_SESSION_DIR", value: sessionDir, sensitive: false },
      ],
      enabled: true,
      config: {
        ...driver.defaultConfig(),
        ...(explicitPiTestExecutable ? { binaryPath: explicitPiTestExecutable } : {}),
        launchArgs: options.bundledDefaults
          ? ""
          : [
              `--offline ${options.contextFiles === true || options.discoverSkills === true ? "--approve" : ""} ${options.contextFiles === true ? "" : "--no-context-files"} --no-extensions ${options.discoverSkills === true ? "" : "--no-skills"} --no-prompt-templates --no-themes`,
              `--provider ${modelProvider} --model ${options.azureEndpoint ? model : "baseline"}`,
              ...(options.extensionSource === undefined
                ? []
                : [`--extension ${encodeJson(extension)}`]),
            ].join(" "),
      },
    })
    .pipe(
      Effect.provideService(
        ProviderHost.ProviderHost,
        Context.get(host, ProviderHost.ProviderHost),
      ),
      Effect.provideService(ResourceTrackerPort, {
        ...tracker,
        trackLocalPiRoot: options.trackLocalPiRoot ?? tracker.trackLocalPiRoot,
      }),
      Effect.provideService(HostProcess.Environment, environment),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recordingSpawner),
    );

  return {
    instance,
    runtimeDriver: instance.runtimeDriver,
    driver,
    cwd,
    home,
    agentDir,
    sessionDir,
    version: version.trim(),
    endpoint,
    instanceId,
    model: `${modelProvider}/${model}`,
    apiKey,
    resolveAttachmentPath: Context.get(host, ProviderHost.ProviderHost).resolveAttachmentPath,
    providerStatusCacheDir: Context.get(host, ProviderHost.ProviderHost).paths
      .providerStatusCacheDir,
    launches,
  };
});

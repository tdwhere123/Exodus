import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { runtimePorts } from "../provider/ProviderMcpCredentials.testkit.ts";
import { ResourceTrackerPort } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import { supportsProtectedPiHost } from "@exodus/provider-core/server/toolCeiling";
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
const resolvePiTestArtifact = (
  platform: NodeJS.Platform,
  architecture: string,
): PiArtifact | undefined => {
  const artifactKey = `${platform}-${architecture}`;
  if (Object.hasOwn(pins.pi.artifacts, artifactKey)) {
    return pins.pi.artifacts[artifactKey as keyof typeof pins.pi.artifacts];
  }
  // Protected desktop targets (Windows x64, macOS x64/arm64) share the same npm JS entry and chunk digests.
  return supportsProtectedPiHost(platform, architecture)
    ? pins.pi.artifacts["linux-x64"]
    : undefined;
};
const readHostEnv = (environment: NodeJS.ProcessEnv, name: string): string | undefined => {
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(environment)) {
    if (key.toUpperCase() === upper && value !== undefined && value.length > 0) {
      return value;
    }
  }
  return undefined;
};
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
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const windows = platform === "win32";
  const hostEnvironment = yield* HostProcess.Environment;
  const nodeExecutable = yield* HostProcess.ExecutablePath;
  const rawRoot = yield* fs.makeTempDirectoryScoped({
    ...(windows ? {} : { directory: "/tmp" }),
    prefix: "exodus-pi-test-",
  });
  const root = windows ? yield* fs.realPath(rawRoot) : rawRoot;
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(root, "sessions");
  const tempDir = path.join(root, "tmp");
  const appData = path.join(home, "AppData", "Roaming");
  const localAppData = path.join(home, "AppData", "Local");
  const xdgConfigHome = path.join(home, "config");
  const xdgDataHome = path.join(home, "data");
  const xdgCacheHome = path.join(home, "cache");
  const xdgStateHome = path.join(home, "state");
  for (const directory of [
    home,
    cwd,
    agentDir,
    sessionDir,
    ...(windows ? [tempDir, appData, localAppData] : []),
  ]) {
    yield* fs.makeDirectory(directory, { recursive: true });
  }
  const identityTokenPath = path.join(root, "identity-token");
  if (options.anthropicFederation) {
    yield* fs.writeFileString(identityTokenPath, "fixture.identity.token");
  }
  const endpoint = yield* Effect.acquireDisposable(
    Effect.promise(() => startLocalModelEndpoint(...(options.replies ?? []))),
  );
  const systemRoot = windows ? readHostEnv(hostEnvironment, "SystemRoot") : undefined;
  const windir = windows ? (readHostEnv(hostEnvironment, "WINDIR") ?? systemRoot) : undefined;
  const comspec = windows
    ? (readHostEnv(hostEnvironment, "ComSpec") ??
      (systemRoot === undefined ? undefined : path.join(systemRoot, "System32", "cmd.exe")))
    : undefined;
  const pathext = windows
    ? (readHostEnv(hostEnvironment, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
    : undefined;
  const pathEntries = windows
    ? [
        path.dirname(nodeExecutable),
        ...(systemRoot === undefined ? [] : [path.join(systemRoot, "System32"), systemRoot]),
      ]
    : [path.dirname(nodeExecutable), "/usr/bin", "/bin"];
  // Start Pi with an allowlisted environment so no provider credentials or host Pi config carry over.
  const environment = {
    HOME: home,
    ...(windows
      ? {
          USERPROFILE: home,
          APPDATA: appData,
          LOCALAPPDATA: localAppData,
          TEMP: tempDir,
          TMP: tempDir,
          ...(systemRoot === undefined ? {} : { SYSTEMROOT: systemRoot }),
          ...(windir === undefined ? {} : { WINDIR: windir }),
          ...(comspec === undefined ? {} : { COMSPEC: comspec }),
          ...(pathext === undefined ? {} : { PATHEXT: pathext }),
        }
      : {}),
    XDG_CONFIG_HOME: xdgConfigHome,
    XDG_DATA_HOME: xdgDataHome,
    XDG_CACHE_HOME: xdgCacheHome,
    XDG_STATE_HOME: xdgStateHome,
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PATH: pathEntries.join(windows ? ";" : ":"),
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
  const piTestArtifact = resolvePiTestArtifact(platform, architecture);
  if (piTestArtifact === undefined) {
    return yield* Effect.die(new Error(`No pinned Pi artifact for ${platform}-${architecture}.`));
  }
  const executable = yield* fs.readFile(piTestExecutable);
  const digest = Buffer.from(
    yield* Effect.promise(() => crypto.subtle.digest("SHA-256", executable)),
  ).toString("hex");
  if (digest !== piTestArtifact.sha256) {
    return yield* Effect.die(new Error(`Pi executable SHA-256 mismatch: ${digest}`));
  }
  const launchWithNode = !explicitPiTestExecutable || /\.[cm]?js$/i.test(piTestExecutable);
  const version = yield* spawner.string(
    launchWithNode
      ? ChildProcess.make(nodeExecutable, [piTestExecutable, "--version"], {
          cwd,
          env: environment,
          extendEnv: false,
        })
      : ChildProcess.make(piTestExecutable, ["--version"], {
          cwd,
          env: environment,
          extendEnv: false,
        }),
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
        ...(windows
          ? [
              { name: "USERPROFILE", value: home, sensitive: false },
              { name: "APPDATA", value: appData, sensitive: false },
              { name: "LOCALAPPDATA", value: localAppData, sensitive: false },
              { name: "TEMP", value: tempDir, sensitive: false },
              { name: "TMP", value: tempDir, sensitive: false },
            ]
          : []),
        { name: "XDG_CONFIG_HOME", value: xdgConfigHome, sensitive: false },
        { name: "XDG_DATA_HOME", value: xdgDataHome, sensitive: false },
        { name: "XDG_CACHE_HOME", value: xdgCacheHome, sensitive: false },
        { name: "XDG_STATE_HOME", value: xdgStateHome, sensitive: false },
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
      Effect.provideService(HostProcess.HomeDirectory, home),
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

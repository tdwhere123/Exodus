import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type { CustomModelSetting } from "@exodus/contracts/execution";
import type {
  ServerProvider,
  ServerProviderModel,
  ServerProviderSubProvider,
} from "@exodus/contracts/host";
import type { PiSettings } from "../../settings.ts";
import { supportsProtectedPiHost } from "@exodus/provider-core/server/toolCeiling";
import * as HostProcess from "@exodus/shared/HostProcess";
import {
  MACOS_PI_CAPABILITY_NOTE,
  WINDOWS_PI_CAPABILITY_NOTE,
} from "../protocol/mcpExtensionSource.ts";
import { causeErrorTag } from "@exodus/shared/observability";
import { resolveSpawnCommand } from "@exodus/shared/shell";
import { isCommandMissingCause, spawnAndCollect } from "@exodus/shared/spawnAndCollect";
import {
  brokenVersionDetail,
  noCompatibilityPolicy,
  type ProviderCompatibilityLookup,
} from "@exodus/provider-core/server/compatibility";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { unavailablePiSubProvider } from "../auth/authCatalog.ts";
import { resolvePiAgentDirectories } from "../execution/usage.ts";
import { buildPiRpcLaunch, resolvePiLaunchArgs } from "../protocol/mcpInjection.ts";
import {
  protectedPiHostUnavailable,
  resolvePiLaunchCommand,
} from "../protocol/transportGuard.ts";
import {
  makePiRpcConnection,
  PiRpcError,
  PiRpcTimeoutError,
  piRecordField as recordField,
  piRecordString as recordString,
} from "../protocol/rpc.ts";
import {
  buildServerProvider,
  DEFAULT_TIMEOUT_MS,
  parseCliVersionResult,
  providerModelsFromSettings,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  type ServerProviderDraft,
} from "@exodus/provider-core/server/snapshotProbe";
import { EMPTY_PI_MODEL_CAPABILITIES, piModelCapabilities } from "./modelCapabilities.ts";
import {
  parsePiDiscoveredCommands,
  withPiBuiltinSlashCommands,
  type PiDiscoveredCommands,
} from "../protocol/commands.ts";

const PI_PRESENTATION = {
  displayName: "Pi",
  showInteractionModeToggle: false,
  supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
  reportsContextWindow: true,
} as const;

const VERSION_PROBE_TIMEOUT_MS = 10_000;
const PI_RPC_DISCOVERY_TIMEOUT_MS = 30_000;
const PI_TEXT_GENERATION_DISCOVERY_TIMEOUT_MS = 5_000;

const decodePiAuthCheck = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ reason: Schema.optional(Schema.String) })),
);

const PI_DEFAULT_MODEL: ServerProviderModel = {
  slug: "default",
  name: "Pi default",
  isCustom: false,
  capabilities: EMPTY_PI_MODEL_CAPABILITIES,
};

interface PiDiscovery extends PiDiscoveredCommands {
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly authenticated: boolean;
  /** Pi's active model when Pi lists no model of its provider, so it cannot start a turn. */
  readonly unavailableActiveModel: { readonly provider: string; readonly id: string } | undefined;
  /** Pi without extensions can load no model, so text generation fails for every entry. */
  readonly textGenerationUnavailable: boolean;
}

function piModelsFromSettings(
  customModels: ReadonlyArray<CustomModelSetting> | undefined,
  discovered: ReadonlyArray<ServerProviderModel> = [],
): ReadonlyArray<ServerProviderModel> {
  return providerModelsFromSettings(
    [PI_DEFAULT_MODEL, ...discovered],
    customModels ?? [],
    EMPTY_PI_MODEL_CAPABILITIES,
  );
}

function parseDiscoveredModels(
  data: unknown,
  state: unknown,
): Result.Result<ReadonlyArray<ServerProviderModel>, PiRpcError> {
  const models = recordField(data, "models");
  if (!Array.isArray(models)) {
    return Result.fail(
      new PiRpcError({ operation: "get_available_models", detail: "Invalid model inventory" }),
    );
  }
  const activeModel = recordField(state, "model");
  const activeProvider = recordString(activeModel, "provider");
  const activeModelId = recordString(activeModel, "id");
  const seen = new Set<string>();
  const parsed: Array<ServerProviderModel> = [];
  for (const model of models) {
    const provider = recordString(model, "provider");
    const id = recordString(model, "id");
    if (provider === undefined || id === undefined || provider.trim() === "" || id.trim() === "") {
      return Result.fail(
        new PiRpcError({ operation: "get_available_models", detail: "Invalid model identity" }),
      );
    }
    const slug = `${provider}/${id}`;
    if (seen.has(slug)) continue;
    seen.add(slug);
    parsed.push({
      slug,
      name: recordString(model, "name") ?? slug,
      subProvider: provider,
      isCustom: false,
      capabilities: piModelCapabilities(
        model,
        provider === activeProvider && id === activeModelId
          ? recordString(state, "thinkingLevel")
          : undefined,
      ),
    });
  }
  return Result.succeed(parsed);
}

const makePiDiscoveryConnection = Effect.fnUntraced(function* (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv,
  launchArgs: ReadonlyArray<string>,
  cwd?: string,
  textGenerationLaunch = false,
) {
  const launch = buildPiRpcLaunch({
    launchArgs,
    environment: providerProbeEnvironment(environment),
    mcpSession: undefined,
    extensionPath: undefined,
    ephemeral: true,
    disableExtensions: textGenerationLaunch,
    disableTools: textGenerationLaunch,
    shortLived: true,
  });
  const connection = yield* makePiRpcConnection({
    ...(yield* resolvePiLaunchCommand(piSettings.binaryPath, launch)),
    cwd,
  });
  yield* Stream.fromQueue(connection.events).pipe(
    Stream.runDrain,
    Effect.ignore,
    Effect.forkScoped,
  );
  return connection;
});

// A failed response echoes Pi's own `command` field as the operation, so log only names we sent.
const PI_LOGGED_RPC_OPERATIONS = new Set([
  "spawn",
  "read",
  "write",
  "exit",
  "terminate",
  "get_state",
  "get_available_models",
  "get_commands",
]);

const PI_PROJECT_TRUST_ARGUMENTS = new Set(["--approve", "-a", "--no-approve", "-na"]);

const readPiInventory = Effect.fn("PiProviderStatus.readPiInventory")(function* (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv,
  launchArgs: ReadonlyArray<string>,
  timeoutMs: number,
  cwd?: string,
) {
  const connection = yield* makePiDiscoveryConnection(piSettings, environment, launchArgs, cwd);
  const stateData = yield* connection.request({ type: "get_state" }, timeoutMs);
  const modelsData = yield* connection.request({ type: "get_available_models" }, timeoutMs);
  const commandsData = yield* connection
    .request({ type: "get_commands" }, timeoutMs)
    .pipe(Effect.orElseSucceed(() => undefined));
  return { stateData, modelsData, commandsData };
}, Effect.scoped);

// Text generation runs Pi with --no-extensions, so it cannot load models that an
// extension or package registers. Listing models with that launch tells them apart.
const discoverPiTextGenerationModelSlugs = Effect.fn(
  "PiProviderStatus.discoverPiTextGenerationModelSlugs",
)(function* (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv,
  launchArgs: ReadonlyArray<string>,
  cwd?: string,
) {
  const connection = yield* makePiDiscoveryConnection(
    piSettings,
    environment,
    launchArgs,
    cwd,
    true,
  );
  const modelsData = yield* connection.request({ type: "get_available_models" });
  const models = yield* Effect.fromResult(parseDiscoveredModels(modelsData, undefined));
  return new Set(models.map((model) => model.slug));
}, Effect.scoped);

const discoverPiViaRpc = Effect.fn("PiProviderStatus.discoverPiViaRpc")(function* (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv,
  launchArgs: ReadonlyArray<string>,
  cwd?: string,
) {
  const timeoutMs = resolveProviderProbeTimeoutMs("pi", PI_RPC_DISCOVERY_TIMEOUT_MS, environment);
  // This optional probe must finish before the normal discovery deadline so
  // it cannot discard an otherwise usable catalog and authentication state.
  const textGenerationModelSlugsFiber = yield* discoverPiTextGenerationModelSlugs(
    piSettings,
    environment,
    launchArgs,
    cwd,
  ).pipe(
    // Pi exits before answering when launch args name a provider only an extension registers.
    Effect.catchIf(
      (error) =>
        error._tag === "PiRpcError" && (error.operation === "read" || error.operation === "exit"),
      () => Effect.succeed(new Set<string>()),
    ),
    Effect.orElseSucceed(() => undefined),
    Effect.timeoutOrElse({
      duration: PI_TEXT_GENERATION_DISCOVERY_TIMEOUT_MS,
      orElse: () => Effect.void,
    }),
    Effect.forkScoped,
  );
  const { stateData, modelsData, commandsData } = yield* readPiInventory(
    piSettings,
    environment,
    launchArgs,
    timeoutMs,
    cwd,
  ).pipe(
    // Pi's RPC mode reads stdin only after session_start, so a startup dialog (an MCP adapter asking
    // to approve a project server) can never be answered and Pi exits. Retry declining project trust
    // unless the user chose a trust mode, so trusted projects keep their project-local models.
    Effect.catchIf(
      (error) =>
        error._tag === "PiRpcError" &&
        (error.operation === "read" || error.operation === "exit") &&
        !launchArgs.some((arg) => PI_PROJECT_TRUST_ARGUMENTS.has(arg)),
      () =>
        readPiInventory(piSettings, environment, [...launchArgs, "--no-approve"], timeoutMs, cwd),
    ),
  );
  const discoveredModels = yield* Effect.fromResult(parseDiscoveredModels(modelsData, stateData));
  const { slashCommands, skills } = parsePiDiscoveredCommands(commandsData);
  const textGenerationModelSlugs = yield* Fiber.join(textGenerationModelSlugsFiber);
  // Pi lists only models of providers it holds credentials for, including extension, virtual and
  // --api-key ones. Turns need only the provider's credentials, so uncatalogued model ids still run.
  const activeModel = recordField(stateData, "model");
  const activeProvider = recordString(activeModel, "provider");
  const activeModelId = recordString(activeModel, "id");
  return {
    models:
      textGenerationModelSlugs === undefined
        ? discoveredModels
        : discoveredModels.map((model) =>
            textGenerationModelSlugs.has(model.slug)
              ? model
              : { ...model, supportsTextGeneration: false },
          ),
    slashCommands: withPiBuiltinSlashCommands(slashCommands),
    skills,
    authenticated: discoveredModels.length > 0,
    unavailableActiveModel:
      activeProvider !== undefined &&
      activeModelId !== undefined &&
      !discoveredModels.some((model) => model.subProvider === activeProvider)
        ? { provider: activeProvider, id: activeModelId }
        : undefined,
    textGenerationUnavailable: textGenerationModelSlugs?.size === 0,
  } satisfies PiDiscovery;
}, Effect.scoped);

export const discoverPiCommandsForCwd = Effect.fn("discoverPiCommandsForCwd")(
  function* (piSettings: PiSettings, environment: NodeJS.ProcessEnv, cwd: string) {
    const launchArgs = resolvePiLaunchArgs(piSettings.launchArgs);
    if (!launchArgs.ok) {
      return yield* new PiRpcError({ operation: "launch", detail: launchArgs.message });
    }
    const connection = yield* makePiDiscoveryConnection(
      piSettings,
      environment,
      launchArgs.args,
      cwd,
    );
    // A failed read must not replace a previously usable workspace catalog with an empty one.
    const commandsData = yield* connection.request(
      { type: "get_commands" },
      resolveProviderProbeTimeoutMs("pi", PI_RPC_DISCOVERY_TIMEOUT_MS, environment),
    );
    const { slashCommands, skills } = parsePiDiscoveredCommands(commandsData);
    return { slashCommands: withPiBuiltinSlashCommands(slashCommands), skills };
  },
  Effect.scoped,
  (effect, _settings, environment) => {
    const timeoutMs = resolveProviderProbeTimeoutMs("pi", PI_RPC_DISCOVERY_TIMEOUT_MS, environment);
    return effect.pipe(
      Effect.timeoutOrElse({
        duration: timeoutMs,
        orElse: () => Effect.fail(new PiRpcTimeoutError({ operation: "discovery", timeoutMs })),
      }),
    );
  },
);

const runPiProbeCommand = Effect.fn("PiProviderStatus.runPiProbeCommand")(function* (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv,
  args: readonly string[],
  cwd?: string,
) {
  const launch = yield* resolvePiLaunchCommand(piSettings.binaryPath, {
    args,
    env: providerProbeEnvironment(environment),
  });
  const spawnCommand = yield* resolveSpawnCommand(launch.command, launch.args, {
    env: launch.env,
  });
  return yield* spawnAndCollect(
    launch.command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: launch.env,
      extendEnv: false,
      shell: spawnCommand.shell,
      ...(cwd === undefined ? {} : { cwd }),
    }),
  );
});

export const runPiVersionCommand = (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv,
  cwd?: string,
) => runPiProbeCommand(piSettings, environment, ["--version"], cwd);

function failedVersionProbe(error: Effect.Error<ReturnType<typeof runPiVersionCommand>>) {
  const unresolved = error._tag === "PiExecutableResolutionError";
  const missing = unresolved || isCommandMissingCause(error);
  return {
    installed: !missing,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: unresolved
      ? error.message
      : missing
        ? "Could not launch Pi. Check the Exodus installation and the configured Pi binary path."
        : "Failed to execute Pi CLI health check.",
  } as const;
}

function piLoginCommand(agentDir: string, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    if (agentDir.startsWith("~/")) {
      const relative = agentDir.slice(2).replaceAll("/", "\\");
      const escaped = relative.replaceAll('"', '`"').replaceAll("$", "`$");
      return `$env:PI_CODING_AGENT_DIR="$HOME\\${escaped}"; pi`;
    }
    return `$env:PI_CODING_AGENT_DIR='${agentDir.replaceAll("'", "''")}'; pi`;
  }
  const homePrefix = agentDir.startsWith("~/") ? "~/" : "";
  const path = agentDir.slice(homePrefix.length);
  const argument = /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
  return `PI_CODING_AGENT_DIR=${homePrefix}${argument} pi`;
}

/**
 * Explains why Pi's active model cannot start a turn. Asks `pi auth check` whether credentials
 * are missing, without refreshing or printing them. That command cannot see
 * extension providers or a runtime --api-key, so it only refines Pi's own unavailable verdict,
 * and is skipped when launch args supply the key.
 */
const describeUnavailablePiModel = Effect.fn("PiProviderStatus.describeUnavailablePiModel")(
  function* (
    piSettings: PiSettings,
    environment: NodeJS.ProcessEnv,
    launchArgs: ReadonlyArray<string>,
    model: { readonly provider: string; readonly id: string },
    agentDir: string,
  ) {
    const label = `Pi default (${model.provider}/${model.id})`;
    const unavailable = {
      message: `${label} uses ${model.provider}, which has no available models in Pi. Choose another model, or check that provider's setup and the Pi launch arguments.`,
      kind: "no_models" as const,
    };
    if (launchArgs.includes("--api-key")) {
      return unavailable;
    }
    const output = yield* runPiProbeCommand(piSettings, environment, [
      "auth",
      "check",
      "--provider",
      model.provider,
      "--json",
      "--no-refresh",
    ]).pipe(
      Effect.timeout(resolveProviderProbeTimeoutMs("pi", DEFAULT_TIMEOUT_MS, environment)),
      Effect.option,
    );
    const missingCredentials = Option.exists(
      Option.flatMap(output, (result) => decodePiAuthCheck(result.stdout)),
      (check) => check.reason === "credentials_not_configured",
    );
    const platform = yield* HostProcess.Platform;
    return missingCredentials
      ? {
          message: `${label} has no credentials configured for ${model.provider}. Choose another model, run \`${piLoginCommand(agentDir, platform)}\` in a terminal and use /login, or sign in from Provider Settings.`,
          kind: "credentials_missing" as const,
        }
      : unavailable;
  },
);

function buildPiSubProvidersFromDiscovery(
  { models, unavailableActiveModel }: PiDiscovery,
  unavailableKind: ServerProviderSubProvider["unavailableKind"] = "no_models",
): ServerProvider["subProviders"] {
  const seen = new Set<string>();
  const subProviders: Array<ServerProviderSubProvider> = [];
  for (const model of models) {
    if (!model.subProvider || seen.has(model.subProvider)) continue;
    seen.add(model.subProvider);
    subProviders.push({ name: model.subProvider });
  }
  if (unavailableActiveModel !== undefined && !seen.has(unavailableActiveModel.provider)) {
    subProviders.push(unavailablePiSubProvider(unavailableActiveModel.provider, unavailableKind));
  }
  return subProviders.length > 0 ? subProviders : undefined;
}

function makePiStatusDraft(input: {
  readonly enabled: boolean;
  readonly checkedAt: string;
  readonly probe: Parameters<typeof buildServerProvider>[0]["probe"];
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly slashCommands?: Parameters<typeof buildServerProvider>[0]["slashCommands"];
  readonly skills?: Parameters<typeof buildServerProvider>[0]["skills"];
  readonly subProviders?: ServerProvider["subProviders"];
}): ServerProviderDraft {
  return {
    ...buildServerProvider({
      presentation: PI_PRESENTATION,
      enabled: input.enabled,
      checkedAt: input.checkedAt,
      probe: input.probe,
      models: input.models,
      ...(input.slashCommands === undefined ? {} : { slashCommands: input.slashCommands }),
      ...(input.skills === undefined ? {} : { skills: input.skills }),
    }),
    setup: { canAuthenticate: true, canInstall: false },
    ...(input.subProviders === undefined ? {} : { subProviders: input.subProviders }),
  };
}

export const buildInitialPiProviderSnapshot = Effect.fn(
  "PiProviderStatus.buildInitialPiProviderSnapshot",
)(function* (piSettings: PiSettings): Effect.fn.Return<ServerProviderDraft> {
  const checkedAt = yield* Effect.map(DateTime.now, DateTime.formatIso);
  const models = piModelsFromSettings(piSettings.customModels);
  return makePiStatusDraft({
    enabled: piSettings.enabled,
    checkedAt,
    models,
    probe: piSettings.enabled
      ? {
          installed: true,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          message: "Checking Pi CLI availability...",
        }
      : {
          installed: false,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          message: "Pi is disabled in Exodus settings.",
        },
  });
});

type PiResultDetails = Omit<
  Parameters<typeof makePiStatusDraft>[0],
  "enabled" | "checkedAt" | "probe"
>;

type PiStatusProbe = Parameters<typeof buildServerProvider>[0]["probe"];
function withNativeCapabilityNote(
  probe: PiStatusProbe,
  piSettings: PiSettings,
  platform: NodeJS.Platform,
  architecture: string,
): PiStatusProbe {
  const darwin = platform === "darwin" && (architecture === "arm64" || architecture === "x64");
  return ((platform === "win32" && architecture === "x64") || darwin) &&
    probe.installed &&
    probe.status !== "error"
    ? {
        ...probe,
        message: [
          probe.message,
          darwin ? MACOS_PI_CAPABILITY_NOTE : WINDOWS_PI_CAPABILITY_NOTE,
          ...(piSettings.launchArgs.trim() !== "" ||
          (piSettings.binaryPath !== "" && piSettings.binaryPath !== "pi")
            ? [
                darwin
                  ? "Select the bundled Pi runtime and clear custom launch arguments to start protected chat on macOS."
                  : "Select the bundled Pi runtime and clear custom launch arguments to start protected chat on Windows.",
              ]
            : []),
        ]
          .filter(Boolean)
          .join(" "),
      }
    : probe;
}

const makeResultFactory = (
  piSettings: PiSettings,
  checkedAt: string,
  platform: NodeJS.Platform,
  architecture: string,
) => {
  const models = piModelsFromSettings(piSettings.customModels);
  const protectedAvailable = supportsProtectedPiHost(platform, architecture);
  return (probe: PiStatusProbe, details: PiResultDetails = { models }) => ({
    ...makePiStatusDraft({
      enabled: piSettings.enabled,
      checkedAt,
      probe:
        protectedAvailable || !piSettings.enabled
          ? withNativeCapabilityNote(probe, piSettings, platform, architecture)
          : {
              ...probe,
              status: "error",
              message: protectedPiHostUnavailable(platform, architecture),
            },
      ...details,
    }),
    ...(protectedAvailable ? {} : { supportsTextGeneration: false }),
  });
};

const buildDiscoveredPiStatus = Effect.fn("PiProviderStatus.buildDiscoveredStatus")(function* (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv,
  launchArgs: readonly string[],
  platform: NodeJS.Platform,
  version: string,
  discovery: PiDiscovery,
  makePiProviderResult: ReturnType<typeof makeResultFactory>,
) {
  const models = piModelsFromSettings(piSettings.customModels, discovery.models);
  const { agentDir } = resolvePiAgentDirectories(environment, "~/.exodus", {
    join: (...parts: string[]) => parts.join("/"),
  });
  const issue =
    discovery.authenticated && discovery.unavailableActiveModel
      ? yield* describeUnavailablePiModel(
          piSettings,
          environment,
          launchArgs,
          discovery.unavailableActiveModel,
          agentDir,
        )
      : undefined;
  const message = !discovery.authenticated
    ? `Pi has no usable models. Sign in or configure an API key in Provider Settings (${agentDir}), or run \`${piLoginCommand(agentDir, platform)}\` in a terminal and use /login.`
    : issue?.message;
  const subProviders = buildPiSubProvidersFromDiscovery(discovery, issue?.kind);
  const auth = {
    status: discovery.authenticated ? ("authenticated" as const) : ("unauthenticated" as const),
    type: "pi",
    ...(discovery.authenticated ? { canLogout: true } : {}),
  };
  return {
    ...makePiProviderResult(
      {
        installed: true,
        version,
        status: discovery.authenticated ? "ready" : "warning",
        auth,
        ...(message === undefined ? {} : { message }),
      },
      {
        models,
        slashCommands: discovery.slashCommands,
        skills: discovery.skills,
        ...(subProviders === undefined ? {} : { subProviders }),
      },
    ),
    ...(discovery.textGenerationUnavailable ? { supportsTextGeneration: false } : {}),
  };
});

const checkPiDiscoveryStatus = Effect.fn("PiProviderStatus.checkDiscoveryStatus")(function* (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv,
  launchArgs: readonly string[],
  cwd: string | undefined,
  platform: NodeJS.Platform,
  version: string,
  makePiProviderResult: ReturnType<typeof makeResultFactory>,
) {
  const discoveryExit = yield* discoverPiViaRpc(piSettings, environment, launchArgs, cwd).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("pi", PI_RPC_DISCOVERY_TIMEOUT_MS, environment),
    ),
    Effect.exit,
  );
  if (Exit.isFailure(discoveryExit)) {
    const failure = Cause.findErrorOption(discoveryExit.cause);
    yield* Effect.logWarning("Pi RPC discovery failed.", {
      errorTag: causeErrorTag(discoveryExit.cause),
      ...(Option.isSome(failure) &&
      "operation" in failure.value &&
      PI_LOGGED_RPC_OPERATIONS.has(failure.value.operation)
        ? { operation: failure.value.operation }
        : {}),
    });
    return makePiProviderResult({
      installed: true,
      version,
      status: "ready",
      auth: { status: "unknown" },
      message:
        "Pi is available, but Exodus could not refresh its models and commands. The live session will retry startup.",
    });
  }
  if (Option.isNone(discoveryExit.value)) {
    return makePiProviderResult({
      installed: true,
      version,
      status: "ready",
      auth: { status: "unknown" },
      message:
        "Pi is available, but model and command discovery needs interactive input. The live session will handle it.",
    });
  }

  return yield* buildDiscoveredPiStatus(
    piSettings,
    environment,
    launchArgs,
    platform,
    version,
    discoveryExit.value.value,
    makePiProviderResult,
  );
});

export const checkPiProviderStatus = Effect.fn("checkPiProviderStatus")(function* (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv = process.env,
  cwd?: string,
  compatibility: ProviderCompatibilityLookup = noCompatibilityPolicy,
): Effect.fn.Return<ServerProviderDraft, never, ChildProcessSpawner.ChildProcessSpawner> {
  const platform = yield* HostProcess.Platform;
  const makePiProviderResult = makeResultFactory(
    piSettings,
    DateTime.formatIso(yield* DateTime.now),
    platform,
    yield* HostProcess.Architecture,
  );

  if (!piSettings.enabled) {
    return makePiProviderResult({
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "Pi is disabled in Exodus settings.",
    });
  }

  const versionResult = yield* runPiVersionCommand(piSettings, environment).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("pi", VERSION_PROBE_TIMEOUT_MS, environment),
    ),
    Effect.result,
  );

  if (Result.isFailure(versionResult)) {
    const error = versionResult.failure;
    yield* Effect.logWarning("Pi CLI health check failed.", { errorTag: error._tag });
    return makePiProviderResult(failedVersionProbe(error));
  }

  if (Option.isNone(versionResult.success)) {
    return makePiProviderResult({
      installed: true,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message: "Pi CLI is installed but timed out while running `pi --version`.",
    });
  }

  const versionOutput = versionResult.success.value;
  const version = parseCliVersionResult(versionOutput);
  if (version === null) {
    return makePiProviderResult({
      installed: true,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message:
        versionOutput.code !== 0
          ? "Pi CLI is installed but failed to run."
          : "Exodus could not determine the Pi version. Update Pi, then refresh its status.",
    });
  }

  // Stop before discovery: broken persist background set_thinking_level becomes the global default.
  const broken = brokenVersionDetail({
    name: "Pi",
    version,
    advisory: yield* compatibility(ProviderDriverKind.make("pi"), version),
  });
  if (broken !== undefined) {
    return makePiProviderResult({
      installed: true,
      version,
      status: "error",
      auth: { status: "unknown" },
      message: broken,
    });
  }

  const resolvedLaunchArgs = resolvePiLaunchArgs(piSettings.launchArgs);
  if (!resolvedLaunchArgs.ok) {
    return makePiProviderResult({
      installed: true,
      version,
      status: "error",
      auth: { status: "unknown" },
      message: resolvedLaunchArgs.message,
    });
  }

  return yield* checkPiDiscoveryStatus(
    piSettings,
    environment,
    resolvedLaunchArgs.args,
    cwd,
    platform,
    version,
    makePiProviderResult,
  );
});

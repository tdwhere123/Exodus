import * as NodeOS from "node:os";

import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import serverPackageJson from "../../../server/package.json" with { type: "json" };

import type { DesktopBackendStartConfig } from "./DesktopBackendProcess.ts";
import { desktopGoogleClients } from "./desktopGoogleClients.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopServerExposure from "./DesktopServerExposure.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";
import { selectWsl2Distro } from "../wsl/wslPathParsing.ts";

export interface BackendObservabilitySettings {
  readonly otlpTracesUrl: Option.Option<string>;
  readonly otlpMetricsUrl: Option.Option<string>;
  readonly otlpLogsUrl: Option.Option<string>;
}

const buildObservabilityFragment = (observabilitySettings: BackendObservabilitySettings) => ({
  ...Option.match(observabilitySettings.otlpTracesUrl, {
    onNone: () => ({}),
    onSome: (otlpTracesUrl) => ({ otlpTracesUrl }),
  }),
  ...Option.match(observabilitySettings.otlpMetricsUrl, {
    onNone: () => ({}),
    onSome: (otlpMetricsUrl) => ({ otlpMetricsUrl }),
  }),
  ...Option.match(observabilitySettings.otlpLogsUrl, {
    onNone: () => ({}),
    onSome: (otlpLogsUrl) => ({ otlpLogsUrl }),
  }),
});

const DESKTOP_BACKEND_ENV_NAMES = [
  "EXODUS_PORT",
  "EXODUS_MODE",
  "EXODUS_NO_BROWSER",
  "EXODUS_HOST",
  "EXODUS_DESKTOP_WS_URL",
  "EXODUS_DESKTOP_LAN_HOST",
  "EXODUS_DESKTOP_HTTPS_ENDPOINTS",
  "EXODUS_TAILSCALE_SERVE",
  "EXODUS_TAILSCALE_SERVE_PORT",
] as const;

// Windows forwards these variables into WSL only through WSLENV.
const WSL_FORWARDED_ENV_NAMES = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "EXODUS_TELEMETRY_ENABLED",
  "EXODUS_FEATURE_FLAGS",
  // Otherwise the WSL server keeps exporting to endpoints from the bootstrap.
  "EXODUS_OTEL_SDK_DISABLED",
  "OTEL_SDK_DISABLED",
  "EXODUS_OTLP_HEADERS",
  "EXODUS_OTLP_PROTOCOL",
  // Untranslated T3 URLs must override bootstrap endpoints inside WSL, as they do on Windows.
  "EXODUS_OTLP_TRACES_URL",
  "EXODUS_OTLP_METRICS_URL",
  "EXODUS_OTLP_LOGS_URL",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
  "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
  "OTEL_EXPORTER_OTLP_METRICS_HEADERS",
  "OTEL_EXPORTER_OTLP_LOGS_HEADERS",
  "OTEL_EXPORTER_OTLP_PROTOCOL",
  "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL",
  "OTEL_EXPORTER_OTLP_METRICS_PROTOCOL",
  "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL",
  "OTEL_TRACES_EXPORTER",
  "OTEL_METRICS_EXPORTER",
  "OTEL_LOGS_EXPORTER",
  "OTEL_RESOURCE_ATTRIBUTES",
] as const;

const WSL_SERVER_SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

const nodeBinDirOf = (nodePath: string): string => {
  const lastSlash = nodePath.lastIndexOf("/");
  return lastSlash > 0 ? nodePath.slice(0, lastSlash) : "/usr/bin";
};

const backendChildEnvPatch = (): Record<string, string | undefined> =>
  Object.fromEntries(DESKTOP_BACKEND_ENV_NAMES.map((name) => [name, undefined]));

const getWslEnvEntryName = (entry: string): string => {
  const slashIndex = entry.indexOf("/");
  return slashIndex === -1 ? entry : entry.slice(0, slashIndex);
};

const mergeWslEnv = (
  existingWslEnv: string | undefined,
  forwardedEnv: Readonly<Record<string, string>>,
): string | undefined => {
  const existing = existingWslEnv?.trim() ?? "";

  const seenNames = new Set(
    existing
      .split(":")
      .map((entry) => getWslEnvEntryName(entry.trim()))
      .filter((name) => name.length > 0),
  );

  const additions = Object.keys(forwardedEnv).filter((name) => !seenNames.has(name));

  // Preserve empty segments and duplicates in the user's WSLENV; only append required variables.
  const parts = [existing, ...additions].filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(":") : undefined;
};

export interface SharedBootstrapInput {
  readonly bootstrapToken: string;
  readonly bootstrapSecret: string;
  readonly secretStore: { readonly secretStoreKek?: string };
  readonly observabilitySettings: BackendObservabilitySettings;
  readonly hostScope: string;
}

// Matches the server's DESKTOP_HOST_SCOPE_ENV.
const DESKTOP_HOST_SCOPE_ENV = "EXODUS_DESKTOP_HOST_SCOPE";

type WslPreflightRuntime =
  | {
      readonly kind: "executable";
      readonly entryPath: string;
    }
  | {
      readonly kind: "node-script";
      // Launch the exact Node path probed with node-pty, even if later PATH lookup would resolve another version.
      readonly nodePath: string;
      readonly linuxEntryPath: string;
    };

interface WslPreflightSuccess {
  readonly _tag: "Ready";
  readonly runningDistro: string;
  readonly windowsEntryPath: string;
  readonly runtime: WslPreflightRuntime;
  readonly resolvedPath: string;
  readonly t3Home: string | null;
  readonly runtimeId?: string;
}

interface WslPreflightFailure {
  readonly _tag: "Failed";
  readonly reason: string;
  readonly fatal: boolean;
  readonly retryLimit?: number;
}

const WSL_TRANSIENT_PREFLIGHT_RETRY_LIMIT = 12;
const WSL_RUNTIME_ARCHIVE_NAME = "wsl-runtime.tar.gz";
const WSL_RUNTIME_ARCHIVE_HASH_NAME = `${WSL_RUNTIME_ARCHIVE_NAME}.sha256`;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

const parseWslRuntimeArchiveHash = (value: string): string | null => {
  const trimmed = value.trim();
  return SHA256_HEX_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
};

type FailedNodePtyResult = Extract<
  DesktopWslEnvironment.EnsureWslNodePtyResult,
  { readonly ok: false }
>;

const runWslPreflight = Effect.fn("desktop.backendConfiguration.wslPreflight")(function* (input: {
  readonly distro: string | null;
  readonly runtimeArchive: DesktopWslEnvironment.WslRuntimeArchive | null;
  readonly allowBuild: boolean;
  readonly requireRuntimeArchive: boolean;
}): Effect.fn.Return<
  WslPreflightSuccess | WslPreflightFailure,
  never,
  | DesktopEnvironment.DesktopEnvironment
  | DesktopWslEnvironment.DesktopWslEnvironment
  | DesktopWslServerTree.DesktopWslServerTree
  | FileSystem.FileSystem
> {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const wslEnv = yield* DesktopWslEnvironment.DesktopWslEnvironment;
  const wslServerTree = yield* DesktopWslServerTree.DesktopWslServerTree;
  const fileSystem = yield* FileSystem.FileSystem;

  if (!(yield* wslEnv.isAvailable)) {
    return {
      _tag: "Failed",
      reason: "WSL is not available on this system",
      fatal: false,
      retryLimit: 1,
    };
  }

  const distroProbe = yield* wslEnv.probeDistros.pipe(
    Effect.map((distros) => ({ _tag: "Success", distros }) as const),
    Effect.catch((error) => Effect.succeed({ _tag: "Failure", error } as const)),
  );
  if (distroProbe._tag === "Failure") {
    return {
      _tag: "Failed",
      reason: `Unable to list WSL distributions: ${distroProbe.error.message}`,
      fatal: false,
    } as const;
  }

  const target = selectWsl2Distro(distroProbe.distros, input.distro);
  if (!target.ok) return { _tag: "Failed", fatal: true, reason: target.reason };
  if (input.requireRuntimeArchive && input.runtimeArchive === null) {
    return {
      _tag: "Failed",
      reason:
        "Install the Windows + WSL2 build with a valid bundled Linux runtime archive and SHA-256 sidecar.",
      fatal: true,
    };
  }
  const runningDistro = target.distro.name;
  const nodePtyOptions = {
    allowBuild: input.allowBuild,
    nodeEngineRange: serverPackageJson.engines.node,
  };
  const failedNodePty = (result: FailedNodePtyResult) =>
    ({
      _tag: "Failed",
      reason: `WSL node-pty unavailable: ${result.reason}`,
      fatal: result.fatal,
      ...(result.retryLimit === undefined ? {} : { retryLimit: result.retryLimit }),
    }) as const;

  const resolveMountedAppRoot = Effect.gen(function* () {
    const serverTree = yield* wslServerTree.ensure;
    if (!serverTree.ok) {
      return { ok: false, reason: serverTree.reason, fatal: serverTree.fatal } as const;
    }
    const windowsEntryPath = environment.path.join(serverTree.root, "apps/server/dist/bin.mjs");
    const entryExists = yield* fileSystem
      .exists(windowsEntryPath)
      .pipe(Effect.orElseSucceed(() => false));
    if (!entryExists) {
      return {
        ok: false,
        reason: `missing server entry at ${windowsEntryPath}`,
        fatal: true,
      } as const;
    }
    const mountedAppRoot = yield* wslEnv.windowsToWslPath(runningDistro, serverTree.root);
    return Option.isNone(mountedAppRoot)
      ? ({
          ok: false,
          reason: `wslpath conversion failed for ${serverTree.root}`,
          fatal: false,
        } as const)
      : ({ ok: true, windowsEntryPath, linuxAppRoot: mountedAppRoot.value } as const);
  });

  let stagedFailure: { readonly reason: string } | undefined;
  const failedStaged = (failure: { readonly reason: string }) =>
    ({
      _tag: "Failed",
      reason: `WSL runtime unavailable: ${failure.reason}`,
      fatal: true,
    }) as const;

  if (input.runtimeArchive !== null) {
    // Staged runtimes bundle Node and node-pty; provider PATH discovery must not require them.
    // Probe first: the runtime cache lives under the login shell's EXODUS_HOME.
    const stagedProbe = yield* wslEnv.probeRuntime(runningDistro);
    if (stagedProbe.ok) {
      const runtime = yield* wslEnv.prepareRuntime(
        runningDistro,
        input.runtimeArchive,
        stagedProbe.t3Home,
      );
      if (runtime.ok) {
        yield* wslServerTree.cleanupLegacy;
        return {
          _tag: "Ready",
          runningDistro,
          windowsEntryPath: input.runtimeArchive.windowsPath,
          runtime: { kind: "executable", entryPath: `${runtime.linuxAppRoot}/exodus` },
          resolvedPath: stagedProbe.resolvedPath,
          t3Home: stagedProbe.t3Home,
          runtimeId: input.runtimeArchive.runtimeId,
        } as const;
      }
      stagedFailure = { reason: runtime.reason };
      if (input.requireRuntimeArchive) return failedStaged(stagedFailure);
      yield* Effect.logWarning(
        "Could not stage the WSL runtime; launching from the mounted server tree instead.",
        { reason: runtime.reason },
      );
    } else {
      if (input.requireRuntimeArchive) return { ...failedStaged(stagedProbe), fatal: false };
      yield* Effect.logWarning(
        "The staged WSL runtime probe failed; retrying from the mounted server tree.",
        { reason: stagedProbe.reason },
      );
      stagedFailure = { reason: stagedProbe.reason };
    }
  }

  const mounted = yield* resolveMountedAppRoot;
  if (!mounted.ok) {
    return stagedFailure && mounted.fatal
      ? failedStaged(stagedFailure)
      : ({ _tag: "Failed", reason: mounted.reason, fatal: mounted.fatal } as const);
  }

  const nodePtyResult = yield* wslEnv.ensureNodePty(
    runningDistro,
    mounted.linuxAppRoot,
    nodePtyOptions,
  );
  if (!nodePtyResult.ok) {
    // Only substitute a staged failure for a fatal mounted failure; transient /mnt failures must remain retryable.
    return stagedFailure && nodePtyResult.fatal
      ? failedStaged(stagedFailure)
      : failedNodePty(nodePtyResult);
  }

  return {
    _tag: "Ready",
    runningDistro,
    windowsEntryPath: mounted.windowsEntryPath,
    runtime: {
      kind: "node-script",
      nodePath: nodePtyResult.nodePath,
      linuxEntryPath: `${mounted.linuxAppRoot}/apps/server/dist/bin.mjs`,
    },
    resolvedPath: nodePtyResult.resolvedPath,
    t3Home: nodePtyResult.t3Home,
  } as const;
});

// In WSL2 mirrored mode, eth0 matches a host IP; use loopback for the renderer.
const isLocalHostIpv4 = (ip: string): boolean => {
  const interfaces = NodeOS.networkInterfaces();
  for (const list of Object.values(interfaces)) {
    if (!list) continue;
    for (const entry of list) {
      const family = String(entry.family);
      if ((family === "IPv4" || family === "4") && entry.address === ip) return true;
    }
  }
  return false;
};

export const resolvePrimaryStartConfig = Effect.fn("desktop.backendConfiguration.resolvePrimary")(
  function* (
    input: SharedBootstrapInput & {
      readonly resourceMonitorPath: Option.Option<string>;
      readonly cliPath: Option.Option<string>;
      readonly shellEnvironmentPrepared: boolean;
      readonly desktopAppUpdate: boolean;
    },
  ): Effect.fn.Return<
    DesktopBackendStartConfig,
    never,
    DesktopEnvironment.DesktopEnvironment | DesktopServerExposure.DesktopServerExposure
  > {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const serverExposure = yield* DesktopServerExposure.DesktopServerExposure;
    const backendExposure = yield* serverExposure.backendConfig;

    const bootstrap = {
      mode: "desktop" as const,
      noBrowser: true,
      port: backendExposure.port,
      t3Home: environment.baseDir,
      host: backendExposure.bindHost,
      desktopBootstrapToken: input.bootstrapToken,
      desktopBootstrapSecret: input.bootstrapSecret,
      ...input.secretStore,
      shellEnvironmentPrepared: input.shellEnvironmentPrepared,
      tailscaleServeEnabled: backendExposure.tailscaleServeEnabled,
      tailscaleServePort: backendExposure.tailscaleServePort,
      desktopTelemetryFd: 4,
      desktopTelemetryControlFd: 5,
      desktopAppUpdate: input.desktopAppUpdate,
      desktopBrowserFd: 6,
      desktopBrowserControlFd: 7,
      ...Option.match(input.resourceMonitorPath, {
        onNone: () => ({}),
        onSome: (resourceMonitorPath) => ({ resourceMonitorPath }),
      }),
      ...buildObservabilityFragment(input.observabilitySettings),
    };

    return {
      executablePath: process.execPath,
      // Packaged builds have a separate cache; --require prevents cache settings leaking to provider subprocesses.
      args: [
        ...(environment.isPackaged ? ["--require", environment.compileCachePath] : []),
        environment.backendEntryPath,
        "--bootstrap-fd",
        "3",
      ],
      entryPath: environment.backendEntryPath,
      cwd: environment.backendCwd,
      env: {
        ...backendChildEnvPatch(),
        ...desktopGoogleClients(yield* HostProcess.Environment),
        ELECTRON_RUN_AS_NODE: "1",
        EXODUS_DESKTOP_SHELL_DISCOVERY_PENDING: "1",
        EXODUS_CLI_PATH: Option.getOrUndefined(input.cliPath),
        [DESKTOP_HOST_SCOPE_ENV]: input.hostScope,
      },
      extendEnv: true,
      bootstrap,
      bootstrapDelivery: "fd3",
      httpBaseUrl: backendExposure.httpBaseUrl,
      captureOutput: true,
      preflightFailure: Option.none(),
    } satisfies DesktopBackendStartConfig;
  },
);

export const resolveWslStartConfig = Effect.fn("desktop.backendConfiguration.resolveWsl")(
  function* (
    input: SharedBootstrapInput & {
      readonly port: number;
      readonly distro: string | null;
      readonly primary?: boolean;
      readonly selectionFailure?: string;
    },
  ): Effect.fn.Return<
    DesktopBackendStartConfig,
    never,
    | DesktopEnvironment.DesktopEnvironment
    | DesktopWslEnvironment.DesktopWslEnvironment
    | DesktopWslServerTree.DesktopWslServerTree
    | FileSystem.FileSystem
  > {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const wslEnvironment = yield* DesktopWslEnvironment.DesktopWslEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const env = yield* HostProcess.Environment;

    // Primary WSL is local-only; a broken localhost relay must never widen its listener.
    const wslBindHost = input.primary ? "127.0.0.1" : "0.0.0.0";

    const bootstrap = {
      mode: "desktop" as const,
      noBrowser: true,
      port: input.port,
      // Omit t3Home to keep the Linux backend from sharing the primary's Windows SQLite file.
      host: wslBindHost,
      desktopBootstrapToken: input.bootstrapToken,
      desktopBootstrapSecret: input.bootstrapSecret,
      ...input.secretStore,
      // PortSchema rejects 0 even when Tailscale Serve is disabled.
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
      ...buildObservabilityFragment(input.observabilitySettings),
    };

    const archivePath = environment.path.join(environment.resourcesPath, WSL_RUNTIME_ARCHIVE_NAME);
    const archiveHashPath = environment.path.join(
      environment.resourcesPath,
      WSL_RUNTIME_ARCHIVE_HASH_NAME,
    );

    const hasArchive = environment.isPackaged
      ? yield* fileSystem.exists(archivePath).pipe(Effect.orElseSucceed(() => false))
      : false;
    const archiveHash = hasArchive
      ? yield* fileSystem.readFileString(archiveHashPath).pipe(
          Effect.map(parseWslRuntimeArchiveHash),
          Effect.orElseSucceed(() => null),
        )
      : null;
    const requireRuntimeArchive = environment.isPackaged && input.primary === true;
    if (!requireRuntimeArchive && hasArchive && archiveHash === null) {
      yield* Effect.logWarning(
        "Ignoring the WSL runtime archive because its SHA-256 identity is missing or invalid; launching from the mounted server tree instead.",
        { hashPath: archiveHashPath },
      );
    }

    const preflight =
      input.selectionFailure !== undefined
        ? ({ _tag: "Failed", fatal: true, reason: input.selectionFailure } as const)
        : yield* runWslPreflight({
            distro: input.distro,
            runtimeArchive:
              archiveHash === null
                ? null
                : {
                    windowsPath: archivePath,
                    runtimeId: `sha256-${archiveHash}`,
                    sha256: archiveHash,
                  },
            allowBuild: !environment.isPackaged,
            requireRuntimeArchive,
          });

    // Pin the preflight distro so a default change cannot race backend startup.
    const runningDistro = preflight._tag === "Ready" ? preflight.runningDistro : null;
    const distroForConfig = runningDistro ?? input.distro;

    const distroIp =
      input.primary || runningDistro === null
        ? Option.none<string>()
        : yield* wslEnvironment.getDistroIp(runningDistro);
    const rendererHost = Option.filter(distroIp, (ip) => !isLocalHostIpv4(ip)).pipe(
      Option.getOrElse(() => "127.0.0.1"),
    );
    const httpBaseUrl = new URL(`http://${rendererHost}:${input.port}`);

    const distroArgs = distroForConfig ? ["-d", distroForConfig] : [];
    const forwardedEnv: Record<string, string> = {
      [DESKTOP_HOST_SCOPE_ENV]: input.hostScope,
      ...desktopGoogleClients(env),
    };
    for (const name of WSL_FORWARDED_ENV_NAMES) {
      const value = env[name];
      if (value !== undefined && value.length > 0) forwardedEnv[name] = value;
    }

    const parentEnvWithoutT3Home: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(env)) {
      if (key === "EXODUS_HOME") continue;
      parentEnvWithoutT3Home[key] = value;
    }
    const wslEnv = mergeWslEnv(parentEnvWithoutT3Home.WSLENV, forwardedEnv);

    const baseConfig = {
      executablePath: "wsl.exe",
      entryPath:
        preflight._tag === "Ready" ? preflight.windowsEntryPath : environment.backendEntryPath,
      cwd: environment.backendCwd,
      env: {
        ...parentEnvWithoutT3Home,
        ...backendChildEnvPatch(),
        ...forwardedEnv,
        ...(wslEnv !== undefined ? { WSLENV: wslEnv } : {}),
      },
      // env already excludes EXODUS_HOME; merging the host env would restore it.
      extendEnv: false,
      bootstrap,
      bootstrapDelivery: "stdin" as const,
      httpBaseUrl,
      captureOutput: true,
      ...(runningDistro !== null ? { runningDistro } : {}),
    };

    // Explicit --dev-url keeps WSL state in dev/ rather than userdata/.
    const devUrlArgs = Option.match(environment.devServerUrl, {
      onNone: () => [] as ReadonlyArray<string>,
      onSome: (url) => ["--dev-url", url.href],
    });

    if (preflight._tag === "Failed") {
      const retryLimit =
        preflight.retryLimit ?? (preflight.fatal ? undefined : WSL_TRANSIENT_PREFLIGHT_RETRY_LIMIT);
      return {
        ...baseConfig,
        args: [...distroArgs, "--", "node", "--version"],
        preflightFailure: Option.some({
          reason: preflight.reason,
          fatal: preflight.fatal,
          ...(retryLimit === undefined ? {} : { retryLimit }),
        }),
      } satisfies DesktopBackendStartConfig;
    }

    // wsl.exe --exec omits the login-shell PATH needed to find provider CLIs and npm.
    const runtime = preflight.runtime;
    const launchPath =
      runtime.kind === "executable"
        ? `${WSL_SERVER_SYSTEM_PATH}:${preflight.resolvedPath}`
        : `${nodeBinDirOf(runtime.nodePath)}:${WSL_SERVER_SYSTEM_PATH}:${preflight.resolvedPath}`;
    const command =
      runtime.kind === "executable"
        ? [runtime.entryPath]
        : [runtime.nodePath, runtime.linuxEntryPath];

    return {
      ...baseConfig,
      args: [
        ...distroArgs,
        // WSL otherwise inherits the Windows-mounted desktop working directory.
        "--cd",
        "~",
        "--exec",
        "env",
        `PATH=${launchPath}`,
        ...(input.primary ? ["EXODUS_TAILSCALE_SERVE=false"] : []),
        ...(preflight.t3Home === null ? [] : [`EXODUS_HOME=${preflight.t3Home}`]),
        ...command,
        "--bootstrap-fd",
        "0",
        ...(input.primary
          ? ["--mode", "desktop", "--host", wslBindHost, "--port", String(input.port)]
          : []),
        ...devUrlArgs,
      ],
      preflightFailure: Option.none(),
      ...(preflight.runtimeId === undefined
        ? {}
        : { wslRuntimeId: preflight.runtimeId, wslT3Home: preflight.t3Home }),
    } satisfies DesktopBackendStartConfig;
  },
);

/** @public */

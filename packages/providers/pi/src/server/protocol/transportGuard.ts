// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the private CLI file during synchronous module resolution.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Resolve package-adjacent interpreter paths before provider services exist.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import { PI_TRANSPORT_GUARD_MESSAGES } from "@exodus/provider-core/server/errors";
import { supportsProtectedPiHost } from "@exodus/provider-core/server/toolCeiling";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import pins from "../../../../../../pins.json" with { type: "json" };
import { resolvePinnedPiPackageRoot } from "../execution/pinnedPiPackage.ts";
import { isDesktopSkillPath } from "../session/skillFilter.ts";
import { PI_EXECUTION_GUARD_ENV, PI_TRANSPORT_GUARD_SOURCE } from "./transportGuardSource.ts";

export class PiTransportGuardUnavailable extends Schema.TaggedError<
  PiTransportGuardUnavailable,
  { readonly brand: unique symbol }
>()("PiTransportGuardUnavailable", {
  reason: Schema.optional(Schema.Literals(["unsupported_host", "bundled_runtime_required"])),
  platform: Schema.optional(Schema.String),
  architecture: Schema.optional(Schema.String),
}) {
  override get message() {
    if (this.reason === "unsupported_host" && this.platform && this.architecture) {
      return protectedPiHostUnavailable(this.platform, this.architecture);
    }
    return this.reason === undefined
      ? "Pi execution has no supported pinned guard or Run credential."
      : PI_TRANSPORT_GUARD_MESSAGES[this.reason];
  }
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const piPin = pins.pi.artifacts["linux-x64"];

export const protectedPiHostUnavailable = (platform: string, architecture: string) =>
  `Protected local Pi sessions are not available on ${platform}/${architecture}. Connect to a supported Host.`;

class PiExecutableResolutionError extends Schema.TaggedError<
  PiExecutableResolutionError,
  { readonly brand: unique symbol }
>()("PiExecutableResolutionError", { cause: Schema.Defect() }) {
  override get message() {
    return isBundledNodeUnavailable(this.cause)
      ? this.cause.message
      : "Could not resolve the bundled Pi executable. Check the Exodus installation.";
  }
}

export const resolvePinnedPiExecutable = Effect.try({
  try: () => {
    // The RPC entry is exported, but the CLI bundle is private to the package.
    const executable = NodePath.join(resolvePinnedPiPackageRoot(), piPin.executableSubpath);
    if (!NodeFS.statSync(executable).isFile()) {
      throw new Error("The bundled Pi executable is not a file.");
    }
    return executable;
  },
  catch: (cause) => new PiExecutableResolutionError({ cause }),
});

export function usesPinnedPiRuntime(binary: string): boolean {
  return binary === "" || binary === "pi";
}

interface PiLaunch {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

export class PiBundledNodeUnavailable extends Schema.TaggedError<
  PiBundledNodeUnavailable,
  { readonly brand: unique symbol }
>()("PiBundledNodeUnavailable", {}) {
  override get message() {
    return "This Exodus installation is missing its bundled Node runtime for Pi. Reinstall or update Exodus.";
  }
}

const isBundledNodeUnavailable = Schema.is(PiBundledNodeUnavailable);

// Like bundled Pi entry resolution, this must also work in status probes and restored
// sessions where the capability contract does not provide FileSystem or Path services.
export const resolveArchivePiNode = (
  serverExecutable: string,
  platform: "linux" | "win32" | "darwin",
) =>
  Effect.try({
    try: () => {
      const server = NodeFS.realpathSync(serverExecutable);
      const expected = NodePath.join(
        NodePath.dirname(server),
        "runtime",
        platform === "win32" ? "node.exe" : "node",
      );
      const actual = NodeFS.realpathSync(expected);
      if (actual !== expected || !NodeFS.statSync(actual).isFile())
        throw new PiBundledNodeUnavailable();
      return actual;
    },
    catch: () => new PiBundledNodeUnavailable(),
  });

export const resolveLinuxArchivePiNode = (executable: string) =>
  resolveArchivePiNode(executable, "linux");

const resolvePiNodeLauncher = Effect.gen(function* () {
  // A Node single-executable runs its embedded server again when invoked as a child.
  // A packaged Linux/WSL runtime must not depend on the distro's ambient Node.
  const isExecutable = yield* HostProcess.IsExecutable;
  const executable = yield* HostProcess.ExecutablePath;
  const platform = yield* HostProcess.Platform;
  const command = isExecutable
    ? platform === "linux" || platform === "win32" || platform === "darwin"
      ? yield* resolveArchivePiNode(executable, platform)
      : "node"
    : executable;
  const electron = process.versions.electron !== undefined;
  return ({ args, env }: PiLaunch) => ({
    command,
    args,
    env: electron ? { ...env, ELECTRON_RUN_AS_NODE: "1" } : env,
  });
});

export function resolvePiLaunchCommand(binary: string, launch: PiLaunch) {
  return usesPinnedPiRuntime(binary)
    ? Effect.map(
        Effect.all([resolvePinnedPiExecutable, resolvePiNodeLauncher]),
        ([entry, launchWithNode]) =>
          launchWithNode({ args: [entry, ...launch.args], env: launch.env }),
      ).pipe(
        Effect.catchTags({
          PiBundledNodeUnavailable: (cause) =>
            Effect.fail(new PiExecutableResolutionError({ cause })),
        }),
      )
    : Effect.succeed({ ...launch, command: binary });
}

export const preparePiTransportGuard = Effect.fn("PiTransportGuard.prepare")(function* (input: {
  readonly binary: string;
  readonly bridge: string;
  readonly documentWorker?:
    | { readonly command: string; readonly entrypoint?: string | undefined }
    | undefined;
  readonly session: McpProviderSessionConfig;
  readonly model: string;
  readonly effort: string;
  readonly skillPaths: readonly string[];
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const execution = input.session.execution;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  if (execution === undefined) return yield* new PiTransportGuardUnavailable();
  const supported = supportsProtectedPiHost(platform, architecture);
  const windows = platform === "win32";
  const nativeDesktop = windows || platform === "darwin";
  // The package JS bytes are shared. The native desktop tier must use the bundled
  // entry, the restricted Host-bridge catalog, and the same signed-off hash set.
  const supportedLaunch =
    supported &&
    ((platform === piPin.platform && architecture === piPin.arch) ||
      (nativeDesktop && usesPinnedPiRuntime(input.binary)));
  if (!supportedLaunch) {
    return yield* new PiTransportGuardUnavailable({
      reason: supported ? "bundled_runtime_required" : "unsupported_host",
      ...(!supported ? { platform, architecture } : {}),
    });
  }
  const entry = yield* fs.realPath(
    usesPinnedPiRuntime(input.binary) ? yield* resolvePinnedPiExecutable : input.binary,
  );
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-pi-guard-" });
  const preload = path.join(directory, "guard.mjs");
  yield* fs.writeFileString(preload, PI_TRANSPORT_GUARD_SOURCE);
  const context = yield* encodeJson({
    runId: execution.runId,
    bindingId: execution.bindingId,
    bindingGeneration: execution.bindingGeneration,
    token: execution.barrierToken,
    endpoint: execution.barrierEndpoint,
    mcp: input.session.endpoint,
    mcpToken: input.session.authorizationHeader.replace(/^Bearer\s+/, ""),
    model: input.model,
    effort: input.effort,
    skillPaths: nativeDesktop
      ? [...new Set(input.skillPaths.filter((path) => isDesktopSkillPath(path, platform)))]
      : input.skillPaths,
    bridge: input.bridge,
    ...(input.documentWorker ? { documentWorker: input.documentWorker } : {}),
    entry,
    entryHash: piPin.sha256,
    hashes: piPin.executionGuardInputs,
  });
  const launchWithNode = yield* resolvePiNodeLauncher;
  return (launch: PiLaunch) => {
    const env: NodeJS.ProcessEnv = { ...launch.env };
    // Preloads supplied by an instance must never run before the transport guard.
    for (const key of Object.keys(env)) {
      if (
        ["NODE_OPTIONS", "NODE_PATH", PI_EXECUTION_GUARD_ENV, "ELECTRON_RUN_AS_NODE"].includes(
          key.toUpperCase(),
        )
      )
        delete env[key];
    }
    env[PI_EXECUTION_GUARD_ENV] = context;
    return launchWithNode({
      args: ["--import", NodeURL.pathToFileURL(preload, { windows }).href, entry, ...launch.args],
      env,
    });
  };
});

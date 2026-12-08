// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the private CLI file during synchronous module resolution.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import pins from "../../../../../../pins.json" with { type: "json" };
import { resolvePinnedPiPackageRoot } from "../execution/pinnedPiPackage.ts";
import { PI_EXECUTION_GUARD_ENV, PI_TRANSPORT_GUARD_SOURCE } from "./transportGuardSource.ts";

export class PiTransportGuardUnavailable extends Schema.TaggedError<
  PiTransportGuardUnavailable,
  { readonly brand: unique symbol }
>()("PiTransportGuardUnavailable", {
  reason: Schema.optional(Schema.Literal("native_windows")),
}) {
  override get message() {
    return "Pi execution has no supported pinned guard or Run credential.";
  }
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const piPin = pins.pi.artifacts["linux-x64"];

class PiExecutableResolutionError extends Schema.TaggedError<
  PiExecutableResolutionError,
  { readonly brand: unique symbol }
>()("PiExecutableResolutionError", { cause: Schema.Defect() }) {
  override get message() {
    return "Could not resolve the bundled Pi executable. Check the Exodus installation.";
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

export class PiBundledNodeUnavailable extends Schema.TaggedError<PiBundledNodeUnavailable>()(
  "PiBundledNodeUnavailable",
  {},
) {
  override get message() {
    return "This Exodus installation is missing its bundled Node runtime for Pi. Reinstall or update Exodus.";
  }
}

export const resolveLinuxArchivePiNode = Effect.fn("PiTransportGuard.resolveLinuxArchiveNode")(
  function* (serverExecutable: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const packageExecutable = yield* fs
      .realPath(serverExecutable)
      .pipe(Effect.mapError(() => new PiBundledNodeUnavailable()));
    const expected = path.join(path.dirname(packageExecutable), "runtime", "node");
    const actual = yield* fs
      .realPath(expected)
      .pipe(Effect.mapError(() => new PiBundledNodeUnavailable()));
    // The archive stages a regular executable here; a symlink could retarget a different Node.
    if (actual !== expected) return yield* new PiBundledNodeUnavailable();
    const info = yield* fs.stat(actual).pipe(Effect.mapError(() => new PiBundledNodeUnavailable()));
    if (info.type !== "File") return yield* new PiBundledNodeUnavailable();
    return actual;
  },
);

const resolvePiNodeLauncher = Effect.gen(function* () {
  // A Node single-executable runs its embedded server again when invoked as a child.
  // A packaged Linux/WSL runtime must not depend on the distro's ambient Node.
  const isExecutable = yield* HostProcess.IsExecutable;
  const executable = yield* HostProcess.ExecutablePath;
  const platform = yield* HostProcess.Platform;
  const command = isExecutable
    ? platform === "linux"
      ? yield* resolveLinuxArchivePiNode(executable)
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
      )
    : Effect.succeed({ ...launch, command: binary });
}

export const preparePiTransportGuard = Effect.fn("PiTransportGuard.prepare")(function* (input: {
  readonly binary: string;
  readonly bridge: string;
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
  if (platform !== piPin.platform || architecture !== piPin.arch) {
    return yield* new PiTransportGuardUnavailable(
      platform === "win32" ? { reason: "native_windows" } : {},
    );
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
    skillPaths: input.skillPaths,
    bridge: input.bridge,
    entry,
    entryHash: piPin.sha256,
    hashes: piPin.executionGuardInputs,
  });
  const launchWithNode = yield* resolvePiNodeLauncher;
  return (launch: PiLaunch) => {
    const env: NodeJS.ProcessEnv = { ...launch.env, [PI_EXECUTION_GUARD_ENV]: context };
    // Preloads supplied by an instance must never run before the transport guard.
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    return launchWithNode({ args: ["--import", preload, entry, ...launch.args], env });
  };
});

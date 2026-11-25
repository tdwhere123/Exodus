import * as NodeURL from "node:url";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import pins from "../../../../../pins.json" with { type: "json" };
import { PI_EXECUTION_GUARD_ENV, PI_TRANSPORT_GUARD_SOURCE } from "./transportGuardSource.ts";

class PiTransportGuardUnavailable extends Schema.TaggedError<
  PiTransportGuardUnavailable,
  { readonly brand: unique symbol }
>()("PiTransportGuardUnavailable", {}) {
  override get message() {
    return "Pi execution has no supported pinned guard or Run credential.";
  }
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const piPin = pins.pi.artifacts["linux-x64"];

export function resolvePinnedPiExecutable(): string {
  // The exported RPC entry lives beside the CLI, which the package does not export.
  const entry = import.meta.resolve("@earendil-works/pi-coding-agent/rpc-entry");
  return NodeURL.fileURLToPath(new URL(`../../${piPin.executableSubpath}`, entry));
}

export function usesPinnedPiRuntime(binary: string): boolean {
  return binary === "" || binary === "pi";
}

export function resolvePiLaunchCommand(binary: string, args: readonly string[]) {
  return usesPinnedPiRuntime(binary)
    ? { command: "node", args: [resolvePinnedPiExecutable(), ...args] }
    : { command: binary, args };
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
  if (execution === undefined || platform !== piPin.platform || architecture !== piPin.arch) {
    return yield* new PiTransportGuardUnavailable();
  }
  const entry = yield* fs.realPath(
    usesPinnedPiRuntime(input.binary) ? resolvePinnedPiExecutable() : input.binary,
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
  return (launch: { readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv }) => {
    const env: NodeJS.ProcessEnv = { ...launch.env, [PI_EXECUTION_GUARD_ENV]: context };
    // Preloads supplied by an instance must never run before the transport guard.
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    return { command: "node", args: ["--import", preload, entry, ...launch.args], env };
  };
});

import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as HostProcess from "@t3tools/shared/HostProcess";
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

export const preparePiTransportGuard = Effect.fn("PiTransportGuard.prepare")(function* (input: {
  readonly binary: string;
  readonly bridge: string;
  readonly home: string;
  readonly session: McpProviderSessionConfig;
  readonly model: string;
  readonly effort: string;
  readonly skillPaths: readonly string[];
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pin = pins.pi.artifacts["linux-x64"];
  const execution = input.session.execution;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  if (execution === undefined || platform !== pin.platform || architecture !== pin.arch) {
    return yield* new PiTransportGuardUnavailable();
  }
  const entry = yield* fs.realPath(
    input.binary === "pi" || input.binary === path.join(input.home, pin.launcher.path.slice(2))
      ? path.join(input.home, pin.executablePath.slice(2))
      : input.binary,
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
    entryHash: pin.sha256,
    hashes: pin.executionGuardInputs,
  });
  return (launch: { readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv }) => {
    const env: NodeJS.ProcessEnv = { ...launch.env, [PI_EXECUTION_GUARD_ENV]: context };
    // Preloads supplied by an instance must never run before the transport guard.
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    return { command: "node", args: ["--import", preload, entry, ...launch.args], env };
  };
});

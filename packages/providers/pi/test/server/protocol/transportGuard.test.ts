import { assert, it } from "@effect/vitest";
import {
  BindingId,
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { preparePiTransportGuard } from "../../../src/server/protocol/transportGuard.ts";

const session: McpProviderSessionConfig = {
  environmentId: EnvironmentId.make("guard-fixture"),
  threadId: ThreadId.make("guard-fixture-thread"),
  providerSessionId: "guard-fixture-session",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: "http://127.0.0.1:41721/mcp",
  authorizationHeader: "Bearer only-a-fixture",
  browserToolsAvailable: false,
  execution: {
    bindingId: BindingId.make("guard-fixture-binding"),
    bindingGeneration: 1,
    runId: RunId.make("guard-fixture-run"),
    barrierEndpoint: "http://127.0.0.1:41721/mcp/execution-permit",
    barrierToken: "only-a-fixture",
  },
};

const attempt = (platform: NodeJS.Platform, credential: McpProviderSessionConfig) =>
  preparePiTransportGuard({
    binary: "pi",
    bridge: "no-fixture-bridge-is-needed",
    session: credential,
    model: "deepseek/deepseek-chat",
    effort: "high",
    skillPaths: [],
  }).pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Architecture, "x64"),
    Effect.provide(Layer.merge(FileSystem.layerNoop({}), Path.layer)),
    Effect.scoped,
    Effect.result,
  );

it.effect(
  "fails a protected native Windows x64 Pi launch before checking the CLI or contacting a model",
  () =>
    Effect.gen(function* () {
      const result = yield* attempt("win32", session);
      if (result._tag !== "Failure" || result.failure._tag !== "PiTransportGuardUnavailable") {
        return assert.fail("Expected PiTransportGuardUnavailable");
      }
      assert.equal(result.failure.reason, "native_windows");
    }),
);

it.effect("keeps other unavailable guard contexts closed and unclassified", () =>
  Effect.gen(function* () {
    const { execution: _execution, ...withoutRun } = session;
    for (const result of [yield* attempt("win32", withoutRun), yield* attempt("darwin", session)]) {
      if (result._tag !== "Failure" || result.failure._tag !== "PiTransportGuardUnavailable") {
        return assert.fail("Expected PiTransportGuardUnavailable");
      }
      assert.isUndefined(result.failure.reason);
    }
  }),
);

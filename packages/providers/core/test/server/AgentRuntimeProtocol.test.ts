import { describe, expect, it } from "@effect/vitest";
import { BindingId, EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  AgentRuntimeSessionError,
  AgentRuntimeUnavailableError,
  ExecutionPermitPort,
  executionPermitPortDefaultLayer,
  McpEndpointPort,
  ModelAuthPort,
  ResourceTrackerPort,
  type AgentRuntimeEvent,
  type AgentRuntimeSession,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const fakeConfig = (withExecution: boolean): McpProviderSessionConfig =>
  ({
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("t-1"),
    providerSessionId: "sess-1",
    providerInstanceId: "pi" as McpProviderSessionConfig["providerInstanceId"],
    endpoint: "http://127.0.0.1:4100/mcp",
    authorizationHeader: "Bearer tok-1",
    browserToolsAvailable: false,
    ...(withExecution
      ? {
          execution: {
            runId: "run-1" as NonNullable<McpProviderSessionConfig["execution"]>["runId"],
            bindingId: "bind-1" as NonNullable<McpProviderSessionConfig["execution"]>["bindingId"],
            bindingGeneration: 3,
            barrierEndpoint: "http://127.0.0.1:4100/permit",
            barrierToken: "bar-1",
            armContext: (_prefix, assemblyId) => Effect.succeed(`deliv:${assemblyId}`),
            finishContext: () => Effect.void,
            registerSteerContext: (_deliv, assemblyId) => Effect.succeed(assemblyId === "steer-ok"),
            finishSteerContext: () => Effect.void,
          },
        }
      : {}),
  }) satisfies McpProviderSessionConfig;

describe("AgentRuntimeProtocol", () => {
  it("constructs tagged protocol errors with distinct error tags and messages", () => {
    const sessErr = new AgentRuntimeSessionError({
      driver: "pi",
      operation: "openSession",
      detail: "boom",
    });
    const unavailErr = new AgentRuntimeUnavailableError({ driver: "pi", detail: "missing binary" });
    expect([sessErr._tag, unavailErr._tag]).toEqual([
      "AgentRuntimeSessionError",
      "AgentRuntimeUnavailableError",
    ]);
    expect(sessErr.message).toContain("openSession");
    expect(unavailErr.message).toContain("missing binary");
  });

  it.effect(
    "binds ExecutionPermitPort through executionPermitPortDefaultLayer without leaking V2 types",
    () =>
      Effect.gen(function* () {
        const permitPort = yield* ExecutionPermitPort;
        expect(permitPort.fromSessionConfig(undefined)).toBeUndefined();
        expect(permitPort.fromSessionConfig(fakeConfig(false))).toBeUndefined();
        const barrier = permitPort.fromSessionConfig(fakeConfig(true));
        expect(barrier?.runIdentity).toMatchObject({ runId: "run-1", bindingGeneration: 3 });
        expect(yield* barrier!.armContext("prefix", "asm-1")).toBe("deliv:asm-1");
        expect(yield* barrier!.registerSteerContext!("deliv:asm-1", "steer-ok")).toBe(true);
        expect(yield* barrier!.registerSteerContext!("deliv:asm-1", "steer-no")).toBe(false);
      }).pipe(Effect.provide(executionPermitPortDefaultLayer)),
  );

  it.effect(
    "resolves ResourceTrackerPort, ModelAuthPort, and McpEndpointPort as independent Effect services",
    () =>
      Effect.gen(function* () {
        const tracker = yield* ResourceTrackerPort;
        const auth = yield* ModelAuthPort;
        const mcp = yield* McpEndpointPort;
        const release = yield* tracker.trackLocalPiRoot({
          pid: 123,
          threadId: ThreadId.make("t-1"),
          bindingId: BindingId.make("bind-1"),
          bindingGeneration: 1,
          isLive: Effect.succeed(true),
        });
        yield* release;
        expect(yield* auth.withKeyedLock("pi", Effect.succeed("ok"))).toBe("ok");
        const issued = yield* mcp.issue({
          threadId: ThreadId.make("t-1"),
          providerInstanceId: "pi" as never,
        });
        expect(issued.endpoint).toBe("http://127.0.0.1:4100/mcp");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ResourceTrackerPort, {
              trackAgent: () => () => {},
              trackLocalPiRoot: () => Effect.succeed(Effect.void),
            }),
            Layer.succeed(ModelAuthPort, {
              credentials: () => Effect.die("unused"),
              withKeyedLock: (_key, task) => task,
            }),
            Layer.succeed(McpEndpointPort, {
              issue: () => Effect.succeed(fakeConfig(false)),
              setActive: () => Effect.void,
              clearActive: () => Effect.void,
              touch: () => Effect.void,
              revokeSession: () => Effect.void,
              revokeThread: () => Effect.void,
            }),
          ),
        ),
      ),
  );

  it("preserves unknown tokenUsage and contextUsage as undefined on settled turn events", () => {
    const settled: Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }> = {
      type: "turn.settled",
      turnId: "turn-1",
      timestamp: DateTime.nowUnsafe(),
      outcome: "completed",
      activeModel: "deliberate",
    };
    expect(settled.tokenUsage).toBeUndefined();
    expect(settled.contextUsage).toBeUndefined();
    const sessionCheck: Partial<AgentRuntimeSession> = { sessionId: "s-1" };
    expect(sessionCheck.sessionId).toBe("s-1");
  });
});

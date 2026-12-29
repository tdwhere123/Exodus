import { expect } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  MainSendCommand,
  MainSendResult,
  type MainSendPayload,
} from "@exodus/contracts/conversation";
import { EnvironmentId, RequestId, type EntityVersion } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import type { ModelReply } from "../model/localModelEndpoint.ts";
import type { makePiTestHarness } from "./piTestHarness.ts";
import type { productionPiLayer } from "../execution/executionRuntime.testkit.ts";

// Only inventory and environment telemetry are simulated. Their MCP registrations,
// caller checks and result filtering use the production implementations.
export const mainToolAdapters: NonNullable<
  NonNullable<Parameters<typeof productionPiLayer>[1]>["mainTools"]
> = {
  environment: {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("production-runtime-test")),
    getDescriptor: Effect.succeed({
      environmentId: EnvironmentId.make("production-runtime-test"),
      label: "Isolated environment fixture",
      serverVersion: "0.0.0-test",
      platform: { os: "linux", arch: "x64" },
      capabilities: { repositoryIdentity: false },
    }),
  },
  hosts: {
    list: () =>
      Effect.succeed({
        hosts: [
          {
            environmentId: "local",
            label: "Isolated local host",
            access: "local",
            presence: "online",
            os: "linux",
            arch: "x64",
            piReadiness: "ready",
            projects: [],
            resources: null,
          },
          {
            environmentId: EnvironmentId.make("ungranted-remote-host"),
            label: "Unshared remote host",
            access: "peer_direct",
            presence: "online",
            os: "darwin",
            arch: "arm64",
            piReadiness: "ready",
            projects: [],
            resources: null,
          },
        ],
      }),
    resources: () => Effect.die("Host resource reads are outside this fixture"),
  },
};

export const mainToolsPrincipal = verifyHumanOperatePrincipal({
  subject: "owner",
  sessionId: "main-tools-owner",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;
const decodeSend = Schema.decodeUnknownEffect(MainSendResult);
const decodeRequest = Schema.decodeUnknownSync(
  Schema.Struct({
    tools: Schema.optionalKey(
      Schema.Array(Schema.Struct({ function: Schema.Struct({ name: Schema.String }) })),
    ),
    messages: Schema.Array(
      Schema.Struct({
        role: Schema.String,
        tool_call_id: Schema.optionalKey(Schema.String),
        content: Schema.Unknown,
      }),
    ),
  }),
);

export const declaredMainTools = (body: unknown) =>
  (decodeRequest(body).tools ?? []).map((tool) => tool.function.name);

export const mainToolResult = (body: unknown, id: string) => {
  const content = decodeRequest(body).messages.find(
    (message) => message.role === "tool" && message.tool_call_id === id,
  )?.content;
  expect(content).toEqual(expect.any(String));
  return String(content);
};

export const mainToolReply = (
  id: string,
  name: string,
  args: Readonly<Record<string, unknown>> = {},
): ModelReply => ({ chunks: [{ toolCalls: [{ id, name, arguments: args }] }] });

// The model is scripted; Main admission, SQLite, MCP and the pinned Pi process are real.
// Never supply allowedToolIds here: production Main owns the frozen ceiling.
export const startMainTools = Effect.fn("MainToolsFixture.start")(function* (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
) {
  yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
  const dispatch = yield* makeCommandDispatch(mainToolsPrincipal);
  const sink = yield* EventSinkV2;
  const send = Effect.fn("MainToolsFixture.send")(function* (
    id: string,
    payload: MainSendPayload,
    expectedVersion: EntityVersion | null = null,
  ) {
    const start = pi.endpoint.requestCount;
    const { outcome } = yield* dispatch({
      command: MainSendCommand,
      requestId: RequestId.make(id),
      expectedVersion,
      payload,
    });
    if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
    const sent = yield* decodeSend(outcome.value);
    const result = yield* sink
      .stream({ bounded: true, threadId: sent.threadId, afterSequence: 0 })
      .pipe(
        Stream.filter(
          ({ event }) =>
            (event.type === "run.created" || event.type === "run.updated") &&
            event.payload.userMessageId === sent.messageId &&
            ["completed", "failed", "interrupted", "cancelled"].includes(event.payload.status),
        ),
        Stream.runHead,
        Effect.timeout("30 seconds"),
      );
    const { event } = Option.getOrThrow(result);
    if (event.type !== "run.created" && event.type !== "run.updated") {
      return yield* Effect.die("Expected a terminal Main run");
    }
    expect(event.payload.status).toBe("completed");
    const snapshot = yield* readExecutionSnapshot({ runId: event.payload.id });
    expect(snapshot).toMatchObject({
      snapshotId: sent.snapshotId,
      bindingId: sent.bindingId,
      bindingGeneration: sent.bindingGeneration,
    });
    return { ...sent, snapshot: snapshot!, requests: pi.endpoint.requests.slice(start) };
  });
  return { send };
});

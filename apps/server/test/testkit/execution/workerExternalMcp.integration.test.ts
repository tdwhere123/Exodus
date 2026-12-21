// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify the pinned fixture before registering tests.
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { StartWorkerResult, WorkRetryCommand } from "@exodus/contracts/work";
import { readWorkItemInTx } from "../../../src/work/item/workStore.ts";
import { waitForExodusCommit } from "./waitForExodusCommit.testkit.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { StartWorkerToolName } from "../../../src/transport/mcp/toolkits/communication/collaboration/tools.ts";
import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import { initializeMcp, mcpRequest } from "../access/executionHttpTestkit.ts";
import { makeBookMcpFixture } from "../access/externalMcp.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { productionPiLayer } from "./executionRuntime.testkit.ts";
import { acceptMcpCalls, target, invoke } from "./workerMcp.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const decodeReply = Schema.decodeUnknownEffect(StartWorkerResult);
const decodeRetry = Schema.decodeEffect(StartWorkerResult);
const delegate = Effect.fn("Books.delegate")(function* (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
  fixture: ReturnType<typeof makeBookMcpFixture>,
  entered: Promise<void>,
) {
  const { bot } = yield* (yield* BotService).createBot({
    name: "Reader",
    identityColor: "sage",
    defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
  });
  const registry = yield* fixture.configure(bot.botId);
  const {
    result: { threadId },
  } = yield* (yield* MainService).send({ botId: bot.botId, text: "Look up Penguin" });
  yield* Effect.promise(() => entered).pipe(Effect.timeout("20 seconds"));
  const caller = yield* (yield* SourceAuthorization).readLiveCallerByThread(threadId);
  assert(caller);
  const run = (yield* (yield* ProjectionStoreV2).getThreadProjection(threadId)).runs[0]!;
  const { config } = yield* (yield* McpSessionRegistry).issue({
    threadId,
    providerInstanceId: pi.instanceId,
    execution: { bindingId: caller.bindingId, bindingGeneration: caller.generation, runId: run.id },
  });
  const session = yield* initializeMcp(config);
  const response = yield* mcpRequest(
    config,
    "tools/call",
    {
      name: StartWorkerToolName,
      arguments: {
        requestId: "find-penguin",
        projectId: null,
        goal: "Look up Penguin",
        completionCondition: "Report the result",
        prompt: "Use the Books service to look up Penguin",
        externalMcp: target,
      },
    },
    session,
  );
  const body = yield* Effect.promise(() => response.text());
  const line = body.split("\n").find((line) => line.startsWith("data: "));
  const reply = JSON.parse(line === undefined ? body : line.slice(6)) as {
    result?: { isError?: boolean; structuredContent?: unknown };
  };
  expect(reply.result?.isError, body).not.toBe(true);
  return {
    registry,
    worker: yield* decodeReply(reply.result?.structuredContent),
  };
});

const retry = Effect.fn("Books.retry")(function* (worker: StartWorkerResult) {
  const { workItemId } = worker.workItem;
  const item = yield* waitForExodusCommit(
    readWorkItemInTx(workItemId),
    (value) =>
      value?.currentAttemptId === worker.attempt.attemptId &&
      value.status === "waiting" &&
      value.waitingReason === "failed",
    "10 seconds",
  );
  assert(item);
  return (yield* (yield* MainService).dispatch({
    command: WorkRetryCommand,
    requestId: RequestId.make("retry-" + worker.attempt.attemptId),
    payload: { workItemId, expectedVersion: item.version },
  })).outcome;
});

it.live.each(["revoked", "active"] as const)(
  "rechecks a %s grant before retry and never replays a claimed Worker MCP call",
  (grant) =>
    Effect.gen(function* () {
      const fixture = makeBookMcpFixture();
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [{ text: "Done" }],
            beforeReply: () => {
              entered.resolve();
              return release.promise;
            },
          },
          { status: 401, message: "Failed before tool dispatch" },
          {
            chunks: [
              {
                toolCalls: [
                  { id: "search", name: "tool_search", arguments: { query: "exodus_mcp_call" } },
                ],
              },
            ],
          },
          invoke("outside", '{"query":"other"}'),
          invoke("inside", target.argumentsJson),
          { status: 401, message: "Failed after tool dispatch" },
          { chunks: [{ text: "Reported" }] },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const { worker, registry } = yield* delegate(pi, fixture, entered.promise);
        if (grant === "revoked") {
          yield* registry.change({
            serverId: target.serverId,
            requestId: RequestId.make("revoke"),
            expectedVersion: 3,
            change: { kind: "grant", botId: worker.workItem.responsibleBotId, tools: [] },
          });
          expect(yield* retry(worker)).toMatchObject({
            kind: "error",
            error: { _tag: "permission_denied" },
          });
          expect(fixture.calls).toBe(0);
          return;
        }
        const outcome = yield* retry(worker);
        if (outcome.kind !== "success") return yield* Effect.die(JSON.stringify(outcome));
        const delegated = yield* decodeRetry(outcome.value);
        yield* acceptMcpCalls(delegated.childThreadId, fixture, ["outside", "inside"]);
        expect(yield* retry(delegated)).toMatchObject({
          kind: "error",
          error: { _tag: "permission_denied" },
        });
        expect(fixture.calls).toBe(1);
        expect(JSON.stringify(pi.endpoint.requests[4]?.body)).toContain("capability_denied");
        expect(JSON.stringify(pi.endpoint.requests[5]?.body)).toContain("catalog-result");
      }).pipe(
        Effect.ensuring(Effect.sync(() => release.resolve())),
        Effect.provide(productionPiLayer(pi, { externalMcp: fixture.io })),
      );
    }).pipe(Effect.provide(piTestServices)),
);

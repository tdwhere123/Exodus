// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify the pinned local Pi fixture.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { expect, it } from "@effect/vitest";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { StartWorkerResult } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { BotService } from "../../../src/bot/identity/BotService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { StartWorkerToolName } from "../../../src/transport/mcp/toolkits/communication/collaboration/tools.ts";
import { recordTerminalOriginObligationsInTx } from "../../../src/work/item/workTerminalOriginObligation.ts";
import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import { readWorkAttemptByChildThreadInTx } from "../../../src/work/item/workStore.ts";
import { initializeMcp, mcpRequest } from "../access/executionHttpTestkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { productionPiLayer } from "./executionRuntime.testkit.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";

const decodeWorkerToolReply = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({
        isError: Schema.optionalKey(Schema.Boolean),
        structuredContent: StartWorkerResult,
      }),
    }),
  ),
);

requirePinnedPiExecutable(NodeFS.existsSync);

it.live("delivers a confirmed projectless Worker failure to its real origin Main through Pi", () =>
  Effect.gen(function* () {
    const parentEntered = Promise.withResolvers<void>();
    const releaseParent = Promise.withResolvers<void>();
    const pi = yield* makePiTestHarness({
      replies: [
        {
          chunks: [{ text: "Origin initial reply." }],
          beforeReply: () => {
            parentEntered.resolve();
            return releaseParent.promise;
          },
        },
        { status: 401, message: "Fixture provider rejects the Worker request" },
      ],
    });

    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const bots = yield* BotService;
      const main = yield* MainService;
      const projectionReads = yield* ProjectionStoreV2;
      const registry = yield* McpSessionRegistry;
      const events = yield* OrchestrationEventStore;
      const { bot } = yield* bots.createBot({
        name: "Projectless Worker Origin",
        identityColor: "sage",
        defaultModel: {
          instanceId: pi.instanceId,
          model: "local-contract/baseline",
          effort: "off",
        },
      });
      yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
      yield* Effect.addFinalizer(() => Effect.sync(releaseParent.resolve));
      const sent = yield* main.send({
        requestId: RequestId.make("projectless-origin"),
        botId: bot.botId,
        text: "Start a private isolated Worker",
      });
      const { threadId, bindingId, bindingGeneration, projectId } = sent.result;
      expect(projectId).toBeNull();
      yield* Effect.promise(() => parentEntered.promise).pipe(Effect.timeout("15 seconds"));
      const parent = (yield* projectionReads.getThreadProjection(threadId)).runs[0]!;
      const { config } = yield* registry.issue({
        threadId,
        providerInstanceId: pi.instanceId,
        execution: { bindingId, bindingGeneration, runId: parent.id },
      });
      const session = yield* initializeMcp(config);
      const response = yield* mcpRequest(
        config,
        "tools/call",
        {
          name: StartWorkerToolName,
          arguments: {
            requestId: "projectless-work",
            projectId: null,
            goal: "Finish the isolated test task",
            completionCondition: "Return the result",
            prompt: "Run in the isolated workspace only",
          },
        },
        session,
      );
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.text());
      const line = body.split("\n").find((text) => text.startsWith("data: "));
      const reply = yield* decodeWorkerToolReply(line === undefined ? body : line.slice(6));
      expect(reply.result.isError, body).not.toBe(true);
      const accepted = reply.result.structuredContent;
      const terminal = yield* Effect.gen(function* () {
        const { commits } = yield* events.subscribeExodusCommits;
        while (true) {
          const current = yield* readWorkAttemptByChildThreadInTx(accepted.childThreadId);
          if (current?.phase === "result_committed") return current;
          yield* PubSub.take(commits);
        }
      }).pipe(Effect.scoped, Effect.timeout("15 seconds"));
      expect(terminal).toMatchObject({
        terminalOutcome: "failed",
        delegatedTaskId: expect.any(String),
      });
      // Hold Main before its task_status read can settle a competing legacy notice.
      const sql = yield* SqlClient.SqlClient;
      const legacyNotice = sql`
        SELECT kind FROM exodus_work_origin_confirmations WHERE attempt_id = ${terminal.attemptId}
      `;
      const receipt = sql`
        SELECT attempt_id FROM exodus_work_origin_notice_receipts WHERE attempt_id = ${terminal.attemptId}
      `;
      expect(yield* legacyNotice).toHaveLength(0);
      yield* sql`
        INSERT INTO exodus_work_origin_confirmations (attempt_id, kind, owed_at)
        VALUES (${terminal.attemptId}, 'confirmed', ${terminal.updatedAt})
      `;
      yield* recordTerminalOriginObligationsInTx("repair-on-startup");
      expect(yield* legacyNotice).toHaveLength(0);
      expect(yield* receipt).toHaveLength(0);
      pi.endpoint.enqueue(
        {
          chunks: [
            {
              toolCalls: [
                {
                  id: "read-worker-failure",
                  name: "mcp__exodus__task_status",
                  arguments: { taskId: terminal.delegatedTaskId! },
                },
              ],
            },
          ],
        },
        { chunks: [{ text: "Origin handled the failed Worker." }] },
      );
      releaseParent.resolve();
      const completion = yield* (yield* EventSinkV2)
        .stream({ bounded: true, threadId, afterSequence: 0, eventType: "message.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "message.updated" &&
              event.payload.delegatedCompletion?.taskIds.includes(terminal.delegatedTaskId!) ===
                true,
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.timeout("15 seconds"),
        );
      expect(completion.event.type).toBe("message.updated");
      const replyEvent = yield* (yield* EventSinkV2)
        .stream({ bounded: true, threadId, afterSequence: 0, eventType: "message.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "message.updated" &&
              event.payload.role === "assistant" &&
              !event.payload.streaming &&
              event.payload.text === "Origin handled the failed Worker.",
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.timeout("15 seconds"),
        );
      expect(replyEvent.event.type).toBe("message.updated");
      expect(pi.endpoint.requests).toHaveLength(4);
      expect(JSON.stringify(pi.endpoint.requests[2]?.body)).toContain("reached a terminal state");
      expect(JSON.stringify(pi.endpoint.requests[3]?.body)).toContain(
        "The outcome is confirmed: failed.",
      );
      expect(yield* receipt).toHaveLength(1);
      expect(yield* legacyNotice).toHaveLength(0);
      expect(
        yield* sql`
        SELECT message_id FROM exodus_messages
        WHERE thread_id = ${threadId} AND message_id = ${"worker-result:" + terminal.attemptId}
      `,
      ).toHaveLength(0);
    }).pipe(Effect.scoped, Effect.provide(productionPiLayer(pi, { withTaskStatus: true })));
  }).pipe(Effect.provide(piTestServices)),
);

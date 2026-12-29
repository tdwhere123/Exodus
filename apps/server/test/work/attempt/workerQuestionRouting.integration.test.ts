import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the pinned Pi fixture before registering tests.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { SetBotSkillsConfigCommand } from "@exodus/contracts/bot";
import {
  ExecutionSnapshotId,
  ToolId,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import {
  BindingId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ObservationDeliveryId,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type BotId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import {
  StartWorkerResult,
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
} from "@exodus/contracts/work";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import {
  runtimeResponseMessageId,
  RuntimeRequestActor,
  RuntimeRequestBotActor,
} from "../../../src/execution/binding/executionDispatch.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { decodeMessagePayload } from "../../../src/execution/projection/codecs.ts";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import * as QuestionReactor from "../../../src/execution/reactions/DelegatedTaskQuestionReactor.ts";
import * as ThreadSearch from "../../../src/execution/streams/ThreadSearch.ts";
import { McpInvocationContext } from "../../../src/protocol/command/McpInvocationContext.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  layerInProcessMcpServer,
  layerThreadToolkit,
} from "../../../src/transport/mcp/server/McpHttpServer.ts";
import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import { readWorkItemInTx } from "../../../src/work/item/workStore.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { requestMatterWorkInTx } from "../../../src/work/matter/matterWork.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject, operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../../testkit/execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../../testkit/pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const timestamp = "2026-11-25T00:00:00.000Z";
const projectId = ProjectId.make("worker-question-project");
const decodeWorker = Schema.decodeUnknownEffect(StartWorkerResult);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
type PiHarness = Effect.Success<ReturnType<typeof makePiTestHarness>>;

const layerQuestions = Layer.merge(
  QuestionReactor.layer.pipe(Layer.provide(ProjectionStore.layer)),
  layerThreadToolkit.pipe(
    Layer.provideMerge(layerInProcessMcpServer),
    Layer.provide(ThreadSearch.layer),
  ),
);

// Only the reactor loses the legacy view; admission and execution still write normal records.
const projectionFreeQuestionReactor = QuestionReactor.DelegatedTaskQuestionReactor.pipe(
  Effect.provide(
    QuestionReactor.layer.pipe(
      Layer.provide(
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThread: () => Effect.die("Worker question routing read legacy thread lineage"),
          getRuntimeRequest: () => Effect.die("Worker question routing read legacy requests"),
          getThreadRecords: () =>
            Effect.die("Worker question routing read legacy task or node records"),
        }),
      ),
    ),
  ),
);

const waitForThread = Effect.fn("WorkerQuestionTest.waitForThread")(function* (
  threadId: ThreadId,
  until: (state: ExecutionThreadProjection) => boolean,
) {
  const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
  const read = projectionReads.getThreadProjection(threadId);
  const current = yield* read;
  if (until(current)) return current;
  return yield* (yield* EventSinkV2).stream({ bounded: true, threadId, afterSequence: 0 }).pipe(
    Stream.mapEffect(() => read),
    Stream.filter(until),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
}, Effect.timeout("15 seconds"));

const startBot = Effect.fn("WorkerQuestionTest.startBot")(function* (
  pi: PiHarness,
  name: string,
  access: "read" | "work" = "read",
) {
  const orchestration = yield* InternalCommandWrites;
  const sql = yield* SqlClient.SqlClient;
  const bots = yield* BotService;
  const model = {
    instanceId: pi.instanceId,
    model: "local-contract/baseline",
    effort: "off",
  } as const;
  const {
    bot,
    mainConversation: { conversationId },
  } = yield* bots.createBot({
    name,
    identityColor: "sage",
    defaultModel: model,
  });
  const bindingId = BindingId.make(`question-binding:${name}`);
  const threadId = ThreadId.make(`question-thread:${name}`);
  const bindingGeneration = PositiveInt.make(1);
  yield* grantProject(`question-grant:${name}`, { botId: bot.botId, projectId, access });
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES (${bindingId}, ${conversationId}, ${bot.botId}, 'bot_main', ${bindingGeneration},
      ${projectId}, ${pi.cwd}, ${threadId}, 'valid', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_current_bindings
      (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
    VALUES (${bindingId}, ${conversationId}, ${bot.botId}, 'bot_main', NULL, 1, ${timestamp})
  `;
  yield* orchestration({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId,
    title: name,
    modelSelection: model,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const admission = yield* CommandAdmission;
  const receipt = yield* admission.admit(
    {
      command: SetBotSkillsConfigCommand,
      requestId: RequestId.make(`question-run:${name}`),
      expectedVersion: null,
      payload: { botId: bot.botId, skills: [] },
    },
    Effect.succeed({
      value: [],
      changes: [],
      effects: [
        {
          threadId,
          snapshot: {
            snapshotId: ExecutionSnapshotId.make(`question-snapshot:${name}`),
            bindingId,
            bindingGeneration,
            conversationId,
            projectId,
            t3ThreadId: threadId,
            modelSelection: model,
            workspaceIdentity: {
              cwd: pi.cwd,
              cwdSource: "projectRoot",
              trackedRoots: [],
              extraRoots: [],
            },
            allowedToolIds: [ToolId.make("read"), ToolId.make("write")],
            allowedSkillIds: [],
            toolPolicyRevision: Revision.make(1),
            createdAt: timestamp,
          },
          request: {
            type: "exodus.native.dispatch",
            create: null,
            message: {
              type: "message.dispatch",
              messageId: MessageId.make(`question-prompt:${name}`),
              text: "Coordinate a Worker task.",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            },
          },
        },
      ],
    }),
  );
  expect(receipt.outcome.kind).toBe("success");
  return { bot, bindingId, bindingGeneration, threadId };
});

type BotFixture = Effect.Success<ReturnType<typeof startBot>>;

const admitBotWorker = Effect.fn("WorkerQuestionTest.admitBotWorker")(function* (
  parent: BotFixture,
  runId: RunId,
) {
  const auth = yield* SourceAuthorization;
  const caller = yield* auth.readLiveCallerByThread(parent.threadId);
  if (caller?.conversationId == null) return yield* Effect.die("Expected the origin Bot binding.");
  const work = yield* WorkService;
  const receipt = yield* work.startWorker(
    {
      requestId: RequestId.make("question-worker"),
      payload: {
        origin: {
          bindingId: caller.bindingId,
          conversationId: caller.conversationId,
          messageId: null,
          initiator: { kind: "bot", botId: caller.botId },
          audience: { kind: "bot_private", botId: caller.botId },
        },
        responsibleBotId: caller.botId,
        projectId,
        goal: "Check the color",
        completionCondition: "Report the result",
        prompt: "Check the color before reporting.",
      },
    },
    { kind: "bot", caller, runId },
  );
  if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
  return yield* decodeWorker(receipt.outcome.value);
});

const admitAutomationWorker = Effect.fn("WorkerQuestionTest.admitAutomationWorker")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const deliveryId = ObservationDeliveryId.make("question-automation-delivery");
  const action = yield* encodeJson({
    schemaVersion: 1,
    executorKind: "bot_worker",
    subject: "Automated color check",
    params: {},
    toolIds: [],
    audience: { kind: "bot_private", botId },
  });
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, status, version, created_at, updated_at
    ) VALUES ('question-subscription', 'webhook', 'question-hook', 'user:test', 'all',
      'user_private', 'user', 'active', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_observation_rules (
      rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
      creator_kind, action_json, status, version, created_at, updated_at
    ) VALUES ('question-rule', 'question-subscription', 'bot_worker', ${botId}, ${projectId},
      'user', ${action}, 'active', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_observation_deliveries (
      delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
      event_ids_json, source_refs_json, status, created_at, updated_at
    ) VALUES (${deliveryId}, 'question-subscription', 'question-rule', 1, 'worker_execution',
      ${deliveryId}, '[]', '[]', 'admitted', ${timestamp}, ${timestamp})
  `;
  const work = yield* WorkService;
  const initiator = { kind: "automation", deliveryId } as const;
  const receipt = yield* work.startWorker(
    {
      requestId: RequestId.make("question-automation-worker"),
      payload: {
        origin: {
          bindingId: null,
          conversationId: null,
          messageId: null,
          initiator,
          audience: { kind: "bot_private", botId },
        },
        responsibleBotId: botId,
        projectId,
        goal: "Check the color",
        completionCondition: "Report the result",
        prompt: "Check the color before reporting.",
      },
    },
    { ...initiator, authorize: () => Effect.succeed({}) },
  );
  if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
  return yield* decodeWorker(receipt.outcome.value);
});

const appendDurableQuestion = Effect.fn("WorkerQuestionTest.appendDurableQuestion")(function* (
  threadId: ThreadId,
) {
  const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
  const { runs, turnItems } = yield* projectionReads.getThreadProjection(threadId);
  const run = runs[0];
  if (run === undefined || run.rootNodeId === null)
    return yield* Effect.die("Expected a Worker run.");
  const eventSink = yield* EventSinkV2;
  const requestId = RuntimeRequestId.make("worker-color-question");
  const nodeId = NodeId.make("worker-color-question-node");
  const now = yield* DateTime.now;
  const event = { threadId, runId: run.id, nodeId, occurredAt: now };
  const question = {
    ...event,
    id: EventId.make("worker-color-question-request"),
    type: "runtime-request.updated",
    payload: {
      id: requestId,
      nodeId,
      kind: "user_input",
      status: "pending",
      providerTurnId: null,
      nativeRequestRef: null,
      createdAt: now,
      resolvedAt: null,
      responseCapability: { type: "message" },
    },
  } as const;
  yield* eventSink.write({
    events: [
      {
        ...event,
        id: EventId.make("worker-color-question-node"),
        type: "node.updated",
        payload: {
          id: nodeId,
          threadId,
          runId: run.id,
          rootNodeId: run.rootNodeId,
          parentNodeId: run.rootNodeId,
          kind: "user_input_request",
          status: "pending",
          countsForRun: false,
          providerThreadId: run.providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: requestId,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: null,
        },
      },
      question,
      {
        ...event,
        id: EventId.make("worker-color-question-item"),
        type: "turn-item.updated",
        payload: {
          id: TurnItemId.make("worker-color-question-item"),
          threadId,
          runId: run.id,
          nodeId,
          providerThreadId: run.providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: turnItems.length + 1,
          type: "user_input_request",
          requestId,
          status: "pending",
          title: null,
          questions: [
            { id: "color", question: "Which color?", header: "Color", required: true, options: [] },
          ],
          startedAt: now,
          completedAt: null,
          updatedAt: now,
        },
      },
    ],
  });
  return question;
});

const clientInfo = { name: "worker-question-test", version: "1.0.0" };
const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo,
  initializePayload: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo },
  getClient: Effect.die("No outbound MCP client in this fixture."),
});

const pendingRequestTool = Effect.fn("WorkerQuestionTest.pendingRequestTool")(function* (
  bot: BotFixture,
  runId: RunId,
  providerInstanceId: PiHarness["instanceId"],
) {
  const registry = yield* McpSessionRegistry;
  const server = yield* McpServer.McpServer;
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* SourceAuthorization;
  const { threadId, bindingId, bindingGeneration } = bot;
  const { config } = yield* registry.issue({
    threadId,
    providerInstanceId,
    execution: { runId, bindingId, bindingGeneration },
  });
  const scope = yield* registry.resolve(config.authorizationHeader.slice("Bearer ".length));
  if (scope === undefined) return yield* Effect.die("Expected an issued Bot credential.");
  return (args: Record<string, unknown>) =>
    server
      .callTool({
        name: "exodus_pending_request",
        arguments: args,
      })
      .pipe(
        Effect.provideService(McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
        Effect.provideService(SourceAuthorization, auth),
        Effect.provideService(SqlClient.SqlClient, sql),
      );
});

const expectDenied = Effect.fn("WorkerQuestionTest.expectDenied")(function* (
  response: Effect.Success<ReturnType<Effect.Success<ReturnType<typeof pendingRequestTool>>>>,
) {
  expect(response.isError).toBe(true);
  expect(yield* encodeJson(response)).toContain("capability_denied");
});

interface ScenarioControls {
  readonly waitForModelRequest: (ordinal: 1 | 2 | 3) => Effect.Effect<void, Cause.TimeoutError>;
  readonly releaseParent: () => void;
  readonly releaseWorker: () => void;
}

const startScenario = Effect.fn("WorkerQuestionTest.startScenario")(function* (
  pi: PiHarness,
  channel: "bot" | "automation",
  { waitForModelRequest }: ScenarioControls,
  access: "read" | "work" = "read",
) {
  yield* (yield* ProjectService).create({
    projectId,
    workspaceRoot: pi.cwd,
    title: "Question project",
    commandId: CommandId.make("create-question-project"),
  });
  yield* runDaemonWithOptions({ concurrency: 8, livenessPollIntervalMs: 100 }).pipe(
    Effect.forkScoped,
  );
  const orchestration = yield* InternalCommandWrites;
  const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
  const parent = yield* startBot(pi, "Origin", access);
  const parentState = projectionReads.getThreadProjection(parent.threadId);
  const active = yield* waitForThread(parent.threadId, ({ runs }) => runs[0]?.status === "running");
  const parentRunId = active.runs[0]!.id;
  yield* waitForModelRequest(1);
  const worker =
    channel === "automation"
      ? yield* admitAutomationWorker(parent.bot.botId)
      : yield* admitBotWorker(parent, parentRunId);
  yield* waitForModelRequest(2);
  return {
    parent,
    parentRunId,
    parentState,
    childThreadId: worker.childThreadId,
    worker,
    orchestration,
  };
});

const questionWake = (state: ExecutionThreadProjection) =>
  state.runs.find(({ userMessageId }) =>
    userMessageId?.startsWith("message:delegated-task-question:"),
  );

const withScenario = <E, R>(
  scenario: "answer" | "override" | "escalate" | "approval" | "automation",
  run: (pi: PiHarness, controls: ScenarioControls) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    const parent = Promise.withResolvers<void>();
    const worker = Promise.withResolvers<void>();
    const laterBot = Promise.withResolvers<void>();
    const entered = {
      1: Promise.withResolvers<void>(),
      2: Promise.withResolvers<void>(),
      3: Promise.withResolvers<void>(),
    };
    const beforeReply =
      (ordinal: 1 | 2 | 3, reply: Promise<void> = Promise.resolve()) =>
      () => {
        entered[ordinal].resolve();
        return reply;
      };
    const pi = yield* makePiTestHarness({
      replies: [
        { chunks: [{ text: "Parent finished." }], beforeReply: beforeReply(1, parent.promise) },
        scenario === "approval"
          ? {
              chunks: [
                {
                  toolCalls: [
                    {
                      id: "request-write",
                      name: "write",
                      arguments: {
                        path: "approved.txt",
                        content: "Approved by the user.",
                      },
                    },
                  ],
                },
              ],
              beforeReply: beforeReply(2),
            }
          : { chunks: [{ text: "Worker finished." }], beforeReply: beforeReply(2, worker.promise) },
        ...(scenario === "override"
          ? [
              { chunks: [{ text: "Bot answer recorded." }] },
              { chunks: [{ text: "Human override recorded." }] },
              { chunks: [{ text: "Latest preference recorded." }] },
            ]
          : [
              {
                chunks: [{ text: "Result recorded." }],
                beforeReply: beforeReply(3, laterBot.promise),
              },
            ]),
      ],
    });
    yield* run(pi, {
      waitForModelRequest: (ordinal) =>
        Effect.promise(() => entered[ordinal].promise).pipe(Effect.timeout("15 seconds")),
      releaseParent: parent.resolve,
      releaseWorker: worker.resolve,
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          parent.resolve();
          worker.resolve();
          laterBot.resolve();
        }),
      ),
      // Join the scenario daemon before releasing its SQLite connections and directory.
      Effect.scoped,
      Effect.provide(layerQuestions.pipe(Layer.provideMerge(productionPiLayer(pi)))),
    );
  }).pipe(Effect.provide(piTestServices));

it.live("queues a protected Worker question under a hold and records its origin Bot's answer", () =>
  withScenario(
    "answer",
    Effect.fn("WorkerQuestionTest.answer")(function* (pi: PiHarness, controls: ScenarioControls) {
      const fullProjectionReads = yield* ProjectionStore.ProjectionStoreV2;
      const fixture = yield* startScenario(pi, "bot", controls);
      const { parent, parentState, childThreadId, orchestration } = fixture;
      yield* orchestration({
        type: "thread.stop",
        commandId: CommandId.make("hold-origin"),
        threadId: parent.threadId,
      });
      controls.releaseParent();
      const question = yield* appendDurableQuestion(childThreadId);
      const reactor = yield* projectionFreeQuestionReactor;
      yield* reactor.handle(question);
      const held = yield* parentState;
      const wake = questionWake(held)!;
      expect(wake.status).toBe("queued");
      const pause = held.thread.queuePause!;
      expect(pause.hold).not.toBeNull();
      expect(pi.endpoint.requests).toHaveLength(2);
      expect((yield* readExecutionSnapshot({ runId: wake.id }))?.allowedToolIds).toContain(
        ToolId.make("mcp__exodus__exodus_pending_request"),
      );

      const settled = yield* waitForThread(parent.threadId, ({ thread }) => {
        const status = thread.queuePause?.hold?.steerClear.status;
        return status !== undefined && status !== "pending" && status !== "returning";
      });
      yield* orchestration({
        type: "queue.resume",
        commandId: CommandId.make("resume-origin"),
        threadId: parent.threadId,
        expectedPauseVersion: settled.thread.queuePause!.version,
      });
      yield* waitForThread(parent.threadId, (state) => questionWake(state)?.status === "running");
      yield* controls.waitForModelRequest(3);
      const call = yield* pendingRequestTool(parent, wake.id, pi.instanceId);
      const target = { threadId: childThreadId, requestId: question.payload.id };
      expect((yield* call({ action: "list", threadId: childThreadId })).structuredContent).toEqual({
        requestIds: [target.requestId],
      });
      expect((yield* call({ ...target, action: "read" })).structuredContent).toMatchObject({
        requestId: target.requestId,
        questions: [{ id: "color" }],
      });
      expect(
        (yield* call({ ...target, action: "respond", answers: { color: "Blue" } })).isError,
      ).not.toBe(true);
      const child = yield* fullProjectionReads.getThreadProjection(childThreadId);
      expect(child.runtimeRequests.find(({ id }) => id === target.requestId)).toMatchObject({
        status: "resolved",
        answeredBy: { kind: "bot", botId: parent.bot.botId },
        answers: { color: "Blue" },
      });
      const reply = child.messages.find(
        ({ id }) => id === runtimeResponseMessageId(target.requestId),
      )!;
      expect(reply).toMatchObject({ createdBy: "agent", creationSource: "server" });
      expect(reply.text).toContain(parent.bot.botId);
      const continuation = child.runs.find(({ userMessageId }) => userMessageId === reply.id)!;
      const originalSnapshot = yield* readExecutionSnapshot({ runId: child.runs[0]!.id });
      const continuationSnapshot = yield* readExecutionSnapshot({ runId: continuation.id });
      expect(originalSnapshot).toBeDefined();
      expect(continuationSnapshot).toMatchObject({
        bindingId: originalSnapshot!.bindingId,
        allowedToolIds: originalSnapshot!.allowedToolIds,
      });
    }),
  ),
);

it.live.each(["paused", "private restriction", "progress"] as const)(
  "checks the current matter basis for both Worker answer entrances after %s",
  (change) =>
    withScenario(
      "answer",
      Effect.fn("WorkerQuestionTest.matterResponse")(function* (
        pi: PiHarness,
        controls: ScenarioControls,
      ) {
        const { parent, parentRunId, parentState, childThreadId, worker, orchestration } =
          yield* startScenario(pi, "bot", controls);
        yield* orchestration({
          type: "thread.stop",
          commandId: CommandId.make("hold-matter-origin"),
          threadId: parent.threadId,
        });
        controls.releaseParent();
        const question = yield* appendDurableQuestion(childThreadId);
        yield* (yield* projectionFreeQuestionReactor).handle(question);
        const held = yield* parentState;
        const wake = questionWake(held)!;
        const settled = yield* waitForThread(parent.threadId, ({ thread }) => {
          const status = thread.queuePause?.hold?.steerClear.status;
          return status !== undefined && status !== "pending" && status !== "returning";
        });
        yield* orchestration({
          type: "queue.resume",
          commandId: CommandId.make("resume-matter-origin"),
          threadId: parent.threadId,
          expectedPauseVersion: settled.thread.queuePause!.version,
        });
        yield* waitForThread(parent.threadId, (state) => questionWake(state)?.status === "running");
        yield* controls.waitForModelRequest(3);
        const sql = yield* SqlClient.SqlClient;
        const draft = {
          text: {
            title: "Private coordination",
            goal: "Check a color",
            decisions: "Only use the approved budget",
            progress: "Waiting for an answer",
            next: "Answer the Worker",
            questions: [],
          },
          sources: [],
          documentIds: [],
        };
        const matter = yield* changeMatter(operatorPrincipal, {
          action: "organize",
          requestId: RequestId.make("organize-response-matter"),
          draft,
        });
        const snapshot = yield* readExecutionSnapshot({ runId: parentRunId });
        if (!snapshot) return yield* Effect.die("Expected origin snapshot");
        // The fixture pins the admitted Worker to a production-generated matter basis.
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* requestMatterWorkInTx(snapshot.snapshotId, {
              matterId: matter.matterId,
              expectedVersion: matter.version,
            });
            yield* sql`UPDATE exodus_matter_work_requests SET work_item_id=${worker.workItem.workItemId}
          WHERE snapshot_id=${snapshot.snapshotId}`;
          }),
        );
        const target = { threadId: childThreadId, requestId: question.payload.id };
        const call = yield* pendingRequestTool(parent, wake.id, pi.instanceId);
        expect((yield* call({ ...target, action: "read" })).isError).not.toBe(true);
        yield* changeMatter(
          operatorPrincipal,
          change === "paused"
            ? {
                action: "status",
                requestId: RequestId.make("pause-response-matter"),
                matterId: matter.matterId,
                expectedVersion: matter.version,
                status: "paused",
              }
            : {
                action: "edit",
                requestId: RequestId.make("edit-response-matter"),
                matterId: matter.matterId,
                expectedVersion: matter.version,
                draft: {
                  ...draft,
                  text: {
                    ...draft.text,
                    ...(change === "progress"
                      ? { progress: "Updated progress only" }
                      : { decisions: "Only analyze; do not execute" }),
                  },
                },
              },
        );
        const response = yield* call({ ...target, action: "respond", answers: { color: "Blue" } });
        const work = yield* WorkService;
        const human = yield* work.dispatch({
          command: WorkAnswerRuntimeRequestCommand,
          requestId: RequestId.make("human-matter-response"),
          payload: {
            workItemId: worker.workItem.workItemId,
            attemptId: worker.attempt.attemptId,
            childThreadId,
            runtimeRequestId: target.requestId,
            response: { kind: "user_input", answers: { color: "Blue" } },
          },
        });
        if (change === "progress") {
          expect(response.isError).not.toBe(true);
          expect(human.outcome.kind).toBe("success");
        } else {
          expect(response.isError).toBe(true);
          expect(human.outcome).toMatchObject({
            kind: "error",
            error: { _tag: "target_invalidated" },
          });
          const state = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(
            childThreadId,
          );
          expect(state.runtimeRequests.find(({ id }) => id === target.requestId)?.status).toBe(
            "pending",
          );
          expect(
            state.messages.some(({ id }) => id === runtimeResponseMessageId(target.requestId)),
          ).toBe(false);
          yield* orchestration({
            type: "runtime-request.respond",
            commandId: CommandId.make("cancel-paused-question"),
            threadId: childThreadId,
            requestId: target.requestId,
            decision: "cancel",
          });
        }
        expect(
          yield* work.dispatch({
            command: WorkAnswerRuntimeRequestCommand,
            requestId: RequestId.make("human-matter-response"),
            payload: {
              workItemId: worker.workItem.workItemId,
              attemptId: worker.attempt.attemptId,
              childThreadId,
              runtimeRequestId: target.requestId,
              response: { kind: "user_input", answers: { color: "Blue" } },
            },
          }),
        ).toEqual(human);
      }),
    ),
);

it.live(
  "delivers a human override to the active Worker and preserves the Bot's original answer",
  () =>
    withScenario(
      "override",
      Effect.fn("WorkerQuestionTest.override")(function* (
        pi: PiHarness,
        controls: ScenarioControls,
      ) {
        const fullProjectionReads = yield* ProjectionStore.ProjectionStoreV2;
        const { parent, parentRunId, childThreadId, worker, orchestration } = yield* startScenario(
          pi,
          "bot",
          controls,
        );
        const question = yield* appendDurableQuestion(childThreadId);
        const target = { threadId: childThreadId, requestId: question.payload.id };
        const call = yield* pendingRequestTool(parent, parentRunId, pi.instanceId);
        expect(
          (yield* call({ ...target, action: "respond", answers: { color: "Blue" } })).isError,
        ).not.toBe(true);

        const readChild = fullProjectionReads.getThreadProjection(childThreadId);
        const original = yield* readChild;
        const originalAnswer = original.runtimeRequests.find(({ id }) => id === target.requestId);
        expect(originalAnswer).toMatchObject({
          status: "resolved",
          answeredBy: { kind: "bot", botId: parent.bot.botId },
          answers: { color: "Blue" },
        });
        const questionItem = (state: ExecutionThreadProjection) =>
          state.turnItems.find(
            (item) => item.type === "user_input_request" && item.requestId === target.requestId,
          );
        expect(questionItem(original)).toMatchObject({
          questionAnswer: { answers: { color: "Blue" } },
        });

        const actor = yield* (yield* SourceAuthorization).readLiveCallerByThread(parent.threadId);
        const botOverride = yield* Effect.result(
          orchestration({
            ...target,
            type: "runtime-request.respond",
            commandId: CommandId.make("bot-tries-to-override"),
            answers: { color: "Red" },
          }).pipe(
            Effect.provideService(RuntimeRequestActor, "agent"),
            Effect.provideService(RuntimeRequestBotActor, actor),
          ),
        );
        expect(botOverride).toMatchObject({
          _tag: "Failure",
          failure: { cause: expect.stringContaining("is resolved") },
        });

        const work = yield* WorkService;
        const answer = {
          command: WorkAnswerRuntimeRequestCommand,
          requestId: RequestId.make("human-overrides-worker-answer"),
          expectedVersion: null,
          payload: {
            workItemId: worker.workItem.workItemId,
            attemptId: worker.attempt.attemptId,
            childThreadId,
            runtimeRequestId: target.requestId,
            response: { kind: "user_input", answers: { color: "Green" } },
          },
        } as const;
        const identical = yield* work.dispatch({
          ...answer,
          requestId: RequestId.make("repeat-worker-answer"),
          payload: {
            ...answer.payload,
            response: { kind: "user_input", answers: { color: "Blue" } },
          },
        });
        expect(identical.outcome).toMatchObject({
          kind: "success",
          value: { alreadyResolved: true },
        });
        // Deterministically admit both human choices before the first effect can be delivered.
        // The isolated database and real executor still perform the rest of the journey.
        const db = yield* SqlClient.SqlClient;
        yield* db`
          CREATE TRIGGER hold_worker_answers_until_test_releases_queue
          AFTER INSERT ON exodus_effect_outbox WHEN NEW.effect_type = 'exodus.worker.answer'
          BEGIN
            UPDATE exodus_effect_outbox SET available_at = '2099-12-31T00:00:00.000Z'
            WHERE effect_id = NEW.effect_id;
          END
        `;
        const receipt = yield* work.dispatch(answer);
        expect(receipt.outcome).toMatchObject({
          kind: "success",
          value: { alreadyResolved: false },
        });
        expect(yield* work.dispatch(answer)).toEqual(receipt);
        // A second tab can send the same choice under a new command ID. It must
        // not create another model turn once the pending first choice is applied.
        expect(
          (yield* work.dispatch({
            ...answer,
            requestId: RequestId.make("repeat-pending-green-from-second-tab"),
          })).outcome.kind,
        ).toBe("success");

        const restored = yield* work.dispatch({
          ...answer,
          requestId: RequestId.make("restore-original-worker-answer"),
          payload: {
            ...answer.payload,
            response: { kind: "user_input", answers: { color: "Blue" } },
          },
        });
        expect(restored.outcome).toMatchObject({
          kind: "success",
          value: { alreadyResolved: false },
        });
        yield* db`DROP TRIGGER hold_worker_answers_until_test_releases_queue`;
        yield* db`
          UPDATE exodus_effect_outbox SET available_at = ${DateTime.formatIso(yield* DateTime.now)}
          WHERE thread_id = ${childThreadId} AND effect_type = 'exodus.worker.answer' AND status = 'pending'
        `;
        const queued = yield* waitForThread(childThreadId, ({ messages }) =>
          messages.some(({ id }) => id.startsWith("human-override:")),
        );
        const overrides = queued.messages.filter(
          (message) => message.workerQuestionOverride?.answers.color === "Green",
        );
        expect(overrides).toEqual([
          expect.objectContaining({
            createdBy: "user",
            creationSource: "server",
            text: expect.stringContaining("\nGreen"),
            workerQuestionOverride: { requestId: target.requestId, answers: { color: "Green" } },
          }),
        ]);
        const overrideRun = queued.runs.find(
          ({ userMessageId }) => userMessageId === overrides[0]?.id,
        );
        if (overrideRun === undefined)
          return yield* Effect.die("Expected a queued human override.");
        expect(overrideRun.status).toBe("queued");
        expect(yield* readExecutionSnapshot({ runId: overrideRun.id })).toMatchObject({
          bindingId: worker.workerBindingId,
          modelSelection: (yield* readExecutionSnapshot({ runId: original.runs[0]!.id }))
            ?.modelSelection,
        });

        const restoredState = yield* waitForThread(childThreadId, ({ messages }) =>
          messages.some((message) => message.workerQuestionOverride?.answers.color === "Blue"),
        );
        const secondOverride = restoredState.messages.find(
          (message) => message.workerQuestionOverride?.answers.color === "Blue",
        )!;
        const repeatedBlue = yield* work.dispatch({
          ...answer,
          requestId: RequestId.make("repeat-latest-worker-answer"),
          payload: {
            ...answer.payload,
            response: { kind: "user_input", answers: { color: "Blue" } },
          },
        });
        expect(repeatedBlue.outcome).toMatchObject({
          kind: "success",
          value: { alreadyResolved: true },
        });
        controls.releaseWorker();
        const finished = yield* waitForThread(childThreadId, ({ runs }) =>
          runs.some(
            ({ userMessageId, status }) =>
              userMessageId === secondOverride.id && status === "completed",
          ),
        );
        expect(finished.runtimeRequests.find(({ id }) => id === target.requestId)).toEqual(
          originalAnswer,
        );
        // Re-read committed SQLite data, not the live command or a UI draft.
        const [stored] = yield* db<{ readonly projection: string }>`
          SELECT payload_json AS projection FROM exodus_messages
          WHERE thread_id = ${childThreadId} AND message_id = ${overrides[0]!.id}
        `;
        expect(yield* decodeMessagePayload(stored!.projection)).toMatchObject({
          workerQuestionOverride: { requestId: target.requestId, answers: { color: "Green" } },
        });
        expect(questionItem(finished)).toEqual(questionItem(original));
        expect(JSON.stringify(pi.endpoint.requests[3]?.body)).toContain(
          `Human override of Bot ${parent.bot.botId} answer:`,
        );
        expect(JSON.stringify(pi.endpoint.requests[3]?.body)).toContain("Green");
        expect(
          finished.messages.flatMap((m) =>
            m.workerQuestionOverride?.requestId === target.requestId
              ? [m.workerQuestionOverride.answers.color]
              : [],
          ),
        ).toEqual(["Green", "Blue"]);
        // The actual last prompt of the follow-up, not earlier "Blue" turns in history.
        expect(secondOverride.text).toContain("\nBlue");
        expect(JSON.stringify(pi.endpoint.requests[4]?.body)).toContain(
          JSON.stringify(secondOverride.text).slice(1, -1),
        );
      }),
    ),
);

it.live("escalates once, cancels the queued Bot wake, and lets the user answer", () =>
  withScenario(
    "escalate",
    Effect.fn("WorkerQuestionTest.escalate")(function* (pi: PiHarness, controls: ScenarioControls) {
      const fullProjectionReads = yield* ProjectionStore.ProjectionStoreV2;
      const { parent, parentRunId, parentState, childThreadId, worker, orchestration } =
        yield* startScenario(pi, "bot", controls);
      const question = yield* appendDurableQuestion(childThreadId);
      const reactor = yield* projectionFreeQuestionReactor;
      yield* reactor.handle(question);
      expect(questionWake(yield* parentState)?.status).toBe("queued");

      const other = yield* startBot(pi, "Another");
      const otherState = yield* waitForThread(
        other.threadId,
        ({ runs }) => runs[0]?.status === "running",
      );
      const callOther = yield* pendingRequestTool(other, otherState.runs[0]!.id, pi.instanceId);
      const target = { threadId: childThreadId, requestId: question.payload.id };
      expect((yield* callOther({ ...target, action: "list" })).structuredContent).toEqual({
        requestIds: [],
      });
      for (const action of ["read", "respond", "escalate"]) {
        yield* expectDenied(yield* callOther({ ...target, action, answers: { color: "Red" } }));
      }

      const call = yield* pendingRequestTool(parent, parentRunId, pi.instanceId);
      const readRequest = fullProjectionReads
        .getThreadProjection(childThreadId)
        .pipe(
          Effect.map(({ runtimeRequests }) =>
            runtimeRequests.find(({ id }) => id === target.requestId),
          ),
        );
      const readWorkItem = readWorkItemInTx(worker.workItem.workItemId);
      expect(yield* readWorkItem).toMatchObject({ status: "running" });
      const reason = "The task did not specify a color.";
      expect((yield* call({ ...target, action: "escalate", reason })).isError).not.toBe(true);
      const escalated = yield* readRequest;
      expect(escalated).toMatchObject({
        status: "pending",
        escalatedByBotId: parent.bot.botId,
        escalatedToUserAt: expect.any(String),
        escalationReason: reason,
      });
      const humanAttention = yield* Effect.gen(function* () {
        const events = yield* OrchestrationEventStore;
        const { commits } = yield* events.subscribeExodusCommits;
        while (true) {
          const item = yield* readWorkItem;
          if (item?.status === "waiting" && item.waitingReason === "user_decision") return item;
          yield* PubSub.take(commits);
        }
      }).pipe(Effect.scoped, Effect.timeout("15 seconds"));
      expect(humanAttention.currentAttemptId).toBe(worker.attempt.attemptId);
      expect(questionWake(yield* parentState)?.status).toBe("cancelled");
      expect(
        (yield* call({ ...target, action: "escalate", reason: "Duplicate" })).isError,
      ).not.toBe(true);
      expect(yield* readRequest).toEqual(escalated);
      if (escalated === undefined)
        return yield* Effect.die("Expected a pending escalated question.");
      yield* reactor.handle({ ...question, payload: escalated });
      yield* reactor.handle(question);
      expect(questionWake(yield* parentState)?.status).toBe("cancelled");
      expect((yield* call({ ...target, action: "list" })).structuredContent).toEqual({
        requestIds: [],
      });
      yield* expectDenied(yield* call({ ...target, action: "respond", answers: { color: "Red" } }));
      yield* orchestration({
        ...target,
        type: "runtime-request.respond",
        commandId: CommandId.make("human-answers-escalated-question"),
        answers: { color: "Green" },
      });
      expect(yield* readRequest).toMatchObject({
        status: "resolved",
        answeredBy: { kind: "user" },
      });
    }),
  ),
);

it.live("cancels a queued Worker question after product cancellation without legacy records", () =>
  withScenario(
    "answer",
    Effect.fn("WorkerQuestionTest.cancelWithoutLegacy")(function* (
      pi: PiHarness,
      controls: ScenarioControls,
    ) {
      const { childThreadId, parentState, worker } = yield* startScenario(pi, "bot", controls);
      const question = yield* appendDurableQuestion(childThreadId);
      const reactor = yield* projectionFreeQuestionReactor;
      yield* reactor.handle(question);
      const wake = questionWake(yield* parentState);
      expect(wake?.status).toBe("queued");
      const item = yield* readWorkItemInTx(worker.workItem.workItemId);
      const receipt = yield* (yield* WorkService).dispatch({
        command: WorkCancelCommand,
        requestId: RequestId.make("cancel-question-worker"),
        payload: { workItemId: worker.workItem.workItemId, expectedVersion: item!.version },
      });
      expect(receipt.outcome.kind).toBe("success");
      const child = yield* waitForThread(childThreadId, ({ runs }) =>
        runs.some(({ status }) => status === "cancelled" || status === "interrupted"),
      );
      const run = child.runs.find(({ id }) => id === question.runId)!;
      yield* reactor.handle({
        id: EventId.make("cancelled-question-worker-run"),
        threadId: childThreadId,
        runId: run.id,
        occurredAt: yield* DateTime.now,
        type: "run.updated",
        payload: run,
      });
      expect(questionWake(yield* parentState)).toMatchObject({ id: wake!.id, status: "cancelled" });
      yield* reactor.handle(question);
      yield* reactor.handle(question);
      expect(questionWake(yield* parentState)).toMatchObject({ id: wake!.id, status: "cancelled" });
      expect(pi.endpoint.requests).toHaveLength(2);
    }),
  ),
);

it.live("keeps a native Worker write approval human-only even for the origin Bot", () =>
  withScenario(
    "approval",
    Effect.fn("WorkerQuestionTest.approval")(function* (pi: PiHarness, controls: ScenarioControls) {
      const fullProjectionReads = yield* ProjectionStore.ProjectionStoreV2;
      const { parent, parentRunId, parentState, childThreadId, orchestration } =
        yield* startScenario(pi, "bot", controls, "work");
      const childState = fullProjectionReads.getThreadProjection(childThreadId);
      const waiting = yield* waitForThread(childThreadId, ({ runtimeRequests }) =>
        runtimeRequests.some(({ kind, status }) => kind !== "user_input" && status === "pending"),
      );
      const request = waiting.runtimeRequests.find(
        ({ kind, status }) => kind !== "user_input" && status === "pending",
      )!;
      const call = yield* pendingRequestTool(parent, parentRunId, pi.instanceId);
      const target = { threadId: childThreadId, requestId: request.id };
      expect((yield* call({ ...target, action: "list" })).structuredContent).toEqual({
        requestIds: [],
      });
      yield* expectDenied(yield* call({ ...target, action: "read" }));
      yield* expectDenied(
        yield* call({ ...target, action: "respond", answers: { color: "Blue" } }),
      );
      yield* expectDenied(yield* call({ ...target, action: "escalate" }));
      const actor = yield* (yield* SourceAuthorization).readLiveCallerByThread(parent.threadId);
      const approval = { ...target, type: "runtime-request.respond", decision: "accept" } as const;
      const botApproval = yield* Effect.result(
        orchestration({
          ...approval,
          commandId: CommandId.make("bot-approves-worker-write"),
        }).pipe(
          Effect.provideService(RuntimeRequestActor, "agent"),
          Effect.provideService(RuntimeRequestBotActor, actor),
        ),
      );
      expect(botApproval._tag).toBe("Failure");
      const forgedApproval = yield* Effect.result(
        orchestration({
          ...approval,
          commandId: CommandId.make("forged-worker-approval"),
          answeredBy: { kind: "bot", botId: parent.bot.botId },
        }),
      );
      expect(forgedApproval._tag).toBe("Failure");
      expect(questionWake(yield* parentState)).toBeUndefined();
      yield* orchestration({
        ...approval,
        commandId: CommandId.make("human-approves-write"),
      });
      expect((yield* childState).runtimeRequests.find(({ id }) => id === request.id)).toMatchObject(
        {
          status: "resolved",
          decision: "accept",
          answeredBy: { kind: "user" },
        },
      );
    }),
  ),
);

it.live("keeps an Automation Worker's question with the user without a Bot wake", () =>
  withScenario(
    "automation",
    Effect.fn("WorkerQuestionTest.automation")(function* (
      pi: PiHarness,
      controls: ScenarioControls,
    ) {
      const fullProjectionReads = yield* ProjectionStore.ProjectionStoreV2;
      const { parent, parentRunId, parentState, childThreadId, orchestration } =
        yield* startScenario(pi, "automation", controls);
      const question = yield* appendDurableQuestion(childThreadId);
      yield* (yield* QuestionReactor.DelegatedTaskQuestionReactor).handle(question);
      const call = yield* pendingRequestTool(parent, parentRunId, pi.instanceId);
      const target = { threadId: childThreadId, requestId: question.payload.id };
      expect((yield* call({ ...target, action: "list" })).structuredContent).toEqual({
        requestIds: [],
      });
      yield* expectDenied(yield* call({ ...target, action: "read" }));
      yield* expectDenied(
        yield* call({ ...target, action: "respond", answers: { color: "Blue" } }),
      );
      yield* expectDenied(yield* call({ ...target, action: "escalate" }));
      expect(questionWake(yield* parentState)).toBeUndefined();
      expect(pi.endpoint.requests).toHaveLength(2);
      yield* orchestration({
        ...target,
        type: "runtime-request.respond",
        commandId: CommandId.make("human-answers-automation-question"),
        answers: { color: "Green" },
      });
      const child = yield* fullProjectionReads.getThreadProjection(childThreadId);
      expect(child.runtimeRequests.find(({ id }) => id === target.requestId)).toMatchObject({
        status: "resolved",
        answeredBy: { kind: "user" },
      });
    }),
  ),
);

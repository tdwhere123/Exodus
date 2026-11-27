// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the pinned Pi fixture before registering tests.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { SetBotSkillsConfigCommand } from "@exodus/contracts/bot";
import {
  ExecutionSnapshotId,
  ToolId,
  type OrchestrationV2ThreadProjection,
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
import { StartWorkerResult } from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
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
import { OrchestratorV2 } from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/engine/effects/EffectWorker.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as QuestionReactor from "../../../src/execution/engine/reactions/DelegatedTaskQuestionReactor.ts";
import * as ThreadSearch from "../../../src/execution/engine/streams/ThreadSearch.ts";
import { McpInvocationContext } from "../../../src/protocol/command/McpInvocationContext.ts";
import {
  layerInProcessMcpServer,
  layerThreadToolkit,
} from "../../../src/transport/mcp/server/McpHttpServer.ts";
import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject } from "../../access/session/Authorization.testkit.ts";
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

const waitUntil = <A, E, R>(effect: Effect.Effect<A, E, R>, until: (value: A) => boolean) =>
  effect.pipe(Effect.repeat({ schedule: Schedule.spaced("25 millis"), until }), Effect.timeout("15 seconds"));

const startBot = Effect.fn("WorkerQuestionTest.startBot")(function* (pi: PiHarness, name: string) {
  const orchestration = yield* OrchestratorV2;
  const sql = yield* SqlClient.SqlClient;
  const bots = yield* BotService;
  const model = { instanceId: pi.instanceId, model: "local-contract/baseline", effort: "off" } as const;
  const { bot, mainConversation: { conversationId } } = yield* bots.createBot({
    name, identityColor: "sage", defaultModel: model, personaSeed: "Review questions about Worker tasks.",
  });
  const bindingId = BindingId.make(`question-binding:${name}`);
  const threadId = ThreadId.make(`question-thread:${name}`);
  const bindingGeneration = PositiveInt.make(1);
  yield* grantProject(`question-grant:${name}`, { botId: bot.botId, projectId });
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
  yield* orchestration.dispatch({
    type: "thread.create", commandId: CommandId.make(`create:${threadId}`),
    threadId, projectId, title: name, modelSelection: model, runtimeMode: "full-access",
    interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
  });
  const admission = yield* CommandAdmission;
  const receipt = yield* admission.admit({
    command: SetBotSkillsConfigCommand,
    requestId: RequestId.make(`question-run:${name}`),
    expectedVersion: null,
    payload: { botId: bot.botId, skills: [] },
  }, Effect.succeed({
    value: [], changes: [],
    effects: [{
      threadId,
      snapshot: {
        snapshotId: ExecutionSnapshotId.make(`question-snapshot:${name}`),
        bindingId, bindingGeneration, conversationId, projectId, t3ThreadId: threadId,
        modelSelection: model,
        workspaceIdentity: { cwd: pi.cwd, cwdSource: "projectRoot", trackedRoots: [], extraRoots: [] },
        allowedToolIds: [], allowedSkillIds: [], toolPolicyRevision: Revision.make(1), createdAt: timestamp,
      },
      request: {
        type: "exodus.native.dispatch", create: null,
        message: {
          type: "message.dispatch", messageId: MessageId.make(`question-prompt:${name}`),
          text: "Coordinate a Worker task.", attachments: [],
          dispatchMode: { type: "start_immediately" }, createdBy: "user", creationSource: "web",
        },
      },
    }],
  }));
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
  const receipt = yield* work.startWorker({
    requestId: RequestId.make("question-worker"),
    payload: {
      origin: {
        bindingId: caller.bindingId, conversationId: caller.conversationId, messageId: null,
        initiator: { kind: "bot", botId: caller.botId },
        audience: { kind: "bot_private", botId: caller.botId },
      },
      responsibleBotId: caller.botId, projectId, goal: "Check the color", completionCondition: "Report the result",
      prompt: "Check the color before reporting.",
    },
  }, { kind: "bot", caller, runId });
  if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
  return yield* decodeWorker(receipt.outcome.value);
});

const admitAutomationWorker = Effect.fn("WorkerQuestionTest.admitAutomationWorker")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const deliveryId = ObservationDeliveryId.make("question-automation-delivery");
  const action = yield* encodeJson({
    schemaVersion: 1, executorKind: "bot_worker", subject: "Automated color check",
    params: {}, toolIds: [], audience: { kind: "bot_private", botId },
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
  const receipt = yield* work.startWorker({
    requestId: RequestId.make("question-automation-worker"),
    payload: {
      origin: { bindingId: null, conversationId: null, messageId: null, initiator, audience: { kind: "bot_private", botId } },
      responsibleBotId: botId, projectId, goal: "Check the color", completionCondition: "Report the result",
      prompt: "Check the color before reporting.",
    },
  }, { ...initiator, authorize: () => Effect.succeed({}) });
  if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
  return yield* decodeWorker(receipt.outcome.value);
});

const appendDurableQuestion = Effect.fn("WorkerQuestionTest.appendDurableQuestion")(function* (
  threadId: ThreadId,
) {
  const orchestration = yield* OrchestratorV2;
  const { runs, turnItems } = yield* orchestration.getThreadProjection(threadId);
  const run = runs[0];
  if (run === undefined || run.rootNodeId === null) return yield* Effect.die("Expected a Worker run.");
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
      id: requestId, nodeId, kind: "user_input", status: "pending",
      providerTurnId: null, nativeRequestRef: null, createdAt: now, resolvedAt: null,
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
          id: nodeId, threadId, runId: run.id, rootNodeId: run.rootNodeId, parentNodeId: run.rootNodeId,
          kind: "user_input_request", status: "pending", countsForRun: false,
          providerThreadId: run.providerThreadId, providerTurnId: null, nativeItemRef: null,
          runtimeRequestId: requestId, checkpointScopeId: null, startedAt: now, completedAt: null,
        },
      },
      question,
      {
        ...event,
        id: EventId.make("worker-color-question-item"),
        type: "turn-item.updated",
        payload: {
          id: TurnItemId.make("worker-color-question-item"),
          threadId, runId: run.id, nodeId, providerThreadId: run.providerThreadId,
          providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal: turnItems.length + 1,
          type: "user_input_request", requestId, status: "pending", title: null,
          questions: [{ id: "color", question: "Which color?", header: "Color", required: true, options: [] }],
          startedAt: now, completedAt: null, updatedAt: now,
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
    threadId, providerInstanceId, execution: { runId, bindingId, bindingGeneration },
  });
  const scope = yield* registry.resolve(config.authorizationHeader.slice("Bearer ".length));
  if (scope === undefined) return yield* Effect.die("Expected an issued Bot credential.");
  return (args: Record<string, unknown>) => server.callTool({
    name: "exodus_pending_request", arguments: args,
  }).pipe(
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

const startScenario = Effect.fn("WorkerQuestionTest.startScenario")(function* (
  pi: PiHarness,
  channel: "bot" | "automation",
) {
  yield* (yield* ProjectService).create({
    projectId, workspaceRoot: pi.cwd, title: "Question project",
    commandId: CommandId.make("create-question-project"),
  });
  yield* runDaemonWithOptions({ concurrency: 8 }).pipe(Effect.forkScoped);
  const orchestration = yield* OrchestratorV2;
  const parent = yield* startBot(pi, "Origin");
  const parentState = orchestration.getThreadProjection(parent.threadId);
  const active = yield* waitUntil(parentState, ({ runs }) => runs[0]?.status === "running");
  const parentRunId = active.runs[0]!.id;
  yield* waitUntil(Effect.sync(() => pi.endpoint.requests.length), (count) => count === 1);
  const { childThreadId } = channel === "automation"
    ? yield* admitAutomationWorker(parent.bot.botId)
    : yield* admitBotWorker(parent, parentRunId);
  yield* waitUntil(Effect.sync(() => pi.endpoint.requests.length), (count) => count === 2);
  return { parent, parentRunId, parentState, childThreadId, orchestration };
});

const questionWake = (state: OrchestrationV2ThreadProjection) =>
  state.runs.find(({ userMessageId }) => userMessageId?.startsWith("message:delegated-task-question:"));

const withScenario = <E, R>(
  scenario: "answer" | "escalate" | "approval" | "automation",
  run: (
    pi: PiHarness,
    releaseParent: () => void,
  ) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    const parent = Promise.withResolvers<void>();
    const worker = Promise.withResolvers<void>();
    const laterBot = Promise.withResolvers<void>();
    const pi = yield* makePiTestHarness({
      replies: [
        { chunks: [{ text: "Parent finished." }], beforeReply: () => parent.promise },
        scenario === "approval"
          ? { chunks: [{ toolCalls: [{ id: "request-write", name: "write", arguments: {
              path: "approved.txt", content: "Approved by the user.",
            } }] }] }
          : { chunks: [{ text: "Worker finished." }], beforeReply: () => worker.promise },
        { chunks: [{ text: "Result recorded." }], beforeReply: () => laterBot.promise },
      ],
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => {
      parent.resolve();
      worker.resolve();
      laterBot.resolve();
    }));
    yield* run(pi, () => parent.resolve()).pipe(
      Effect.provide(layerQuestions),
      Effect.provide(productionPiLayer(pi)),
    );
  }).pipe(Effect.provide(piTestServices));

it.live("queues a protected Worker question under a hold and records its origin Bot's answer", () =>
  withScenario("answer", Effect.fn("WorkerQuestionTest.answer")(function* (
    pi: PiHarness,
    releaseParent: () => void,
  ) {
    const fixture = yield* startScenario(pi, "bot");
    const { parent, parentState, childThreadId, orchestration } = fixture;
    yield* orchestration.dispatch({
      type: "thread.stop", commandId: CommandId.make("hold-origin"), threadId: parent.threadId,
    });
    releaseParent();
    const question = yield* appendDurableQuestion(childThreadId);
    const reactor = yield* QuestionReactor.DelegatedTaskQuestionReactor;
    yield* reactor.handle(question);
    const held = yield* parentState;
    const wake = questionWake(held)!;
    expect(wake.status).toBe("queued");
    const pause = held.thread.queuePause!;
    expect(pause.hold).not.toBeNull();
    expect(pi.endpoint.requests).toHaveLength(2);
    expect((yield* readExecutionSnapshot({ runId: wake.id }))?.allowedToolIds)
      .toContain(ToolId.make("mcp__exodus__pending_request"));

    const settled = yield* waitUntil(parentState, ({ thread }) => {
      const status = thread.queuePause?.hold?.steerClear.status;
      return status !== undefined && status !== "pending" && status !== "returning";
    });
    yield* orchestration.dispatch({
      type: "queue.resume", commandId: CommandId.make("resume-origin"),
      threadId: parent.threadId, expectedPauseVersion: settled.thread.queuePause!.version,
    });
    yield* waitUntil(parentState, (state) => questionWake(state)?.status === "running");
    yield* waitUntil(Effect.sync(() => pi.endpoint.requests.length), (count) => count === 3);
    const call = yield* pendingRequestTool(parent, wake.id, pi.instanceId);
    const target = { threadId: childThreadId, requestId: question.payload.id };
    expect((yield* call({ action: "list", threadId: childThreadId })).structuredContent)
      .toEqual({ requestIds: [target.requestId] });
    expect((yield* call({ ...target, action: "read" })).structuredContent)
      .toMatchObject({ requestId: target.requestId, questions: [{ id: "color" }] });
    expect((yield* call({ ...target, action: "respond", answers: { color: "Blue" } })).isError)
      .not.toBe(true);
    const child = yield* orchestration.getThreadProjection(childThreadId);
    expect(child.runtimeRequests.find(({ id }) => id === target.requestId)).toMatchObject({
      status: "resolved", answeredBy: { kind: "bot", botId: parent.bot.botId }, answers: { color: "Blue" },
    });
    const reply = child.messages.find(({ id }) => id === runtimeResponseMessageId(target.requestId))!;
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
  })),
);

it.live("escalates once, cancels the queued Bot wake, and lets the user answer", () =>
  withScenario("escalate", Effect.fn("WorkerQuestionTest.escalate")(function* (pi: PiHarness) {
    const { parent, parentRunId, parentState, childThreadId, orchestration } = yield* startScenario(pi, "bot");
    const question = yield* appendDurableQuestion(childThreadId);
    const reactor = yield* QuestionReactor.DelegatedTaskQuestionReactor;
    yield* reactor.handle(question);
    expect(questionWake(yield* parentState)?.status).toBe("queued");

    const other = yield* startBot(pi, "Another");
    const otherState = yield* waitUntil(
      orchestration.getThreadProjection(other.threadId),
      ({ runs }) => runs[0]?.status === "running",
    );
    const callOther = yield* pendingRequestTool(other, otherState.runs[0]!.id, pi.instanceId);
    const target = { threadId: childThreadId, requestId: question.payload.id };
    expect((yield* callOther({ ...target, action: "list" })).structuredContent).toEqual({ requestIds: [] });
    for (const action of ["read", "respond", "escalate"]) {
      yield* expectDenied(yield* callOther({ ...target, action, answers: { color: "Red" } }));
    }

    const call = yield* pendingRequestTool(parent, parentRunId, pi.instanceId);
    const readRequest = orchestration.getThreadProjection(childThreadId).pipe(
      Effect.map(({ runtimeRequests }) => runtimeRequests.find(({ id }) => id === target.requestId)),
    );
    const reason = "The task did not specify a color.";
    expect((yield* call({ ...target, action: "escalate", reason })).isError).not.toBe(true);
    const escalated = yield* readRequest;
    expect(escalated).toMatchObject({
      status: "pending", escalatedByBotId: parent.bot.botId,
      escalatedToUserAt: expect.any(String), escalationReason: reason,
    });
    expect(questionWake(yield* parentState)?.status).toBe("cancelled");
    expect((yield* call({ ...target, action: "escalate", reason: "Duplicate" })).isError).not.toBe(true);
    expect(yield* readRequest).toEqual(escalated);
    if (escalated === undefined) return yield* Effect.die("Expected a pending escalated question.");
    yield* reactor.handle({ ...question, payload: escalated });
    yield* reactor.handle(question);
    expect(questionWake(yield* parentState)?.status).toBe("cancelled");
    expect((yield* call({ ...target, action: "list" })).structuredContent).toEqual({ requestIds: [] });
    yield* expectDenied(yield* call({ ...target, action: "respond", answers: { color: "Red" } }));
    yield* orchestration.dispatch({
      ...target, type: "runtime-request.respond",
      commandId: CommandId.make("human-answers-escalated-question"), answers: { color: "Green" },
    });
    expect(yield* readRequest).toMatchObject({ status: "resolved", answeredBy: { kind: "user" } });
  })),
);

it.live("keeps a native Worker write approval human-only even for the origin Bot", () =>
  withScenario("approval", Effect.fn("WorkerQuestionTest.approval")(function* (pi: PiHarness) {
    const { parent, parentRunId, parentState, childThreadId, orchestration } = yield* startScenario(pi, "bot");
    const childState = orchestration.getThreadProjection(childThreadId);
    const waiting = yield* waitUntil(childState, ({ runtimeRequests }) =>
      runtimeRequests.some(({ kind, status }) => kind !== "user_input" && status === "pending"));
    const request = waiting.runtimeRequests.find(
      ({ kind, status }) => kind !== "user_input" && status === "pending",
    )!;
    const call = yield* pendingRequestTool(parent, parentRunId, pi.instanceId);
    const target = { threadId: childThreadId, requestId: request.id };
    expect((yield* call({ ...target, action: "list" })).structuredContent).toEqual({ requestIds: [] });
    yield* expectDenied(yield* call({ ...target, action: "read" }));
    yield* expectDenied(yield* call({ ...target, action: "respond", answers: { color: "Blue" } }));
    yield* expectDenied(yield* call({ ...target, action: "escalate" }));
    const actor = yield* (yield* SourceAuthorization).readLiveCallerByThread(parent.threadId);
    const approval = { ...target, type: "runtime-request.respond", decision: "accept" } as const;
    const botApproval = yield* Effect.result(orchestration.dispatch({
      ...approval, commandId: CommandId.make("bot-approves-worker-write"),
    }).pipe(
      Effect.provideService(RuntimeRequestActor, "agent"),
      Effect.provideService(RuntimeRequestBotActor, actor),
    ));
    expect(botApproval._tag).toBe("Failure");
    const forgedApproval = yield* Effect.result(orchestration.dispatch({
      ...approval, commandId: CommandId.make("forged-worker-approval"),
      answeredBy: { kind: "bot", botId: parent.bot.botId },
    }));
    expect(forgedApproval._tag).toBe("Failure");
    expect(questionWake(yield* parentState)).toBeUndefined();
    yield* orchestration.dispatch({ ...approval, commandId: CommandId.make("human-approves-write") });
    expect((yield* childState).runtimeRequests.find(({ id }) => id === request.id)).toMatchObject({
      status: "resolved", decision: "accept", answeredBy: { kind: "user" },
    });
  })),
);

it.live("keeps an Automation Worker's question with the user without a Bot wake", () =>
  withScenario("automation", Effect.fn("WorkerQuestionTest.automation")(function* (pi: PiHarness) {
    const { parent, parentRunId, parentState, childThreadId, orchestration } = yield* startScenario(pi, "automation");
    const question = yield* appendDurableQuestion(childThreadId);
    yield* (yield* QuestionReactor.DelegatedTaskQuestionReactor).handle(question);
    const call = yield* pendingRequestTool(parent, parentRunId, pi.instanceId);
    const target = { threadId: childThreadId, requestId: question.payload.id };
    expect((yield* call({ ...target, action: "list" })).structuredContent).toEqual({ requestIds: [] });
    yield* expectDenied(yield* call({ ...target, action: "read" }));
    yield* expectDenied(yield* call({ ...target, action: "respond", answers: { color: "Blue" } }));
    yield* expectDenied(yield* call({ ...target, action: "escalate" }));
    expect(questionWake(yield* parentState)).toBeUndefined();
    expect(pi.endpoint.requests).toHaveLength(2);
    yield* orchestration.dispatch({
      ...target, type: "runtime-request.respond",
      commandId: CommandId.make("human-answers-automation-question"), answers: { color: "Green" },
    });
    const child = yield* orchestration.getThreadProjection(childThreadId);
    expect(child.runtimeRequests.find(({ id }) => id === target.requestId)).toMatchObject({
      status: "resolved", answeredBy: { kind: "user" },
    });
  })),
);

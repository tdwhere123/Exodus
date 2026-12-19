import { layerLiveDomainEventFixture } from "../../../testkit/execution/liveDomainEventFixture.ts";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ServerCommand,
  OrchestrationV2Subagent,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as DelegatedTaskQuestionReactor from "../../../../src/execution/engine/reactions/DelegatedTaskQuestionReactor.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";

const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");
const projectId = ProjectId.make("project_question_reactor");
const instanceId = ProviderInstanceId.make("pi_question_reactor");
const driver = ProviderDriverKind.make("pi");
const parentThreadId = ThreadId.make("thread_question_reactor_parent");
const parentRunId = RunId.make("run_question_reactor_parent");

const makeThread = (
  id: ThreadId,
  lineageParent: ThreadId | null,
  forkedNodeId: NodeId | null,
): OrchestrationV2AppThread => ({
  createdBy: lineageParent === null ? "user" : "agent",
  creationSource: lineageParent === null ? "web" : "server",
  id,
  projectId,
  title: `Thread ${id}`,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  pullRequests: [],
  lineage: {
    parentThreadId: lineageParent,
    relationshipToParent: lineageParent === null ? null : "subagent",
    rootThreadId: parentThreadId,
  },
  forkedFrom: forkedNodeId === null ? null : { type: "node", nodeId: forkedNodeId },
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const makeSubagent = (
  id: NodeId,
  childThreadId: ThreadId,
  completionWake: OrchestrationV2Subagent["completionWake"],
): OrchestrationV2Subagent => ({
  id,
  threadId: parentThreadId,
  runId: parentRunId,
  parentNodeId: NodeId.make("node_parent_root"),
  origin: "app_owned",
  createdBy: "agent",
  driver,
  providerInstanceId: instanceId,
  providerThreadId: null,
  childThreadId,
  nativeTaskRef: null,
  prompt: `Task ${id}`,
  title: `Task ${id}`,
  model: "gpt-5",
  modelSelection: { instanceId, model: "gpt-5" },
  completionWake,
  status: "running",
  result: null,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
});

const makeQuestionRequest = (id: RuntimeRequestId): OrchestrationV2RuntimeRequest => ({
  id,
  nodeId: NodeId.make(`node_${id}`),
  providerTurnId: ProviderTurnId.make(`turn_${id}`),
  nativeRequestRef: null,
  kind: "user_input",
  status: "pending",
  responseCapability: {
    type: "live",
    providerSessionId: ProviderSessionId.make("session_1"),
    supportsFeedback: false,
  },
  createdAt: now,
  resolvedAt: null,
});

it.effect(
  "suppresses parent wakes for non-waking child questions and approvals while waking always-wake siblings",
  () =>
    Effect.gen(function* () {
      const neverTaskId = NodeId.make("task_never");
      const alwaysTaskId = NodeId.make("task_always");
      const neverChildThreadId = ThreadId.make("thread_child_never");
      const alwaysChildThreadId = ThreadId.make("thread_child_always");
      const neverQuestionId = RuntimeRequestId.make("req_never_question");
      const neverApprovalId = RuntimeRequestId.make("req_never_approval");
      const alwaysQuestionId = RuntimeRequestId.make("req_always_question");

      const parentThread = makeThread(parentThreadId, null, null);
      const neverChildThread = makeThread(neverChildThreadId, parentThreadId, neverTaskId);
      const alwaysChildThread = makeThread(alwaysChildThreadId, parentThreadId, alwaysTaskId);

      const neverTask = makeSubagent(neverTaskId, neverChildThreadId, "never");
      const alwaysTask = makeSubagent(alwaysTaskId, alwaysChildThreadId, "always");

      const dispatched = yield* Ref.make<Array<OrchestrationV2ServerCommand>>([]);

      const neverQuestion = makeQuestionRequest(neverQuestionId);
      const alwaysQuestion = makeQuestionRequest(alwaysQuestionId);
      const neverApproval: OrchestrationV2RuntimeRequest = {
        ...makeQuestionRequest(neverApprovalId),
        kind: "command",
      };

      const runsByThread = new Map<ThreadId, ReadonlyArray<OrchestrationV2Run>>([
        [parentThreadId, []],
        [neverChildThreadId, []],
        [alwaysChildThreadId, []],
      ]);

      const requestsByKey = new Map<string, OrchestrationV2RuntimeRequest>([
        [`${neverChildThreadId}:${neverQuestionId}`, neverQuestion],
        [`${neverChildThreadId}:${neverApprovalId}`, neverApproval],
        [`${alwaysChildThreadId}:${alwaysQuestionId}`, alwaysQuestion],
      ]);

      const testLayer = DelegatedTaskQuestionReactor.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            SqlitePersistence.layerMemory,
            layerLiveDomainEventFixture(Stream.empty),
            Layer.mock(Orchestrator.OrchestratorV2)({
              dispatch: (command) =>
                Ref.update(dispatched, (current) => [...current, command]).pipe(
                  Effect.as({ sequence: currentSeq(command) } as never),
                ),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThread: (threadId) => {
                if (threadId === parentThreadId) return Effect.succeed(parentThread);
                if (threadId === neverChildThreadId) return Effect.succeed(neverChildThread);
                return Effect.succeed(alwaysChildThread);
              },
              getRuntimeRequest: (threadId, requestId) =>
                Effect.succeed(requestsByKey.get(`${threadId}:${requestId}`)),
              getThreadRecords: (threadId, _fields) => {
                if (threadId === parentThreadId) {
                  return Effect.succeed({
                    thread: parentThread,
                    subagents: [neverTask, alwaysTask],
                    runs: runsByThread.get(parentThreadId) ?? [],
                  } as never);
                }
                if (threadId === neverChildThreadId) {
                  return Effect.succeed({
                    thread: neverChildThread,
                    runs: runsByThread.get(neverChildThreadId) ?? [],
                    runtimeRequests: [neverQuestion, neverApproval],
                    nodes: [],
                  } as never);
                }
                return Effect.succeed({
                  thread: alwaysChildThread,
                  runs: runsByThread.get(alwaysChildThreadId) ?? [],
                  runtimeRequests: [alwaysQuestion],
                  nodes: [],
                } as never);
              },
            }),
          ),
        ),
      );

      function currentSeq(_command: OrchestrationV2ServerCommand): number {
        return 1;
      }

      yield* Effect.gen(function* () {
        const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;

        const neverQuestionEvent: OrchestrationV2DomainEvent = {
          id: EventId.make("evt_1"),
          threadId: neverChildThreadId,
          nodeId: neverQuestion.nodeId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          type: "runtime-request.updated",
          payload: neverQuestion,
        };
        const neverApprovalEvent: OrchestrationV2DomainEvent = {
          id: EventId.make("evt_2"),
          threadId: neverChildThreadId,
          nodeId: neverApproval.nodeId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          type: "runtime-request.updated",
          payload: neverApproval,
        };
        const neverSettledEvent: OrchestrationV2DomainEvent = {
          id: EventId.make("evt_3"),
          threadId: parentThreadId,
          nodeId: neverTaskId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          type: "subagent.updated",
          payload: { ...neverTask, status: "completed", completedAt: now, updatedAt: now },
        };
        const alwaysQuestionEvent: OrchestrationV2DomainEvent = {
          id: EventId.make("evt_4"),
          threadId: alwaysChildThreadId,
          nodeId: alwaysQuestion.nodeId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          type: "runtime-request.updated",
          payload: alwaysQuestion,
        };

        yield* reactor.handle(neverQuestionEvent);
        yield* reactor.handle(neverApprovalEvent);
        yield* reactor.handle(neverSettledEvent);
        assert.deepEqual(yield* Ref.get(dispatched), []);

        yield* reactor.handle(alwaysQuestionEvent);
        const sent = yield* Ref.get(dispatched);
        assert.equal(sent.length, 1);
        assert.equal(sent[0]?.type, "message.dispatch");
        if (sent[0]?.type === "message.dispatch") {
          assert.equal(sent[0].threadId, parentThreadId);
          assert.equal(
            sent[0].messageId,
            MessageId.make(`message:delegated-task-question:${parentThreadId}:${alwaysQuestionId}`),
          );
          assert.include(sent[0].text, alwaysTaskId);
        }
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect(
  "skips non-waking children during parent run settlement catch-up while waking settled_only siblings",
  () =>
    Effect.gen(function* () {
      const neverTaskId = NodeId.make("task_catchup_never");
      const settledOnlyTaskId = NodeId.make("task_catchup_settled");
      const neverChildThreadId = ThreadId.make("thread_catchup_never");
      const settledOnlyChildThreadId = ThreadId.make("thread_catchup_settled");
      const neverQuestionId = RuntimeRequestId.make("req_catchup_never");
      const settledOnlyQuestionId = RuntimeRequestId.make("req_catchup_settled");

      const parentThread = makeThread(parentThreadId, null, null);
      const neverTask = makeSubagent(neverTaskId, neverChildThreadId, "never");
      const settledOnlyTask = makeSubagent(
        settledOnlyTaskId,
        settledOnlyChildThreadId,
        "settled_only",
      );
      const neverQuestion = makeQuestionRequest(neverQuestionId);
      const settledOnlyQuestion = makeQuestionRequest(settledOnlyQuestionId);
      const dispatched = yield* Ref.make<Array<OrchestrationV2ServerCommand>>([]);

      const parentRun: OrchestrationV2Run = {
        id: parentRunId,
        threadId: parentThreadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        rootNodeId: NodeId.make("node_parent_root"),
        activeAttemptId: null,
        providerThreadId: null,
        userMessageId: MessageId.make("msg_parent_user"),
        modelSelection: { instanceId, model: "gpt-5" },
        status: "completed",
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: null,
        contextHandoffId: null,
      };

      const testLayer = DelegatedTaskQuestionReactor.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            SqlitePersistence.layerMemory,
            layerLiveDomainEventFixture(Stream.empty),
            Layer.mock(Orchestrator.OrchestratorV2)({
              dispatch: (command) =>
                Ref.update(dispatched, (current) => [...current, command]).pipe(
                  Effect.as({ sequence: 1 } as never),
                ),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: (threadId) => {
                if (threadId === parentThreadId) {
                  return Effect.succeed({
                    thread: parentThread,
                    subagents: [neverTask, settledOnlyTask],
                  } as never);
                }
                if (threadId === neverChildThreadId) {
                  return Effect.succeed({ runtimeRequests: [neverQuestion] } as never);
                }
                return Effect.succeed({ runtimeRequests: [settledOnlyQuestion] } as never);
              },
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
        yield* reactor.handle({
          id: EventId.make("evt_parent_run_completed"),
          threadId: parentThreadId,
          runId: parentRunId,
          ...(parentRun.rootNodeId === null ? {} : { nodeId: parentRun.rootNodeId }),
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          type: "run.updated",
          payload: parentRun,
        });
        const sent = yield* Ref.get(dispatched);
        assert.equal(sent.length, 1);
        assert.equal(sent[0]?.type, "message.dispatch");
        if (sent[0]?.type === "message.dispatch") {
          assert.equal(
            sent[0].messageId,
            MessageId.make(
              `message:delegated-task-question:${parentThreadId}:${settledOnlyQuestionId}`,
            ),
          );
          assert.include(sent[0].text, settledOnlyTaskId);
        }
      }).pipe(Effect.provide(testLayer));
    }),
);

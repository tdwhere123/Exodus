import { InternalCommandWrites } from "../../../../src/execution/kernel/writeAuthority.ts";
import { SourceAccessLookupPort } from "../../../../src/access/disclosure/sourceAccessPorts.ts";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  ExecutionAppThread,
  ExecutionDomainEvent,
  ExecutionNode,
  ExecutionProviderSession,
  ExecutionRuntimeRequest,
  ExecutionSubagent,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import { EventSinkV2 } from "../../../../src/execution/commit/EventSink.ts";
import { ProviderAdapterRegistryV2 } from "../../../../src/execution/sessions/ProviderAdapterRegistry.ts";
import { layerWithRegistry } from "../../../testkit/provider/ProviderReplayHarness.ts";
import type { PendingExecutionEffect } from "../../../../src/execution/outbox/EffectOutbox.ts";
import { DispatchModeLimit } from "../../../../src/execution/kernel/commandScope.ts";
import {
  makeRuntimeRequestCommands,
  RuntimeRequestActor,
} from "../../../../src/execution/commands/thread/runtimeRequests.ts";
import { prepareWorkerMatterControl } from "../../../../src/work/matter/matterWorkControl.ts";

const commandId = CommandId.make("cmd:runtime-req-test");
const threadId = ThreadId.make("thread:runtime-req-test");
const projectId = ProjectId.make("project:runtime-req-test");
const instanceId = ProviderInstanceId.make("pi");
const driver = ProviderDriverKind.make("pi");
const sessionId = ProviderSessionId.make("session:runtime-req");
const requestId = RuntimeRequestId.make("req:1");
const nodeId = NodeId.make("node:req");
const runId = RunId.make("run:req");
const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");

const baseThread: ExecutionAppThread = {
  createdBy: "user",
  creationSource: "web",
  id: threadId,
  projectId,
  title: "Runtime request thread",
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: "/tmp/worktree",
  activeProviderThreadId: null,
  pullRequests: [],
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: threadId,
  },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: DateTime.add(now, { hours: 1 }),
  snoozedAt: now,
  lastVisitedAt: null,
  deletedAt: null,
};

function makeIdAllocator() {
  let seq = 0;
  return {
    allocate: {
      event: () => Effect.sync(() => `evt:${++seq}` as never),
    },
    derive: {
      userTurnItem: ({ messageId }: { readonly messageId: MessageId }) =>
        TurnItemId.make(`item:user:${messageId}`),
    },
  } as never;
}

describe("commands/runtimeRequests", () => {
  it.effect(
    "accepts an identical resolved answer through native dispatch and rejects a changed answer",
    () =>
      Effect.gen(function* () {
        const orchestration = yield* InternalCommandWrites;
        const sink = yield* EventSinkV2;
        yield* sink.write({
          events: [
            {
              id: EventId.make("native-answer-thread"),
              type: "thread.created",
              threadId,
              occurredAt: now,
              payload: baseThread,
            },
            {
              id: EventId.make("native-answer-request"),
              type: "runtime-request.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: requestId,
                nodeId,
                kind: "command",
                status: "pending",
                providerTurnId: null,
                nativeRequestRef: null,
                responseCapability: { type: "message" },
                createdAt: now,
                resolvedAt: null,
              },
            },
          ],
        });
        const answer = {
          type: "runtime-request.respond",
          commandId,
          threadId,
          requestId,
          decision: "decline",
        } as const;
        const accepted = yield* orchestration(answer);
        assert.lengthOf(accepted.storedEvents, 1);
        const replay = { ...answer, commandId: CommandId.make("native-answer-replay") };
        assert.lengthOf((yield* orchestration(replay)).storedEvents, 0);
        assert.isTrue((yield* orchestration(replay)).replayed);
        const rejected = yield* orchestration({
          ...answer,
          commandId: CommandId.make("native-answer-conflict"),
          decision: "cancel",
        }).pipe(Effect.flip);
        assert.equal(rejected._tag, "OrchestratorDispatchError");
        if (rejected._tag === "OrchestratorDispatchError")
          assert.include(String(rejected.cause), "resolved");
        assert.equal(yield* sink.latestSequence({ threadId }), accepted.sequence);
      }).pipe(
        Effect.provide(
          layerWithRegistry(
            { name: "native-runtime-answer" },
            Layer.mock(ProviderAdapterRegistryV2)({ list: () => Effect.succeed([instanceId]) }),
            { runEffectWorker: false },
          ),
        ),
      ),
  );

  it.effect(
    "responds to live approval with feedback, unsnoozes live user input, and records delivery failures",
    () =>
      Effect.gen(function* () {
        const request: ExecutionRuntimeRequest = {
          id: requestId,
          nodeId,
          providerTurnId: ProviderTurnId.make("turn:1"),
          nativeRequestRef: null,
          kind: "command",
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: sessionId,
            supportsFeedback: true,
          },
          createdAt: now,
          resolvedAt: null,
        };
        const session: ExecutionProviderSession = {
          id: sessionId,
          driver,
          providerInstanceId: instanceId,
          cwd: "/tmp/worktree",
          model: "gpt-5",
          capabilities: { turns: { supportsActiveSteering: true } } as never,
          extensionStatuses: [],
          status: "ready",
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        const node: ExecutionNode = {
          id: nodeId,
          runId,
          providerThreadId: ProviderThreadId.make("pt:1"),
          providerTurnId: ProviderTurnId.make("turn:1"),
        } as ExecutionNode;

        const projectionStore = {
          getNextTurnItemOrdinal: () => Effect.succeed(5),
          getRuntimeResponseContext: () =>
            Effect.succeed({
              thread: baseThread,
              request,
              session,
              node,
              item: undefined,
            }),
          getRuntimeRequest: () => Effect.succeed(request),
          getRunningTurnContext: () =>
            Effect.succeed({
              run: undefined,
              providerThread: undefined,
              providerTurn: undefined,
            }),
        } as never;

        const commands = makeRuntimeRequestCommands({
          sourceAccessLookup: yield* SourceAccessLookupPort,
          projectionStore,
          idAllocator: makeIdAllocator(),
          providerSessions: {
            get: () => Effect.succeedNone,
          } as never,
          serverSettings: {
            getSettings: Effect.succeed({} as never),
          } as never,
          dispatchMessage: () => Effect.void,
          cancelQueuedRun: () => Effect.die("No queued question wake in this fixture."),
          recordSubagentFollowup: () => Effect.void,
        });

        const events = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
        const effects = yield* Ref.make<Array<PendingExecutionEffect>>([]);

        yield* commands.dispatchRuntimeRequestRespond(
          {
            type: "runtime-request.respond",
            commandId,
            threadId,
            requestId,
            decision: "decline",
            feedback: "Use a safer flag",
            answeredBy: { kind: "user" },
          },
          events,
          effects,
        );
        yield* commands.dispatchRuntimeRequestDeliveryFail(
          {
            type: "runtime-request.delivery.fail",
            commandId,
            threadId,
            requestId,
          },
          events,
        );

        const emitted = yield* Ref.get(events);
        assert.deepEqual(
          emitted.map((event) => event.type),
          [
            "message.updated",
            "turn-item.updated",
            "runtime-request.updated",
            "node.updated",
            "turn-item.updated",
          ],
        );
        const response = emitted.find((event) => event.type === "runtime-request.updated");
        assert.strictEqual(response?.payload.decision, "decline");
        assert.deepEqual(response?.payload.answeredBy, { kind: "user" });
        for (const actor of ["system", "agent"] as const) {
          const nonhuman = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
          yield* commands
            .dispatchRuntimeRequestRespond(
              {
                type: "runtime-request.respond",
                commandId,
                threadId,
                requestId,
                decision: "decline",
                answeredBy: { kind: "user" },
              },
              nonhuman,
              yield* Ref.make<Array<PendingExecutionEffect>>([]),
            )
            .pipe(Effect.provideService(RuntimeRequestActor, actor));
          const record = (yield* Ref.get(nonhuman)).find(
            (event) => event.type === "runtime-request.updated",
          );
          assert.strictEqual(record?.payload.decision, "decline");
          assert.isUndefined(record?.payload.answeredBy);
        }
        const queuedEffects = yield* Ref.get(effects);
        assert.equal(queuedEffects.length, 1);
        assert.equal(queuedEffects[0]?.request.type, "runtime-request.respond");

        const nonMessageDismiss = yield* Effect.exit(
          commands.dispatchThreadUserInputDismiss(
            {
              type: "thread.user-input.dismiss",
              commandId,
              threadId,
              requestId,
            },
            events,
            effects,
          ),
        );
        assert.isTrue(Exit.isFailure(nonMessageDismiss));
      }),
  );

  it.effect(
    "dispatches message-backed user_input answers with active steering and supports dismissal",
    () =>
      Effect.gen(function* () {
        const request: ExecutionRuntimeRequest = {
          id: requestId,
          nodeId,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "message" },
          createdAt: now,
          resolvedAt: null,
        };
        const questionItem: ExecutionTurnItem = {
          id: TurnItemId.make("item:q"),
          threadId,
          runId,
          nodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: "Choose option",
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId,
          questions: [
            { id: "q1", header: "Mode", question: "Which mode?", options: [], required: true },
          ],
        };

        const dispatchedModes: Array<string> = [];
        let followups = 0;

        const projectionStore = {
          getNextTurnItemOrdinal: () => Effect.succeed(2),
          getRuntimeResponseContext: () =>
            Effect.succeed({
              thread: baseThread,
              request,
              session: undefined,
              node: undefined,
              item: questionItem,
            }),
          getRuntimeRequest: () => Effect.succeed(request),
          getRunningTurnContext: () =>
            Effect.succeed({
              run: { id: runId },
              providerThread: { providerSessionId: sessionId },
              providerTurn: { id: ProviderTurnId.make("turn:active") },
            }),
        } as never;

        const commands = makeRuntimeRequestCommands({
          sourceAccessLookup: yield* SourceAccessLookupPort,
          projectionStore,
          idAllocator: makeIdAllocator(),
          providerSessions: {
            get: () =>
              Effect.succeedSome({
                providerSession: {
                  capabilities: { turns: { supportsActiveSteering: true } },
                },
              }),
          } as never,
          serverSettings: {
            getSettings: Effect.succeed({
              providerInstances: {
                [instanceId]: { driver: "pi", enabled: true, config: {} },
              },
              projectSettingsOverrides: {},
            } as never),
          } as never,
          dispatchMessage: (cmd) =>
            Effect.sync(() => {
              dispatchedModes.push(cmd.dispatchMode.type);
            }),
          cancelQueuedRun: () => Effect.die("No queued question wake in this fixture."),
          recordSubagentFollowup: () =>
            Effect.sync(() => {
              followups += 1;
            }),
        });

        const events = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
        const effects = yield* Ref.make<Array<PendingExecutionEffect>>([]);

        yield* commands.dispatchRuntimeRequestRespond(
          {
            type: "runtime-request.respond",
            commandId,
            threadId,
            requestId,
            answers: { q1: "fast" },
          },
          events,
          effects,
        );
        assert.deepEqual(dispatchedModes, ["steer_active"]);
        assert.equal(followups, 1);

        yield* commands.dispatchThreadUserInputDismiss(
          {
            type: "thread.user-input.dismiss",
            commandId,
            threadId,
            requestId,
          },
          events,
          effects,
        );
        const emitted = yield* Ref.get(events);
        const dismissedItem = emitted.at(-1);
        assert.equal(dismissedItem?.type, "turn-item.updated");
        if (dismissedItem?.type === "turn-item.updated") {
          assert.equal(dismissedItem.payload.status, "cancelled");
        }
      }),
  );

  it.effect(
    "enforces human-only runtime-request answering on non-waking worker child threads and keeps identical human replays idempotent",
    () =>
      Effect.gen(function* () {
        const parentThreadId = ThreadId.make("thread:runtime-req-parent");
        const workerTaskId = NodeId.make("node:worker-task");
        const workerThread: ExecutionAppThread = {
          ...baseThread,
          snoozedUntil: null,
          snoozedAt: null,
          lineage: {
            parentThreadId,
            relationshipToParent: "subagent",
            rootThreadId: parentThreadId,
          },
          forkedFrom: { type: "node", nodeId: workerTaskId },
        };
        let completionWake: ExecutionSubagent["completionWake"] = "never";
        let currentRequest: ExecutionRuntimeRequest = {
          id: requestId,
          nodeId,
          providerTurnId: ProviderTurnId.make("turn:1"),
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: sessionId,
            supportsFeedback: false,
          },
          createdAt: now,
          resolvedAt: null,
        };
        let currentItem: ExecutionTurnItem = {
          id: TurnItemId.make("item:user-input"),
          threadId,
          runId,
          nodeId,
          providerThreadId: ProviderThreadId.make("pt:1"),
          providerTurnId: ProviderTurnId.make("turn:1"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "pending",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId,
          questions: [
            {
              id: "q1",
              header: "Choice",
              question: "Pick a color",
              multiSelect: false,
              required: true,
              options: [{ label: "Green", description: "Go" }],
            },
          ],
        };
        const session: ExecutionProviderSession = {
          id: sessionId,
          driver,
          providerInstanceId: instanceId,
          cwd: "/tmp/worktree",
          model: "gpt-5",
          capabilities: { turns: { supportsActiveSteering: true } } as never,
          extensionStatuses: [],
          status: "ready",
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        const node = {
          id: nodeId,
          runId,
          providerThreadId: ProviderThreadId.make("pt:1"),
          providerTurnId: ProviderTurnId.make("turn:1"),
        } as ExecutionNode;

        const projectionStore = {
          getNextTurnItemOrdinal: () => Effect.succeed(2),
          getThreadRecords: (id: ThreadId) =>
            id === parentThreadId
              ? Effect.succeed({
                  subagents: [
                    {
                      id: workerTaskId,
                      origin: "app_owned",
                      completionWake,
                      childThreadId: threadId,
                    },
                  ],
                })
              : Effect.succeed({ runs: [{ id: runId, delegatedTaskId: workerTaskId }] }),
          getRuntimeResponseContext: () =>
            Effect.succeed({
              thread: workerThread,
              request: currentRequest,
              session,
              node,
              item: currentItem,
            }),
          getRuntimeRequest: () => Effect.succeed(currentRequest),
          getRunningTurnContext: () =>
            Effect.succeed({ run: undefined, providerThread: undefined, providerTurn: undefined }),
        } as never;

        const commands = makeRuntimeRequestCommands({
          sourceAccessLookup: yield* SourceAccessLookupPort,
          projectionStore,
          idAllocator: makeIdAllocator(),
          providerSessions: { get: () => Effect.succeedNone } as never,
          serverSettings: { getSettings: Effect.succeed({} as never) } as never,
          dispatchMessage: () => Effect.void,
          cancelQueuedRun: () => Effect.die("No queued question wake in this fixture."),
          recordSubagentFollowup: () => Effect.void,
        });

        const baseResponse = {
          type: "runtime-request.respond" as const,
          threadId,
          requestId,
          answers: { q1: { answers: ["Green"] } },
        };

        for (const rejectRun of [
          (
            events: Ref.Ref<Array<ExecutionDomainEvent>>,
            effects: Ref.Ref<Array<PendingExecutionEffect>>,
          ) =>
            commands
              .dispatchRuntimeRequestRespond(
                { ...baseResponse, commandId: CommandId.make("cmd:agent-actor") },
                events,
                effects,
              )
              .pipe(Effect.provideService(RuntimeRequestActor, "agent")),
          (
            events: Ref.Ref<Array<ExecutionDomainEvent>>,
            effects: Ref.Ref<Array<PendingExecutionEffect>>,
          ) =>
            commands
              .dispatchRuntimeRequestRespond(
                { ...baseResponse, commandId: CommandId.make("cmd:agent-limit") },
                events,
                effects,
              )
              .pipe(
                Effect.provideService(DispatchModeLimit, {
                  runtimeMode: "full-access",
                  interactionMode: "default",
                }),
              ),
          (
            events: Ref.Ref<Array<ExecutionDomainEvent>>,
            effects: Ref.Ref<Array<PendingExecutionEffect>>,
          ) =>
            commands.dispatchRuntimeRequestRespond(
              {
                ...baseResponse,
                commandId: CommandId.make("cmd:agent-createdBy"),
                createdBy: "agent",
              } as never,
              events,
              effects,
            ),
        ]) {
          const events = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
          const effects = yield* Ref.make<Array<PendingExecutionEffect>>([]);
          const failed = yield* Effect.exit(rejectRun(events, effects));
          assert.isTrue(Exit.isFailure(failed));
          assert.deepEqual(yield* Ref.get(events), []);
          assert.deepEqual(yield* Ref.get(effects), []);
        }

        // Human user response succeeds.
        const humanEvents = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
        const humanEffects = yield* Ref.make<Array<PendingExecutionEffect>>([]);
        yield* commands.dispatchRuntimeRequestRespond(
          { ...baseResponse, commandId: CommandId.make("cmd:human-ok") },
          humanEvents,
          humanEffects,
        );
        const committed = yield* Ref.get(humanEvents);
        assert.equal(committed.length, 3);
        assert.equal((yield* Ref.get(humanEffects)).length, 1);

        const resolvedEvent = committed.find((e) => e.type === "runtime-request.updated");
        const resolvedItemEvent = committed.find((e) => e.type === "turn-item.updated");
        assert.isDefined(resolvedEvent);
        assert.isDefined(resolvedItemEvent);
        if (resolvedEvent?.type === "runtime-request.updated") {
          currentRequest = resolvedEvent.payload;
        }
        if (resolvedItemEvent?.type === "turn-item.updated") {
          currentItem = resolvedItemEvent.payload;
        }

        // Identical human answer replay (new commandId, normalized answers) is idempotent.
        const replayEvents = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
        const replayEffects = yield* Ref.make<Array<PendingExecutionEffect>>([]);
        yield* commands.dispatchRuntimeRequestRespond(
          {
            type: "runtime-request.respond",
            commandId: CommandId.make("cmd:human-replay"),
            threadId,
            requestId,
            answers: { q1: ["Green"] },
          },
          replayEvents,
          replayEffects,
        );
        assert.deepEqual(yield* Ref.get(replayEvents), []);
        assert.deepEqual(yield* Ref.get(replayEffects), []);

        // Conflicting answer after resolution is rejected cleanly.
        const conflictEvents = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
        const conflictEffects = yield* Ref.make<Array<PendingExecutionEffect>>([]);
        const conflict = yield* Effect.exit(
          commands.dispatchRuntimeRequestRespond(
            {
              type: "runtime-request.respond",
              commandId: CommandId.make("cmd:human-conflict"),
              threadId,
              requestId,
              answers: { q1: "Red" },
            },
            conflictEvents,
            conflictEffects,
          ),
        );
        assert.isTrue(Exit.isFailure(conflict));
        assert.deepEqual(yield* Ref.get(conflictEvents), []);
        assert.deepEqual(yield* Ref.get(conflictEffects), []);

        // Control case: ordinary always-wake child allows agent actor answers when pending.
        completionWake = "always";
        currentRequest = { ...currentRequest, status: "pending", resolvedAt: null };
        const controlEvents = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
        const controlEffects = yield* Ref.make<Array<PendingExecutionEffect>>([]);
        yield* commands
          .dispatchRuntimeRequestRespond(
            { ...baseResponse, commandId: CommandId.make("cmd:always-agent-ok") },
            controlEvents,
            controlEffects,
          )
          .pipe(Effect.provideService(RuntimeRequestActor, "agent"));
        assert.equal((yield* Ref.get(controlEvents)).length, 3);
      }),
  );

  it.effect(
    "enforces human-only runtime-request answering when thread is bound as ephemeral_worker in SQLite",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, identity_color, lifecycle, deletion_barrier_at, version, created_at, updated_at
          ) VALUES ('bot_rw', 'Worker', 'green', 'active', NULL, 1, '2026-08-01T12:00:00.000Z', '2026-08-01T12:00:00.000Z')
        `;
        yield* sql`
          INSERT INTO exodus_conversations (
            conversation_id, kind, bot_id, room_id, version, created_at, updated_at
          ) VALUES ('conv_rw', 'main', 'bot_rw', NULL, 1, '2026-08-01T12:00:00.000Z', '2026-08-01T12:00:00.000Z')
        `;
        yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
            status, version, created_at, updated_at
          ) VALUES (
            'binding_rw', 'conv_rw', 'bot_rw', 'ephemeral_worker', 1, ${projectId}, '/tmp/worktree', ${threadId},
            'valid', 1, '2026-08-01T12:00:00.000Z', '2026-08-01T12:00:00.000Z'
          )
        `;
        const request: ExecutionRuntimeRequest = {
          id: requestId,
          nodeId,
          providerTurnId: ProviderTurnId.make("turn:1"),
          nativeRequestRef: null,
          kind: "command",
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: sessionId,
            supportsFeedback: false,
          },
          createdAt: now,
          resolvedAt: null,
        };
        const session: ExecutionProviderSession = {
          id: sessionId,
          driver,
          providerInstanceId: instanceId,
          cwd: "/tmp/worktree",
          model: "gpt-5",
          capabilities: { turns: { supportsActiveSteering: true } } as never,
          extensionStatuses: [],
          status: "ready",
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        const node = {
          id: nodeId,
          runId,
          providerThreadId: ProviderThreadId.make("pt:1"),
          providerTurnId: ProviderTurnId.make("turn:1"),
        } as ExecutionNode;
        const commands = makeRuntimeRequestCommands({
          sourceAccessLookup: {
            ...(yield* SourceAccessLookupPort),
            prepareWorkerExecutionCheck: prepareWorkerMatterControl,
          },
          projectionStore: {
            getNextTurnItemOrdinal: () => Effect.succeed(1),
            getRuntimeResponseContext: () =>
              Effect.succeed({
                thread: { ...baseThread, snoozedUntil: null, snoozedAt: null },
                request,
                session,
                node,
                item: undefined,
              }),
          } as never,
          idAllocator: makeIdAllocator(),
          providerSessions: { get: () => Effect.succeedNone } as never,
          serverSettings: { getSettings: Effect.succeed({} as never) } as never,
          dispatchMessage: () => Effect.void,
          cancelQueuedRun: () => Effect.die("No queued question wake in this fixture."),
          recordSubagentFollowup: () => Effect.void,
        });

        const events = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
        const effects = yield* Ref.make<Array<PendingExecutionEffect>>([]);
        const agentRejected = yield* Effect.exit(
          commands
            .dispatchRuntimeRequestRespond(
              {
                type: "runtime-request.respond",
                commandId: CommandId.make("cmd:sqlite-agent-denied"),
                threadId,
                requestId,
                decision: "accept",
              },
              events,
              effects,
            )
            .pipe(Effect.provideService(RuntimeRequestActor, "agent")),
        );
        assert.isTrue(Exit.isFailure(agentRejected));
        assert.deepEqual(yield* Ref.get(events), []);

        yield* commands.dispatchRuntimeRequestRespond(
          {
            type: "runtime-request.respond",
            commandId: CommandId.make("cmd:sqlite-human-allowed"),
            threadId,
            requestId,
            decision: "accept",
          },
          events,
          effects,
        );
        assert.equal((yield* Ref.get(effects)).length, 1);
      }).pipe(Effect.provide(Layer.provide(SqlitePersistence.layerMemory, Layer.empty))),
  );
});

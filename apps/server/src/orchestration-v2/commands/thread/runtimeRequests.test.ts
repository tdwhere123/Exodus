import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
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
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";

import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import { makeRuntimeRequestCommands } from "./runtimeRequests.ts";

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

const baseThread: OrchestrationV2AppThread = {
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
    "responds to live approval with feedback, unsnoozes live user input, and records delivery failures",
    () =>
      Effect.gen(function* () {
        const request: OrchestrationV2RuntimeRequest = {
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
        const session: OrchestrationV2ProviderSession = {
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
        const node: OrchestrationV2ExecutionNode = {
          id: nodeId,
          runId,
          providerThreadId: ProviderThreadId.make("pt:1"),
          providerTurnId: ProviderTurnId.make("turn:1"),
        } as OrchestrationV2ExecutionNode;

        const projectionStore = {
          getThread: () => Effect.succeed(baseThread),
          getNextTurnItemOrdinal: () => Effect.succeed(5),
          getRuntimeResponseContext: () =>
            Effect.succeed({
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
          projectionStore,
          idAllocator: makeIdAllocator(),
          providerSessions: {
            get: () => Effect.succeedNone,
          } as never,
          serverSettings: {
            getSettings: Effect.succeed({} as never),
          } as never,
          dispatchMessage: () => Effect.void,
          recordSubagentFollowup: () => Effect.void,
        });

        const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
        const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);

        yield* commands.dispatchRuntimeRequestRespond(
          {
            type: "runtime-request.respond",
            commandId,
            threadId,
            requestId,
            decision: "decline",
            feedback: "Use a safer flag",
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
        const request: OrchestrationV2RuntimeRequest = {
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
        const questionItem: OrchestrationV2TurnItem = {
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
          getThread: () => Effect.succeed(baseThread),
          getNextTurnItemOrdinal: () => Effect.succeed(2),
          getRuntimeResponseContext: () =>
            Effect.succeed({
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
          recordSubagentFollowup: () =>
            Effect.sync(() => {
              followups += 1;
            }),
        });

        const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
        const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);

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
});

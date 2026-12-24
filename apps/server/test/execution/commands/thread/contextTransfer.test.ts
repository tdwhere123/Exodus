import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  ExecutionAppThread,
  ExecutionContextTransfer,
  ExecutionDomainEvent,
  ExecutionRun,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";

import type { PendingExecutionEffect } from "../../../../src/execution/outbox/EffectOutbox.ts";
import { makeContextTransferCommands } from "../../../../src/execution/commands/thread/contextTransfer.ts";
import { makeRecordCommands } from "../../../../src/execution/commands/thread/recordCommands.ts";

const commandId = CommandId.make("cmd:transfer-test");
const sourceThreadId = ThreadId.make("thread:fork-source");
const targetThreadId = ThreadId.make("thread:fork-target");
const otherThreadId = ThreadId.make("thread:fork-other");
const projectId = ProjectId.make("project:transfer-test");
const instanceId = ProviderInstanceId.make("pi");
const driver = ProviderDriverKind.make("pi");
const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");

const baseThread: ExecutionAppThread = {
  createdBy: "user",
  creationSource: "web",
  id: sourceThreadId,
  projectId,
  title: "Parent thread",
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
    rootThreadId: sourceThreadId,
  },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastVisitedAt: null,
  deletedAt: null,
};

function makeIdAllocator() {
  let seq = 0;
  return {
    allocate: {
      event: () => Effect.sync(() => `evt:${++seq}` as never),
      contextTransfer: () => Effect.sync(() => ContextTransferId.make(`transfer:${++seq}`)),
    },
    derive: {
      createdThreadTurnItem: ({ commandId: id }: { readonly commandId: CommandId }) =>
        TurnItemId.make(`item:created:${id}`),
    },
  } as never;
}

describe("commands/contextTransfer & recordCommands", () => {
  it.effect("dispatches thread fork, merge-back supersession, and notification fallback", () =>
    Effect.gen(function* () {
      const sourceRun: ExecutionRun = {
        id: RunId.make("run:source"),
        threadId: sourceThreadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-5" },
        providerThreadId: ProviderThreadId.make("pt:source"),
        userMessageId: MessageId.make("msg:source"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "completed",
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: "cp:source" as never,
        contextHandoffId: null,
      };
      const forkThread: ExecutionAppThread = {
        ...baseThread,
        id: targetThreadId,
        title: "Forked thread",
        lineage: {
          parentThreadId: sourceThreadId,
          relationshipToParent: "fork",
          rootThreadId: sourceThreadId,
        },
        forkedFrom: { type: "run", threadId: sourceThreadId, runId: sourceRun.id },
      };
      const forkTransfer: ExecutionContextTransfer = {
        id: ContextTransferId.make("transfer:fork-base"),
        type: "fork",
        sourceThreadId,
        targetThreadId,
        sourcePoint: { threadId: sourceThreadId, runId: sourceRun.id },
        basePoint: null,
        sourceProviderInstanceId: instanceId,
        targetProviderInstanceId: null,
        targetRunId: null,
        status: "consumed",
        resolution: null,
        createdBy: "user",
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      };
      const priorMergeBack: ExecutionContextTransfer = {
        ...forkTransfer,
        id: ContextTransferId.make("transfer:mb-old"),
        type: "merge_back",
        sourceThreadId: targetThreadId,
        targetThreadId: sourceThreadId,
        status: "pending",
        consumedAt: null,
      };

      const forkRun: ExecutionRun = {
        ...sourceRun,
        id: RunId.make("run:fork-child"),
        threadId: targetThreadId,
        checkpointId: "cp:fork" as never,
      };

      const recordReads: Array<ReadonlyArray<string>> = [];
      const projectionStore = {
        findThread: (id: ThreadId) => Effect.succeed(id === sourceThreadId ? baseThread : null),
        getThreadRecords: (id: ThreadId, fields: ReadonlyArray<string>) => {
          recordReads.push(fields);
          if (id === sourceThreadId) {
            return Effect.succeed({
              thread: baseThread,
              runs: [sourceRun],
              checkpoints: [],
              providerThreads: [],
              providerTurns: [],
              attempts: [],
              contextTransfers: [priorMergeBack],
              contextHandoffs: [],
              subagents: [],
              providerSessions: [],
              runtimeRequests: [],
              nodes: [],
              messages: [],
              turnItems: [],
              checkpointScopes: [],
            });
          }
          return Effect.succeed({
            thread: forkThread,
            runs: [forkRun],
            checkpoints: [],
            providerThreads: [],
            providerTurns: [],
            attempts: [],
            contextTransfers: [forkTransfer],
            contextHandoffs: [],
            turnItems: [],
          });
        },
        previewThreadRecords(
          this: {
            readonly getThreadRecords: (id: ThreadId, fields: ReadonlyArray<string>) => unknown;
          },
          id: ThreadId,
          _pending: ReadonlyArray<ExecutionDomainEvent>,
          fields: ReadonlyArray<string>,
        ) {
          return this.getThreadRecords(id, fields);
        },
      } as never;

      const threadForkService = {
        plan: ({ transferId }: { readonly transferId: ContextTransferId }) =>
          Effect.succeed({
            targetThread: forkThread,
            transfer: { ...forkTransfer, id: transferId, status: "pending" as const },
          }),
      } as never;

      const commands = makeContextTransferCommands({
        workspaceIsHeld: () => Effect.succeed(false),
        projectionStore,
        idAllocator: makeIdAllocator(),
        threadForkService,
        contextHandoffService: {
          prepareForkDelta: () => Effect.die("unused"),
        },
        acceptDelegatedCompletionDelivery: () => Effect.undefined,
      });

      const events = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
      yield* commands.dispatchThreadFork(
        {
          type: "thread.fork",
          commandId,
          sourceThreadId,
          targetThreadId,
          sourcePoint: { type: "latest_stable" },
          createdBy: "user",
          creationSource: "web",
        },
        events,
      );
      recordReads.length = 0;
      yield* commands.dispatchThreadMergeBack(
        {
          type: "thread.merge_back",
          commandId,
          sourceThreadId: targetThreadId,
          targetThreadId: sourceThreadId,
          sourcePoint: { type: "latest_stable" },
          createdBy: "user",
          creationSource: "web",
        },
        events,
      );
      assert.isFalse(recordReads.some((fields) => fields.includes("turnItems")));
      const acceptedRunId = yield* commands.dispatchNotificationAccepted(
        {
          type: "notification.delivery.accept",
          commandId,
          threadId: sourceThreadId,
          messageId: MessageId.make("msg:wake"),
        },
        events,
      );
      assert.isUndefined(acceptedRunId);

      const emitted = yield* Ref.get(events);
      assert.deepEqual(
        emitted.map((event) => event.type),
        [
          "thread.created",
          "context-transfer.created",
          "context-transfer.updated",
          "context-transfer.created",
          "thread.metadata-updated",
        ],
      );
      if (emitted[2]?.type === "context-transfer.updated") {
        assert.equal(emitted[2].payload.status, "superseded");
      }

      const duplicateTarget = yield* Effect.exit(
        commands.dispatchThreadFork(
          {
            type: "thread.fork",
            commandId,
            sourceThreadId,
            targetThreadId: sourceThreadId,
            sourcePoint: { type: "latest_stable" },
            createdBy: "user",
            creationSource: "web",
          },
          events,
        ),
      );
      assert.isTrue(Exit.isFailure(duplicateTarget));
    }),
  );

  it.effect("records created threads, secret cards, and link request cards with wake", () =>
    Effect.gen(function* () {
      const parentRunId = RunId.make("run:parent");
      const parentNodeId = NodeId.make("node:parent");
      const parentRun: ExecutionRun = {
        id: parentRunId,
        threadId: sourceThreadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-5" },
        providerThreadId: null,
        userMessageId: MessageId.make("msg:p"),
        rootNodeId: parentNodeId,
        activeAttemptId: null,
        status: "running",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      const pendingLinkItem: ExecutionTurnItem = {
        id: TurnItemId.make("item:link-older"),
        threadId: sourceThreadId,
        runId: parentRunId,
        nodeId: parentNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "waiting",
        title: "Link VPS",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "link_request",
        reason: "Connect to remote environment",
        requestedAccess: "full-access",
        environmentId: "env:1" as never,
        linkStatus: "pending",
      };
      const dispatchedWakes: Array<string> = [];
      const projectionStore = {
        getNextTurnItemOrdinal: () => Effect.succeed(2),
        hasRunInterruptRequest: () => Effect.succeed(false),
        getThreadRecords: (id: ThreadId) =>
          Effect.succeed(
            id === sourceThreadId
              ? {
                  thread: { ...baseThread, snoozedUntil: DateTime.add(now, { hours: 1 }) },
                  runs: [parentRun],
                  nodes: [
                    {
                      id: parentNodeId,
                      runId: parentRunId,
                      status: "running",
                    },
                  ],
                  turnItems: [pendingLinkItem],
                  attempts: [],
                  providerTurns: [],
                }
              : {
                  thread: { ...baseThread, id: otherThreadId, title: "Child Thread" },
                  runs: [],
                  nodes: [],
                  turnItems: [],
                  attempts: [],
                  providerTurns: [],
                },
          ),
        getRunCardRecords: () =>
          Effect.succeed({
            thread: { ...baseThread, snoozedUntil: DateTime.add(now, { hours: 1 }) },
            runs: [parentRun],
            nodes: [],
            providerThreads: [],
            providerTurns: [],
            attempts: [],
            turnItems: [pendingLinkItem],
          }),
      } as never;

      const records = makeRecordCommands({
        projectionStore,
        idAllocator: makeIdAllocator(),
        dispatchMessage: (cmd) =>
          Effect.sync(() => {
            dispatchedWakes.push(cmd.text);
          }),
      });

      const events = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
      const effects = yield* Ref.make<Array<PendingExecutionEffect>>([]);

      yield* records.dispatchCreatedThreadRecord(
        {
          type: "thread.created.record",
          commandId,
          parentThreadId: sourceThreadId,
          parentRunId,
          parentNodeId,
          targetThreadId: otherThreadId,
          targetRunId: null,
        },
        events,
      );
      yield* records.dispatchSecretRequestRecord(
        {
          type: "secret_request.record",
          commandId,
          threadId: sourceThreadId,
          runId: parentRunId,
          nodeId: parentNodeId,
          turnItemId: TurnItemId.make("item:secret-1"),
          label: "API Key",
          reason: "Needed for API access",
          secretStatus: "saved",
        },
        events,
      );
      yield* records.dispatchLinkRequestRecord(
        {
          type: "link_request.record",
          commandId,
          threadId: sourceThreadId,
          runId: parentRunId,
          nodeId: parentNodeId,
          turnItemId: TurnItemId.make("item:link-2"),
          reason: "Connect to remote environment",
          requestedAccess: "full-access",
          linkedEnvironmentId: "env:1" as never,
          linkStatus: "linked",
          wake: {
            messageId: MessageId.make("msg:wake-link"),
            text: "Environment linked",
            notification: {
              source: { kind: "environment_link" },
              outcome: "completed",
              summary: "Linked",
            } as never,
          },
        },
        events,
        effects,
      );
      yield* records.closePendingLinkRequests({
        command: {
          type: "thread.stop",
          commandId,
          threadId: sourceThreadId,
        },
        events,
        threadId: sourceThreadId,
        now,
      });

      const emitted = yield* Ref.get(events);
      assert.isTrue(emitted.some((event) => event.type === "thread.unsnoozed"));
      assert.isTrue(
        emitted.some(
          (event) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "thread_created" &&
            event.payload.targetThreadId === otherThreadId,
        ),
      );
      assert.isTrue(
        emitted.some(
          (event) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "link_request" &&
            event.payload.id === pendingLinkItem.id &&
            event.payload.linkStatus === "cancelled",
        ),
      );
      assert.deepEqual(dispatchedWakes, ["Environment linked"]);
      assert.equal(driver, ProviderDriverKind.make("pi"));
    }),
  );
});

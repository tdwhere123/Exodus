import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  ExecutionSnapshotId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import {
  buildCommandCommitInput,
  commandThreadId,
  isReceiptOnlyDispatchPlan,
  mayStartSubagentFollowup,
  metadataUpdateContinuation,
  planPostCommitFollowUps,
  resolveCommandDispatchLockStrategy,
  resolveExecutionRunAttachment,
  shouldFlushQueueBeforeMessageDispatch,
  shouldRecordRejectedCommandReceipt,
  shouldSkipForkSourceLock,
  threadCreateInitialMessage,
  validateDispatchPlan,
  validateThreadCommandReceipt,
} from "../../../../../src/execution/engine/commands/router/dispatchPlan.ts";
import {
  normalizeRejectedDispatchError,
  OrchestratorDispatchError,
  OrchestratorThreadAboveModeLimitError,
} from "../../../../../src/execution/engine/commands/router/errors.ts";
import { RuntimePolicyResolveError } from "../../../../../src/execution/engine/projects/RuntimePolicy.ts";

const commandId = CommandId.make("cmd:plan-test");
const threadId = ThreadId.make("thread:plan-test");
const parentThreadId = ThreadId.make("thread:parent-plan-test");
const messageId = MessageId.make("msg:plan-test");
const runId = RunId.make("run:plan-test");
const providerInstanceId = ProviderInstanceId.make("pi");
const driver = ProviderDriverKind.make("pi");
const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const baseMessageCommand: Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "message.dispatch" }
> = {
  type: "message.dispatch",
  commandId,
  threadId,
  messageId,
  text: "hello",
  attachments: [],
  dispatchMode: { type: "start_immediately" },
  createdBy: "user",
  creationSource: "web",
};

describe("commands/dispatchPlan", () => {
  it("resolves target thread id across thread, delegated parent, and fork commands", () => {
    assert.equal(commandThreadId(baseMessageCommand), threadId);
    assert.equal(
      commandThreadId({
        type: "delegated_task.request",
        commandId,
        parentThreadId,
        childThreadId: threadId,
        taskId: NodeId.make("task:1"),
        title: "Delegated",
        prompt: "work",
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
      } as unknown as OrchestrationV2ServerCommand),
      parentThreadId,
    );
    assert.equal(
      commandThreadId({
        type: "thread.fork",
        commandId,
        sourceThreadId: parentThreadId,
        targetThreadId: threadId,
        sourcePoint: { type: "latest_stable" },
        createdBy: "user",
        creationSource: "web",
      }),
      threadId,
    );
  });

  it("derives lock strategy for fork, side-chat cascade, message intake, and metadata continuation", () => {
    assert.deepEqual(
      resolveCommandDispatchLockStrategy({
        type: "thread.fork",
        commandId,
        sourceThreadId: parentThreadId,
        targetThreadId: threadId,
        sourcePoint: { type: "latest_stable" },
        createdBy: "user",
        creationSource: "web",
      }),
      {
        kind: "fork",
        sourceThreadId: parentThreadId,
        targetThreadId: threadId,
      },
    );

    assert.deepEqual(
      resolveCommandDispatchLockStrategy({
        type: "thread.delete",
        commandId,
        threadId,
      }),
      {
        kind: "side_chat_cascade",
        threadId,
        serializeDeletions: true,
      },
    );

    assert.deepEqual(resolveCommandDispatchLockStrategy(baseMessageCommand), {
      kind: "message_intake",
      threadId,
      checkParentLock: true,
    });

    assert.deepEqual(
      resolveCommandDispatchLockStrategy({
        type: "thread.metadata.update",
        commandId,
        threadId,
        continuation: { messageId, text: "continue" },
      }),
      {
        kind: "message_intake",
        threadId,
        checkParentLock: true,
      },
    );

    assert.deepEqual(
      resolveCommandDispatchLockStrategy({
        type: "runtime-request.respond",
        commandId,
        threadId,
        requestId: "req:1" as never,
      }),
      {
        kind: "thread",
        threadId,
        checkParentLock: true,
      },
    );
  });

  it("skips fork source lock for missing source, existing target, or nested side chat", () => {
    const forkCommand = {
      type: "thread.fork" as const,
      commandId,
      sourceThreadId: parentThreadId,
      targetThreadId: threadId,
      sourcePoint: { type: "latest_stable" as const },
      createdBy: "user" as const,
      creationSource: "web" as const,
      sideChat: true,
    };
    assert.isTrue(shouldSkipForkSourceLock(forkCommand, null, null));
    assert.isTrue(
      shouldSkipForkSourceLock(
        forkCommand,
        {
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: parentThreadId,
          },
        },
        { id: threadId },
      ),
    );
    assert.isTrue(
      shouldSkipForkSourceLock(
        forkCommand,
        {
          lineage: {
            parentThreadId,
            relationshipToParent: "fork",
            rootThreadId: parentThreadId,
            sideChat: true,
          },
        },
        null,
      ),
    );
    assert.isFalse(
      shouldSkipForkSourceLock(
        forkCommand,
        {
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: parentThreadId,
          },
        },
        null,
      ),
    );
  });

  it("derives continuation and initial message commands cleanly", () => {
    const initial = threadCreateInitialMessage({
      type: "thread.create",
      commandId,
      threadId,
      projectId: ProjectId.make("project:1"),
      title: "Test",
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      initialMessage: {
        messageId,
        text: "start",
        attachments: [],
        workspaceStrategy: { type: "create_worktree", branchName: "feat/test" } as never,
      },
    });
    assert.equal(initial?.dispatchMode.type, "defer_start");

    const continuation = metadataUpdateContinuation({
      type: "thread.metadata.update",
      commandId,
      threadId,
      continuation: { messageId, text: "next" },
    });
    assert.equal(continuation?.dispatchMode.type, "queue_after_active");
    assert.isTrue(mayStartSubagentFollowup(baseMessageCommand));
    assert.isTrue(shouldFlushQueueBeforeMessageDispatch(baseMessageCommand));
    assert.isFalse(
      shouldFlushQueueBeforeMessageDispatch({
        ...baseMessageCommand,
        steerFollowUpOfRunId: runId,
      }),
    );
  });

  it.effect("validates dispatch plan invariants and frozen execution snapshot attachment", () =>
    Effect.gen(function* () {
      const emptyRejected = yield* Effect.exit(
        validateDispatchPlan(baseMessageCommand, { events: [], effects: [] }, {}),
      );
      assert.isTrue(Exit.isFailure(emptyRejected));

      const allowedEmpty = yield* validateDispatchPlan(
        { type: "thread.visit", commandId, threadId, visitedAt: DateTime.formatIso(now) },
        { events: [], effects: [] },
        {},
      );
      assert.isTrue(isReceiptOnlyDispatchPlan(allowedEmpty, undefined));

      const runCreatedEvent = {
        id: EventId.make("evt:run-created"),
        type: "run.created" as const,
        threadId,
        runId,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
          providerThreadId: null,
          userMessageId: messageId,
          rootNodeId: null,
          activeAttemptId: null,
          status: "starting" as const,
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      } satisfies OrchestrationV2DomainEvent;

      const protectedRunRejected = yield* Effect.exit(
        validateDispatchPlan(
          baseMessageCommand,
          { events: [runCreatedEvent], effects: [] },
          { protectedSteer: true },
        ),
      );
      assert.isTrue(Exit.isFailure(protectedRunRejected));

      const snapshotId = ExecutionSnapshotId.make("snapshot:1");
      const attachment = yield* resolveExecutionRunAttachment(
        baseMessageCommand,
        [runCreatedEvent],
        snapshotId,
      );
      assert.deepEqual(attachment, { snapshotId, runId, threadId });

      const commitInput = buildCommandCommitInput({
        command: baseMessageCommand,
        plan: { events: [runCreatedEvent], effects: [] },
        acceptedAt: now,
        execution: attachment,
      });
      assert.equal(commitInput.execution?.snapshotId, snapshotId);
      assert.equal(commitInput.events.length, 1);

      const missingRun = yield* Effect.exit(
        resolveExecutionRunAttachment(baseMessageCommand, [], snapshotId),
      );
      assert.isTrue(Exit.isFailure(missingRun));
    }),
  );

  it.effect("validates receipts, rejection normalization, and post-commit follow-up plan", () =>
    Effect.gen(function* () {
      const rejected = yield* Effect.exit(
        validateThreadCommandReceipt(baseMessageCommand, {
          status: "rejected",
          error: "bad",
          threadId,
          commandType: baseMessageCommand.type,
        }),
      );
      assert.isTrue(Exit.isFailure(rejected));

      const conflict = yield* Effect.flip(
        validateThreadCommandReceipt(baseMessageCommand, {
          status: "accepted",
          error: null,
          threadId: parentThreadId,
          commandType: "thread.create",
        }),
      );
      assert.equal(conflict._tag, "OrchestratorCommandIdConflictError");

      const typeMismatch = yield* Effect.flip(
        validateThreadCommandReceipt(baseMessageCommand, {
          status: "accepted",
          error: null,
          threadId,
          commandType: "thread.create",
        }),
      );
      assert.equal(typeMismatch._tag, "OrchestratorDispatchError");

      yield* validateThreadCommandReceipt(baseMessageCommand, {
        status: "accepted",
        error: null,
        threadId,
        commandType: baseMessageCommand.type,
      });

      const modeRefusal = new OrchestratorThreadAboveModeLimitError({
        commandId,
        threadId,
        mode: "runtime",
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      assert.isFalse(shouldRecordRejectedCommandReceipt(modeRefusal));

      const policyLookup = (
        reason: "storage" | "enumeration" | "snapshot_read" | "missing_record",
      ) =>
        new RuntimePolicyResolveError({
          projectId: ProjectId.make("project:plan"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          reason,
          cause:
            reason === "missing_record"
              ? "Isolated worker snapshot was not found."
              : "Active project enumeration failed.",
        });
      const wrappedLookup = (reason: "storage" | "enumeration" | "snapshot_read") =>
        new OrchestratorDispatchError({
          commandId,
          commandType: "message.dispatch",
          cause: new OrchestratorDispatchError({
            commandId,
            commandType: "message.dispatch",
            cause: policyLookup(reason),
          }),
        });
      assert.isFalse(shouldRecordRejectedCommandReceipt(wrappedLookup("storage")));
      assert.isFalse(shouldRecordRejectedCommandReceipt(wrappedLookup("enumeration")));
      assert.isFalse(shouldRecordRejectedCommandReceipt(wrappedLookup("snapshot_read")));
      assert.isTrue(
        shouldRecordRejectedCommandReceipt(
          new OrchestratorDispatchError({
            commandId,
            commandType: "message.dispatch",
            cause: policyLookup("missing_record"),
          }),
        ),
      );
      assert.isTrue(
        shouldRecordRejectedCommandReceipt(
          new OrchestratorDispatchError({
            commandId,
            commandType: "message.dispatch",
            cause: "already running",
          }),
        ),
      );

      const dispatchError = new OrchestratorDispatchError({
        commandId,
        commandType: "queued-run.edit",
        cause: "already running",
      });
      const normalized = normalizeRejectedDispatchError(
        "queued-run.edit",
        "rejected",
        dispatchError,
      );
      assert.equal(normalized._tag, "OrchestratorCommandRejectedError");

      const claimedSubagentEvent: OrchestrationV2StoredEvent = {
        sequence: 1,
        commandId,
        event: {
          id: EventId.make("evt:subagent"),
          type: "subagent.updated",
          threadId,
          runId,
          nodeId: NodeId.make("task:1"),
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: {
            id: NodeId.make("task:1"),
            threadId,
            runId,
            driver,
            providerInstanceId,
            origin: "app_owned",
            childThreadId: parentThreadId,
            title: "Child",
            prompt: "work",
            status: "completed",
            result: "done",
            error: null,
            completionDelivery: { state: "claimed", observedByRunId: null },
            createdAt: now,
            updatedAt: now,
            completedAt: now,
          } as never,
        },
      };
      const followUps = planPostCommitFollowUps(
        { ...baseMessageCommand, steerFollowUpOfRunId: runId },
        [claimedSubagentEvent],
      );
      assert.equal(followUps.offerDelegatedDeliveriesThreadId, threadId);
      assert.equal(followUps.advanceQueueAfterSteerFollowUpThreadId, threadId);
    }),
  );
});

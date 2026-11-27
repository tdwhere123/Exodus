import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  MessageId as NativeMessageId,
  PositiveInt,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "../../../src/protocol/identity/baseSchemas.ts";
import { ProviderInstanceId } from "../../../src/protocol/identity/providerInstance.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
} from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  findCurrentMainBinding,
  MainBindingView,
  MainCancelQueuedItemPayload,
  MainClearQueueCommand,
  MainClearQueuePayload,
  MainClearQueueResult,
  MainEditQueuedItemPayload,
  MainPromoteQueuedItemToSteerPayload,
  MainResumeQueueCommand,
  MainResumeQueuePayload,
  MainResumeQueueResult,
  MainSendPayload,
  MainSendResult,
  MainStopRunPayload,
  MainUpdateModelPayload,
  MainUserCommands,
  selectMainBindingFromSnapshot,
  selectMainConversation,
  toMainBindingView,
} from "@exodus/contracts/conversation";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

const decodeVersion = Schema.decodeUnknownSync(EntityVersion);
const decodePositive = Schema.decodeUnknownSync(PositiveInt);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);

describe("main contracts", () => {
  const botId = BotId.make("bot-main-1");
  const conversationId = ConversationId.make("conv-main-1");
  const bindingId = BindingId.make("binding-main-1");
  const threadId = ThreadId.make("thread-main-1");
  const now = "2026-06-21T00:00:00.000Z";

  it("round-trips main send, queue, stop, and updateModel payloads and results", () => {
    expect(MainUserCommands).toContain("main.send");
    expect(MainUserCommands).toContain(MainResumeQueueCommand);
    expect(MainUserCommands).toContain(MainClearQueueCommand);
    expect(MainUserCommands).toContain("main.updateModel");
    expectRoundTrip(MainResumeQueuePayload, {
      botId,
      expectedPauseVersion: decodePositive(2),
    });
    expectRoundTrip(MainResumeQueueResult, {
      botId,
      conversationId,
      bindingId,
      threadId,
      pauseVersion: decodePositive(3),
      resumedRunIds: [RunId.make("run-2")],
    });
    expectRoundTrip(MainClearQueuePayload, {
      botId,
      expectedPauseVersion: decodePositive(3),
    });
    expectRoundTrip(MainClearQueueResult, {
      botId,
      conversationId,
      bindingId,
      threadId,
      pauseVersion: decodePositive(4),
      cancelledRunIds: [RunId.make("run-2"), RunId.make("run-3")],
    });
    expectRoundTrip(MainSendPayload, {
      botId,
      text: "hello main",
      heldQueueDisposition: { action: "resume_then_send", expectedPauseVersion: 2 },
      steerTargetRunId: RunId.make("run-1"),
    });
    expectRoundTrip(MainSendResult, {
      botId,
      conversationId,
      bindingId,
      bindingGeneration: decodePositive(1),
      projectId: null,
      threadId,
      messageId: NativeMessageId.make("msg-1"),
      snapshotId: ExecutionSnapshotId.make("snap-1"),
      steeredTargetRunId: null,
      bindingCreated: true,
    });
    expectRoundTrip(MainStopRunPayload, {
      botId,
      runId: RunId.make("run-1"),
      expectedVersion: RunAttemptId.make("attempt-1"),
      reason: "User paused",
    });
    expectRoundTrip(MainEditQueuedItemPayload, {
      botId,
      runId: RunId.make("run-2"),
      expectedRevision: 0,
      text: "revised queued prompt",
    });
    expectRoundTrip(MainCancelQueuedItemPayload, {
      botId,
      runId: RunId.make("run-2"),
      expectedRevision: 1,
    });
    expectRoundTrip(MainPromoteQueuedItemToSteerPayload, {
      botId,
      queuedRunId: RunId.make("run-2"),
      targetRunId: RunId.make("run-1"),
      expectedRevision: 2,
    });
    expectRoundTrip(MainUpdateModelPayload, {
      botId,
      defaultModel: {
        instanceId: ProviderInstanceId.make("pi-local"),
        model: "local/model-b",
        effort: "high",
      },
    });
  });

  it("projects main binding with business projectId = null even when internal scratch id is flagged", () => {
    const internalScratchProjectId = ProjectId.make("managed-scratch-internal");
    const realProjectId = ProjectId.make("proj-real");
    const scratchBinding = {
      bindingId,
      conversationId,
      botId,
      kind: "bot_main" as const,
      generation: decodePositive(1),
      projectId: internalScratchProjectId,
      threadId,
      status: "valid" as const,
      invalidationReason: null,
      version: decodeVersion(1),
      createdAt: now,
      updatedAt: now,
    };

    const masked = toMainBindingView(
      scratchBinding,
      (candidate) => candidate === internalScratchProjectId,
    );
    expect(masked.projectId).toBeNull();
    expectRoundTrip(MainBindingView, masked);

    const projectBound = toMainBindingView(
      { ...scratchBinding, projectId: realProjectId },
      (candidate) => candidate === internalScratchProjectId,
    );
    expect(projectBound.projectId).toBe(realProjectId);

    const snapshot = {
      cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
      bots: [],
      grants: [],
      conversations: [
        {
          conversationId,
          kind: "main" as const,
          botId,
          version: decodeVersion(1),
          createdAt: now,
          updatedAt: now,
        },
      ],
      bindings: [scratchBinding],
      currentBindings: [
        {
          scope: { kind: "conversation" as const, conversationId },
          bindingId,
          version: decodeVersion(1),
          updatedAt: now,
        },
      ],
    };

    expect(selectMainConversation(snapshot.conversations, botId)?.conversationId).toBe(
      conversationId,
    );
    expect(
      selectMainBindingFromSnapshot(
        snapshot,
        botId,
        (candidate) => candidate === internalScratchProjectId,
      ),
    ).toEqual(masked);
    expect(
      findCurrentMainBinding(
        snapshot.currentBindings,
        snapshot.bindings,
        conversationId,
        () => false,
      )?.projectId,
    ).toBe(internalScratchProjectId);
  });

  it("projects the current binding pointer version instead of a stale binding row version", () => {
    const pointerVersion = decodeVersion(4);
    const staleBinding = {
      bindingId,
      conversationId,
      botId,
      kind: "bot_main" as const,
      generation: decodePositive(1),
      projectId: null,
      threadId,
      status: "valid" as const,
      invalidationReason: null,
      version: decodeVersion(1),
      createdAt: now,
      updatedAt: now,
    };
    const snapshot = {
      cursor: decodeCursor({ streamId: "stream-1", sequence: 4 }),
      bots: [],
      grants: [],
      conversations: [
        {
          conversationId,
          kind: "main" as const,
          botId,
          version: decodeVersion(1),
          createdAt: now,
          updatedAt: now,
        },
      ],
      bindings: [staleBinding],
      currentBindings: [
        {
          scope: { kind: "conversation" as const, conversationId },
          bindingId,
          version: pointerVersion,
          updatedAt: now,
        },
      ],
    };

    expect(findCurrentMainBinding(snapshot.currentBindings, snapshot.bindings, conversationId)?.version).toBe(
      pointerVersion,
    );
    expect(selectMainBindingFromSnapshot(snapshot, botId)?.version).toBe(pointerVersion);
  });
});

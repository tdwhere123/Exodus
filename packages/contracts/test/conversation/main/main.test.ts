import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  MessageId as NativeMessageId,
  PositiveInt,
  RunAttemptId,
  RunId,
  ThreadId,
} from "../../../src/protocol/identity/baseSchemas.ts";
import { ProviderInstanceId } from "../../../src/protocol/identity/providerInstance.ts";
import { BindingId, BotId, ConversationId } from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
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
} from "@exodus/contracts/conversation";

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

const decodePositive = Schema.decodeUnknownSync(PositiveInt);

describe("main contracts", () => {
  const botId = BotId.make("bot-main-1");
  const conversationId = ConversationId.make("conv-main-1");
  const bindingId = BindingId.make("binding-main-1");
  const threadId = ThreadId.make("thread-main-1");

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

  it("round-trips a main binding view with a business projectId of null", () => {
    expectRoundTrip(MainBindingView, {
      botId,
      conversationId,
      bindingId,
      generation: decodePositive(1),
      threadId,
      projectId: null,
      status: "valid",
      invalidationReason: null,
      version: 1,
    });
  });
});

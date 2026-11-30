import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  CrossProjectForkGuidance,
  ForkAnchorL1,
  ForkBringBackConclusionCommand,
  ForkBringBackConclusionResult,
  ForkBringBackRecord,
  ForkClearQueueCommand,
  ForkCommand,
  ForkCreateNativeCommand,
  ForkCreateResult,
  ForkCreateSummaryContinuationCommand,
  ForkProjection,
  ForkProjectGrantRequired,
  ForkResumeQueueCommand,
  ForkSendMessageCommand,
  ForkSendMessageResult,
  ForkStopRunCommand,
  ForkUpdateModelOverrideCommand,
  ForkUpdateModelOverrideResult,
  ForkUserCommands,
  NativeForkUnavailableGuidance,
  RoomForkNotSupportedError,
} from "@exodus/contracts/conversation";
import { DomainProjectionChange } from "@exodus/contracts/protocol/projection";

const timestamp = "2026-11-26T00:00:00.000Z";
const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
const decodeReceipt = Schema.decodeUnknownSync(CommandReceipt);

it.each([
  {
    command: ForkStopRunCommand,
    input: { runId: "run-1", expectedVersion: "attempt-1", reason: "Pause" },
    invalidInput: { runId: "run-1" },
    result: { runId: "run-1" },
  },
  {
    command: ForkResumeQueueCommand,
    input: { expectedPauseVersion: 2 },
    invalidInput: { expectedPauseVersion: 0 },
    result: { pauseVersion: 3, resumedRunIds: ["run-2"] },
  },
  {
    command: ForkClearQueueCommand,
    input: { expectedPauseVersion: 2 },
    invalidInput: {},
    result: { pauseVersion: 3, cancelledRunIds: ["run-2"] },
  },
])(
  "decodes $command with typed preconditions and receipts",
  ({ command, input, invalidInput, result }) => {
    const target = { forkConversationId: "fork-1" };
    const envelope = { requestId: "request-1", command, payload: { ...target, ...input } };
    expect(decodeEnvelope(envelope)).toEqual(envelope);
    expect(() =>
      decodeEnvelope({ ...envelope, payload: { ...target, ...invalidInput } }),
    ).toThrow();
    expect(() =>
      decodeEnvelope({ ...envelope, payload: { ...envelope.payload, threadId: "spoofed" } }),
    ).toThrow();
    const receipt = {
      requestId: envelope.requestId,
      receiptId: "receipt-1",
      command,
      createdAt: timestamp,
      outcome: {
        kind: "success",
        value: {
          ...target,
          botId: "bot-1",
          bindingId: "binding-1",
          threadId: "thread-1",
          ...result,
        },
      },
    };
    expect(decodeReceipt(receipt)).toEqual(receipt);
  },
);

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

describe("Exodus fork contracts", () => {
  it("validates fork commands, projections, L1 anchors, and guidance results", () => {
    expect(ForkUserCommands).toEqual([
      ForkCreateNativeCommand,
      ForkCreateSummaryContinuationCommand,
      ForkUpdateModelOverrideCommand,
      ForkSendMessageCommand,
      ForkBringBackConclusionCommand,
      ForkStopRunCommand,
      ForkResumeQueueCommand,
      ForkClearQueueCommand,
    ]);

    expectRoundTrip(ForkCommand, {
      requestId: "req-fork-native",
      command: ForkCreateNativeCommand,
      payload: {
        originConversationId: "conv-main-1",
        originBindingId: "bind-main-1",
        originCutRunId: "run-9",
        targetProjectId: "proj-1",
        title: "Explore parser branch",
      },
    });
    expectRoundTrip(ForkCommand, {
      requestId: "req-fork-summary",
      command: ForkCreateSummaryContinuationCommand,
      payload: {
        originConversationId: "conv-main-1",
        originBindingId: "bind-main-1",
        targetProjectId: "proj-2",
        title: "Cross-project continuation",
        modelOverride: { instanceId: "pi-1", model: "anthropic/sonnet-4", effort: "high" },
        explicitSources: [{ sourceId: "src-1", revision: 1 }],
        confirmedCompactionId: null,
      },
    });
    expectRoundTrip(ForkCommand, {
      requestId: "req-fork-override",
      command: ForkUpdateModelOverrideCommand,
      payload: {
        forkConversationId: "conv-fork-1",
        modelOverride: null,
        expectedVersion: 1,
      },
    });
    expectRoundTrip(ForkCommand, {
      requestId: "req-fork-send",
      command: ForkSendMessageCommand,
      payload: {
        forkConversationId: "conv-fork-1",
        text: "Check the AST transform",
      },
    });
    expectRoundTrip(ForkCommand, {
      requestId: "req-fork-bring-back",
      command: ForkBringBackConclusionCommand,
      payload: {
        forkConversationId: "conv-fork-1",
        citedSource: { sourceId: "src-fork-2", revision: 1 },
        note: "AST transform verified clean.",
      },
    });

    const fork = {
      forkConversationId: "conv-fork-1",
      botId: "bot-1",
      originConversationId: "conv-main-1",
      originBindingId: "bind-main-1",
      originThreadId: "thread-main-1",
      originCutRunId: "run-9",
      originTurnItemId: "item-12",
      originDisplayOrder: 11,
      mode: "native_fork" as const,
      projectId: "proj-1",
      bindingId: "bind-fork-1",
      threadId: "thread-fork-1",
      modelOverride: { instanceId: "pi-1", model: "anthropic/opus-4", effort: "medium" },
      handoffId: null,
      title: "Explore parser branch",
      status: "active" as const,
      failureReason: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    expectRoundTrip(ForkProjection, fork);
    expectRoundTrip(DomainProjectionChange, {
      kind: "upsert",
      entity: { entity: "fork", value: fork },
    });

    expectRoundTrip(ForkAnchorL1, {
      anchorId: "fork-cut:conv-fork-1",
      conversationId: "conv-main-1",
      bindingId: "bind-main-1",
      threadId: "thread-main-1",
      turnItemId: "item-12",
      kind: "fork_cut_point",
      title: "Explore parser branch",
      projectId: "proj-1",
      displayOrder: 11,
      anchoredAt: timestamp,
      forkConversationId: "conv-fork-1",
      forkBindingId: "bind-fork-1",
      forkThreadId: "thread-fork-1",
      botId: "bot-1",
      forkProjectId: "proj-1",
      originCutRunId: "run-9",
      mode: "native_fork",
      status: "active",
    });

    expectRoundTrip(RoomForkNotSupportedError, {
      kind: "room_fork_not_supported",
      conversationId: "conv-room-1",
      message: "Room conversations cannot be forked.",
    });
    expectRoundTrip(CrossProjectForkGuidance, {
      kind: "cross_project_requires_summary_continuation",
      originConversationId: "conv-main-1",
      originBindingId: "bind-main-1",
      originProjectId: "proj-1",
      targetProjectId: "proj-2",
      suggestedCommand: ForkCreateSummaryContinuationCommand,
      message: "Cross-project forks require explicit summary continuation.",
    });
    const nativeUnavailable = {
      kind: "native_fork_unavailable",
      originConversationId: "conv-main-1",
      originBindingId: "bind-main-1",
      originProjectId: "proj-1",
      suggestedCommand: ForkCreateSummaryContinuationCommand,
      message: "Native session fork is unavailable for this cut point.",
    } as const;
    expectRoundTrip(NativeForkUnavailableGuidance, nativeUnavailable);
    expectRoundTrip(ForkCreateResult, nativeUnavailable);
    expectRoundTrip(ForkProjectGrantRequired, {
      kind: "project_grant_required",
      botId: "bot-1",
      projectId: "proj-2",
      message: "Bot requires an active project grant before continuing in this project.",
    });

    expectRoundTrip(ForkCreateResult, {
      kind: "created",
      fork,
      binding: {
        bindingId: "bind-fork-1",
        conversationId: "conv-fork-1",
        botId: "bot-1",
        kind: "bot_fork",
        generation: 1,
        projectId: "proj-1",
        threadId: "thread-fork-1",
        status: "valid",
        invalidationReason: null,
        version: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      handoffId: null,
      droppedMixedSummary: false,
      summaryDroppedReason: null,
    });
    expectRoundTrip(ForkUpdateModelOverrideResult, {
      kind: "updated",
      fork,
    });
    expectRoundTrip(ForkSendMessageResult, {
      kind: "accepted",
      forkConversationId: "conv-fork-1",
      bindingId: "bind-fork-1",
      threadId: "thread-fork-1",
      messageId: "msg-1",
      snapshotId: "snap-1",
      modelSelection: { instanceId: "pi-1", model: "anthropic/opus-4", effort: "medium" },
      allowedSkillIds: ["skill-1"],
      allowedToolIds: ["read"],
      handoffId: null,
    });

    const bringBack = {
      bringBackId: "bb-1",
      forkConversationId: "conv-fork-1",
      targetConversationId: "conv-main-1",
      targetBindingId: "bind-main-1",
      citedSource: { sourceId: "src-fork-2", revision: 1 },
      summaryText: "Verified AST fix cleanly.",
      createdSourceId: "src-bringback-1",
      createdAt: timestamp,
    };
    expectRoundTrip(ForkBringBackRecord, bringBack);
    expectRoundTrip(ForkBringBackConclusionResult, {
      kind: "brought_back",
      record: bringBack,
      zeroWake: true,
    });
  });
});

import * as Schema from "effect/Schema";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import type { MessageId as NativeMessageId } from "../../../src/protocol/identity/baseSchemas.ts";
import {
  AnchorId,
  AutomationGrantId,
  BindingId,
  Bot,
  BotId,
  Conversation,
  ConversationId,
  DeliveryId,
  ExecutionBinding,
  ExecutionBindingProjection,
  ObservationDeliveryId,
  ReceiptId,
  RequestId,
  RoomId,
  SourceDisclosureId,
  SourceId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
  type CommandOutcome,
} from "@exodus/contracts/protocol/command";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import {
  EvidenceQueryRequest,
  EvidenceQueryResponse,
  ExperienceResult,
  SourceReadRequest,
  SourceReadResult,
  SourceRef,
  SourceResourceMetadata,
} from "@exodus/contracts/source";
import { MessageId, RecipientDelivery } from "@exodus/contracts/conversation";
import { RevokeSourceDisclosureCommand } from "@exodus/contracts/automation";
import { RichViewActionCommand } from "@exodus/contracts/content";
import { TurnRef } from "@exodus/contracts/execution";

const timestamp = "2025-03-04T00:00:00.000Z";

const decodeIds = [
  BotId,
  ConversationId,
  BindingId,
  RoomId,
  MessageId,
  DeliveryId,
  WorkItemId,
  WorkAttemptId,
  SourceId,
  AnchorId,
  RequestId,
  ReceiptId,
  ObservationDeliveryId,
  AutomationGrantId,
  SourceDisclosureId,
].map((schema) => Schema.decodeUnknownSync(schema));
const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeConversation = Schema.decodeUnknownSync(Conversation);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBinding);
const decodeBindingProjection = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCommand = Schema.decodeUnknownSync(CommandEnvelope);
const decodeCommandReceipt = Schema.decodeUnknownSync(CommandReceipt);
const decodeCommandError = Schema.decodeUnknownSync(CommandError);
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeSource = Schema.decodeUnknownSync(SourceRef);
const decodeSourceRead = Schema.decodeUnknownSync(SourceReadRequest);
const decodeTurn = Schema.decodeUnknownSync(TurnRef);
const decodeDelivery = Schema.decodeUnknownSync(RecipientDelivery);
const decodeEvidence = Schema.decodeUnknownSync(EvidenceQueryResponse);

const bot = {
  botId: "bot-1",
  name: "Orchid",
  avatar: null,
  identityColor: "blue",
  defaultModel: null,
  lifecycle: "active",
  isMain: true,
  deletionBarrierAt: null,
  version: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

describe("Exodus contracts", () => {
  it("rejects blank IDs and brands native and business messages separately", () => {
    for (const decodeId of decodeIds) {
      expect(decodeId("  stable-id  ")).toBe("stable-id");
      expect(() => decodeId(" \t ")).toThrow();
      expect(() => decodeId(0)).toThrow();
    }
    expectTypeOf<MessageId>().not.toEqualTypeOf<NativeMessageId>();
    expectTypeOf<BotId>().not.toEqualTypeOf<ConversationId>();
  });

  it("validates lifecycle barriers and discriminated conversation and binding ownership fields", () => {
    expectRoundTrip(Bot, bot);
    expectRoundTrip(Bot, {
      ...bot,
      lifecycle: "deleting",
      deletionBarrierAt: timestamp,
      isMain: false,
    });
    expect(() => decodeBot({ ...bot, lifecycle: "archived" })).toThrow();
    expect(() => decodeBot({ ...bot, deletionBarrierAt: timestamp })).toThrow();

    const conversation = {
      conversationId: "conversation-1",
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      kind: "room",
      roomId: "room-1",
    } as const;
    expectRoundTrip(Conversation, conversation);
    expect(() => decodeConversation({ ...conversation, kind: "main" })).toThrow();

    const binding = {
      bindingId: "binding-1",
      conversationId: "conversation-1",
      botId: "bot-1",
      kind: "room_member",
      generation: 1,
      projectId: null,
      threadId: "native-thread-1",
      cwd: "/scratch",
      providerThreadId: null,
      providerSessionId: null,
      status: "valid",
      invalidationReason: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    } as const;
    expectRoundTrip(ExecutionBinding, binding);
    expect(() => decodeBinding({ ...binding, status: "invalidated" })).toThrow();
    expect(() => decodeBinding({ ...binding, conversationId: null })).toThrow();
    expect(() =>
      decodeBindingProjection({ ...binding, kind: "bot_main", conversationId: null }),
    ).toThrow();
    expectRoundTrip(ExecutionBinding, {
      ...binding,
      kind: "ephemeral_worker",
      conversationId: null,
    });
  });

  it("round-trips typed command envelopes, preconditions, error receipts, and rejects spoofed/unknown commands", () => {
    const createCommand = {
      requestId: "request-1",
      command: "bot.create",
      payload: { name: "Orchid", identityColor: "sage" },
    } as const;
    expectRoundTrip(CommandEnvelope, createCommand);

    const renameCommand = {
      requestId: "request-2",
      expectedVersion: 1,
      command: "bot.rename",
      payload: { botId: "bot-1", name: "Willow" },
    } as const;
    expectRoundTrip(CommandEnvelope, renameCommand);

    const revokeCommand = {
      requestId: "request-3",
      expectedVersion: 1,
      command: "bot.project.revoke",
      payload: { botId: "bot-1", projectId: "project-1", reason: "No longer needed" },
    } as const;
    expectRoundTrip(CommandEnvelope, revokeCommand);

    const revokeDisclosure = {
      requestId: "request-revoke-disclosure",
      command: RevokeSourceDisclosureCommand,
      payload: { disclosureId: "disclosure-1" },
    } as const;
    expectRoundTrip(CommandEnvelope, { ...revokeDisclosure, expectedVersion: 1 });
    expect(() => decodeCommand(revokeDisclosure)).toThrow();
    expect(() => decodeCommand({ ...revokeDisclosure, expectedVersion: null })).toThrow();

    expectRoundTrip(CommandReceipt, {
      requestId: "request-1",
      receiptId: "receipt-success-1",
      command: "bot.create",
      outcome: {
        kind: "success",
        value: {
          bot,
          mainConversation: {
            conversationId: "conversation-1",
            kind: "main",
            botId: "bot-1",
            version: 1,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          personaSeedRevision: null,
        },
      },
      createdAt: timestamp,
    });

    // Reject unknown commands, missing/invalid preconditions, excess fields, and spoofed actor/caller.
    expect(() =>
      decodeCommand({
        requestId: "request-bad-cmd",
        command: "bot.unknown",
        payload: {},
      }),
    ).toThrow();
    expect(() => decodeCommand({ ...createCommand, expectedVersion: null })).toThrow();
    expect(() => decodeCommand({ ...createCommand, payload: undefined })).toThrow();
    expect(() =>
      decodeCommand({
        ...createCommand,
        payload: { ...createCommand.payload, tags: [] },
      }),
    ).toThrow();
    expect(() => decodeCommand({ ...renameCommand, expectedVersion: null })).toThrow();
    expect(() => decodeCommand({ ...renameCommand, expectedVersion: 0 })).toThrow();
    expect(() =>
      decodeCommand({
        ...revokeCommand,
        payload: { ...revokeCommand.payload, actor: { kind: "user" } },
      }),
    ).toThrow();
    expect(() =>
      decodeCommand({
        ...revokeCommand,
        caller: { kind: "user" },
      }),
    ).toThrow();
    expect(() =>
      decodeCommandReceipt({
        requestId: "request-mismatch",
        receiptId: "receipt-mismatch",
        command: "bot.create",
        outcome: {
          kind: "success",
          value: {
            bot: {
              ...bot,
              version: 2,
            },
          },
        },
        createdAt: timestamp,
      }),
    ).toThrow();
    expect(() =>
      decodeCommandReceipt({
        requestId: "request-rename-mismatch",
        receiptId: "receipt-rename-mismatch",
        command: "bot.rename",
        outcome: {
          kind: "success",
          value: {
            bot,
            mainConversation: {
              conversationId: "conv-1",
              kind: "main",
              botId: "bot-1",
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
            personaSeedRevision: null,
          },
        },
        createdAt: timestamp,
      }),
    ).toThrow();

    const errors = [
      { _tag: "configuration_unavailable" },
      {
        _tag: "configuration_unavailable",
        detail: {
          _tag: "rich_view_invalid_action",
          viewId: "view-1",
          componentId: "comp-1",
          reason: "invalid_selection",
        },
      },
      { _tag: "target_invalidated" },
      {
        _tag: "target_invalidated",
        detail: {
          _tag: "rich_view_invalidated",
          viewId: "view-1",
          reason: "view_invalidated",
        },
      },
      { _tag: "version_conflict", expectedVersion: 1, actualVersion: 2 },
      { _tag: "request_conflict", requestId: "request-1" },
      {
        _tag: "request_conflict",
        requestId: "request-1",
        detail: {
          _tag: "rich_view_action_conflict",
          actionId: "action-1",
          viewId: "view-1",
        },
      },
      { _tag: "permission_denied" },
      {
        _tag: "permission_denied",
        detail: {
          _tag: "rich_view_permission_denied",
          viewId: "view-1",
          reason: "source_scope_denied",
        },
      },
      { _tag: "unknown_outcome", requestId: "request-1" },
      { _tag: "internal_fault" },
    ] as const;
    for (const error of errors) {
      expectRoundTrip(CommandError, error);
      if (error._tag === "unknown_outcome") {
        expectRoundTrip(CommandReceipt, {
          requestId: "request-1",
          receiptId: "receipt-reserved",
          command: "main.stopRun",
          outcome: { kind: "error", error },
          createdAt: timestamp,
        });
        continue;
      }
      expectRoundTrip(CommandReceipt, {
        requestId: "request-1",
        receiptId: "receipt-1",
        command: RichViewActionCommand,
        outcome: { kind: "error", error },
        createdAt: timestamp,
      });
    }
    expect(() => decodeCommandError({ _tag: "version_conflict" })).toThrow();
    expect(() =>
      decodeCommandReceipt({
        requestId: "request-1",
        receiptId: "receipt-1",
        command: "bot.create",
        outcome: {
          kind: "error",
          error: { _tag: "version_conflict", expectedVersion: 1, actualVersion: 2 },
        },
        createdAt: timestamp,
      }),
    ).toThrow();
    type CreateBotError = Extract<CommandOutcome<"bot.create">, { kind: "error" }>["error"];
    expectTypeOf<Extract<CreateBotError, { _tag: "version_conflict" }>>().toEqualTypeOf<never>();
  });

  it("round-trips snapshots, versioned removals, and expired cursor responses", () => {
    const cursor = { streamId: "instance-1", sequence: 11 };
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor,
        bots: [bot],
        grants: [],
        conversations: [],
        bindings: [],
        currentBindings: [],
        skillConfigs: [
          {
            botId: "bot-1",
            skillId: "pi_global:/skills/review/SKILL.md",
            enabled: false,
            version: 1,
            updatedAt: timestamp,
          },
        ],
        botReadiness: [
          {
            botId: "bot-1",
            status: "unready",
            model: null,
            reason: "unconfigured",
          },
        ],
      },
    });
    const event = {
      eventId: "event-1",
      requestId: "request-1",
      occurredAt: timestamp,
      change: { kind: "remove", key: { entity: "bot", botId: "bot-1" }, version: 2 },
    } as const;
    expectRoundTrip(DomainProjectionStreamItem, { kind: "delta", delta: { cursor, event } });
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "delta",
      delta: {
        cursor,
        event: {
          ...event,
          change: {
            kind: "upsert",
            entity: {
              entity: "skill_config",
              value: {
                botId: "bot-1",
                skillId: "pi_global:/skills/review/SKILL.md",
                enabled: true,
                version: 2,
                updatedAt: timestamp,
              },
            },
          },
        },
      },
    });
    expectRoundTrip(DomainProjectionStreamItem, { kind: "synchronized", cursor });
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "snapshot_required",
      reason: "cursor_expired",
    });
    expect(() =>
      decodeStreamItem({
        kind: "delta",
        delta: { cursor: { ...cursor, sequence: -1 }, event },
      }),
    ).toThrow();
  });

  it("unifies Room message identity and distinguishes paging failures", () => {
    const source = {
      sourceId: "source-1",
      owner: { kind: "room", roomId: "room-1" },
      locator: { kind: "room_message", roomId: "room-1", messageId: "message-1" },
      author: { kind: "bot", botId: "bot-1" },
      revision: 1,
      digest: "message-digest",
      publicationStatus: "interrupted",
      createdAt: timestamp,
      deletedAt: null,
    } as const;
    expectRoundTrip(SourceRef, source);
    expect(() =>
      decodeSource({
        ...source,
        owner: { kind: "room", roomId: "other-room" },
      }),
    ).toThrow();
    const read = { sourceRef: "source-1", revision: 1, cursor: null, limit: 8 };
    expectRoundTrip(SourceReadRequest, read);
    expect(() => decodeSourceRead({ ...read, limit: 0 })).toThrow();
    expectRoundTrip(SourceReadResult, {
      kind: "page",
      source: { sourceId: "source-1", revision: 1 },
      text: "Formal content",
      nextCursor: "next-page",
    });
    for (const kind of ["not_found", "revision_mismatch", "deleted", "unauthorized"] as const) {
      expectRoundTrip(SourceReadResult, { kind });
    }
  });

  it("round-trips private environment sources and rejects unbounded or unscoped metadata", () => {
    const metadata = {
      resourceKind: "event",
      mimeType: "application/json",
      byteSize: 42,
      location: { kind: "inline_data" },
    } as const;
    const source = {
      sourceId: "observation",
      revision: 1,
      owner: { kind: "user_private" },
      locator: { kind: "environment_event", subscriptionId: "subscription", eventId: "event" },
      digest: "observation-digest",
      author: { kind: "system" },
      publicationStatus: "committed",
      createdAt: timestamp,
      deletedAt: null,
      metadata,
    } as const;
    expectRoundTrip(SourceRef, source);
    expectRoundTrip(SourceReadResult, {
      kind: "page",
      source: { sourceId: source.sourceId, revision: source.revision },
      text: "",
      nextCursor: null,
      metadata,
    });
    expect(() =>
      decodeSource({ ...source, locator: { ...source.locator, eventId: " " } }),
    ).toThrow();

    const decodeMetadata = Schema.decodeUnknownSync(SourceResourceMetadata);
    const location = {
      kind: "project_relative",
      projectId: "project",
      relativePath: "reports/plan.md",
    } as const;
    expectRoundTrip(SourceResourceMetadata, { ...metadata, location });
    for (const relativePath of [
      "/etc/passwd",
      "../secret",
      "a/../b",
      "a/.. /b",
      "a/..",
      "C:/host",
      "\\\\host\\share",
      "a\0b",
      "x".repeat(1025),
    ]) {
      expect(() =>
        decodeMetadata({ ...metadata, location: { ...location, relativePath } }),
      ).toThrow();
    }
    for (const invalid of [
      { resourceKind: "custom" },
      { mimeType: "*/*" },
      { mimeType: "text/plain; charset=utf-8" },
      { mimeType: `text/${"x".repeat(129)}` },
      { byteSize: -1 },
      { byteSize: 1_073_741_825 },
      { location: { kind: "managed_attachment", attachmentId: "/home/file" } },
    ]) {
      expect(() => decodeMetadata({ ...metadata, ...invalid })).toThrow();
    }
  });

  it("distinguishes disabled experience retrieval, empty results, and unknown usage", () => {
    expectRoundTrip(ExperienceResult, { kind: "disabled" });
    expectRoundTrip(ExperienceResult, { kind: "retrieved", fragments: [] });
    const turn = { threadId: "thread-1", runId: "run-1" };
    const counters = {
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 0,
      outputTokens: 0,
    } as const;
    expectRoundTrip(TurnRef, { ...turn, usage: null });
    expectRoundTrip(TurnRef, { ...turn, usage: { ...counters, usageStatus: "complete" } });
    expect(() =>
      decodeTurn({ ...turn, usage: { ...counters, usageStatus: "unavailable" } }),
    ).toThrow();
  });

  it("keeps native acceptance evidence when a Room delivery is cancelled", () => {
    const delivery = {
      deliveryId: "delivery-1",
      roomId: "room-1",
      recipientBotId: "bot-1",
      retryCount: 0,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      messageId: "message-1",
      messageRevision: 1,
      bindingId: "binding-1",
      frozenInput: {
        bindingGeneration: 1,
        modelSelection: { instanceId: "pi", model: "example", effort: null },
        sources: [],
      },
      commandId: "native-command-1",
      nativeAcceptance: { threadId: "thread-1", runId: null },
    } as const;
    expectRoundTrip(RecipientDelivery, { ...delivery, status: "cancelled" });
    expect(() => decodeDelivery({ ...delivery, status: "unknown" })).toThrow();
  });

  it("serializes only allowed evidence fields for request, receipt, and attempt lookups", () => {
    expectRoundTrip(EvidenceQueryRequest, { kind: "request", requestId: "request-1" });
    expectRoundTrip(EvidenceQueryRequest, { kind: "receipt", receiptId: "receipt-1" });
    expectRoundTrip(EvidenceQueryRequest, { kind: "attempt", attemptId: "attempt-1" });
    const evidence = {
      kind: "found",
      requestId: "request-1",
      receiptId: "receipt-1",
      attemptId: null,
      receiptOutcome: "success",
      effects: [],
      native: [],
    } as const;
    expect(decodeEvidence({ ...evidence, prompt: "draft" })).toEqual(evidence);
  });
});

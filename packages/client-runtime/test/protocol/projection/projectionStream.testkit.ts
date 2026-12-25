import * as Schema from "effect/Schema";
import {
  Bot,
  BotProjectGrant,
  Conversation,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
  type DomainProjectionSnapshot,
} from "@exodus/contracts/protocol/projection";

export const timestamp = "2025-03-04T00:00:00.000Z";
export const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
export const decodeBot = Schema.decodeUnknownSync(Bot);
export const decodeGrant = Schema.decodeUnknownSync(BotProjectGrant);
const decodeConversation = Schema.decodeUnknownSync(Conversation);
export const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
export const decodeCurrent = Schema.decodeUnknownSync(CurrentExecutionBinding);
export const cursor = (sequence: number, streamId = "stream-1") =>
  decodeCursor({ streamId, sequence });

export const bot = (version: number, botId = "bot-1") =>
  decodeBot({
    botId,
    name: `Bot ${version}`,
    avatar: null,
    identityColor: "blue",
    defaultModel: null,
    lifecycle: "active",
    isMain: true,
    deletionBarrierAt: null,
    version,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

export const grant = (revision: number) =>
  decodeGrant({
    botId: "bot-1",
    projectId: "project-1",
    status: revision === 1 ? "active" : "revoked",
    revision,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

export const conversation = (version: number) =>
  decodeConversation({
    conversationId: "conversation-1",
    version,
    createdAt: timestamp,
    updatedAt: timestamp,
    kind: "main",
    botId: "bot-1",
  });

export const binding = (version: number) =>
  decodeBinding({
    bindingId: "binding-1",
    conversationId: "conversation-1",
    botId: "bot-1",
    kind: "bot_main",
    generation: 1,
    projectId: null,
    threadId: "thread-1",
    status: "valid",
    invalidationReason: null,
    version,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

export const currentBinding = (version: number, bindingId = "binding-1") =>
  decodeCurrent({
    scope: { kind: "conversation", conversationId: "conversation-1" },
    bindingId,
    version,
    updatedAt: timestamp,
  });

export const snapshot = (
  sequence: number,
  entities: Partial<Omit<DomainProjectionSnapshot, "cursor">> = {},
) =>
  decodeItem({
    kind: "snapshot",
    page: 0,
    last: true,
    snapshot: {
      cursor: cursor(sequence),
      bots: [],
      grants: [],
      conversations: [],
      bindings: [],
      currentBindings: [],
      projectGrantRequests: [],
      automationReports: [],
      ...entities,
    },
  });

export const delta = (sequence: number, change: unknown, streamId = "stream-1") =>
  decodeItem({
    kind: "delta",
    delta: {
      cursor: cursor(sequence, streamId),
      event: {
        eventId: `event-${sequence}`,
        requestId: "request-1",
        occurredAt: timestamp,
        change,
      },
    },
  });

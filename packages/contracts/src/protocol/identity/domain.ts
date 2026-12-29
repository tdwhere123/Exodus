import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  PositiveInt,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  MessageId,
  Revision,
  RoomId,
} from "./ids.ts";

export const PiModelSelection = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  effort: Schema.NullOr(TrimmedNonEmptyString),
});
export type PiModelSelection = typeof PiModelSelection.Type;

export const BotVoiceProvider = Schema.Literals([
  "openai",
  "elevenlabs",
  "openrouter",
  "system",
  "local",
]);
export type BotVoiceProvider = typeof BotVoiceProvider.Type;

export const BotVoiceProfile = Schema.Struct({
  provider: BotVoiceProvider,
  voiceId: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  rate: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0.5), Schema.isLessThanOrEqualTo(2)),
  autoSpeak: Schema.Boolean,
});
export type BotVoiceProfile = typeof BotVoiceProfile.Type;

const botFields = {
  botId: BotId,
  name: TrimmedNonEmptyString,
  avatar: Schema.NullOr(TrimmedNonEmptyString),
  identityColor: TrimmedNonEmptyString,
  // Null represents a saved identity without a selected model.
  defaultModel: Schema.NullOr(PiModelSelection),
  // Absent when the bot has no saved voice. Null is accepted from older clients and means the same.
  voiceProfile: Schema.optionalKey(Schema.NullOr(BotVoiceProfile)),
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
};

export const Bot = Schema.Union([
  Schema.Struct({
    ...botFields,
    lifecycle: Schema.Literal("active"),
    deletionBarrierAt: Schema.Null,
    isMain: Schema.Boolean,
  }),
  Schema.Struct({
    ...botFields,
    lifecycle: Schema.Literal("archived"),
    deletionBarrierAt: Schema.Null,
    isMain: Schema.Literal(false),
  }),
  Schema.Struct({
    ...botFields,
    lifecycle: Schema.Literals(["deleting", "deleted"]),
    deletionBarrierAt: IsoDateTime,
    isMain: Schema.Literal(false),
  }),
]);
export type Bot = typeof Bot.Type;

export const BotProjectGrant = Schema.Struct({
  access: Schema.optionalKey(Schema.Literals(["read", "work"])),
  botId: BotId,
  projectId: ProjectId,
  status: Schema.Literals(["active", "revoked"]),
  revision: Revision,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotProjectGrant = typeof BotProjectGrant.Type;

const conversationFields = {
  conversationId: ConversationId,
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
};

export const Conversation = Schema.Union([
  Schema.Struct({
    ...conversationFields,
    kind: Schema.Literals(["main", "fork"]),
    botId: BotId,
  }),
  Schema.Struct({
    ...conversationFields,
    kind: Schema.Literal("room"),
    roomId: RoomId,
  }),
]);
export type Conversation = typeof Conversation.Type;

const bindingFields = {
  bindingId: BindingId,
  conversationId: Schema.NullOr(ConversationId),
  botId: BotId,
  kind: Schema.Literals(["bot_main", "room_member", "bot_fork", "ephemeral_worker"]),
  generation: PositiveInt,
  projectId: Schema.NullOr(ProjectId),
  // Assigned at admission, before the outbox creates the native thread.
  threadId: ThreadId,
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
};

const requireConversationForNonWorker = Schema.makeFilter(
  ({
    kind,
    conversationId,
  }: {
    readonly kind: string;
    readonly conversationId: ConversationId | null;
  }) => kind === "ephemeral_worker" || conversationId !== null,
  { expected: "a conversationId for non-worker bindings" },
);

const bindingDetails = {
  cwd: TrimmedNonEmptyString,
  providerThreadId: Schema.NullOr(ProviderThreadId),
  providerSessionId: Schema.NullOr(ProviderSessionId),
};

export const ExecutionBinding = Schema.Union([
  Schema.Struct({
    ...bindingFields,
    ...bindingDetails,
    status: Schema.Literal("valid"),
    invalidationReason: Schema.Null,
  }).check(requireConversationForNonWorker),
  Schema.Struct({
    ...bindingFields,
    ...bindingDetails,
    status: Schema.Literal("invalidated"),
    invalidationReason: TrimmedNonEmptyString,
  }).check(requireConversationForNonWorker),
]);
export type ExecutionBinding = typeof ExecutionBinding.Type;

export const ExecutionBindingProjection = Schema.Struct({
  matterId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  // Bound target only. Run and command start evidence belongs to the execution.
  workLocationCwd: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  ...bindingFields,
  status: Schema.Literals(["valid", "invalidated"]),
  invalidationReason: Schema.NullOr(TrimmedNonEmptyString),
}).check(requireConversationForNonWorker);
export type ExecutionBindingProjection = typeof ExecutionBindingProjection.Type;

export const CurrentBindingScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("conversation"), conversationId: ConversationId }),
  Schema.Struct({
    kind: Schema.Literal("room_member"),
    roomId: RoomId,
    botId: BotId,
    // Null is the member's scratch execution scope.
    scopeProjectId: Schema.NullOr(ProjectId),
  }),
]);
export type CurrentBindingScope = typeof CurrentBindingScope.Type;

export const CurrentExecutionBinding = Schema.Struct({
  scope: CurrentBindingScope,
  bindingId: BindingId,
  version: EntityVersion,
  updatedAt: IsoDateTime,
});
export type CurrentExecutionBinding = typeof CurrentExecutionBinding.Type;

export const ConversationTimelineRef = Schema.Struct({
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  messageId: MessageId,
});
export type ConversationTimelineRef = typeof ConversationTimelineRef.Type;

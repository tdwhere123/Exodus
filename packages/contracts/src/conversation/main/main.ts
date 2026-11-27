import * as Schema from "effect/Schema";

import { ChatAttachment } from "../../content/attachment/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../content/attachment/composerContext.ts";
import { OrchestrationV2HeldQueueDisposition } from "../../execution/engine/v2ThreadRecords.ts";
import {
  MessageId as NativeMessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import {
  type Conversation,
  type CurrentExecutionBinding,
  type ExecutionBindingProjection,
  PiModelSelection,
} from "../../protocol/identity/domain.ts";
import { ExecutionSnapshotId } from "../../execution/binding/execution.ts";
import { BindingId, BotId, ConversationId, EntityVersion } from "../../protocol/identity/ids.ts";
import type { DomainProjectionSnapshot } from "../../protocol/projection/projection.ts";

export const MainSendCommand = "main.send";
export const MainStopRunCommand = "main.stopRun";
export const MainEditQueuedItemCommand = "main.editQueuedItem";
export const MainCancelQueuedItemCommand = "main.cancelQueuedItem";
export const MainPromoteQueuedItemToSteerCommand = "main.promoteQueuedItemToSteer";
export const MainResumeQueueCommand = "main.resumeQueue";
export const MainClearQueueCommand = "main.clearQueue";
export const MainUpdateModelCommand = "main.updateModel";

export const MainUserCommands = [
  MainSendCommand,
  MainStopRunCommand,
  MainEditQueuedItemCommand,
  MainCancelQueuedItemCommand,
  MainPromoteQueuedItemToSteerCommand,
  MainResumeQueueCommand,
  MainClearQueueCommand,
  MainUpdateModelCommand,
] as const;

export const MainHeldQueueDisposition = OrchestrationV2HeldQueueDisposition;
export type MainHeldQueueDisposition = typeof MainHeldQueueDisposition.Type;

export const MainSendPayload = strictCommandStruct({
  botId: BotId,
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  composerContext: Schema.optionalKey(OrchestrationMessageContext),
  heldQueueDisposition: Schema.optionalKey(MainHeldQueueDisposition),
  steerTargetRunId: Schema.optionalKey(RunId),
});
export type MainSendPayload = typeof MainSendPayload.Type;

export const MainSendResult = Schema.Struct({
  botId: BotId,
  conversationId: ConversationId,
  bindingId: BindingId,
  bindingGeneration: PositiveInt,
  // Null preserves projectless Main semantics; internal scratch project ids are never exposed.
  projectId: Schema.NullOr(ProjectId),
  threadId: ThreadId,
  messageId: NativeMessageId,
  snapshotId: ExecutionSnapshotId,
  steeredTargetRunId: Schema.NullOr(RunId),
  bindingCreated: Schema.Boolean,
});
export type MainSendResult = typeof MainSendResult.Type;

export const MainStopRunPayload = strictCommandStruct({
  botId: BotId,
  runId: RunId,
  expectedVersion: RunAttemptId,
  reason: Schema.optionalKey(Schema.String),
});
export type MainStopRunPayload = typeof MainStopRunPayload.Type;

export const MainStopRunResult = Schema.Struct({
  botId: BotId,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  runId: RunId,
});
export type MainStopRunResult = typeof MainStopRunResult.Type;

export const MainEditQueuedItemPayload = strictCommandStruct({
  botId: BotId,
  runId: RunId,
  expectedRevision: NonNegativeInt,
  text: TrimmedNonEmptyString,
});
export type MainEditQueuedItemPayload = typeof MainEditQueuedItemPayload.Type;

export const MainCancelQueuedItemPayload = strictCommandStruct({
  botId: BotId,
  runId: RunId,
  expectedRevision: NonNegativeInt,
});
export type MainCancelQueuedItemPayload = typeof MainCancelQueuedItemPayload.Type;

export const MainPromoteQueuedItemToSteerPayload = strictCommandStruct({
  botId: BotId,
  queuedRunId: RunId,
  targetRunId: RunId,
  expectedRevision: NonNegativeInt,
});
export type MainPromoteQueuedItemToSteerPayload = typeof MainPromoteQueuedItemToSteerPayload.Type;

export const MainQueueMutationResult = Schema.Struct({
  botId: BotId,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
});
export type MainQueueMutationResult = typeof MainQueueMutationResult.Type;

export const MainResumeQueuePayload = strictCommandStruct({
  botId: BotId,
  expectedPauseVersion: PositiveInt,
});
export type MainResumeQueuePayload = typeof MainResumeQueuePayload.Type;

export const MainResumeQueueResult = Schema.Struct({
  botId: BotId,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  pauseVersion: PositiveInt,
  resumedRunIds: Schema.Array(RunId),
});
export type MainResumeQueueResult = typeof MainResumeQueueResult.Type;

export const MainClearQueuePayload = strictCommandStruct({
  botId: BotId,
  expectedPauseVersion: PositiveInt,
});
export type MainClearQueuePayload = typeof MainClearQueuePayload.Type;

export const MainClearQueueResult = Schema.Struct({
  botId: BotId,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  pauseVersion: PositiveInt,
  cancelledRunIds: Schema.Array(RunId),
});
export type MainClearQueueResult = typeof MainClearQueueResult.Type;

export const MainUpdateModelPayload = strictCommandStruct({
  botId: BotId,
  defaultModel: PiModelSelection,
});
export type MainUpdateModelPayload = typeof MainUpdateModelPayload.Type;

export const MainUpdateModelResult = Schema.Struct({
  botId: BotId,
  version: EntityVersion,
  defaultModel: PiModelSelection,
});
export type MainUpdateModelResult = typeof MainUpdateModelResult.Type;

export const MainCommandDescriptors = {
  [MainSendCommand]: defineCommandDescriptor({
    command: MainSendCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: MainSendPayload,
    result: MainSendResult,
  }),
  [MainStopRunCommand]: defineCommandDescriptor({
    command: MainStopRunCommand,
    precondition: {},
    payload: MainStopRunPayload,
    result: MainStopRunResult,
  }),
  [MainEditQueuedItemCommand]: defineCommandDescriptor({
    command: MainEditQueuedItemCommand,
    precondition: {},
    payload: MainEditQueuedItemPayload,
    result: MainQueueMutationResult,
  }),
  [MainCancelQueuedItemCommand]: defineCommandDescriptor({
    command: MainCancelQueuedItemCommand,
    precondition: {},
    payload: MainCancelQueuedItemPayload,
    result: MainQueueMutationResult,
  }),
  [MainPromoteQueuedItemToSteerCommand]: defineCommandDescriptor({
    command: MainPromoteQueuedItemToSteerCommand,
    precondition: {},
    payload: MainPromoteQueuedItemToSteerPayload,
    result: MainQueueMutationResult,
  }),
  [MainResumeQueueCommand]: defineCommandDescriptor({
    command: MainResumeQueueCommand,
    precondition: {},
    payload: MainResumeQueuePayload,
    result: MainResumeQueueResult,
  }),
  [MainClearQueueCommand]: defineCommandDescriptor({
    command: MainClearQueueCommand,
    precondition: {},
    payload: MainClearQueuePayload,
    result: MainClearQueueResult,
  }),
  [MainUpdateModelCommand]: defineCommandDescriptor({
    command: MainUpdateModelCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: MainUpdateModelPayload,
    result: MainUpdateModelResult,
  }),
} as const;

export const MainCommand = Schema.Union([
  makeCommandEnvelopeSchema(MainCommandDescriptors[MainSendCommand]),
  makeCommandEnvelopeSchema(MainCommandDescriptors[MainStopRunCommand]),
  makeCommandEnvelopeSchema(MainCommandDescriptors[MainEditQueuedItemCommand]),
  makeCommandEnvelopeSchema(MainCommandDescriptors[MainCancelQueuedItemCommand]),
  makeCommandEnvelopeSchema(MainCommandDescriptors[MainPromoteQueuedItemToSteerCommand]),
  makeCommandEnvelopeSchema(MainCommandDescriptors[MainResumeQueueCommand]),
  makeCommandEnvelopeSchema(MainCommandDescriptors[MainClearQueueCommand]),
  makeCommandEnvelopeSchema(MainCommandDescriptors[MainUpdateModelCommand]),
]);
export type MainCommand = typeof MainCommand.Type;

export const MainBindingView = Schema.Struct({
  botId: BotId,
  conversationId: ConversationId,
  bindingId: BindingId,
  generation: PositiveInt,
  threadId: ThreadId,
  // Always business project identity; internal managed scratch project ids remain encapsulated.
  projectId: Schema.NullOr(ProjectId),
  status: Schema.Literals(["valid", "invalidated"]),
  invalidationReason: Schema.NullOr(TrimmedNonEmptyString),
  version: EntityVersion,
});
export type MainBindingView = typeof MainBindingView.Type;

export type MainConversation = Extract<Conversation, { readonly botId: BotId }> & {
  readonly kind: "main";
};

function isMainConversation(conversation: Conversation): conversation is MainConversation {
  return conversation.kind === "main";
}

export function selectMainConversation(
  conversations: ReadonlyArray<Conversation>,
  botId: BotId,
): MainConversation | null {
  for (const conversation of conversations) {
    if (isMainConversation(conversation) && conversation.botId === botId) {
      return conversation;
    }
  }
  return null;
}

export function toMainBindingView(
  binding: Omit<
    Pick<
      ExecutionBindingProjection,
      | "botId"
      | "conversationId"
      | "bindingId"
      | "generation"
      | "threadId"
      | "projectId"
      | "status"
      | "invalidationReason"
      | "version"
    >,
    "conversationId"
  > & { readonly conversationId: ConversationId },
  isInternalScratchProject?: (projectId: ProjectId) => boolean,
): MainBindingView {
  const projectId =
    binding.projectId === null || isInternalScratchProject?.(binding.projectId) === true
      ? null
      : binding.projectId;
  return {
    botId: binding.botId,
    conversationId: binding.conversationId,
    bindingId: binding.bindingId,
    generation: binding.generation,
    threadId: binding.threadId,
    projectId,
    status: binding.status,
    invalidationReason: binding.invalidationReason,
    version: binding.version,
  };
}

export function findCurrentMainBinding(
  currentBindings: ReadonlyArray<CurrentExecutionBinding>,
  bindings: ReadonlyArray<ExecutionBindingProjection>,
  conversationId: ConversationId,
  isInternalScratchProject?: (projectId: ProjectId) => boolean,
): MainBindingView | null {
  const pointer = currentBindings.find(
    (entry) => entry.scope.kind === "conversation" && entry.scope.conversationId === conversationId,
  );
  if (pointer === undefined) return null;
  const binding = bindings.find(
    (entry) =>
      entry.bindingId === pointer.bindingId &&
      entry.kind === "bot_main" &&
      entry.conversationId === conversationId,
  );
  return binding === undefined
    ? null
    : toMainBindingView(
        { ...binding, conversationId, version: pointer.version },
        isInternalScratchProject,
      );
}

export function selectMainBindingFromSnapshot(
  snapshot: Pick<DomainProjectionSnapshot, "conversations" | "currentBindings" | "bindings">,
  botId: BotId,
  isInternalScratchProject?: (projectId: ProjectId) => boolean,
): MainBindingView | null {
  const conversation = selectMainConversation(snapshot.conversations, botId);
  if (conversation === null) return null;
  return findCurrentMainBinding(
    snapshot.currentBindings,
    snapshot.bindings,
    conversation.conversationId,
    isInternalScratchProject,
  );
}

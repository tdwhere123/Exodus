import type {
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type * as DateTime from "effect/DateTime";

export type SteeringMessageContent = Pick<
  OrchestrationV2ConversationMessage,
  | "text"
  | "attachments"
  | "context"
  | "createdBy"
  | "creationSource"
  | "scheduledTaskId"
  | "senderThreadId"
  | "linkedSender"
  | "idleCompaction"
  | "delegatedCompletion"
  | "notification"
> & { readonly messageId: MessageId };

export function steeringMessageRecords(
  input: SteeringMessageContent & {
    readonly command: {
      readonly type: "message.dispatch" | "queued-message.promote-to-steer";
      readonly threadId: ThreadId;
    };
  },
  messageInput: {
    readonly runId: RunId;
    readonly nodeId: NodeId;
    readonly providerThreadId: OrchestrationV2ProviderThread["id"];
    readonly providerTurnId: OrchestrationV2ProviderTurn["id"];
    readonly ordinal: number;
    readonly now: DateTime.Utc;
    readonly turnItemId: TurnItemId;
  },
) {
  const { now, ordinal, turnItemId } = messageInput;
  const message: OrchestrationV2ConversationMessage = {
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    ...(input.delegatedCompletion === undefined
      ? {}
      : { delegatedCompletion: input.delegatedCompletion }),
    ...(input.notification === undefined ? {} : { notification: input.notification }),
    ...(input.scheduledTaskId === undefined ? {} : { scheduledTaskId: input.scheduledTaskId }),
    ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
    ...(input.linkedSender === undefined ? {} : { linkedSender: input.linkedSender }),
    ...(input.idleCompaction === undefined ? {} : { idleCompaction: input.idleCompaction }),
    id: input.messageId,
    threadId: input.command.threadId,
    runId: messageInput.runId,
    nodeId: messageInput.nodeId,
    role: "user",
    text: input.text,
    attachments: input.attachments,
    ...(input.context ? { context: input.context } : {}),
    streaming: false,
    createdAt: now,
    updatedAt: now,
  };
  const turnItem: OrchestrationV2TurnItem = {
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    ...(input.scheduledTaskId === undefined ? {} : { scheduledTaskId: input.scheduledTaskId }),
    ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
    ...(input.linkedSender === undefined ? {} : { linkedSender: input.linkedSender }),
    ...(input.idleCompaction === undefined ? {} : { idleCompaction: input.idleCompaction }),
    id: turnItemId,
    threadId: input.command.threadId,
    runId: messageInput.runId,
    nodeId: messageInput.nodeId,
    providerThreadId: messageInput.providerThreadId,
    providerTurnId: messageInput.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "pending",
    title: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "user_message",
    messageId: input.messageId,
    inputIntent:
      input.command.type === "queued-message.promote-to-steer"
        ? "promoted_queued_to_steer"
        : "steer",
    text: input.text,
    attachments: input.attachments,
    ...(input.context ? { context: input.context } : {}),
  };
  return { message, turnItem };
}

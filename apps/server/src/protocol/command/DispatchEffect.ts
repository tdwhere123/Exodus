import {
  BotId,
  CommandId,
  MessageId,
  RuntimeRequestId,
  WorkAttemptId,
  type ThreadId,
  type ReceiptId,
} from "@exodus/contracts/protocol/identity";
import { OrchestrationV2Command, ExecutionSnapshotId } from "@exodus/contracts/execution";
import { WorkLaunchMode, WorkRuntimeRequestResponse } from "@exodus/contracts/work";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as Schema from "effect/Schema";

type CommandSchema = (typeof OrchestrationV2Command.members)[number];
const ThreadCreate = OrchestrationV2Command.members.find(
  (
    member,
  ): member is Extract<CommandSchema, { readonly Type: { readonly type: "thread.create" } }> =>
    member.fields.type.literal === "thread.create",
)!;
const MessageDispatch = OrchestrationV2Command.members.find(
  (
    member,
  ): member is Extract<CommandSchema, { readonly Type: { readonly type: "message.dispatch" } }> =>
    member.fields.type.literal === "message.dispatch",
)!;

export const ExodusDispatchEffect = Schema.Struct({
  type: Schema.Literal("exodus.native.dispatch"),
  snapshotId: Schema.optionalKey(ExecutionSnapshotId),
  ordinaryMainReturn: Schema.optionalKey(Schema.Literal(true)),
  create: Schema.NullOr(
    ThreadCreate.mapFields(
      ({
        threadId: _threadId,
        commandId: _commandId,
        initialMessage: _initialMessage,
        ...fields
      }) => fields,
    ),
  ),
  message: MessageDispatch.mapFields(
    ({ threadId: _threadId, commandId: _commandId, ...fields }) => ({
      ...fields,
      worker: Schema.optionalKey(
        Schema.Struct({
          attemptId: WorkAttemptId,
          launchMode: WorkLaunchMode,
          ancestorBotIds: Schema.optionalKey(Schema.Array(BotId)),
        }),
      ),
    }),
  ),
});
export type ExodusDispatchEffect = typeof ExodusDispatchEffect.Type;

export const ExodusWorkerAnswerEffect = Schema.Struct({
  type: Schema.Literal("exodus.worker.answer"),
  requestId: RuntimeRequestId,
  response: WorkRuntimeRequestResponse,
});
export type ExodusWorkerAnswerEffect = typeof ExodusWorkerAnswerEffect.Type;

export const admissionEffectCommandId = (receiptId: ReceiptId) =>
  CommandId.make(`server:exodus:receipt:${receiptId}`);
export const nativeCreateCommandId = (threadId: ThreadId) =>
  CommandId.make(`server:exodus:create:${threadId}`);
export const nativeDispatchCommandId = (id: string) =>
  CommandId.make(`server:exodus:dispatch:${id}`);
export const isRoomDeliveryMessage = (messageId: MessageId): boolean =>
  messageId.startsWith("room-delivery:");
export const workerSnapshotId = (attemptId: string) =>
  ExecutionSnapshotId.make(`worker:${attemptId}`);
export const workerDelegationCommandId = (snapshotId: ExecutionSnapshotId) =>
  CommandId.make(`server:exodus:delegate:${snapshotId}`);

export const NativeCommandReference = Schema.Struct({
  commandId: CommandId,
  messageId: Schema.NullOr(MessageId),
});
export type NativeCommandReference = typeof NativeCommandReference.Type;

export function nativeCommandReferences(effect: {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly request: ExodusDispatchEffect | ExodusWorkerAnswerEffect;
}): ReadonlyArray<NativeCommandReference> {
  if (effect.request.type === "exodus.worker.answer") {
    return [{ commandId: nativeDispatchCommandId(effect.id), messageId: null }];
  }
  const { snapshotId, message } = effect.request;
  if (snapshotId !== undefined && message.worker?.launchMode === "parent_run_delegation") {
    const commandId = workerDelegationCommandId(snapshotId);
    return [{ commandId, messageId: derive.delegatedTaskMessage({ commandId }) }];
  }
  const dispatch = {
    commandId: nativeDispatchCommandId(effect.id),
    messageId: effect.request.message.messageId,
  };
  // Only claimed Room deliveries and detached Workers still have a separate creation receipt.
  return effect.request.create !== null &&
    (message.worker !== undefined || isRoomDeliveryMessage(message.messageId))
    ? [{ commandId: nativeCreateCommandId(effect.threadId), messageId: null }, dispatch]
    : [dispatch];
}

export function workerAnswerCommand(effect: {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly request: ExodusWorkerAnswerEffect;
}): Extract<OrchestrationV2Command, { type: "runtime-request.respond" }> {
  const { kind: _kind, ...response } = effect.request.response;
  return {
    ...response,
    type: "runtime-request.respond",
    commandId: nativeDispatchCommandId(effect.id),
    threadId: effect.threadId,
    requestId: effect.request.requestId,
  };
}

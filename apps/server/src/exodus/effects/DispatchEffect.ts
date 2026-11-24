import { CommandId, MessageId, OrchestrationV2Command, type ThreadId } from "@t3tools/contracts";
import { ExecutionSnapshotId, type ReceiptId } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { DispatchExecutionSnapshot } from "../runtime/executionSnapshots.ts";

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
    ({ threadId: _threadId, commandId: _commandId, ...fields }) => fields,
  ),
});
export type ExodusDispatchEffect = typeof ExodusDispatchEffect.Type;

type NativeDispatchCommand = Extract<
  OrchestrationV2Command,
  { readonly type: "thread.create" | "message.dispatch" }
>;

export const admissionEffectCommandId = (receiptId: ReceiptId) =>
  CommandId.make(`server:exodus:receipt:${receiptId}`);
const nativeCreateCommandId = (threadId: ThreadId) =>
  CommandId.make(`server:exodus:create:${threadId}`);
const nativeDispatchCommandId = (id: string) => CommandId.make(`server:exodus:dispatch:${id}`);

export const NativeCommandReference = Schema.Struct({
  commandId: CommandId,
  messageId: Schema.NullOr(MessageId),
});
export type NativeCommandReference = typeof NativeCommandReference.Type;

export function nativeCommandReferences(effect: {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly request: ExodusDispatchEffect;
}): ReadonlyArray<NativeCommandReference> {
  const dispatch = {
    commandId: nativeDispatchCommandId(effect.id),
    messageId: effect.request.message.messageId,
  };
  return effect.request.create === null
    ? [dispatch]
    : [{ commandId: nativeCreateCommandId(effect.threadId), messageId: null }, dispatch];
}

export const dispatchNative = Effect.fn("ExodusDispatchEffect.dispatchNative")(function* <E, R>(
  native: (command: NativeDispatchCommand) => Effect.Effect<unknown, E, R>,
  input: {
    readonly id: string;
    readonly threadId: ThreadId;
    readonly request: ExodusDispatchEffect;
  },
) {
  const { id, threadId, request } = input;
  // T3 reconciles the native receipt under its dispatch lock before executing either command.
  // The creation key belongs to the binding's stable native target, not the delivery.
  if (request.create !== null) {
    yield* native({
      ...request.create,
      threadId,
      commandId: nativeCreateCommandId(threadId),
    });
  }
  yield* native({
    ...request.message,
    threadId,
    commandId: nativeDispatchCommandId(id),
  }).pipe(Effect.provideService(DispatchExecutionSnapshot, request.snapshotId));
});

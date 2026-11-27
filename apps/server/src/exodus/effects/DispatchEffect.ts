import {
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
    ({ threadId: _threadId, commandId: _commandId, ...fields }) => ({
      ...fields,
      worker: Schema.optionalKey(
        Schema.Struct({ attemptId: WorkAttemptId, launchMode: WorkLaunchMode }),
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

type NativeDispatchCommand = Extract<
  OrchestrationV2Command,
  { readonly type: "thread.create" | "message.dispatch" }
>;

export const admissionEffectCommandId = (receiptId: ReceiptId) =>
  CommandId.make(`server:exodus:receipt:${receiptId}`);
const nativeCreateCommandId = (threadId: ThreadId) =>
  CommandId.make(`server:exodus:create:${threadId}`);
const nativeDispatchCommandId = (id: string) => CommandId.make(`server:exodus:dispatch:${id}`);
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
  return effect.request.create === null
    ? [dispatch]
    : [{ commandId: nativeCreateCommandId(effect.threadId), messageId: null }, dispatch];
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

export const dispatchNative = Effect.fn("ExodusDispatchEffect.dispatchNative")(function* <E, R>(
  native: (command: NativeDispatchCommand) => Effect.Effect<unknown, E, R>,
  input: {
    readonly id: string;
    readonly threadId: ThreadId;
    readonly request: ExodusDispatchEffect;
  },
) {
  const { id, threadId, request } = input;
  // Exodus reconciles the native receipt under its dispatch lock before executing either command.
  // The creation key belongs to the binding's stable native target, not the delivery.
  if (request.create !== null) {
    yield* native({
      ...request.create,
      threadId,
      commandId: nativeCreateCommandId(threadId),
    });
  }
  const { worker: _worker, ...message } = request.message;
  return yield* native({
    ...message,
    threadId,
    commandId: nativeDispatchCommandId(id),
  }).pipe(Effect.provideService(DispatchExecutionSnapshot, request.snapshotId));
});

export const dispatchExodusEffect = Effect.fn("ExodusDispatchEffect.dispatch")(function* <
  E,
  R,
  W,
  D,
>(
  input: {
    readonly id: string;
    readonly threadId: ThreadId;
    readonly request: ExodusDispatchEffect;
  },
  native: (command: NativeDispatchCommand) => Effect.Effect<unknown, E, R>,
  launchWorker: ((effect: typeof input, willRetry: boolean) => Effect.Effect<void, W>) | undefined,
  dispatchRoom: (effect: typeof input) => Effect.Effect<void, D>,
  willRetry: boolean,
) {
  if (isRoomDeliveryMessage(input.request.message.messageId)) {
    yield* dispatchRoom(input);
  } else if (input.request.message.worker === undefined) {
    yield* dispatchNative(native, input);
  } else {
    if (launchWorker === undefined) return yield* Effect.fail("Worker dispatcher is unavailable.");
    yield* launchWorker(input, willRetry);
  }
});

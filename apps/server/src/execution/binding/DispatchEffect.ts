import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2Command } from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import {
  type ExodusDispatchEffect,
  isRoomDeliveryMessage,
  nativeCreateCommandId,
  nativeDispatchCommandId,
} from "../../protocol/command/DispatchEffect.ts";
import { DispatchExecutionSnapshot } from "./executionSnapshots.ts";

export {
  ExodusDispatchEffect,
  admissionEffectCommandId,
  isRoomDeliveryMessage,
  nativeCommandReferences,
  workerDelegationCommandId,
  workerSnapshotId,
} from "../../protocol/command/DispatchEffect.ts";

// Internal marker from Main's durable admission, never a native wire-command field.
export class OrdinaryMainReturn extends Context.Reference<boolean>(
  "@exodus/server/execution/binding/DispatchEffect/OrdinaryMainReturn",
  { defaultValue: () => false },
) {}

type NativeDispatchCommand = Extract<
  OrchestrationV2Command,
  { readonly type: "thread.create" | "message.dispatch" }
>;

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
    // A binding can open its empty thread before the first message. Creating it again is the
    // same thread, so the message still has to land.
    yield* native({
      ...request.create,
      threadId,
      commandId: nativeCreateCommandId(threadId),
    }).pipe(
      Effect.catchIf(
        (error) =>
          typeof error === "object" &&
          error !== null &&
          "_tag" in error &&
          error._tag === "OrchestratorThreadAlreadyExistsError",
        () => Effect.void,
      ),
    );
  }
  const { worker: _worker, ...message } = request.message;
  return yield* native({
    ...message,
    threadId,
    commandId: nativeDispatchCommandId(id),
  }).pipe(
    Effect.provideService(DispatchExecutionSnapshot, request.snapshotId),
    Effect.provideService(OrdinaryMainReturn, request.ordinaryMainReturn === true),
  );
});

export interface BindingDelivery {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly request: ExodusDispatchEffect;
}

export type BindingSender<E = unknown, R = never> = (
  delivery: BindingDelivery,
) => Effect.Effect<void, E, R>;

export const dispatchExodusEffect = Effect.fn("ExodusDispatchEffect.dispatch")(function* <E, W, D>(
  input: BindingDelivery,
  send: BindingSender<E>,
  launchWorker: ((effect: typeof input, willRetry: boolean) => Effect.Effect<void, W>) | undefined,
  dispatchRoom: (effect: BindingDelivery, send: BindingSender<E>) => Effect.Effect<void, D>,
  willRetry: boolean,
) {
  if (isRoomDeliveryMessage(input.request.message.messageId)) {
    yield* dispatchRoom(input, send);
  } else if (input.request.message.worker === undefined) {
    yield* send(input);
  } else {
    if (launchWorker === undefined) return yield* Effect.fail("Worker dispatcher is unavailable.");
    yield* launchWorker(input, willRetry);
  }
});

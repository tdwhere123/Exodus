import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import {
  type ExodusDispatchEffect,
  isRoomDeliveryMessage,
} from "../../protocol/command/DispatchEffect.ts";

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
  launchWorker:
    | ((
        effect: BindingDelivery,
        willRetry: boolean,
        send: BindingSender<E>,
      ) => Effect.Effect<void, W>)
    | undefined,
  dispatchRoom: (effect: BindingDelivery, send: BindingSender<E>) => Effect.Effect<void, D>,
  willRetry: boolean,
) {
  if (isRoomDeliveryMessage(input.request.message.messageId)) {
    yield* dispatchRoom(input, send);
  } else if (input.request.message.worker === undefined) {
    yield* send(input);
  } else {
    if (launchWorker === undefined) return yield* Effect.fail("Worker dispatcher is unavailable.");
    yield* launchWorker(input, willRetry, send);
  }
});

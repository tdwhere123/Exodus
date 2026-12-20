import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type { ProviderAdapterV2Error } from "../../policy/runtime/providerRuntimeErrors.ts";
import type { RuntimeSessionEvent } from "../../policy/runtime/providerRuntimeEvents.ts";
import type { LiveSessionEntry, ProviderSessionEventQueue } from "../liveSessionEntry.ts";
import { eventStreamError } from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";

export const makeSessionSubscribers = ({
  eventSink,
  idAllocator,
  projectionStore,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  "eventSink" | "idAllocator" | "projectionStore"
>) => {
  const subscriberReleaseCleanup = new WeakMap<ProviderSessionEventQueue, Effect.Effect<void>>();

  const publishToSubscribers = (
    subscribers: LiveSessionEntry["eventSubscribers"],
    event: RuntimeSessionEvent,
  ) =>
    Ref.get(subscribers).pipe(
      Effect.flatMap((current) =>
        Effect.forEach(current.values(), (queue) => Queue.offer(queue, event), {
          discard: true,
        }),
      ),
    );

  const drainSubscribers = (
    entry: LiveSessionEntry,
    onQueue: (queue: ProviderSessionEventQueue) => Effect.Effect<unknown>,
  ) =>
    Ref.getAndSet(entry.eventSubscribers, new Map()).pipe(
      Effect.flatMap((subscribers) =>
        Effect.forEach(subscribers.values(), onQueue, { discard: true }),
      ),
    );

  const failSubscribers = Effect.fn("ProviderSessionManager.failSubscribers")(function* (
    entry: LiveSessionEntry,
    detail: string,
    afterDrain: Effect.Effect<void>,
    cause?: Cause.Cause<ProviderAdapterV2Error>,
    detachedThreadId?: ThreadId,
  ) {
    yield* drainSubscribers(entry, (queue) => {
      subscriberReleaseCleanup.set(queue, afterDrain);
      return Queue.failCause(
        queue,
        cause ?? Cause.fail(eventStreamError(entry.runtime, detail, detachedThreadId)),
      );
    });
  });

  // Server shutdown interrupts subscribers rather than ending them: a
  // cleanly ended stream without a terminal fails its run, while an
  // interrupted one leaves run settlement to restart recovery.
  const interruptSubscribers = Effect.fn("ProviderSessionManager.interruptSubscribers")(
    (entry: LiveSessionEntry) => drainSubscribers(entry, (queue) => Queue.shutdown(queue)),
  );

  // Server shutdown intentionally clears them; a provider-announced Stop
  // must let consumers drain them before the stream completes.
  const endSubscribers = Effect.fn("ProviderSessionManager.endSubscribers")(
    (entry: LiveSessionEntry, afterDrain: Effect.Effect<void>) =>
      drainSubscribers(entry, (queue) => {
        subscriberReleaseCleanup.set(queue, afterDrain);
        return Queue.end(queue);
      }),
  );

  const recordServices = { projectionStore, eventSink, idAllocator };

  // Retry after removal from the live map; later releases cannot clear stale ready sessions and approvals.
  return {
    subscriberReleaseCleanup,
    publishToSubscribers,
    failSubscribers,
    interruptSubscribers,
    endSubscribers,
    recordServices,
  };
};

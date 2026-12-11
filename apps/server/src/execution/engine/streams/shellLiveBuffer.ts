import type { OrchestrationV2ShellStreamItem } from "@exodus/contracts/execution";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  makeBoundedLiveDelivery,
  type LiveStreamLimits,
  type RetainedLiveItem,
} from "../../../platform/sqlite/BoundedLiveDelivery.ts";
import type { LiveStreamBufferError } from "../../../platform/sqlite/Errors.ts";

export type ShellDelta = Extract<OrchestrationV2ShellStreamItem, { readonly sequence: number }>;

/** Coalesce queued latest states per identity; delivered chunks stay charged until next pull ACK. */
function bufferLatestLiveStream<A extends { readonly sequence: number }, E, R>(
  source: Stream.Stream<A, E, R>,
  key: (value: A) => string,
  limits?: LiveStreamLimits,
) {
  return Stream.unwrap(
    Effect.gen(function* () {
      const delivery = yield* makeBoundedLiveDelivery(limits);
      const ready = yield* Queue.bounded<void, E | LiveStreamBufferError | Cause.Done>(1);
      const mutex = yield* Semaphore.make(1);
      const pending = new Map<string, RetainedLiveItem<A>>();
      let closed = false;
      const close = (error?: LiveStreamBufferError) =>
        mutex.withPermit(
          Effect.gen(function* () {
            if (closed) return;
            closed = true;
            delivery.release(pending.values());
            pending.clear();
            if (error) yield* Queue.fail(ready, error);
            yield* Queue.shutdown(ready);
          }),
        );
      yield* Effect.addFinalizer(() => close());
      yield* delivery.failed.pipe(
        Effect.catchTags({ LiveStreamBufferError: close }),
        Effect.forkScoped,
      );
      yield* source.pipe(
        Stream.runForEach((value) =>
          mutex.withPermit(
            Effect.gen(function* () {
              yield* delivery.check;
              if (closed) return;
              const identity = key(value);
              const previous = pending.get(identity);
              if (previous && previous.value.sequence >= value.sequence) return;
              const wasEmpty = pending.size === 0;
              const [item] = yield* delivery.replace(previous ? [previous] : [], [value]);
              pending.set(identity, item!);
              if (wasEmpty) yield* Queue.offer(ready, undefined);
            }).pipe(Effect.uninterruptible),
          ),
        ),
        Effect.raceFirst(delivery.failed),
        Effect.exit,
        Effect.flatMap((exit) =>
          Exit.isFailure(exit) ? Queue.failCause(ready, exit.cause) : Queue.end(ready),
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      return delivery.deliver(
        Stream.fromPull(
          Effect.succeed(
            Queue.take(ready).pipe(
              Effect.andThen(
                mutex.withPermit(
                  Effect.sync(() => {
                    const items = Array.from(pending.values()).sort(
                      (left, right) => left.value.sequence - right.value.sequence,
                    );
                    pending.clear();
                    return items as [RetainedLiveItem<A>, ...Array<RetainedLiveItem<A>>];
                  }),
                ),
              ),
            ),
          ),
        ),
      );
    }),
  );
}

/** Snapshots, synchronization, and enrichment markers must bypass full-state coalescing. */
export const bufferShellLiveStream = <E, R>(
  source: Stream.Stream<ShellDelta, E, R>,
  limits?: LiveStreamLimits,
) =>
  bufferLatestLiveStream(
    source,
    (item) => {
      switch (item.kind) {
        case "project.updated":
          return `project:${item.project.id}`;
        case "project.removed":
          return `project:${item.projectId}`;
        case "thread.updated":
          return `thread:${item.location}:${item.thread.id}`;
        case "thread.removed":
          return `thread:${item.location}:${item.threadId}`;
      }
    },
    limits,
  );

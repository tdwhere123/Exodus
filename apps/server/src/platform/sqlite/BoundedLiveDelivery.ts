import * as Arr from "effect/Array";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import {
  LIVE_STREAM_MAX_ITEMS,
  LIVE_STREAM_MAX_SERIALIZED_BYTES,
  LiveStreamBufferError,
} from "./Errors.ts";

export interface RetainedLiveItem<A> {
  readonly value: A;
  readonly serializedBytes: number;
}

export interface LiveStreamLimits {
  readonly maxItems?: number;
  readonly maxSerializedBytes?: number;
}

export interface ReplayLiveInput<A extends { readonly sequence: number }, E, R> {
  readonly subscribe: Effect.Effect<PubSub.Subscription<A>, never, Scope.Scope>;
  readonly latestSequence: Effect.Effect<number, E, R>;
  readonly replay: (throughSequence: number) => Stream.Stream<A, E, R>;
  readonly afterSequence?: number;
  readonly filter?: (event: A) => boolean;
}

// Immutable events fan out across subscribers; cache byte lengths without retaining copies.
const serializedSizes = new WeakMap<object, number>();

function serializedSize(value: object): number {
  const cached = serializedSizes.get(value);
  if (cached !== undefined) return cached;
  const bytes = Buffer.byteLength(JSON.stringify(value));
  serializedSizes.set(value, bytes);
  return bytes;
}

export const makeBoundedLiveDelivery = Effect.fn("BoundedLiveDelivery.make")(function* (
  limits?: LiveStreamLimits,
) {
  const maxItems = limits?.maxItems ?? LIVE_STREAM_MAX_ITEMS;
  const maxSerializedBytes = limits?.maxSerializedBytes ?? LIVE_STREAM_MAX_SERIALIZED_BYTES;
  const failed = yield* Deferred.make<never, LiveStreamBufferError>();
  const cleanupComplete = yield* Deferred.make<void>();
  let failure: LiveStreamBufferError | undefined;
  const retained = new Set<RetainedLiveItem<unknown>>();
  const replayRetained = new Set<RetainedLiveItem<unknown>>();
  let retainedSerializedBytes = 0;

  const release = (items: Iterable<RetainedLiveItem<unknown>>) => {
    for (const item of items) {
      if (!retained.delete(item)) continue;
      retainedSerializedBytes -= item.serializedBytes;
      replayRetained.delete(item);
    }
  };
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => release(retained)).pipe(
      Effect.andThen(Deferred.succeed(cleanupComplete, undefined)),
    ),
  );

  const check = Effect.suspend(() => (failure ? Effect.fail(failure) : Effect.void));
  const triggerOverflow = Effect.fn("BoundedLiveDelivery.triggerOverflow")(function* (
    nextItems: number,
    nextSerializedBytes: number,
  ) {
    failure ??= new LiveStreamBufferError({
      message: "The live event buffer is full. Resume from the last received sequence.",
    });
    yield* Deferred.fail(failed, failure);
    yield* Effect.logWarning("orchestration live event buffer is full", {
      retainedItems: retained.size,
      retainedSerializedBytes,
      nextItems,
      nextSerializedBytes,
      maxItems,
      maxSerializedBytes,
    });
    return yield* failure;
  });

  const swap = <A extends object>(
    previous: ReadonlyArray<RetainedLiveItem<unknown>>,
    values: ReadonlyArray<A>,
    options?: {
      readonly payload?: (value: A) => object;
      readonly reserveReplaySlot?: boolean;
    },
  ) =>
    Effect.suspend(() => {
      if (failure) return Effect.fail(failure);
      const getPayload = options?.payload ?? ((value: A) => value as object);
      const next = values.map((value) => ({
        value,
        serializedBytes: serializedSize(getPayload(value)),
      }));
      let nextItems = retained.size + next.length;
      let nextSerializedBytes =
        retainedSerializedBytes + next.reduce((sum, item) => sum + item.serializedBytes, 0);
      for (const item of previous) {
        if (retained.has(item)) {
          nextItems -= 1;
          nextSerializedBytes -= item.serializedBytes;
        }
      }
      // Keep one in-flight catch-up slot independent of live occupancy so catch-up never livelocks.
      const enforceCap = options?.reserveReplaySlot === true ? replayRetained.size > 0 : true;
      if (enforceCap && (nextItems > maxItems || nextSerializedBytes > maxSerializedBytes)) {
        return triggerOverflow(nextItems, nextSerializedBytes);
      }
      release(previous);
      for (const item of next) {
        retained.add(item);
        if (options?.reserveReplaySlot) replayRetained.add(item);
      }
      retainedSerializedBytes = nextSerializedBytes;
      return Effect.succeed(next);
    });

  const deliver = <A, E, R>(stream: Stream.Stream<RetainedLiveItem<A>, E, R>) =>
    Stream.fromPull(
      Effect.gen(function* () {
        yield* check;
        const sourceScope = yield* Scope.fork(yield* Effect.scope);
        const source = { pull: yield* Stream.toPull(stream).pipe(Scope.provide(sourceScope)) };
        let inFlight: ReadonlyArray<RetainedLiveItem<A>> = [];
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            release(inFlight);
            inFlight = [];
            source.pull = Effect.interrupt;
          }),
        );
        yield* Deferred.await(failed).pipe(
          Effect.catchTags({
            LiveStreamBufferError: (error) =>
              Effect.sync(() => {
                source.pull = Effect.interrupt;
              }).pipe(
                Effect.andThen(Scope.close(sourceScope, Exit.fail(error))),
                Effect.andThen(
                  Effect.sync(() => {
                    const delivered = new Set<RetainedLiveItem<unknown>>(inFlight);
                    for (const item of retained) {
                      if (!delivered.has(item)) release([item]);
                    }
                  }),
                ),
                Effect.andThen(Deferred.succeed(cleanupComplete, undefined)),
              ),
          }),
          Effect.forkScoped,
        );
        return Effect.gen(function* () {
          // Next pull acts as ACK for the prior delivered chunk.
          release(inFlight);
          inFlight = [];
          yield* check;
          const items = yield* Effect.raceFirst(source.pull, Deferred.await(failed));
          inFlight = items;
          yield* check;
          return Arr.map(items, (item) => item.value);
        });
      }),
    ).pipe(Stream.scoped);

  return {
    replayPage: <A extends object>(page: ReadonlyArray<A>) =>
      Stream.paginate(0, (start) =>
        Effect.suspend(() => {
          // The next pull acknowledges the previous batch. Reserve only one record
          // when the live tail fills the budget or a single record exceeds it.
          let end = start;
          let bytes = retainedSerializedBytes;
          while (end < page.length && retained.size + end - start < maxItems) {
            bytes += serializedSize(page[end]!);
            if (bytes > maxSerializedBytes) break;
            end++;
          }
          if (end === start) end++;
          return swap([], page.slice(start, end), { reserveReplaySlot: end === start + 1 }).pipe(
            Effect.map(
              (items) => [items, end < page.length ? Option.some(end) : Option.none()] as const,
            ),
          );
        }),
      ),
    replace: <A extends object>(
      previous: ReadonlyArray<RetainedLiveItem<unknown>>,
      values: ReadonlyArray<A>,
      payload: (value: A) => object = (value) => value,
    ) => swap(previous, values, { payload }),
    release,
    deliver,
    check,
    failed: Deferred.await(failed),
    closed: Deferred.await(cleanupComplete),
    usage: Effect.sync(() => ({ retainedItems: retained.size, retainedSerializedBytes })),
  };
});

/**
 * Subscribe before reading high-water, enqueue bounded live deltas, then seam durable
 * catch-up cleanly ahead of any newer live events without blocking publishers.
 */
export const replayAndBufferProjectedLiveEvents = <
  A extends { readonly sequence: number },
  B extends { readonly sequence: number },
  E,
  R,
>(
  input: ReplayLiveInput<A, E, R> & { readonly project: (event: A) => B },
  limits?: LiveStreamLimits,
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const delivery = yield* makeBoundedLiveDelivery(limits);
      const subscriptionScope = yield* Scope.fork(yield* Effect.scope);
      const subscription = yield* input.subscribe.pipe(Scope.provide(subscriptionScope));
      const queue = yield* Queue.unbounded<
        RetainedLiveItem<B>,
        E | LiveStreamBufferError | Cause.Done
      >();
      let throughSequence = input.afterSequence ?? 0;
      let closed = false;
      const closeQueue = Effect.fn("BoundedLiveDelivery.closeQueue")(function* (
        error?: LiveStreamBufferError,
      ) {
        if (closed) return;
        closed = true;
        delivery.release(yield* Queue.clear(queue).pipe(Effect.orElseSucceed(() => [])));
        if (error) yield* Queue.fail(queue, error);
        yield* Queue.shutdown(queue);
      });
      yield* Effect.addFinalizer(() => closeQueue());
      yield* delivery.failed.pipe(
        Effect.catchTags({ LiveStreamBufferError: closeQueue }),
        Effect.forkScoped,
      );
      // Drain what is already available without waiting for a second event. Offering one
      // item at a time wakes the RPC reader between records of the same commit.
      const batchLimit = Math.max(1, limits?.maxItems ?? LIVE_STREAM_MAX_ITEMS);
      yield* Stream.fromEffectRepeat(PubSub.takeBetween(subscription, 1, batchLimit)).pipe(
        Stream.ensuring(Scope.close(subscriptionScope, Exit.void)),
        Stream.runForEach((batch) => {
          const values = batch
            .filter((event) => event.sequence > throughSequence && (input.filter?.(event) ?? true))
            .map(input.project);
          if (values.length === 0) return Effect.void;
          return delivery.replace([], values).pipe(
            Effect.flatMap((items) => Queue.offerAll(queue, items)),
            Effect.uninterruptible,
          );
        }),
        Effect.raceFirst(delivery.failed),
        Effect.exit,
        Effect.flatMap((exit) =>
          Exit.isFailure(exit) ? Queue.failCause(queue, exit.cause) : Queue.end(queue),
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      const replay = Stream.unwrap(
        input.latestSequence.pipe(
          Effect.map((highWater) => {
            throughSequence = Math.max(highWater, input.afterSequence ?? 0);
            return input.replay(highWater).pipe(
              Stream.filter((event) => input.filter?.(event) ?? true),
              Stream.map(input.project),
              Stream.chunks,
              Stream.flatMap(delivery.replayPage),
            );
          }),
        ),
      );
      const live = Stream.fromQueue(queue).pipe(
        Stream.filter((item) => {
          if (item.value.sequence > throughSequence) return true;
          delivery.release([item]);
          return false;
        }),
      );
      return delivery.deliver(Stream.concat(replay, live));
    }),
  );

import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

export class ThreadCommandExecutor extends Context.Service<
  ThreadCommandExecutor,
  KeyedLock.KeyedLock<ThreadId> & {
    readonly withMessageLock: <A, E, R, E2, R2>(
      threadId: ThreadId,
      parent: Effect.Effect<ThreadId | undefined, E2, R2>,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | E2, R | R2>;
    readonly withParentLock: <A, E, R, E2, R2>(
      threadId: ThreadId,
      parent: Effect.Effect<ThreadId | undefined, E2, R2>,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | E2, R | R2>;
    /**
     * One thread deletion plans and commits at a time: each decides what its deleted fork
     * sources keep for the forks still alive. Take it before any thread lock.
     */
    readonly withDeletionLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("@exodus/server/execution/kernel/ThreadCommandExecutor") {}

const make = Effect.gen(function* () {
  const deletion = yield* Semaphore.make(1);
  const writer = yield* KeyedLock.make<ThreadId>();
  const intake = yield* KeyedLock.make<ThreadId>();
  const withParentLock: ThreadCommandExecutor["Service"]["withParentLock"] = (
    threadId,
    parent,
    effect,
  ) =>
    parent.pipe(
      Effect.flatMap((parentId) =>
        parentId === undefined
          ? service.withLock(threadId, effect)
          : service.withLock(parentId, service.withLock(threadId, effect)),
      ),
    );
  const service: ThreadCommandExecutor["Service"] = ThreadCommandExecutor.of({
    ...writer,
    withParentLock,
    // Lock order: intake (including lineage lookup), parent writer, target writer.
    withMessageLock: Effect.fn("ThreadCommandExecutor.withMessageLock")(
      (threadId, parent, effect) =>
        intake.withLock(threadId, service.withParentLock(threadId, parent, effect)),
    ),
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
  });
  return service;
});

export const layer = Layer.effect(ThreadCommandExecutor, make);

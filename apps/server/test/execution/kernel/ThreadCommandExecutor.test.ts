import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Executor from "../../../src/execution/kernel/ThreadCommandExecutor.ts";
import { makeCommandWriter } from "../../../src/execution/kernel/commandWrite.ts";

it.effect(
  "a binding send holds intake across lineage lookup before a direct metadata continuation",
  () =>
    Effect.gen(function* () {
      const locks = yield* Executor.ThreadCommandExecutor;
      const parent = ThreadId.make("parent");
      const child = ThreadId.make("child");
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const lineageEntered = yield* Deferred.make<void>();
      const lineageRelease = yield* Deferred.make<void>();
      const writes = yield* Ref.make<string[]>([]);
      const record = (value: string) => Ref.update(writes, (values) => [...values, value]);
      const holder = yield* locks
        .withLock(
          parent,
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(entered);
      const writer = makeCommandWriter(
        locks,
        () => Effect.succeed(null),
        (id) =>
          id !== child
            ? Effect.undefined
            : Deferred.succeed(lineageEntered, undefined).pipe(
                Effect.andThen(Deferred.await(lineageRelease)),
                Effect.as(parent),
              ),
        (command) => record(command.commandId),
      );
      const first = yield* writer
        .sendMessage(
          {
            type: "message.dispatch",
            threadId: child,
            commandId: CommandId.make("first"),
            messageId: MessageId.make("first-message"),
            text: "hello",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          },
          null,
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(lineageEntered);
      const second = yield* writer
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("second"),
          threadId: child,
          continuation: { messageId: MessageId.make("continue"), text: "continue" },
        })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* locks.withMessageLock(ThreadId.make("other"), Effect.undefined, record("other"));
      yield* Deferred.succeed(lineageRelease, undefined);
      yield* Effect.yieldNow;
      assert.isFalse((yield* locks.activeKeys).includes(child));
      assert.deepEqual(yield* Ref.get(writes), ["other"]);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.joinAll([holder, first, second]);
      assert.deepEqual(yield* Ref.get(writes), ["other", "first", "second"]);
      assert.deepEqual(yield* locks.activeKeys, []);
    }).pipe(Effect.provide(Executor.layer)),
);

it.effect("releases intake and writer ownership after cancellation and failure", () =>
  Effect.gen(function* () {
    const locks = yield* Executor.ThreadCommandExecutor;
    const thread = ThreadId.make("cancelled");
    const entered = yield* Deferred.make<void>();
    const first = yield* locks
      .withMessageLock(
        thread,
        Effect.undefined,
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(entered);
    const next = yield* locks
      .withMessageLock(thread, Effect.undefined, Effect.succeed("next"))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Fiber.interrupt(first);
    assert.equal(yield* Fiber.join(next), "next");
    assert.equal(
      yield* locks
        .withMessageLock(thread, Effect.undefined, Effect.fail("denied"))
        .pipe(Effect.flip),
      "denied",
    );
    yield* locks.withMessageLock(thread, Effect.undefined, Effect.void);
    assert.deepEqual(yield* locks.activeKeys, []);
  }).pipe(Effect.provide(Executor.layer)),
);

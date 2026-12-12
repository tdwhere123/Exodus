import { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import type { EventSinkV2 } from "../../../../../src/execution/engine/commit/EventSink.ts";
import { makeChildSettlement } from "../../../../../src/execution/engine/commands/delegation/childSettlement.ts";

it.effect(
  "observes only child work releases at the supplied cursor and does not reacquire the terminal writer lock",
  () =>
    Effect.gen(function* () {
      const locks = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
      const finalized = yield* Ref.make<ReadonlyArray<readonly [ThreadId, RunId]>>([]);
      const subscriptions =
        yield* Queue.unbounded<NonNullable<Parameters<EventSinkV2["Service"]["stream"]>[0]>>();
      const threadReactions = yield* KeyedLock.makeRunner<ThreadId>();
      const settlement = yield* makeChildSettlement({
        projectionStore: { getThread: () => Effect.die("no child event was accepted") },
        threadDispatch: {
          withLock: (threadId, effect) =>
            Ref.update(locks, (held) => [...held, threadId]).pipe(Effect.andThen(effect)),
        },
        finalizeAppOwnedSubagent: () => Effect.die("no parent update was scheduled"),
        offerChildTaskDeliveries: () => Effect.die("no existing wake needed a retry"),
        finalizeDelegatedCompletionDelivery: (threadId, runId) =>
          Ref.update(finalized, (previous) => [...previous, [threadId, runId] as const]),
      });

      yield* settlement.startChildWorkSettlement({
        afterSequence: 41,
        eventSink: {
          stream: (input) =>
            Stream.fromEffect(Queue.offer(subscriptions, input ?? {})).pipe(Stream.drain),
        },
        threadReactions,
      });
      const observed = yield* Effect.forEach([0, 1, 2], () => Queue.take(subscriptions));
      assert.deepEqual(observed.map(({ eventType }) => eventType).toSorted(), [
        "provider-thread.updated",
        "subagent.updated",
        "thread.queue-pause-updated",
      ]);
      assert.isTrue(observed.every(({ afterSequence }) => afterSequence === 41));
      assert.equal(yield* Queue.size(subscriptions), 0);

      const threadId = ThreadId.make("thread:child-settlement");
      const runId = RunId.make("run:child-settlement");
      yield* settlement.settleDelegatedCompletion(threadId, runId);
      assert.deepEqual(yield* Ref.get(finalized), [[threadId, runId]]);
      assert.deepEqual(yield* Ref.get(locks), []);
    }).pipe(Effect.scoped),
);

import * as Effect from "effect/Effect";
import * as Metric from "effect/Metric";
import * as Queue from "effect/Queue";

import { queueOverflowsTotal } from "./Metrics.ts";

const overflows = (name: string) => Metric.withAttributes(queueOverflowsTotal, { queue: name });

/** Dropping offer. A rejected offer increments `exodus_queue_overflows_total`. */
export const offerDropping = <A>(queue: Queue.Queue<A>, item: A, name: string) =>
  Queue.offer(queue, item).pipe(
    Effect.tap((accepted) => (accepted ? Effect.void : Metric.update(overflows(name), 1))),
    Effect.asVoid,
  );

/** Bounded offer. Counts an attempt made while the queue is already full, then waits. */
export const offerBounded = Effect.fn("boundedQueue.offerBounded")(function* <A>(
  queue: Queue.Queue<A>,
  item: A,
  name: string,
  capacity: number,
) {
  if ((yield* Queue.size(queue)) >= capacity) {
    yield* Metric.update(overflows(name), 1);
  }
  yield* Queue.offer(queue, item);
});

import type { OrchestrationV2ThreadStreamItem } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

type ThreadLiveEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>;

function coalescibleUpdateKey(input: ThreadLiveEvent): string | null {
  const { event } = input;
  const prefix = `${event.threadId}\u0000${event.runId ?? ""}\u0000${event.type}`;
  if (event.type === "message.updated") {
    return event.payload.role === "assistant" && event.payload.streaming
      ? `${prefix}\u0000${event.payload.id}`
      : null;
  }
  if (event.type !== "turn-item.updated" || event.payload.status !== "running") return null;
  switch (event.payload.type) {
    case "assistant_message":
    case "reasoning":
      if (!event.payload.streaming) return null;
      break;
    case "command_execution":
    case "file_change":
    case "file_search":
    case "web_search":
    case "dynamic_tool":
      break;
    default:
      return null;
  }
  return `${prefix}\u0000${event.payload.type}\u0000${event.payload.id}`;
}

// These events replace whole entities. Keep each survivor at its original
// position/sequence so a resume cursor cannot skip an unrelated earlier update.
export function coalesceLiveUpdatedEvents(
  events: readonly [ThreadLiveEvent, ...ThreadLiveEvent[]],
): [ThreadLiveEvent, ...ThreadLiveEvent[]];
export function coalesceLiveUpdatedEvents(
  events: ReadonlyArray<ThreadLiveEvent>,
): ReadonlyArray<ThreadLiveEvent>;
export function coalesceLiveUpdatedEvents(
  events: ReadonlyArray<ThreadLiveEvent>,
): ReadonlyArray<ThreadLiveEvent> {
  const pending = new Map<ThreadLiveEvent["event"]["type"], { key: string; latest?: number }>();
  const superseded = new Set<number>();

  for (const [index, event] of events.entries()) {
    const key = coalescibleUpdateKey(event);
    if (key === null) {
      pending.clear();
      continue;
    }
    // Both entity families use insertion order; partial timelines also reject
    // unseen items below their watermark. Keep identity switches within each
    // family, while allowing paired message/item updates to coalesce.
    const previous = pending.get(event.event.type);
    if (previous?.key !== key) {
      if (previous) pending.clear();
      // The first visible update is never a replacement candidate.
      pending.set(event.event.type, { key });
      continue;
    }
    if (previous.latest !== undefined) superseded.add(previous.latest);
    previous.latest = index;
  }
  return events.filter((_, index) => !superseded.has(index));
}

// Pull exactly one upstream batch. BoundedLiveDelivery retains it until the next pull,
// so cancellation, overflow and backpressure have a single owner.
export const coalesceThreadLiveStream = <E, R>(source: Stream.Stream<ThreadLiveEvent, E, R>) =>
  Stream.fromPull(
    Stream.toPull(source).pipe(
      Effect.map((pull) =>
        Effect.map(pull, (batch) => (batch.length < 3 ? batch : coalesceLiveUpdatedEvents(batch))),
      ),
    ),
  ).pipe(Stream.scoped);

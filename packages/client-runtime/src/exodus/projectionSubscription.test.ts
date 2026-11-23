import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  Bot,
  DomainProjectionStreamItem,
  DomainProjectionSubscribeRequest,
  ProjectionCursor,
} from "@t3tools/contracts/exodus";

import { followDomainProjection } from "./index.ts";

const timestamp = "2025-03-04T00:00:00.000Z";
const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeBot = Schema.decodeUnknownSync(Bot);

const cursor = (sequence: number, streamId = "stream-1") => decodeCursor({ streamId, sequence });

const bot = (version: number, botId = "bot-1") =>
  decodeBot({
    botId,
    name: `Bot ${version}`,
    avatar: null,
    identityColor: "blue",
    defaultModel: null,
    lifecycle: "active",
    isMain: true,
    deletionBarrierAt: null,
    version,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

const snapshot = (sequence: number, bots: ReadonlyArray<Bot>) =>
  decodeItem({
    kind: "snapshot",
    snapshot: {
      cursor: cursor(sequence),
      bots,
      grants: [],
      conversations: [],
      bindings: [],
      currentBindings: [],
    },
  });

const delta = (sequence: number, version: number, botId = "bot-1") =>
  decodeItem({
    kind: "delta",
    delta: {
      cursor: cursor(sequence),
      event: {
        eventId: `event-${sequence}`,
        requestId: "request-1",
        occurredAt: timestamp,
        change: { kind: "upsert", entity: { entity: "bot", value: bot(version, botId) } },
      },
    },
  });

const scripted = Effect.fnUntraced(function* () {
  const requests = yield* Queue.unbounded<DomainProjectionSubscribeRequest>();
  const chunks = yield* Queue.unbounded<ReadonlyArray<DomainProjectionStreamItem>>();
  const open = (
    request: DomainProjectionSubscribeRequest,
  ): Stream.Stream<DomainProjectionStreamItem> =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* Queue.offer(requests, request);
        return Stream.fromIterable(yield* Queue.take(chunks));
      }),
    );
  return { requests, chunks, open };
});

const collect = (
  open: (request: DomainProjectionSubscribeRequest) => Stream.Stream<DomainProjectionStreamItem>,
  count: number,
) => followDomainProjection(open).pipe(Stream.take(count), Stream.runCollect, Effect.forkChild);

describe("domain projection subscription", () => {
  it.effect("loads a snapshot then incremental deltas", () =>
    Effect.gen(function* () {
      const { requests, chunks, open } = yield* scripted();
      const fiber = yield* collect(open, 2);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* Queue.offer(chunks, [snapshot(1, [bot(1)]), delta(2, 2)]);
      const states = yield* Fiber.join(fiber);
      expect(
        Array.from(states).map((state) => [state.cursor?.sequence, state.bots["bot-1"]?.version]),
      ).toEqual([
        [1, 1],
        [2, 2],
      ]);
    }),
  );

  it.effect("resumes from the applied cursor after disconnect", () =>
    Effect.gen(function* () {
      const { requests, chunks, open } = yield* scripted();
      const fiber = yield* collect(open, 3);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* Queue.offer(chunks, [snapshot(4, [bot(1)]), delta(5, 2)]);
      expect(yield* Queue.take(requests)).toEqual({ after: cursor(5) });
      yield* Queue.offer(chunks, [delta(6, 3)]);
      const last = Array.from(yield* Fiber.join(fiber)).at(-1);
      expect(last?.cursor).toEqual(cursor(6));
      expect(last?.bots["bot-1"]?.version).toBe(3);
    }),
  );

  it.effect("re-requests a snapshot when the live stream reports an expired cursor", () =>
    Effect.gen(function* () {
      const { requests, chunks, open } = yield* scripted();
      const fiber = yield* collect(open, 3);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* Queue.offer(chunks, [snapshot(1, [bot(1, "old-bot")])]);
      expect(yield* Queue.take(requests)).toEqual({ after: cursor(1) });
      yield* Queue.offer(chunks, [
        decodeItem({ kind: "snapshot_required", reason: "cursor_expired" }),
      ]);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* Queue.offer(chunks, [snapshot(90, [bot(4, "new-bot")])]);
      const last = Array.from(yield* Fiber.join(fiber)).at(-1);
      expect(last?.resync).toBeNull();
      expect(last?.cursor).toEqual(cursor(90));
      expect(last?.bots["old-bot"]).toBeUndefined();
      expect(last?.bots["new-bot"]?.version).toBe(4);
    }),
  );

  it.effect("keeps newer entity state when a resumed stream repeats an older version", () =>
    Effect.gen(function* () {
      const { requests, chunks, open } = yield* scripted();
      const fiber = yield* collect(open, 3);
      yield* Queue.take(requests);
      yield* Queue.offer(chunks, [snapshot(2, [bot(5)]), delta(3, 6)]);
      yield* Queue.take(requests);
      yield* Queue.offer(chunks, [delta(4, 2)]);
      const last = Array.from(yield* Fiber.join(fiber)).at(-1);
      expect(last?.cursor).toEqual(cursor(4));
      expect(last?.bots["bot-1"]?.version).toBe(6);
    }),
  );
});

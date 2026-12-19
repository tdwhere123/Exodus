import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  type EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { RpcClientError } from "effect/rpc";

import { Bot } from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  DomainProjectionSubscribeRequest,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";

import { followDomainProjection } from "../../../src/protocol/projection/projectionSubscription.ts";
import { scopeRequiredError } from "../../../src/transport/rpc/client.ts";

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
    page: 0,
    last: true,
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

type ProjectionFailure = RpcClientError.RpcClientError | EnvironmentAuthorizationError;
type ProjectionStream = Stream.Stream<DomainProjectionStreamItem, ProjectionFailure>;
const socketClosed = new RpcClientError.RpcClientError({
  reason: new RpcClientError.RpcClientDefect({
    message: "Socket closed unexpectedly",
    cause: new Error("Connection reset"),
  }),
});

const scripted = Effect.fn("ProjectionSubscriptionTest.scripted")(function* () {
  const requests = yield* Queue.unbounded<DomainProjectionSubscribeRequest>();
  const attempts = yield* Queue.unbounded<ProjectionStream>();
  const open = (request: DomainProjectionSubscribeRequest): ProjectionStream =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* Queue.offer(requests, request);
        return yield* Queue.take(attempts);
      }),
    );
  const send = (...items: ReadonlyArray<DomainProjectionStreamItem>) =>
    Queue.offer(attempts, Stream.fromIterable(items));
  return { requests, attempts, send, open };
});

const collect = (
  open: (request: DomainProjectionSubscribeRequest) => ProjectionStream,
  count: number,
) => followDomainProjection(open).pipe(Stream.take(count), Stream.runCollect, Effect.forkChild);

describe("domain projection subscription", () => {
  it.effect("loads a snapshot then incremental deltas", () =>
    Effect.gen(function* () {
      const { requests, send, open } = yield* scripted();
      const fiber = yield* collect(open, 2);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* send(
        snapshot(1, [bot(1)]),
        decodeItem({ kind: "synchronized", cursor: cursor(1) }),
        delta(2, 2),
      );
      const states = yield* Fiber.join(fiber);
      expect(
        Array.from(states).map((state) => [state.cursor?.sequence, state.bots["bot-1"]?.version]),
      ).toEqual([
        [1, 1],
        [2, 2],
      ]);
    }),
  );

  it.effect(
    "withholds live controls after a stream failure until the resumed cursor synchronizes",
    () =>
      Effect.gen(function* () {
        const { requests, attempts, send, open } = yield* scripted();
        const fiber = yield* collect(open, 5);
        expect(yield* Queue.take(requests)).toEqual({ after: null });
        yield* Queue.offer(
          attempts,
          Stream.make(snapshot(4, [bot(1)]), delta(5, 2)).pipe(
            Stream.concat(Stream.fail(socketClosed)),
          ),
        );
        yield* TestClock.adjust(249);
        expect(yield* Queue.size(requests)).toBe(0);
        yield* TestClock.adjust(1);
        expect(yield* Queue.take(requests)).toEqual({ after: cursor(5) });
        yield* send(
          delta(5, 2),
          delta(6, 3),
          decodeItem({ kind: "synchronized", cursor: cursor(6) }),
        );
        const states = Array.from(yield* Fiber.join(fiber));
        expect(states.map((state) => [state.cursor?.sequence, state.replaying])).toEqual([
          [4, false],
          [5, false],
          [5, true],
          [6, true],
          [6, false],
        ]);
        const last = states.at(-1);
        expect(last?.cursor).toEqual(cursor(6));
        expect(last?.bots["bot-1"]?.version).toBe(3);
      }),
  );

  it.effect("re-requests a snapshot when the live stream reports an expired cursor", () =>
    Effect.gen(function* () {
      const { requests, send, open } = yield* scripted();
      const fiber = yield* collect(open, 4);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* send(snapshot(1, [bot(1, "old-bot")]));
      yield* TestClock.adjust(250);
      expect(yield* Queue.take(requests)).toEqual({ after: cursor(1) });
      yield* send(decodeItem({ kind: "snapshot_required", reason: "cursor_expired" }));
      yield* TestClock.adjust(500);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* send(snapshot(90, [bot(4, "new-bot")]));
      const last = Array.from(yield* Fiber.join(fiber)).at(-1);
      expect(last?.resync).toBeNull();
      expect(last?.cursor).toEqual(cursor(90));
      expect(last?.bots["old-bot"]).toBeUndefined();
      expect(last?.bots["new-bot"]?.version).toBe(4);
    }),
  );

  it.effect("keeps newer entity state when a resumed stream repeats an older version", () =>
    Effect.gen(function* () {
      const { requests, send, open } = yield* scripted();
      const fiber = yield* collect(open, 4);
      yield* Queue.take(requests);
      yield* send(snapshot(2, [bot(5)]), delta(3, 6));
      yield* TestClock.adjust(250);
      yield* Queue.take(requests);
      yield* send(delta(4, 2));
      const last = Array.from(yield* Fiber.join(fiber)).at(-1);
      expect(last?.cursor).toEqual(cursor(4));
      expect(last?.bots["bot-1"]?.version).toBe(6);
    }),
  );

  it.effect("backs off empty completions and repeated snapshot recovery requests", () =>
    Effect.gen(function* () {
      const { requests, send, open } = yield* scripted();
      const fiber = yield* collect(open, 2);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* send();
      yield* TestClock.adjust(249);
      expect(yield* Queue.size(requests)).toBe(0);
      yield* TestClock.adjust(1);
      expect(yield* Queue.take(requests)).toEqual({ after: null });

      const expired = decodeItem({ kind: "snapshot_required", reason: "cursor_expired" });
      yield* send(expired);
      yield* TestClock.adjust(500);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* send(expired);
      yield* TestClock.adjust(999);
      expect(yield* Queue.size(requests)).toBe(0);
      yield* TestClock.adjust(1);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* send(snapshot(5, [bot(1)]));
      expect((yield* Fiber.join(fiber)).map((state) => state.cursor?.sequence)).toEqual([
        undefined,
        5,
      ]);
    }),
  );

  it.effect("terminates on environment authorization denial", () =>
    Effect.gen(function* () {
      const { requests, attempts, open } = yield* scripted();
      const denied = scopeRequiredError(AuthOrchestrationReadScope);
      const fiber = yield* followDomainProjection(open).pipe(
        Stream.runDrain,
        Effect.flip,
        Effect.forkChild,
      );
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* Queue.offer(attempts, Stream.fail(denied));
      expect(yield* Fiber.join(fiber)).toEqual(denied);
      yield* TestClock.adjust("1 minute");
      expect(yield* Queue.size(requests)).toBe(0);
    }),
  );
});

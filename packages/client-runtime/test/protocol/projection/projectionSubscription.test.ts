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

import {
  Bot,
  BotProjectGrant,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "@exodus/contracts/protocol/identity";
import { Room, RoomMember, RoomMessage } from "@exodus/contracts/conversation";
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
const decodeGrant = Schema.decodeUnknownSync(BotProjectGrant);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCurrentBinding = Schema.decodeUnknownSync(CurrentExecutionBinding);
const decodeRoom = Schema.decodeUnknownSync(Room);
const decodeRoomMember = Schema.decodeUnknownSync(RoomMember);
const decodeRoomMessage = Schema.decodeUnknownSync(RoomMessage);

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

  it.effect(
    "triggers authoritative snapshot resync on higher-revision anomalous Room message without advancing cursor and matches fresh snapshot",
    () =>
      Effect.gen(function* () {
        const makeMessage = (
          revision: number,
          publicationStatus: "interrupted" | "committed",
          bodyText: string,
        ) =>
          decodeRoomMessage({
            messageId: "msg-1",
            roomId: "room-1",
            seq: 1,
            author: { kind: "bot", botId: "bot-1" },
            sourceId: "src-1",
            revision,
            publicationStatus,
            replyToMessageId: null,
            mentions: [],
            bodyText,
            nativeSource: { threadId: "thread-1", runId: "run-1", messageId: null },
            createdAt: timestamp,
            updatedAt: timestamp,
          });
        const interrupted = makeMessage(3, "interrupted", "Stopped partial");
        const authoritativeCommitted = makeMessage(4, "committed", "Authoritative body");
        const authoritativeSnapshot = decodeItem({
          kind: "snapshot",
          page: 0,
          last: true,
          snapshot: {
            cursor: cursor(6),
            bots: [bot(1)],
            grants: [],
            conversations: [],
            bindings: [],
            currentBindings: [],
            roomMessages: [authoritativeCommitted],
          },
        });

        const { requests, send, open } = yield* scripted();
        const fiber = yield* collect(open, 3);
        expect(yield* Queue.take(requests)).toEqual({ after: null });
        yield* send(
          decodeItem({
            kind: "snapshot",
            page: 0,
            last: true,
            snapshot: {
              cursor: cursor(5),
              bots: [bot(1)],
              grants: [],
              conversations: [],
              bindings: [],
              currentBindings: [],
              roomMessages: [interrupted],
            },
          }),
          decodeItem({
            kind: "delta",
            delta: {
              cursor: cursor(6),
              event: {
                eventId: "event-anomalous-6",
                requestId: "request-6",
                occurredAt: timestamp,
                change: {
                  kind: "upsert",
                  entity: { entity: "room_message", value: authoritativeCommitted },
                },
              },
            },
          }),
        );
        yield* TestClock.adjust(250);
        expect(yield* Queue.take(requests)).toEqual({ after: null });
        yield* send(authoritativeSnapshot);

        const states = Array.from(yield* Fiber.join(fiber));
        expect(states[0]?.cursor).toEqual(cursor(5));
        expect(states[0]?.roomMessages["msg-1"]).toEqual(interrupted);
        expect(states[1]?.resync).toEqual({ reason: "gap" });
        expect(states[1]?.replaying).toBe(false);
        expect(states[1]?.cursor).toEqual(cursor(5));
        expect(states[1]?.roomMessages["msg-1"]).toEqual(interrupted);

        const fresh = yield* followDomainProjection(() => Stream.make(authoritativeSnapshot)).pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        expect(states[2]).toEqual(Array.from(fresh)[0]);
      }),
  );

  it.effect(
    "resyncs Room grant revocation via authoritative snapshot without advancing cursor and matches fresh snapshot",
    () =>
      Effect.gen(function* () {
        const room = decodeRoom({
          roomId: "room-1",
          conversationId: "conv-room-1",
          name: "Room",
          coordinatorBotId: "bot-1",
          projectId: "project-1",
          nextSeq: 1,
          revision: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        const member = decodeRoomMember({
          roomId: "room-1",
          botId: "bot-1",
          status: "active",
          revision: 1,
          joinedAt: timestamp,
          removedAt: null,
          updatedAt: timestamp,
        });
        const activeGrant = decodeGrant({
          botId: "bot-1",
          projectId: "project-1",
          status: "active",
          revision: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        const revokedGrant = decodeGrant({
          ...activeGrant,
          status: "revoked",
          revision: 2,
        });
        const binding = decodeBinding({
          bindingId: "binding-1",
          conversationId: "conv-room-1",
          botId: "bot-1",
          kind: "room_member",
          generation: 1,
          projectId: "project-1",
          threadId: "thread-1",
          status: "valid",
          invalidationReason: null,
          version: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        const pointer = decodeCurrentBinding({
          scope: {
            kind: "room_member",
            roomId: "room-1",
            botId: "bot-1",
            scopeProjectId: "project-1",
          },
          bindingId: "binding-1",
          version: 1,
          updatedAt: timestamp,
        });
        const authoritativeSnapshot = decodeItem({
          kind: "snapshot",
          page: 0,
          last: true,
          snapshot: {
            cursor: cursor(2),
            bots: [bot(1)],
            grants: [revokedGrant],
            conversations: [],
            bindings: [binding],
            currentBindings: [pointer],
            rooms: [room],
            roomMembers: [member],
          },
        });

        const { requests, send, open } = yield* scripted();
        const fiber = yield* collect(open, 3);
        expect(yield* Queue.take(requests)).toEqual({ after: null });
        yield* send(
          decodeItem({
            kind: "snapshot",
            page: 0,
            last: true,
            snapshot: {
              cursor: cursor(1),
              bots: [bot(1)],
              grants: [activeGrant],
              conversations: [],
              bindings: [binding],
              currentBindings: [pointer],
              rooms: [room],
              roomMembers: [member],
            },
          }),
          decodeItem({
            kind: "delta",
            delta: {
              cursor: cursor(2),
              event: {
                eventId: "event-revoke-2",
                requestId: "request-2",
                occurredAt: timestamp,
                change: {
                  kind: "upsert",
                  entity: { entity: "grant", value: revokedGrant },
                },
              },
            },
          }),
        );
        yield* TestClock.adjust(250);
        expect(yield* Queue.take(requests)).toEqual({ after: null });
        yield* send(authoritativeSnapshot);

        const states = Array.from(yield* Fiber.join(fiber));
        expect(states[1]?.resync).toEqual({ reason: "gap" });
        expect(states[1]?.cursor).toEqual(cursor(1));
        expect(states[1]?.executionRuns).toEqual({});

        const fresh = yield* followDomainProjection(() => Stream.make(authoritativeSnapshot)).pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        expect(states[2]).toEqual(Array.from(fresh)[0]);
      }),
  );

  it.effect("resets reconnect backoff when a resumed stream synchronizes without new deltas", () =>
    Effect.gen(function* () {
      const { requests, send, open } = yield* scripted();
      const fiber = yield* collect(open, 5);
      expect(yield* Queue.take(requests)).toEqual({ after: null });
      yield* send(snapshot(3, [bot(1)]));
      yield* TestClock.adjust(250);
      expect(yield* Queue.take(requests)).toEqual({ after: cursor(3) });
      yield* send(decodeItem({ kind: "synchronized", cursor: cursor(3) }));
      // Because synchronized reset retries to 0, the next disconnect retries at the initial 250ms delay.
      yield* TestClock.adjust(249);
      expect(yield* Queue.size(requests)).toBe(0);
      yield* TestClock.adjust(1);
      expect(yield* Queue.take(requests)).toEqual({ after: cursor(3) });
      yield* send(decodeItem({ kind: "synchronized", cursor: cursor(3) }));
      const states = Array.from(yield* Fiber.join(fiber));
      expect(states.map((state) => [state.cursor?.sequence, state.replaying])).toEqual([
        [3, false],
        [3, true],
        [3, false],
        [3, true],
        [3, false],
      ]);
    }),
  );
});

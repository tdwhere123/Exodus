import { expect, it } from "@effect/vitest";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
} from "@exodus/contracts/automation";
import {
  ObservationInstant,
  type ObservationEvent,
  type EventSearchHit,
  type EventSearchInput,
  type EventSearchResult,
  type EventReadResult,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import {
  BindingId,
  ConversationId,
  ObservationEventId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { dispatchDisclosureCommand } from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import { readEvent, searchEvents } from "../../../src/observation/awareness/eventLookup.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  recordObservationFactInTx,
} from "../../../src/observation/truth/observationStore.ts";
import {
  botId,
  caller,
  grantProject,
  insertBinding,
  insertConversation,
  layer as authorizationLayer,
  mainCaller,
  otherBotId,
  otherCaller,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
} from "../../access/session/Authorization.testkit.ts";

const createdAt = ObservationInstant.make("2026-11-26T00:00:00.000Z");
const clockNow = ObservationInstant.make("2026-11-26T01:00:00.000Z");
const removedAt = ObservationInstant.make("2026-11-26T01:05:00.000Z");

const webhookKind = BUILTIN_OBSERVATION_SOURCE_KINDS.webhook;
const issueKind = BUILTIN_OBSERVATION_SOURCE_KINDS.issue;

const forkCaller = caller({
  bindingId: BindingId.make("binding:event-lookup-fork"),
  conversationId: ConversationId.make("conversation:event-lookup-fork"),
  botId,
  kind: "bot_fork",
  projectId: projectA,
  threadId: ThreadId.make("thread:event-lookup-fork"),
});

const atMinute = (minute: number) =>
  ObservationInstant.make(`2026-11-26T00:${String(minute).padStart(2, "0")}:00.000Z`);

const seedCallers = Effect.fn("EventLookupTest.seedCallers")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* TestClock.setTime(Date.parse(clockNow));
  yield* seedMainBot();
  yield* seedOtherBot();
  yield* seedRoomMember();

  yield* insertConversation(forkCaller.conversationId, "fork", botId, null);
  yield* insertBinding({
    bindingId: forkCaller.bindingId,
    conversationId: forkCaller.conversationId,
    botId,
    kind: "bot_fork",
    projectId: projectA,
    threadId: forkCaller.threadId,
  });
  yield* sql`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, project_id,
      next_seq, revision, created_at, updated_at
    ) VALUES (
      ${roomId}, ${roomCaller.conversationId}, 'Lookup Room', ${otherBotId}, ${projectA},
      1, 1, ${createdAt}, ${createdAt}
    )
  `;
  yield* sql`
    INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, updated_at)
    VALUES
      (${roomId}, ${otherBotId}, 'active', 1, ${createdAt}, ${createdAt}),
      (${roomId}, ${botId}, 'active', 1, ${createdAt}, ${createdAt})
  `;
  const grant = yield* grantProject("grant:event-lookup:project-a", { botId, projectId: projectA });
  expect(grant.outcome.kind).toBe("success");
});

const createSub = Effect.fn("EventLookupTest.createSub")(function* (
  id: string,
  overrides: Partial<Omit<ObservationSubscription, "version" | "subscriptionId">> = {},
) {
  return yield* createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make(id),
    sourceKind: webhookKind,
    targetKey: `target:${id}`,
    credentialScopeKey: `scope:${id}`,
    filterDigest: "all",
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  });
});

const recordEvent = Effect.fn("EventLookupTest.recordEvent")(function* (
  sub: ObservationSubscription,
  minute: number,
  title: string,
  payload: Schema.Json,
) {
  const occurredAt = atMinute(minute);
  const dedupeKey = `${sub.subscriptionId}:${minute}`;
  const previousCursor = yield* readCursorInTx(sub.subscriptionId);
  const recorded = yield* recordObservationFactInTx({
    subscriptionId: sub.subscriptionId,
    expectedSubscriptionVersion: sub.version,
    dedupeKey,
    occurredAt,
    receivedAt: occurredAt,
    relayReceivedAt: null,
    summaryTitle: title,
    payload,
    createdAt: occurredAt,
    cursor: {
      expectedVersion: previousCursor?.version ?? null,
      cursorValue: dedupeKey,
      coverageMode: "full_catchup",
      coveredFromAt: occurredAt,
      coveredThroughAt: occurredAt,
      gapReason: null,
      lastSyncAt: occurredAt,
    },
  });
  if (recorded.kind !== "recorded") {
    return yield* Effect.die(`Expected recorded observation fact for ${dedupeKey}`);
  }
  return recorded.event;
});

const grantSubscriptionDisclosure = Effect.fn("EventLookupTest.grantSubscriptionDisclosure")(
  function* (
    disclosureId: SourceDisclosureId,
    subscriptionId: ObservationSubscriptionId,
    requestId: string,
  ) {
    const receipt = yield* dispatchDisclosureCommand({
      command: GrantSourceDisclosureCommand,
      requestId: RequestId.make(requestId),
      payload: { disclosureId, targetBotId: botId, subscriptionId },
    });
    expect(receipt.outcome.kind).toBe("success");
  },
);

const collectSearchPages = Effect.fn("EventLookupTest.collectSearchPages")(function* (
  callerContext: ExecutionCallerContext,
  input: Omit<typeof EventSearchInput.Type, "cursor">,
) {
  const items: Array<typeof EventSearchHit.Type> = [];
  let cursor: string | null = null;
  let pageCount = 0;

  while (pageCount < 20) {
    const page: typeof EventSearchResult.Type = yield* searchEvents(
      callerContext,
      cursor === null ? input : { ...input, cursor },
    );
    expect(page.status).toBe("ok");
    if (input.limit !== undefined) {
      expect(page.items.length).toBeLessThanOrEqual(input.limit);
    }
    items.push(...page.items);
    pageCount += 1;
    if (page.nextCursor === null) return { items, pageCount };
    cursor = page.nextCursor;
  }

  return yield* Effect.die("Expected searchEvents pagination to terminate");
});

const readAllEventText = Effect.fn("EventLookupTest.readAllEventText")(function* (
  callerContext: ExecutionCallerContext,
  event: ObservationEvent,
  limit: number,
) {
  const chunks: Array<string> = [];
  let cursor: string | null = null;
  let firstNextCursor: string | null = null;
  let pageCount = 0;

  while (pageCount < 50) {
    const page: typeof EventReadResult.Type = yield* readEvent(
      callerContext,
      cursor === null
        ? { eventId: event.eventId, revision: event.sourceRef.revision, limit }
        : { eventId: event.eventId, revision: event.sourceRef.revision, cursor, limit },
    );
    expect(page.status).toBe("ok");
    if (page.text === null) return yield* Effect.die("Expected text on ok readEvent page");
    expect(page.text.length).toBeLessThanOrEqual(limit);
    chunks.push(page.text);
    pageCount += 1;
    if (pageCount === 1) firstNextCursor = page.nextCursor;
    if (page.nextCursor === null) {
      return { text: chunks.join(""), pageCount, firstNextCursor };
    }
    cursor = page.nextCursor;
  }

  return yield* Effect.die("Expected readEvent pagination to terminate");
});

const expectSearchUnavailable = (result: Effect.Success<ReturnType<typeof searchEvents>>) => {
  expect(result.status).toBe("unavailable");
  expect(result.items).toEqual([]);
  expect(result.nextCursor).toBeNull();
};

const expectReadUnavailable = (result: Effect.Success<ReturnType<typeof readEvent>>) => {
  expect(result.status).toBe("unavailable");
  expect(result.text).toBeNull();
  expect(result.nextCursor).toBeNull();
};

const expectCannotReadEvent = Effect.fn("EventLookupTest.expectCannotReadEvent")(function* (
  callerContext: ExecutionCallerContext,
  event: ObservationEvent,
) {
  expectReadUnavailable(
    yield* readEvent(callerContext, {
      eventId: event.eventId,
      revision: event.sourceRef.revision,
    }),
  );
});

it.effect(
  "paginates authorized Main events newest-first with and without keywords while excluding unreadable rows",
  () =>
    Effect.gen(function* () {
      yield* seedCallers();

      const subMain = yield* createSub("sub:main-private", {
        ownerKind: "bot_private",
        ownerId: botId,
      });
      const subProjectA = yield* createSub("sub:project-a", {
        sourceKind: issueKind,
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
      });
      const subDisclosed = yield* createSub("sub:private-disclosed");
      yield* grantSubscriptionDisclosure(
        SourceDisclosureId.make("disc:main:private-disclosed"),
        subDisclosed.subscriptionId,
        "req:disc:main:private-disclosed",
      );
      const subOther = yield* createSub("sub:other-bot", {
        ownerKind: "bot_private",
        ownerId: otherBotId,
      });
      const subClosedPrivate = yield* createSub("sub:private-closed");
      const subProjectB = yield* createSub("sub:project-b", {
        ownerKind: "project",
        ownerId: projectB,
        projectId: projectB,
      });

      const ev1 = yield* recordEvent(subProjectA, 1, "deploy api release 1", { step: 1 });
      const ev2Other = yield* recordEvent(subOther, 2, "deploy secret other bot", { secret: "o" });
      const ev3 = yield* recordEvent(subMain, 3, "heartbeat check", { ok: true });
      const ev4Private = yield* recordEvent(subClosedPrivate, 4, "deploy private note", {
        secret: "p",
      });
      const ev5 = yield* recordEvent(subMain, 5, "deploy worker pipeline 2", { step: 2 });
      const ev6ProjectB = yield* recordEvent(subProjectB, 6, "deploy ungranted beta", {
        secret: "b",
      });
      const ev7 = yield* recordEvent(subDisclosed, 7, "audit disclosed feed", { disclosed: true });
      const ev8 = yield* recordEvent(subProjectA, 8, "deploy frontend release 3", {
        step: 3,
        transition: { kind: "released" },
      });
      const releases = yield* searchEvents(mainCaller, {
        eventType: "released",
        from: atMinute(8),
        through: atMinute(8),
      });
      expect(releases.items.map((item) => item.eventId)).toEqual([ev8.eventId]);

      const allMain = yield* collectSearchPages(mainCaller, { limit: 2 });
      const allMainIds = allMain.items.map((item) => item.eventId);
      expect(allMain.pageCount).toBeGreaterThanOrEqual(3);
      expect(new Set(allMainIds).size).toBe(allMainIds.length);
      expect(allMainIds).toEqual([ev8.eventId, ev7.eventId, ev5.eventId, ev3.eventId, ev1.eventId]);
      expect(allMain.items[0]).toMatchObject({
        eventId: ev8.eventId,
        subscriptionId: subProjectA.subscriptionId,
        sourceKind: issueKind,
        summaryTitle: ev8.summaryTitle,
        revision: ev8.sourceRef.revision,
        occurredAt: ev8.occurredAt,
      });
      expect(allMain.items[1]).toMatchObject({
        eventId: ev7.eventId,
        subscriptionId: subDisclosed.subscriptionId,
        sourceKind: webhookKind,
        summaryTitle: ev7.summaryTitle,
        revision: ev7.sourceRef.revision,
        occurredAt: ev7.occurredAt,
      });

      const deployMain = yield* collectSearchPages(mainCaller, { query: "deploy", limit: 2 });
      const deployMainIds = deployMain.items.map((item) => item.eventId);
      expect(deployMain.pageCount).toBeGreaterThanOrEqual(2);
      expect(new Set(deployMainIds).size).toBe(deployMainIds.length);
      expect(deployMainIds).toEqual([ev8.eventId, ev5.eventId, ev1.eventId]);

      for (const deniedEvent of [ev2Other, ev4Private, ev6ProjectB]) {
        yield* expectCannotReadEvent(mainCaller, deniedEvent);
      }

      const otherVisible = yield* collectSearchPages(otherCaller, { limit: 10 });
      expect(otherVisible.items.map((item) => item.eventId)).toEqual([ev2Other.eventId]);
      for (const mainEvent of [ev1, ev5, ev7]) {
        yield* expectCannotReadEvent(otherCaller, mainEvent);
      }
    }).pipe(Effect.provide(authorizationLayer)),
);

it.effect(
  "reads events by revision with pagination and rejects wrong revision, malformed cursors, and cross-filter or cross-caller cursors",
  () =>
    Effect.gen(function* () {
      yield* seedCallers();

      const subProjectA = yield* createSub("sub:cursor:project-a", {
        sourceKind: issueKind,
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
      });
      const subMain = yield* createSub("sub:cursor:main", {
        ownerKind: "bot_private",
        ownerId: botId,
      });
      const subOther = yield* createSub("sub:cursor:other", {
        ownerKind: "bot_private",
        ownerId: otherBotId,
      });

      const ev1 = yield* recordEvent(subProjectA, 1, "deploy service alpha", { phase: "alpha" });
      yield* recordEvent(subMain, 2, "metrics summary", { phase: "metrics" });
      const ev3Payload = {
        phase: "beta",
        marker: "revision-read-payload",
        detail: "0123456789abcdefghijklmnopqrstuvwxyz0123456789",
      };
      const ev3 = yield* recordEvent(subProjectA, 3, "deploy service beta", ev3Payload);
      yield* recordEvent(subOther, 4, "deploy other bot service", { phase: "other" });

      const readComplete = yield* readAllEventText(mainCaller, ev3, 24);
      expect(readComplete.pageCount).toBeGreaterThanOrEqual(3);
      expect(JSON.parse(readComplete.text)).toEqual(ev3Payload);
      if (readComplete.firstNextCursor === null) {
        return yield* Effect.die("Expected multi-page readEvent cursor");
      }

      expectReadUnavailable(
        yield* readEvent(mainCaller, {
          eventId: ev3.eventId,
          revision: Revision.make(ev3.sourceRef.revision + 1),
        }),
      );
      expectReadUnavailable(
        yield* readEvent(mainCaller, {
          eventId: ObservationEventId.make("event:missing"),
          revision: Revision.make(1),
        }),
      );
      expectReadUnavailable(
        yield* readEvent(mainCaller, {
          eventId: ev3.eventId,
          revision: ev3.sourceRef.revision,
          cursor: "not-a-valid-cursor",
          limit: 24,
        }),
      );
      expectReadUnavailable(
        yield* readEvent(mainCaller, {
          eventId: ev1.eventId,
          revision: ev1.sourceRef.revision,
          cursor: readComplete.firstNextCursor,
          limit: 24,
        }),
      );
      expectReadUnavailable(
        yield* readEvent(otherCaller, {
          eventId: ev3.eventId,
          revision: ev3.sourceRef.revision,
          cursor: readComplete.firstNextCursor,
          limit: 24,
        }),
      );

      const deployPage1 = yield* searchEvents(mainCaller, { query: "deploy", limit: 1 });
      const unfilteredPage1 = yield* searchEvents(mainCaller, { limit: 1 });
      expect(deployPage1.status).toBe("ok");
      expect(deployPage1.items.map((item) => item.eventId)).toEqual([ev3.eventId]);
      expect(unfilteredPage1.status).toBe("ok");
      if (deployPage1.nextCursor === null || unfilteredPage1.nextCursor === null) {
        return yield* Effect.die("Expected search page 1 cursors");
      }
      const deployCursor = deployPage1.nextCursor;
      const unfilteredCursor = unfilteredPage1.nextCursor;

      const rejectedSearches = [
        searchEvents(mainCaller, { cursor: "not-a-valid-cursor", limit: 1 }),
        searchEvents(mainCaller, { query: "metrics", cursor: deployCursor, limit: 1 }),
        searchEvents(mainCaller, { cursor: deployCursor, limit: 1 }),
        searchEvents(mainCaller, { query: "deploy", cursor: unfilteredCursor, limit: 1 }),
        searchEvents(mainCaller, {
          subscriptionId: subProjectA.subscriptionId,
          cursor: unfilteredCursor,
          limit: 1,
        }),
        searchEvents(mainCaller, { sourceKind: issueKind, cursor: unfilteredCursor, limit: 1 }),
        searchEvents(mainCaller, { from: atMinute(1), cursor: unfilteredCursor, limit: 1 }),
        searchEvents(mainCaller, { through: atMinute(5), cursor: unfilteredCursor, limit: 1 }),
        searchEvents(otherCaller, { query: "deploy", cursor: deployCursor, limit: 1 }),
        searchEvents(otherCaller, { cursor: unfilteredCursor, limit: 1 }),
        searchEvents(forkCaller, { cursor: unfilteredCursor, limit: 1 }),
      ];
      for (const query of rejectedSearches) {
        expectSearchUnavailable(yield* query);
      }

      const deployPage2 = yield* searchEvents(mainCaller, {
        query: "deploy",
        cursor: deployCursor,
        limit: 1,
      });
      expect(deployPage2.status).toBe("ok");
      expect(deployPage2.items.map((item) => item.eventId)).toEqual([ev1.eventId]);
    }).pipe(Effect.provide(authorizationLayer)),
);

it.effect(
  "denies subsequent searches and reads immediately after project grant or disclosure revocation",
  () =>
    Effect.gen(function* () {
      yield* seedCallers();

      const subProjectA = yield* createSub("sub:revoke:project-a", {
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
      });
      const subPrivate = yield* createSub("sub:revoke:private");
      const disclosureId = SourceDisclosureId.make("disc:revoke:private");
      yield* grantSubscriptionDisclosure(
        disclosureId,
        subPrivate.subscriptionId,
        "req:disc:revoke:grant",
      );
      const subMain = yield* createSub("sub:revoke:main", {
        ownerKind: "bot_private",
        ownerId: botId,
      });

      const projectEvent = yield* recordEvent(subProjectA, 1, "project alpha release", {
        scope: "project-a",
        body: "abcdefghijklmnopqrstuvwxyz0123456789",
      });
      const privateEvent = yield* recordEvent(subPrivate, 2, "disclosed user feed", {
        scope: "user-private",
        body: "abcdefghijklmnopqrstuvwxyz0123456789",
      });
      const botEvent = yield* recordEvent(subMain, 3, "bot own status", { scope: "bot-private" });

      const beforeRevoke = yield* collectSearchPages(mainCaller, { limit: 10 });
      expect(beforeRevoke.items.map((item) => item.eventId)).toEqual([
        botEvent.eventId,
        privateEvent.eventId,
        projectEvent.eventId,
      ]);

      const projectPage1 = yield* readEvent(mainCaller, {
        eventId: projectEvent.eventId,
        revision: projectEvent.sourceRef.revision,
        limit: 20,
      });
      const privatePage1 = yield* readEvent(mainCaller, {
        eventId: privateEvent.eventId,
        revision: privateEvent.sourceRef.revision,
        limit: 20,
      });
      const beforePage1 = yield* searchEvents(mainCaller, { limit: 1 });
      expect(projectPage1.status).toBe("ok");
      expect(privatePage1.status).toBe("ok");
      expect(beforePage1.status).toBe("ok");
      if (
        projectPage1.nextCursor === null ||
        privatePage1.nextCursor === null ||
        beforePage1.nextCursor === null
      ) {
        return yield* Effect.die("Expected cursors before revocation");
      }

      const projectRevoked = yield* revokeProject("revoke:event-lookup:project-a", {
        botId,
        projectId: projectA,
      });
      expect(projectRevoked.outcome.kind).toBe("success");

      // Project revocation invalidates the entire bound Run, including old search cursors.
      expect((yield* searchEvents(mainCaller, {})).items).toEqual([]);
      expectSearchUnavailable(
        yield* searchEvents(mainCaller, { cursor: beforePage1.nextCursor, limit: 1 }),
      );
      yield* expectCannotReadEvent(mainCaller, projectEvent);
      const fresh = {
        ...mainCaller,
        bindingId: BindingId.make("binding:daily"),
        threadId: ThreadId.make("thread:daily"),
        projectId: null,
        generation: 2,
      };
      yield* insertBinding(fresh);
      const afterProjectRevoke = yield* collectSearchPages(fresh, { limit: 10 });
      expect(afterProjectRevoke.items.map((item) => item.eventId)).toEqual([
        botEvent.eventId,
        privateEvent.eventId,
      ]);
      yield* expectCannotReadEvent(fresh, projectEvent);
      const privatePage = yield* readEvent(fresh, {
        eventId: privateEvent.eventId,
        revision: privateEvent.sourceRef.revision,
        limit: 20,
      });
      expect(privatePage.nextCursor).toBeTruthy();
      expectReadUnavailable(
        yield* readEvent(mainCaller, {
          eventId: projectEvent.eventId,
          revision: projectEvent.sourceRef.revision,
          cursor: projectPage1.nextCursor,
          limit: 20,
        }),
      );

      const disclosureRevoked = yield* dispatchDisclosureCommand({
        command: RevokeSourceDisclosureCommand,
        requestId: RequestId.make("req:disc:revoke:revoke"),
        expectedVersion: Revision.make(1),
        payload: { disclosureId },
      });
      expect(disclosureRevoked.outcome.kind).toBe("success");

      const afterDisclosureRevoke = yield* collectSearchPages(fresh, { limit: 10 });
      expect(afterDisclosureRevoke.items.map((item) => item.eventId)).toEqual([botEvent.eventId]);
      yield* expectCannotReadEvent(fresh, privateEvent);
      expectReadUnavailable(
        yield* readEvent(fresh, {
          eventId: privateEvent.eventId,
          revision: privateEvent.sourceRef.revision,
          cursor: privatePage.nextCursor!,
          limit: 20,
        }),
      );

      const botRead = yield* readEvent(fresh, {
        eventId: botEvent.eventId,
        revision: botEvent.sourceRef.revision,
      });
      expect(botRead.status).toBe("ok");
      if (botRead.text === null) return yield* Effect.die("Expected bot_private payload");
      expect(JSON.parse(botRead.text)).toEqual({ scope: "bot-private" });
    }).pipe(Effect.provide(authorizationLayer)),
);

it.effect("enforces Fork project bounds and Room membership revocation", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedCallers();

    const grantB = yield* grantProject("grant:event-lookup:project-b", {
      botId,
      projectId: projectB,
    });
    expect(grantB.outcome.kind).toBe("success");

    const subProjectA = yield* createSub("sub:scope:project-a", {
      ownerKind: "project",
      ownerId: projectA,
      projectId: projectA,
    });
    const subProjectB = yield* createSub("sub:scope:project-b", {
      ownerKind: "project",
      ownerId: projectB,
      projectId: projectB,
    });
    const subMain = yield* createSub("sub:scope:main", {
      ownerKind: "bot_private",
      ownerId: botId,
    });
    const subRoom = yield* createSub("sub:scope:room", {
      ownerKind: "room",
      ownerId: roomId,
      projectId: projectA,
    });

    const evProjectA = yield* recordEvent(subProjectA, 1, "project alpha event", { project: "a" });
    const evProjectB = yield* recordEvent(subProjectB, 2, "project beta event", { project: "b" });
    const evBotPrivate = yield* recordEvent(subMain, 3, "bot private event", { owner: "bot" });
    const evRoom = yield* recordEvent(subRoom, 4, "room alpha event", { room: "alpha" });

    const mainVisible = yield* collectSearchPages(mainCaller, { limit: 10 });
    expect(mainVisible.items.map((item) => item.eventId)).toEqual([
      evBotPrivate.eventId,
      evProjectB.eventId,
      evProjectA.eventId,
    ]);
    yield* expectCannotReadEvent(mainCaller, evRoom);

    const forkVisible = yield* collectSearchPages(forkCaller, { limit: 10 });
    expect(forkVisible.items.map((item) => item.eventId)).toEqual([
      evBotPrivate.eventId,
      evProjectA.eventId,
    ]);
    yield* expectCannotReadEvent(forkCaller, evProjectB);
    yield* expectCannotReadEvent(forkCaller, evRoom);

    const roomVisible = yield* collectSearchPages(roomCaller, { limit: 10 });
    const roomIds = roomVisible.items.map((item) => item.eventId);
    expect(roomIds).toContain(evRoom.eventId);
    expect(roomIds).not.toContain(evBotPrivate.eventId);
    expect(roomIds).not.toContain(evProjectB.eventId);

    const roomRead = yield* readEvent(roomCaller, {
      eventId: evRoom.eventId,
      revision: evRoom.sourceRef.revision,
    });
    expect(roomRead.status).toBe("ok");
    if (roomRead.text === null) return yield* Effect.die("Expected room event payload");
    expect(JSON.parse(roomRead.text)).toEqual({ room: "alpha" });
    yield* expectCannotReadEvent(roomCaller, evBotPrivate);

    yield* sql`
      UPDATE exodus_room_members
      SET status = 'removed', revision = 2, removed_at = ${removedAt}, updated_at = ${removedAt}
      WHERE room_id = ${roomId} AND bot_id = ${botId}
    `;

    const roomAfterRemoval = yield* collectSearchPages(roomCaller, { limit: 10 });
    expect(roomAfterRemoval.items.map((item) => item.eventId)).not.toContain(evRoom.eventId);
    yield* expectCannotReadEvent(roomCaller, evRoom);
  }).pipe(Effect.provide(authorizationLayer)),
);

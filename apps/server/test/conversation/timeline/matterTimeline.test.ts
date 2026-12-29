import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  Revision,
  SourceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import { openHumanBodyReader } from "../../../src/source/reader/UnifiedSourceReader.ts";
import { encodeTimelineWindowCursor } from "../../../src/conversation/timeline/timelineCursor.ts";
import * as TimelineQuery from "../../../src/conversation/timeline/timelineQuery.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";

const bot = BotId.make("bot-matter-timeline");
const main = ConversationId.make("main-matter-timeline");
const principal = verifyHumanReadPrincipal({
  sessionId: "timeline-human-session",
  subject: "local-human",
  scopes: [AuthOrchestrationReadScope],
})!;
const layers = TimelineQuery.layer.pipe(
  Layer.provideMerge(SourceAuthorization.layer),
  Layer.provideMerge(layerReaderDatabase),
);
const at = "2026-12-29T00:00:00.000Z";
const binding = (id: string) => BindingId.make(`binding-${id}`);
const thread = (id: string) => ThreadId.make(`thread-${id}`);
const item = (id: string) => TurnItemId.make(`item-${id}`);
const anchor = (id: string) => AnchorId.make(`anchor-${id}`);
const source = (id: string) => SourceId.make(`source-${id}`);

const seedMessage = Effect.fn("MatterTimelineTest.seedMessage")(function* (input: {
  readonly id: string;
  readonly segment: string;
  readonly ordinal: number;
  readonly type?:
    | "user_message"
    | "assistant_message"
    | "reasoning"
    | "system_notice"
    | "command_execution";
  readonly text?: string;
  readonly sourceStatus?: "committed" | "interrupted" | "missing" | "deleted";
  readonly streaming?: boolean;
  readonly digest?: string;
  readonly messageRole?: string;
  readonly runStatus?: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const type = input.type ?? "user_message";
  const text = input.text ?? `needle ${input.id}`;
  const messageId = `message-${input.id}`;
  const payload = {
    id: item(input.id),
    threadId: thread(input.segment),
    runId: `run-${input.id}`,
    nodeId: null,
    providerThreadId: "pi-fixture",
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    type,
    status: "completed",
    title: "private projection title",
    ordinal: input.ordinal,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    messageId,
    text,
    streaming: input.streaming ?? false,
    ...(type === "system_notice" ? { message: text } : {}),
    ...(type === "command_execution" ? { input: text, output: "private-command-output" } : {}),
    ...(type === "user_message"
      ? {
          createdBy: "user",
          creationSource: "web",
          inputIntent: "turn_start",
          attachments: [],
          context: {
            version: 1,
            records: [
              {
                version: 1,
                contextId: "context",
                kind: "environment",
                environmentId: "local",
                label: "unrelated-context",
              },
            ],
          },
        }
      : {}),
  };
  yield* sql`
    INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, provider_thread_id, status,
      requested_at, completed_at, payload_json, provider_instance_id)
    VALUES (${payload.runId}, ${payload.threadId}, ${input.ordinal}, 'pi', 'pi-fixture',
      ${input.runStatus ?? "completed"}, ${at}, ${at}, '{}', 'pi-default')
  `;
  yield* sql`INSERT INTO exodus_timeline_items (turn_item_id, thread_id, payload_json)
    VALUES (${payload.id}, ${payload.threadId}, ${JSON.stringify(payload)})`;
  if (type !== "user_message" && type !== "assistant_message") return;
  yield* sql`
    INSERT INTO exodus_messages (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
    VALUES (${messageId}, ${payload.threadId}, ${input.messageRole ?? (type === "user_message" ? "user" : "assistant")},
      ${input.streaming ? 1 : 0}, ${at}, ${at}, ${JSON.stringify({ text })})
  `;
  if (input.sourceStatus === "missing") return;
  yield* sql`
    INSERT INTO exodus_source_refs (source_id, owner_kind, owner_id, native_kind, native_scope_id,
      native_id, author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at)
    VALUES (${source(input.id)}, 'bot_private', ${bot}, 'thread_message', ${payload.threadId},
      ${messageId}, ${type === "user_message" ? "user" : "bot"}, ${type === "assistant_message" ? bot : null},
      1, ${input.digest ?? mainMessageDigest(text)},
      ${input.sourceStatus === "interrupted" ? "interrupted" : "committed"},
      ${at}, ${input.sourceStatus === "deleted" ? at : null})
  `;
});

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at)
    VALUES (${bot}, 'Mira', 'forest', 'active', 1, 1, ${at}, ${at}),
      ('other-bot', 'Other', 'forest', 'active', 0, 1, ${at}, ${at})`;
  yield* sql`INSERT INTO exodus_conversations (conversation_id, kind, bot_id, room_id, version, created_at, updated_at)
    VALUES (${main}, 'main', ${bot}, NULL, 1, ${at}, ${at}),
      ('fork-matter-timeline', 'fork', ${bot}, NULL, 1, ${at}, ${at}),
      ('other-main-matter-timeline', 'main', 'other-bot', NULL, 1, ${at}, ${at}),
      ('room-matter-timeline', 'room', NULL, 'room-fixture', 1, ${at}, ${at})`;
  yield* sql`INSERT INTO exodus_matters (matter_id, version, status, draft_json, updated_at)
    VALUES ('matter-a', 1, 'active', '{}', ${at}), ('matter-b', 1, 'active', '{}', ${at})`;
  for (const [index, [segment, matterId, status, kind, conversationId, botId]] of (
    [
      ["a1", "matter-a", "valid", "bot_main", main, bot],
      ["b", "matter-b", "valid", "bot_main", main, bot],
      ["a2", "matter-a", "valid", "bot_main", main, bot],
      ["old", "matter-a", "invalidated", "bot_main", main, bot],
      ["foreign", "matter-a", "valid", "bot_main", "other-main-matter-timeline", "other-bot"],
      ["fork", null, "valid", "bot_fork", "fork-matter-timeline", bot],
    ] as const
  ).entries()) {
    yield* sql`INSERT INTO exodus_execution_bindings (binding_id, conversation_id, bot_id, kind,
      generation, project_id, matter_id, cwd, thread_id, status, invalidation_reason, version, created_at, updated_at)
      VALUES (${binding(segment)}, ${conversationId}, ${botId}, ${kind}, ${index + 1}, NULL, ${matterId},
        '/fixture', ${thread(segment)}, ${status}, ${status === "invalidated" ? "old branch" : null}, 1, ${at}, ${at})`;
  }
  yield* seedMessage({
    id: "a-first",
    segment: "a1",
    ordinal: 1,
    text: `needle A first ${"long ".repeat(60)}body-tail`,
  });
  yield* seedMessage({ id: "b", segment: "b", ordinal: 2 });
  yield* seedMessage({ id: "a-last", segment: "a2", ordinal: 3, type: "assistant_message" });
  for (const segment of ["old", "foreign", "fork"])
    yield* seedMessage({ id: segment, segment, ordinal: 4 });
  yield* seedMessage({ id: "reasoning", segment: "a1", ordinal: 5, type: "reasoning" });
  for (const [id, sourceStatus, ordinal] of [
    ["interrupted", "interrupted", 6],
    ["no-source", "missing", 7],
    ["deleted", "deleted", 8],
  ] as const)
    yield* seedMessage({ id, segment: "a1", ordinal, sourceStatus });
  yield* seedMessage({
    id: "streaming",
    segment: "a1",
    ordinal: 9,
    type: "assistant_message",
    streaming: true,
  });
  yield* seedMessage({ id: "bad-digest", segment: "a1", ordinal: 10, digest: "stale-digest" });
  yield* seedMessage({ id: "wrong-role", segment: "a1", ordinal: 11, messageRole: "system" });
  yield* seedMessage({ id: "rolled-back", segment: "a1", ordinal: 12, runStatus: "rolled_back" });
  yield* seedMessage({ id: "system", segment: "a1", ordinal: 13, type: "system_notice" });
  yield* seedMessage({ id: "command", segment: "a1", ordinal: 14, type: "command_execution" });
  for (const [id, segment, turn, kind, title, metadata] of [
    ["a", "a1", "a-first", "user_mark", "Readable A", { summaryPreview: "hidden-summary" }],
    ["b", "b", "b", "user_mark", "B-only title", {}],
    ["old", "old", "old", "user_mark", "Old branch title", {}],
    ["denied", "a1", "deleted", "user_mark", "Unreadable title", {}],
    [
      "compaction",
      "a1",
      "a-first",
      "compaction_hint",
      "Mixed summary",
      { summaryPreview: "B-only summary" },
    ],
  ] as const) {
    yield* sql`INSERT INTO exodus_chapter_anchors (anchor_id, conversation_id, binding_id, thread_id,
      turn_item_id, kind, title, project_id, display_order, anchored_at, metadata_json,
      deleted_at, version, created_at, updated_at)
      VALUES (${anchor(id)}, ${main}, ${binding(segment)}, ${thread(segment)}, ${item(turn)}, ${kind},
        ${title}, NULL, 0, ${at}, ${JSON.stringify(metadata)}, NULL, 1, ${at}, ${at})`;
  }
  return { sql, query: yield* TimelineQuery.TimelineQuery };
});

describe("human matter timeline", () => {
  it.effect(
    "filters A/B/A, source visibility and message types before counts, previews and anchors",
    () =>
      Effect.gen(function* () {
        const { query } = yield* seed;
        const found = yield* query.searchHistory(
          { conversationId: main, matterId: "matter-a", query: "needle" },
          principal,
        );
        expect(found.totalHits).toBe(2);
        expect(found.hits.map((hit) => hit.turnItemId)).toEqual([item("a-first"), item("a-last")]);
        expect(found.hits.map((hit) => hit.displayOrder)).toEqual([0, 1]);
        expect(found.hits.every((hit) => hit.sourceRef !== null)).toBe(true);
        expect(found.hits[0]?.anchorId).toBe(anchor("a"));
        const b = yield* query.searchHistory(
          { conversationId: main, matterId: "matter-b", query: "needle" },
          principal,
        );
        expect(b.hits.map((hit) => hit.turnItemId)).toEqual([item("b")]);
        const window = yield* query.windowAround(
          {
            conversationId: main,
            matterId: "matter-a",
            anchorId: anchor("a"),
            beforeCount: 10,
            afterCount: 10,
            includeHandoffDetails: true,
          },
          principal,
        );
        expect(window.totalVisibleTurns).toBe(2);
        expect(window.items.map((row) => row.turnItemId)).toEqual([
          item("a-first"),
          item("a-last"),
        ]);
        expect(window.anchorsInWindow.map((row) => row.title)).toEqual(["Readable A"]);
        expect(window.anchor?.kind === "user_mark" && window.anchor.metadata).toEqual({});
        expect(window.items[0]?.sourceRef?.sourceId).toBe(source("a-first"));
        const reader = yield* openHumanBodyReader(principal);
        const expanded = yield* reader.read({
          sourceRef: source("a-first"),
          revision: Revision.make(1),
          cursor: null,
          limit: 1_000,
        });
        expect(expanded.kind).toBe("page");
        expect(expanded.kind === "page" && expanded.text).toContain("body-tail");
        const serialized = JSON.stringify(window);
        for (const hidden of [
          "B-only",
          "Old branch",
          "Unreadable",
          "hidden-summary",
          "Mixed summary",
          "body-tail",
          "private projection title",
          "unrelated-context",
          "private-command-output",
        ])
          expect(serialized).not.toContain(hidden);
        expect(window.handoffDetails).toBeUndefined();
        expect(
          window.items.every(
            ({ item }) =>
              (item.type === "user_message" || item.type === "assistant_message") &&
              item.text.length <= 140,
          ),
        ).toBe(true);
        const generic = yield* query.searchHistory({ conversationId: main, query: "needle" });
        expect(generic.hits.map((hit) => hit.turnItemId)).toContain(item("b"));
        expect(generic.hits.map((hit) => hit.turnItemId)).toContain(item("reasoning"));
      }).pipe(Effect.provide(layers)),
  );

  it.effect("pages search and anchor windows only through the authorized matter entries", () =>
    Effect.gen(function* () {
      const { query } = yield* seed;
      for (const order of ["chronological", "newest_first"] as const) {
        const first = yield* query.searchHistory(
          { conversationId: main, matterId: "matter-a", query: "needle", limit: 1, order },
          principal,
        );
        expect(first.totalHits).toBe(2);
        expect(first.hasMore).toBe(true);
        const hit = first.hits[0]!;
        const cursor = encodeTimelineWindowCursor({
          ...hit,
          snapshotVersion: first.snapshotVersion,
          matterId: "matter-a",
        });
        const next = yield* query.searchHistory(
          { conversationId: main, matterId: "matter-a", query: "needle", limit: 1, order, cursor },
          principal,
        );
        expect(next.hits.map((entry) => entry.turnItemId)).toEqual([
          item(order === "chronological" ? "a-last" : "a-first"),
        ]);
        expect(next.hasMore).toBe(false);
      }
      const first = yield* query.windowAround(
        {
          conversationId: main,
          matterId: "matter-a",
          anchorId: anchor("a"),
          beforeCount: 0,
          afterCount: 0,
        },
        principal,
      );
      expect(first.hasOlder).toBe(false);
      expect(first.hasNewer).toBe(true);
      const next = yield* query.windowAround(
        {
          conversationId: main,
          matterId: "matter-a",
          cursor: first.newerCursor!,
          direction: "newer",
          limit: 1,
        },
        principal,
      );
      expect(next.items.map((entry) => entry.turnItemId)).toEqual([item("a-last")]);
      const previous = yield* query.windowAround(
        {
          conversationId: main,
          matterId: "matter-a",
          cursor: next.olderCursor!,
          direction: "older",
          limit: 1,
        },
        principal,
      );
      expect(previous.items.map((entry) => entry.turnItemId)).toEqual([item("a-first")]);
    }).pipe(Effect.provide(layers)),
  );

  it.effect("rejects foreign, legacy and unreadable cursors, anchors and item targets", () =>
    Effect.gen(function* () {
      const { query } = yield* seed;
      for (const id of ["b", "old", "denied", "compaction", "missing"]) {
        const failure = yield* Effect.flip(
          query.windowAround(
            { conversationId: main, matterId: "matter-a", anchorId: anchor(id) },
            principal,
          ),
        );
        expect(failure._tag).toBe("anchor_not_found");
      }
      for (const [segment, id] of [
        ["b", "b"],
        ["old", "old"],
        ["a1", "deleted"],
        ["foreign", "foreign"],
      ]) {
        const failure = yield* Effect.flip(
          query.windowAround(
            {
              conversationId: main,
              matterId: "matter-a",
              bindingId: binding(segment!),
              turnItemId: item(id!),
            },
            principal,
          ),
        );
        expect(failure._tag).toBe("turn_item_not_found");
      }
      for (const cursor of [
        encodeTimelineWindowCursor({
          conversationId: main,
          snapshotVersion: 1,
          displayOrder: 0,
          bindingId: binding("b"),
          threadId: thread("b"),
          turnItemId: item("b"),
          matterId: "matter-b",
        }),
        encodeTimelineWindowCursor({
          conversationId: main,
          snapshotVersion: 1,
          displayOrder: 0,
          bindingId: binding("a1"),
          threadId: thread("a1"),
          turnItemId: item("a-first"),
        }),
        encodeTimelineWindowCursor({
          conversationId: main,
          snapshotVersion: 1,
          displayOrder: 0,
          bindingId: binding("old"),
          threadId: thread("old"),
          turnItemId: item("old"),
          matterId: "matter-a",
        }),
        encodeTimelineWindowCursor({
          conversationId: main,
          snapshotVersion: 1,
          displayOrder: 0,
          bindingId: binding("a1"),
          threadId: thread("b"),
          turnItemId: item("a-first"),
          matterId: "matter-a",
        }),
      ]) {
        const search = yield* Effect.flip(
          query.searchHistory(
            { conversationId: main, matterId: "matter-a", query: "needle", cursor },
            principal,
          ),
        );
        const window = yield* Effect.flip(
          query.windowAround(
            { conversationId: main, matterId: "matter-a", cursor, direction: "newer" },
            principal,
          ),
        );
        expect(search._tag).toBe("invalid_timeline_cursor");
        expect(window._tag).toBe("invalid_timeline_cursor");
      }
      for (const conversationId of [
        ConversationId.make("fork-matter-timeline"),
        ConversationId.make("room-matter-timeline"),
      ]) {
        const result = yield* Effect.flip(
          query.searchHistory({ conversationId, matterId: "matter-a", query: "needle" }, principal),
        );
        expect(result._tag).toBe("conversation_not_found");
      }
      const empty = yield* query.searchHistory(
        { conversationId: main, matterId: "unknown-matter", query: "needle" },
        principal,
      );
      expect(empty.totalHits).toBe(0);
      const absentPrincipal = yield* Effect.flip(
        query.searchHistory({ conversationId: main, matterId: "matter-a", query: "needle" }),
      );
      expect(absentPrincipal._tag).toBe("conversation_not_found");
    }).pipe(Effect.provide(layers)),
  );

  it.effect(
    "rechecks tombstones and binding invalidation before a saved cursor or anchor can be replayed",
    () =>
      Effect.gen(function* () {
        const { query, sql } = yield* seed;
        const window = yield* query.windowAround(
          {
            conversationId: main,
            matterId: "matter-a",
            anchorId: anchor("a"),
            beforeCount: 0,
            afterCount: 0,
          },
          principal,
        );
        const before = yield* query.searchHistory(
          { conversationId: main, matterId: "matter-a", query: "needle" },
          principal,
        );
        const savedCursor = encodeTimelineWindowCursor({
          ...before.hits[1]!,
          snapshotVersion: before.snapshotVersion,
          matterId: "matter-a",
        });
        yield* seedMessage({ id: "a-next", segment: "a2", ordinal: 20 });
        yield* sql`UPDATE exodus_source_refs SET deleted_at = ${at} WHERE source_id = ${source("a-first")}`;
        const reader = yield* openHumanBodyReader(principal);
        expect(
          (yield* reader.read({
            sourceRef: source("a-first"),
            revision: Revision.make(1),
            cursor: null,
            limit: 1_000,
          })).kind,
        ).toBe("deleted");
        const current = yield* query.searchHistory(
          { conversationId: main, matterId: "matter-a", query: "needle" },
          principal,
        );
        expect(current.totalHits).toBe(2);
        expect(current.hits.map((hit) => hit.turnItemId)).toEqual([item("a-last"), item("a-next")]);
        const resumed = yield* query.searchHistory(
          { conversationId: main, matterId: "matter-a", query: "needle", cursor: savedCursor },
          principal,
        );
        expect(resumed.hits.map((hit) => hit.turnItemId)).toEqual([item("a-next")]);
        const anchorFailure = yield* Effect.flip(
          query.windowAround(
            { conversationId: main, matterId: "matter-a", anchorId: anchor("a") },
            principal,
          ),
        );
        expect(anchorFailure._tag).toBe("anchor_not_found");
        const cursorFailure = yield* Effect.flip(
          query.windowAround(
            {
              conversationId: main,
              matterId: "matter-a",
              cursor: window.newerCursor!,
              direction: "newer",
            },
            principal,
          ),
        );
        expect(cursorFailure._tag).toBe("invalid_timeline_cursor");
        yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'revoked' WHERE binding_id = ${binding("a2")}`;
        const removed = yield* query.searchHistory(
          { conversationId: main, matterId: "matter-a", query: "needle" },
          principal,
        );
        expect(removed.totalHits).toBe(0);
      }).pipe(Effect.provide(layers)),
  );
});

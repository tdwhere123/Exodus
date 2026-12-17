import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, type AuthEnvironmentScope } from "@exodus/contracts/access";
import {
  ProjectId,
  ThreadId,
  TurnItemId,
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  RpcScopeAuthorization,
  EXODUS_TIMELINE_QUERY_METHODS,
  ExodusTimelineRpcGroup,
} from "@exodus/contracts/protocol/rpc";
import { CompactionId, RoomMessage } from "@exodus/contracts/conversation";
import type { ChatAttachment } from "@exodus/contracts/content";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";

import { layerReaderDatabase, traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";
import { createBotInTx } from "../../../src/bot/identity/botStore.ts";
import { establishDeletionBarrierInTx } from "../../../src/bot/lifecycle/permanentDeletion.ts";
import * as ChapterService from "../../../src/conversation/chapter/chapterService.ts";
import * as ChapterStore from "../../../src/conversation/chapter/chapterStore.ts";
import { createRoomInTx } from "../../../src/conversation/room/crud/roomStore.ts";
import * as TimelineQuery from "../../../src/conversation/timeline/timelineQuery.ts";

const BOT_ID = BotId.make("bot-timeline");
const CONV_MAIN = ConversationId.make("conv-timeline-main");
const CONV_OTHER = ConversationId.make("conv-timeline-other");
const BIND_1 = BindingId.make("bind-seg-1");
const BIND_2 = BindingId.make("bind-seg-2");
const BIND_3 = BindingId.make("bind-seg-3");
const BIND_WORKER = BindingId.make("bind-worker");
const BIND_OTHER = BindingId.make("bind-other");
const THREAD_1 = ThreadId.make("thread-seg-1");
const THREAD_2 = ThreadId.make("thread-seg-2");
const THREAD_3 = ThreadId.make("thread-seg-3");
const THREAD_WORKER = ThreadId.make("thread-worker");
const THREAD_OTHER = ThreadId.make("thread-other");
const PROJ_ALPHA = ProjectId.make("proj-alpha");
const PROJ_BETA = ProjectId.make("proj-beta");

const baseLayers = Layer.mergeAll(TimelineQuery.layer, ChapterService.layer).pipe(
  Layer.provideMerge(layerReaderDatabase),
);

const BASE_AT = DateTime.makeUnsafe("2026-11-20T10:00:00.000Z");

function isoAt(minuteOffset: number): string {
  return DateTime.formatIso(DateTime.add(BASE_AT, { minutes: minuteOffset }));
}

function seedTurnItem(
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: ThreadId;
    readonly runId: string;
    readonly runStatus?: string;
    readonly turnItemId: string;
    readonly ordinal: number;
    readonly text: string;
    readonly minuteOffset: number;
    readonly role?: "user" | "assistant";
    readonly messageId?: string;
    readonly attachments?: readonly ChatAttachment[];
  },
) {
  const timestamp = isoAt(input.minuteOffset);
  const itemType = input.role === "assistant" ? "assistant_message" : "user_message";
  const payload = JSON.stringify(
    itemType === "assistant_message"
      ? {
          id: input.turnItemId,
          threadId: input.threadId,
          runId: input.runId,
          nodeId: null,
          providerThreadId: "pi-thr",
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          type: "assistant_message",
          status: "completed",
          title: null,
          ordinal: input.ordinal,
          startedAt: timestamp,
          completedAt: timestamp,
          updatedAt: timestamp,
          messageId: input.messageId ?? `msg-${input.turnItemId}`,
          text: input.text,
          attachments: input.attachments,
          streaming: false,
        }
      : {
          id: input.turnItemId,
          threadId: input.threadId,
          runId: input.runId,
          nodeId: null,
          providerThreadId: "pi-thr",
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          inputIntent: "turn_start",
          status: "completed",
          title: null,
          ordinal: input.ordinal,
          startedAt: timestamp,
          completedAt: timestamp,
          updatedAt: timestamp,
          messageId: input.messageId ?? `msg-${input.turnItemId}`,
          text: input.text,
          attachments: input.attachments ?? [],
        },
  );
  return Effect.gen(function* () {
    yield* sql`
      INSERT OR IGNORE INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, provider_thread_id, status,
        requested_at, completed_at, payload_json, provider_instance_id
      ) VALUES (
        ${input.runId}, ${input.threadId}, ${input.ordinal}, 'pi', 'pi-thr',
        ${input.runStatus ?? "completed"}, ${timestamp}, ${timestamp}, '{}', 'pi-default'
      )
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
        parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
      ) VALUES (
        ${input.turnItemId}, ${input.threadId}, ${input.runId}, NULL, 'pi-thr', NULL,
        NULL, ${input.ordinal}, ${itemType}, 'completed', ${timestamp}, ${payload}, 0
      )
    `;
  });
}

const seedMultiSegmentFixture = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const chapters = yield* ChapterService.ChapterService;

  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES (${BOT_ID}, 'SageBot', 'forest', 'active', 1, 1, ${isoAt(0)}, ${isoAt(0)})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      (${CONV_MAIN}, 'main', ${BOT_ID}, NULL, 1, ${isoAt(0)}, ${isoAt(0)}),
      (${CONV_OTHER}, 'fork', ${BOT_ID}, NULL, 1, ${isoAt(0)}, ${isoAt(0)})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES
      (${BIND_1}, ${CONV_MAIN}, ${BOT_ID}, 'bot_main', 1, NULL, '/scratch', ${THREAD_1}, 'valid', 1, ${isoAt(0)}, ${isoAt(0)}),
      (${BIND_2}, ${CONV_MAIN}, ${BOT_ID}, 'bot_main', 2, ${PROJ_ALPHA}, '/alpha', ${THREAD_2}, 'valid', 1, ${isoAt(10)}, ${isoAt(10)}),
      (${BIND_3}, ${CONV_MAIN}, ${BOT_ID}, 'bot_main', 3, ${PROJ_BETA}, '/beta', ${THREAD_3}, 'valid', 1, ${isoAt(20)}, ${isoAt(20)}),
      (${BIND_WORKER}, ${CONV_MAIN}, ${BOT_ID}, 'ephemeral_worker', 1, NULL, '/scratch', ${THREAD_WORKER}, 'valid', 1, ${isoAt(15)}, ${isoAt(15)}),
      (${BIND_OTHER}, ${CONV_OTHER}, ${BOT_ID}, 'bot_fork', 1, NULL, '/scratch', ${THREAD_OTHER}, 'valid', 1, ${isoAt(5)}, ${isoAt(5)})
  `;
  yield* sql`
    INSERT INTO exodus_current_bindings (
      binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at
    ) VALUES (${BIND_3}, ${CONV_MAIN}, ${BOT_ID}, 'bot_main', NULL, 5, ${isoAt(20)})
  `;

  // Segment 1 (projectless, 10 turns at minutes 0..9 + 1 hidden rolled-back turn).
  for (let index = 0; index < 10; index++) {
    yield* seedTurnItem(sql, {
      threadId: THREAD_1,
      runId: `run-s1-${index}`,
      turnItemId: `item-s1-${index}`,
      ordinal: index + 1,
      text:
        index === 2
          ? "Early obsidian monolith design clue discussed before any workspace"
          : `Segment one turn ${index}`,
      minuteOffset: index,
      role: index % 2 === 0 ? "user" : "assistant",
    });
  }
  yield* seedTurnItem(sql, {
    threadId: THREAD_1,
    runId: "run-s1-rb",
    runStatus: "rolled_back",
    turnItemId: "item-s1-rolled-back",
    ordinal: 99,
    text: "obsidian monolith hidden rolled back entry",
    minuteOffset: 9,
  });

  // Ephemeral worker item referencing conv-main thread must never enter Main timeline.
  yield* seedTurnItem(sql, {
    threadId: THREAD_WORKER,
    runId: "run-worker-1",
    turnItemId: "item-worker-1",
    ordinal: 1,
    text: "obsidian monolith inside worker isolation",
    minuteOffset: 15,
  });

  // Segment 2 (proj-alpha, 10 turns at minutes 10..19).
  for (let index = 0; index < 10; index++) {
    yield* seedTurnItem(sql, {
      threadId: THREAD_2,
      runId: `run-s2-${index}`,
      turnItemId: `item-s2-${index}`,
      ordinal: index + 1,
      text: `Segment two alpha work ${index}`,
      minuteOffset: 10 + index,
      role: index % 2 === 0 ? "user" : "assistant",
    });
  }

  // Segment 3 (proj-beta, 10 turns at minutes 20..29).
  for (let index = 0; index < 10; index++) {
    yield* seedTurnItem(sql, {
      threadId: THREAD_3,
      runId: `run-s3-${index}`,
      turnItemId: `item-s3-${index}`,
      ordinal: index + 1,
      text:
        index === 5
          ? "Comparing recent implementation against the obsidian monolith sketch"
          : `Segment three beta work ${index}`,
      minuteOffset: 20 + index,
      role: index % 2 === 0 ? "user" : "assistant",
    });
  }

  // Return to segment 1 (projectless binding reused at minutes 30..34, 5 more turns -> 35 total).
  for (let index = 0; index < 5; index++) {
    yield* seedTurnItem(sql, {
      threadId: THREAD_1,
      runId: `run-s1-ret-${index}`,
      turnItemId: `item-s1-ret-${index}`,
      ordinal: 200 + index,
      text: `Returned to personal space turn ${index}`,
      minuteOffset: 30 + index,
      role: index % 2 === 0 ? "user" : "assistant",
    });
  }

  // Another conversation's turn and anchor to test isolation.
  yield* seedTurnItem(sql, {
    threadId: THREAD_OTHER,
    runId: "run-other-1",
    turnItemId: "item-other-1",
    ordinal: 1,
    text: "Other conversation private text",
    minuteOffset: 5,
  });

  const markEarly = yield* chapters.createUserMark({
    conversationId: CONV_MAIN,
    bindingId: BIND_1,
    turnItemId: TurnItemId.make("item-s1-2"),
    title: "Obsidian checkpoint",
  });
  const markSwitchAlpha = yield* chapters.recordProjectSwitch({
    conversationId: CONV_MAIN,
    bindingId: BIND_2,
    projectId: PROJ_ALPHA,
    previousProjectId: null,
    projectName: "Alpha",
    turnItemId: TurnItemId.make("item-s2-0"),
  });
  const markDeleted = yield* chapters.createUserMark({
    conversationId: CONV_MAIN,
    bindingId: BIND_2,
    turnItemId: TurnItemId.make("item-s2-3"),
    title: "Temporary note",
  });
  yield* chapters.deleteUserMark({
    anchorId: markDeleted.anchor.anchorId,
    expectedVersion: markDeleted.anchor.version,
  });
  yield* ChapterStore.insertCompactionRecordInTx(sql, {
    compactionId: CompactionId.make("compact-s2"),
    conversationId: CONV_MAIN,
    bindingId: BIND_2,
    threadId: THREAD_2,
    settledRunId: null,
    providerThreadId: "pi-thr" as never,
    sessionFile: null,
    piEntryId: "entry-15",
    firstKeptEntryId: null,
    summaryText: "Alpha summary",
    coveredRunOrdinalFrom: 1,
    coveredRunOrdinalTo: 10,
    constituentSources: [
      {
        sourceId: SourceId.make("src-1"),
        revision: Revision.make(1),
      },
    ],
    beforeTokenCount: 5000,
    afterTokenCount: 1200,
    createdAt: isoAt(15),
  });
  yield* chapters.recordCompactionHint({
    conversationId: CONV_MAIN,
    compactionId: CompactionId.make("compact-s2"),
    turnItemId: TurnItemId.make("item-s2-5"),
  });
  const markOtherConv = yield* chapters.createUserMark({
    conversationId: CONV_OTHER,
    bindingId: BIND_OTHER,
    turnItemId: TurnItemId.make("item-other-1"),
    title: "Other conversation mark",
  });

  return {
    sql,
    earlyAnchorId: markEarly.anchor.anchorId,
    switchAlphaAnchorId: markSwitchAlpha.anchor.anchorId,
    deletedAnchorId: markDeleted.anchor.anchorId,
    otherConvAnchorId: markOtherConv.anchor.anchorId,
  };
});

function scopeLayerForTest(scopes: ReadonlyArray<AuthEnvironmentScope>) {
  return Layer.succeed(RpcScopeAuthorization)((effect, { rpc }) => {
    const required = Object.values(EXODUS_TIMELINE_QUERY_METHODS).includes(
      rpc._tag as (typeof EXODUS_TIMELINE_QUERY_METHODS)[keyof typeof EXODUS_TIMELINE_QUERY_METHODS],
    )
      ? AuthOrchestrationReadScope
      : null;
    if (required !== null && !scopes.includes(required)) {
      return Effect.fail({
        _tag: "EnvironmentAuthorizationError",
        message: "Missing required orchestration.read scope",
        requiredScope: required,
      } as never);
    }
    return effect;
  });
}

describe("Exodus cross-binding timeline queries", () => {
  it.effect("keeps accepted and provider-observed locations scoped to the historical binding", () =>
    Effect.gen(function* () {
      const { sql } = yield* seedMultiSegmentFixture;
      const query = yield* TimelineQuery.TimelineQuery;
      const read = () =>
        query.windowAround({
          conversationId: CONV_MAIN,
          bindingId: BIND_2,
          turnItemId: TurnItemId.make("item-s2-2"),
          beforeCount: 0,
          afterCount: 0,
        });
      expect((yield* read()).items[0]?.runLocation).toEqual({ acceptedCwd: null });
      yield* sql`
        INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id)
        VALUES ('historical', json_object(
          'snapshotId', 'historical', 'bindingId', ${BIND_2}, 'bindingGeneration', 2,
          't3ThreadId', ${THREAD_2}, 'projectId', ${PROJ_ALPHA},
          'workspaceIdentity', json_object('cwd', '/alpha/worktree')
        ), 'run-s2-2')
      `;
      expect((yield* read()).items[0]?.runLocation).toEqual({ acceptedCwd: "/alpha/worktree" });
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = json_set(
        payload_json, '$.executionLocation', json_object('host', 'pi-test', 'cwd', '/actual')
      ) WHERE run_id = 'run-s2-2'`;
      expect((yield* read()).items[0]?.runLocation).toEqual({
        acceptedCwd: "/alpha/worktree",
        started: { host: "pi-test", cwd: "/actual" },
      });
      yield* sql`UPDATE exodus_execution_snapshots SET snapshot_json =
        json_set(snapshot_json, '$.bindingGeneration', 1) WHERE run_id = 'run-s2-2'`;
      expect((yield* read()).items[0]?.runLocation).toEqual({ acceptedCwd: null });
    }).pipe(Effect.provide(Layer.fresh(baseLayers))),
  );

  it.effect(
    "carries closure evidence for historical user turns, never for a merely submitted item",
    () =>
      Effect.gen(function* () {
        const { sql } = yield* seedMultiSegmentFixture;
        const query = yield* TimelineQuery.TimelineQuery;
        const group = ExodusTimelineRpcGroup.middleware(RpcScopeAuthorization);
        const handlers = group.toLayer(TimelineQuery.makeTimelineRpcHandlers(query));
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(Layer.merge(handlers, scopeLayerForTest([AuthOrchestrationReadScope]))),
        );
        const read = () =>
          client[EXODUS_TIMELINE_QUERY_METHODS.windowAround]({
            conversationId: CONV_MAIN,
            bindingId: BIND_1,
            turnItemId: TurnItemId.make("item-s1-2"),
            beforeCount: 0,
            afterCount: 0,
          });
        const first = yield* read();
        expect(first.items[0]).not.toHaveProperty("runLocation");
        expect(first.items[0]).toMatchObject({
          runId: "run-s1-2",
          threadId: THREAD_1,
          userRunCompleted: true,
          item: { type: "user_message", status: "completed" },
        });
        yield* sql`UPDATE orchestration_v2_projection_runs SET completed_at = NULL WHERE run_id = 'run-s1-2'`;
        expect((yield* read()).items[0]).not.toHaveProperty("userRunCompleted");
        yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'running' WHERE run_id = 'run-s1-2'`;
        const running = yield* read();
        expect(running.items[0]?.item.status).toBe("completed");
        expect(running.items[0]).not.toHaveProperty("userRunCompleted");
        yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'failed', completed_at = ${isoAt(3)} WHERE run_id = 'run-s1-2'`;
        expect((yield* read()).items[0]).not.toHaveProperty("userRunCompleted");
      }).pipe(Effect.provide(Layer.fresh(baseLayers))),
  );

  it.effect("projects only a scoped, complete Bot batch receipt through the timeline RPC", () =>
    Effect.gen(function* () {
      const fixture = yield* seedMultiSegmentFixture;
      const query = yield* TimelineQuery.TimelineQuery;
      const origin = "msg-item-s1-2";
      const source = `main-message:${origin}`;
      yield* fixture.sql`
        UPDATE exodus_current_bindings SET binding_id = ${BIND_1}
        WHERE conversation_id = ${CONV_MAIN}
      `;
      yield* fixture.sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json, provider_instance_id
        ) VALUES (${THREAD_1}, ${PROJ_ALPHA}, 'Fixture', 'pi', 'full-access', 'default',
          ${isoAt(0)}, ${isoAt(2)}, '{}', 'pi')
      `;
      yield* fixture.sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (${origin}, ${THREAD_1}, 'user', 0, ${isoAt(2)}, ${isoAt(2)}, '{"createdBy":"user"}')
      `;
      yield* fixture.sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, revision, digest, publication_status, created_at
        ) VALUES (${source}, 'bot_private', ${BOT_ID}, 'thread_message', ${THREAD_1},
          ${origin}, 'user', 1, 'proof-of-human', 'committed', ${isoAt(2)})
      `;
      yield* fixture.sql`
        INSERT INTO exodus_bot_batches (
          batch_request_id, initiator_kind, initiator_bot_id, initiator_binding_id,
          source_ref, created_at, updated_at
        ) VALUES
          ('batch-timeline-valid', 'bot', ${BOT_ID}, ${BIND_1}, ${source}, ${isoAt(3)}, ${isoAt(3)}),
          ('batch-timeline-bad', 'bot', ${BOT_ID}, ${BIND_1}, ${source}, ${isoAt(3)}, ${isoAt(3)}),
          ('batch-timeline-too-big', 'bot', ${BOT_ID}, ${BIND_1}, ${source}, ${isoAt(3)}, ${isoAt(3)})
      `;
      const multibyte = JSON.stringify({ name: "字".repeat(22_000) });
      yield* fixture.sql`
        INSERT INTO exodus_bot_batch_items (
          batch_request_id, item_key, item_index, item_digest, item_payload_json, status,
          bot_id, error_code, error_message, created_at, updated_at
        ) VALUES
          ('batch-timeline-valid', 'success', 0, 'ok', '{"name":"SageBot"}', 'succeeded',
            ${BOT_ID}, NULL, NULL, ${isoAt(3)}, ${isoAt(3)}),
          ('batch-timeline-valid', 'failure', 1, 'invalid', '{"name":""}', 'failed',
            NULL, 'invalid_input', 'Missing name', ${isoAt(3)}, ${isoAt(3)}),
          ('batch-timeline-bad', 'malformed', 0, 'malformed', '{"unrelated":true}', 'failed',
            NULL, 'invalid_input', 'Missing name', ${isoAt(3)}, ${isoAt(3)}),
          ('batch-timeline-too-big', 'large', 0, 'large', ${multibyte}, 'failed',
            NULL, 'invalid_input', 'Input unavailable', ${isoAt(3)}, ${isoAt(3)})
      `;

      const request = { conversationId: CONV_MAIN, anchorId: AnchorId.make(fixture.earlyAnchorId) };
      const group = ExodusTimelineRpcGroup.middleware(RpcScopeAuthorization);
      const handlers = group.toLayer(TimelineQuery.makeTimelineRpcHandlers(query));
      const denied = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, scopeLayerForTest([]))),
      );
      const error = yield* Effect.flip(denied[EXODUS_TIMELINE_QUERY_METHODS.windowAround](request));
      expect(error._tag).toBe("EnvironmentAuthorizationError");

      const allowed = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, scopeLayerForTest([AuthOrchestrationReadScope]))),
      );
      const read = allowed[EXODUS_TIMELINE_QUERY_METHODS.windowAround];
      const visible = yield* read(request);
      const standalone = yield* query
        .windowAround(request)
        .pipe(Effect.updateContext<never, never>(Context.omit(SqlClient.SqlClient)));
      expect(standalone).toEqual(visible);
      expect(visible.items.find((row) => row.messageId === origin)?.sourceRef).toEqual({
        sourceId: source,
        revision: 1,
      });
      expect(visible.items.flatMap((row) => row.botBatchResults ?? [])).toEqual([
        expect.objectContaining({
          batchRequestId: "batch-timeline-valid",
          status: "partial_failure",
          items: [
            expect.objectContaining({ bot: { avatar: null }, botId: BOT_ID, name: "SageBot" }),
            expect.objectContaining({
              status: "failed",
              error: { code: "invalid_input", message: "Missing name" },
            }),
          ],
        }),
      ]);

      const other = yield* read({
        conversationId: CONV_OTHER,
        anchorId: AnchorId.make(fixture.otherConvAnchorId),
      });
      expect(other.items.flatMap((row) => row.botBatchResults ?? [])).toEqual([]);
      yield* fixture.sql`
        UPDATE exodus_current_bindings SET binding_id = ${BIND_3}
        WHERE conversation_id = ${CONV_MAIN}
      `;
      const rebound = yield* read(request);
      expect(rebound.items.flatMap((row) => row.botBatchResults ?? [])).toEqual([]);
    }).pipe(Effect.provide(baseLayers)),
  );

  it.effect(
    "replays the Room delivery's claimed attachments and native cards subject to live membership",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const timeline = yield* TimelineQuery.TimelineQuery;
        const {
          result: { bot },
        } = yield* createBotInTx({ name: "Room author", identityColor: "blue" }, undefined);
        const {
          result: { room },
        } = yield* createRoomInTx({
          name: "Room content",
          coordinatorBotId: bot.botId,
          memberBotIds: [],
        });
        const binding = BindingId.make("binding-room-content");
        const threadId = ThreadId.make("thread-room-content");
        const runId = "run-room-content";
        const roomMessageId = RoomMessage.fields.messageId.make("room-content-message");
        const botMessageId = RoomMessage.fields.messageId.make("room-content-reply");
        const nativeMessageId = "room-delivery:command";
        const claimed = {
          type: "file",
          id: "claimed-file",
          name: "report.txt",
          mimeType: "text/plain",
          sizeBytes: 8,
        } as const;
        const uploaded = { ...claimed, id: "upload-file" };
        const assistant = {
          type: "image",
          id: "assistant-chart",
          name: "chart.png",
          mimeType: "image/png",
          sizeBytes: 24,
        } as const;
        yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (${binding}, ${room.conversationId}, ${bot.botId}, 'room_member', 1, '/room', ${threadId}, 'valid', 1, ${isoAt(0)}, ${isoAt(0)})
      `;
        yield* seedTurnItem(sql, {
          threadId,
          runId,
          turnItemId: "room-native-user",
          messageId: nativeMessageId,
          ordinal: 1,
          text: "",
          attachments: [claimed],
          minuteOffset: 0,
        });
        yield* seedTurnItem(sql, {
          threadId,
          runId,
          turnItemId: "room-native-bot",
          ordinal: 2,
          text: "",
          attachments: [assistant],
          minuteOffset: 1,
          role: "assistant",
        });
        for (const [offset, fields] of [
          {
            type: "dynamic_tool",
            toolName: "exodus_ui",
            input: {},
            output: { viewId: "view-room" },
          },
          {
            type: "dynamic_tool",
            toolName: "html_render",
            input: {},
            output: {
              htmlRender: { attachmentId: "room-html", title: "Room preview", height: 240 },
            },
          },
          {
            type: "secret_request",
            label: "Test secret",
            reason: "Room test",
            secretStatus: "pending",
          },
          { type: "link_request", reason: "Room test", linkStatus: "pending" },
        ].entries()) {
          const itemId = `room-item-${offset}`;
          yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json, inline_work_output
          ) VALUES (${itemId}, ${threadId}, ${runId}, ${offset + 3}, ${fields.type}, 'completed', ${isoAt(offset)}, ${JSON.stringify(
            {
              id: itemId,
              threadId,
              runId,
              ordinal: offset + 3,
              status: "completed",
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              title: null,
              startedAt: isoAt(offset),
              completedAt: isoAt(offset),
              updatedAt: isoAt(offset),
              ...fields,
            },
          )}, 0)
        `;
        }
        for (const [id, author, seq] of [
          [roomMessageId, "user", 1],
          [botMessageId, "bot", 2],
        ] as const) {
          const authorBot = author === "bot" ? bot.botId : null;
          const sourceId = SourceId.make(id);
          yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at
          ) VALUES (${sourceId}, 'room', ${room.roomId}, 'room_message', ${room.roomId}, ${id},
            ${author}, ${authorBot}, 1, 'digest', 'committed', ${isoAt(0)})
        `;
          yield* sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id, revision, publication_status,
            mentions_json, body_text, native_thread_id, native_run_id, native_message_id, created_at, updated_at
          ) VALUES (${id}, ${room.roomId}, ${seq}, ${author}, ${authorBot}, ${sourceId}, 1, 'committed',
            '[]', '', ${authorBot ? threadId : null}, ${authorBot ? runId : null},
            ${authorBot ? "msg-room-native-bot" : null}, ${isoAt(0)}, ${isoAt(0)})
        `;
        }
        yield* sql`
        INSERT INTO exodus_recipient_deliveries (
          delivery_id, room_id, message_id, message_revision, recipient_bot_id, binding_id, binding_generation,
          command_id, status, frozen_input_json, native_thread_id, native_run_id, version, created_at, updated_at
        ) VALUES ('room-content-delivery', ${room.roomId}, ${roomMessageId}, 1, ${bot.botId}, ${binding}, 1,
          ${nativeMessageId}, 'native_accepted', ${JSON.stringify({ inputs: { attachments: [uploaded] } })},
          ${threadId}, ${runId}, 1, ${isoAt(0)}, ${isoAt(0)})
      `;
        const user = yield* timeline.windowAround({
          conversationId: room.conversationId,
          roomMessageId,
        });
        expect(user.roomAttachments).toEqual([claimed]);
        expect(user.roomAttachmentsReady).toBe(true);
        expect(user.items.map(({ item }) => item.type)).toEqual([
          "dynamic_tool",
          "dynamic_tool",
          "secret_request",
          "link_request",
        ]);
        expect(
          user.items.every((row) => row.threadId === threadId && row.bindingId === binding),
        ).toBe(true);
        const reply = yield* timeline.windowAround({
          conversationId: room.conversationId,
          roomMessageId: botMessageId,
        });
        expect(reply.items.map(({ item }) => item)).toMatchObject([
          { type: "assistant_message", attachments: [assistant] },
        ]);

        yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'access revoked' WHERE binding_id = ${binding}`;
        const revoked = yield* timeline.windowAround({
          conversationId: room.conversationId,
          roomMessageId,
        });
        expect(revoked.items).toEqual([]);
        expect(revoked.roomAttachmentsReady).toBe(false);
        expect(
          yield* Effect.flip(timeline.windowAround({ conversationId: CONV_MAIN, roomMessageId })),
        ).toMatchObject({ _tag: "conversation_not_found" });
      }).pipe(Effect.provide(baseLayers)),
  );
  it.effect("blocks private timelines as soon as the deletion barrier commits", () =>
    Effect.gen(function* () {
      yield* seedMultiSegmentFixture;
      const sql = yield* SqlClient.SqlClient;
      const query = yield* TimelineQuery.TimelineQuery;
      const { result: successor } = yield* createBotInTx(
        { name: "Room coordinator", identityColor: "blue" },
        undefined,
      );
      const {
        result: { room },
      } = yield* createRoomInTx({
        name: "Shared timeline",
        coordinatorBotId: successor.bot.botId,
        memberBotIds: [BOT_ID],
      });
      const roomBinding = BindingId.make("binding-shared-timeline");
      const roomThread = ThreadId.make("thread-shared-timeline");
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status,
          version, created_at, updated_at
        ) VALUES (
          ${roomBinding}, ${room.conversationId}, ${BOT_ID}, 'room_member', 1, '/room',
          ${roomThread}, 'valid', 1, ${isoAt(0)}, ${isoAt(0)}
        )
      `;
      yield* seedTurnItem(sql, {
        threadId: roomThread,
        runId: "run-shared-timeline",
        turnItemId: "item-shared-timeline",
        ordinal: 1,
        text: "Shared timeline archive marker",
        minuteOffset: 5,
      });
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES (
          'room-msg:shared-archive-1', 'room', ${room.roomId}, 'room_message', ${room.roomId},
          'msg-shared-archive-1', 'user', NULL, 1, 'digest-shared', 'committed', ${isoAt(5)}
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_messages (
          message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
          publication_status, reply_to_message_id, mentions_json, body_text, created_at, updated_at
        ) VALUES (
          'msg-shared-archive-1', ${room.roomId}, 1, 'user', NULL, 'room-msg:shared-archive-1', 1,
          'committed', NULL, '[]', 'Shared timeline archive marker', ${isoAt(5)}, ${isoAt(5)}
        )
      `;
      yield* sql`
        UPDATE exodus_bots SET lifecycle = 'archived', is_main = 0 WHERE bot_id = ${BOT_ID}
      `;

      const privateTimelines = [
        {
          conversationId: CONV_MAIN,
          bindingId: BIND_1,
          turnItemId: TurnItemId.make("item-s1-2"),
          text: "obsidian monolith",
        },
        {
          conversationId: CONV_OTHER,
          bindingId: BIND_OTHER,
          turnItemId: TurnItemId.make("item-other-1"),
          text: "private text",
        },
      ];
      const readHistory = ({
        conversationId,
        bindingId,
        turnItemId,
        text,
      }: (typeof privateTimelines)[number]) =>
        [
          query.readRuler({ conversationId }),
          query.windowAround({
            conversationId,
            bindingId,
            turnItemId,
            beforeCount: 0,
            afterCount: 0,
          }),
          query.searchHistory({ conversationId, query: text }),
        ] as const;
      for (const target of privateTimelines) {
        const [ruler, window, search] = yield* Effect.all(readHistory(target));
        expect(ruler.totalVisibleTurns).toBeGreaterThan(0);
        expect(window.items[0]?.turnItemId).toBe(target.turnItemId);
        expect(search.hits.map((hit) => hit.turnItemId)).toContain(target.turnItemId);
      }

      const { result } = yield* establishDeletionBarrierInTx({ botId: BOT_ID });
      expect(result.steps.every(({ status }) => status === "pending")).toBe(true);
      for (const target of privateTimelines) {
        const [ruler, window, search] = readHistory(target);
        const errors = yield* Effect.all([
          Effect.flip(ruler),
          Effect.flip(window),
          Effect.flip(search),
        ]);
        expect(errors).toEqual(
          Array.from({ length: 3 }, () => ({
            _tag: "conversation_not_found",
            conversationId: target.conversationId,
          })),
        );
      }
      const [roomRuler, roomWindow, roomSearch] = yield* Effect.all(
        readHistory({
          conversationId: room.conversationId,
          bindingId: roomBinding,
          turnItemId: TurnItemId.make("item-shared-timeline"),
          text: "archive marker",
        }),
      );
      expect(roomRuler.totalVisibleTurns).toBe(1);
      expect(roomWindow.items[0]?.turnItemId).toBe("item-shared-timeline");
      expect(roomSearch.hits).toHaveLength(1);
      expect(roomSearch.hits[0]?.roomSeq).toBe(1);
      expect(roomSearch.hits[0]?.sourceRef).toEqual({
        sourceId: SourceId.make("room-msg:shared-archive-1"),
        revision: Revision.make(1),
      });
    }).pipe(Effect.provide(Layer.fresh(baseLayers))),
  );

  it.effect(
    "builds proportional ruler buckets, jumps & pages across 3+ bindings in chronological order on a single read-only tx without mutating active bindings",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedMultiSegmentFixture;
        const query = yield* TimelineQuery.TimelineQuery;
        const { queries, trace } = traceSqlRouting();

        // 1. Read proportional ruler over ALL 35 visible turns across all segments.
        const ruler = yield* query
          .readRuler({ conversationId: CONV_MAIN, bucketCount: 7 })
          .pipe(trace);
        expect(ruler.totalVisibleTurns).toBe(35);
        expect(ruler.buckets).toHaveLength(7);
        expect(ruler.buckets.reduce((sum, bucket) => sum + bucket.turnCount, 0)).toBe(35);
        expect(ruler.buckets[0]?.startOffset).toBe(0);
        expect(ruler.buckets[6]?.endOffset).toBe(1);
        expect(ruler.anchors.some((anchor) => anchor.anchorId === fixture.earlyAnchorId)).toBe(
          true,
        );
        expect(ruler.anchors.some((anchor) => anchor.anchorId === fixture.deletedAnchorId)).toBe(
          false,
        );
        expect(ruler.buckets.some((bucket) => bucket.projectIds.includes(PROJ_ALPHA))).toBe(true);
        expect(ruler.buckets.some((bucket) => bucket.projectIds.includes(PROJ_BETA))).toBe(true);

        // 2. Load recent tail window, then jump directly to early segment 1 anchor in one tx.
        const tailWindow = yield* query
          .windowAround({
            conversationId: CONV_MAIN,
            bindingId: BIND_1,
            turnItemId: TurnItemId.make("item-s1-ret-4"),
            beforeCount: 9,
            afterCount: 0,
          })
          .pipe(trace);
        expect(tailWindow.items).toHaveLength(10);
        expect(tailWindow.items[0]?.turnItemId).toBe("item-s3-5");
        expect(tailWindow.items[0]?.bindingId).toBe(BIND_3);
        expect(tailWindow.items[9]?.turnItemId).toBe("item-s1-ret-4");
        expect(tailWindow.items[9]?.bindingId).toBe(BIND_1);
        expect(tailWindow.hasOlder).toBe(true);
        expect(tailWindow.hasNewer).toBe(false);

        const earlyJump = yield* query
          .windowAround({
            conversationId: CONV_MAIN,
            anchorId: fixture.earlyAnchorId,
            beforeCount: 2,
            afterCount: 4,
          })
          .pipe(trace);
        expect(earlyJump.anchor?.anchorId).toBe(fixture.earlyAnchorId);
        expect(earlyJump.targetDisplayOrder).toBe(2);
        expect(earlyJump.items.map((item) => item.turnItemId)).toEqual([
          "item-s1-0",
          "item-s1-1",
          "item-s1-2",
          "item-s1-3",
          "item-s1-4",
          "item-s1-5",
          "item-s1-6",
        ]);
        expect(earlyJump.hasOlder).toBe(false);
        expect(earlyJump.hasNewer).toBe(true);
        expect(earlyJump.newerCursor).not.toBeNull();

        // 3. Page forward across ALL segment boundaries and verify full 35-turn chronological traversal.
        const collected: Array<string> = earlyJump.items.map((item) => item.turnItemId);
        let nextCursor = earlyJump.newerCursor;
        while (nextCursor !== null) {
          const page = yield* query
            .windowAround({
              conversationId: CONV_MAIN,
              cursor: nextCursor,
              direction: "newer",
              limit: 8,
            })
            .pipe(trace);
          collected.push(...page.items.map((item) => item.turnItemId));
          nextCursor = page.newerCursor;
        }
        expect(collected).toHaveLength(35);
        expect(collected[0]).toBe("item-s1-0");
        expect(collected[10]).toBe("item-s2-0");
        expect(collected[20]).toBe("item-s3-0");
        expect(collected[30]).toBe("item-s1-ret-0");
        expect(collected[34]).toBe("item-s1-ret-4");

        // Page older from returned segment 1 back into segment 3 seamlessly.
        const pageBack = yield* query
          .windowAround({
            conversationId: CONV_MAIN,
            cursor: tailWindow.olderCursor!,
            direction: "older",
            limit: 6,
          })
          .pipe(trace);
        expect(pageBack.items[pageBack.items.length - 1]?.turnItemId).toBe("item-s3-4");

        // 4. Verify reader connection routing and zero mutation of exodus_current_bindings.
        expect(queries.length).toBeGreaterThan(0);
        for (const q of queries) {
          const upper = q.query.trim().toUpperCase();
          expect(/\b(INSERT|UPDATE|DELETE)\b/.test(upper)).toBe(false);
          if (upper.startsWith("SELECT")) {
            expect(q.connection).toBe("reader");
          }
        }
        const [currentBinding] = yield* fixture.sql<{
          readonly binding_id: string;
          readonly version: number;
        }>`
          SELECT binding_id, version FROM exodus_current_bindings
          WHERE conversation_id = ${CONV_MAIN}
        `;
        expect(currentBinding).toEqual({ binding_id: BIND_3, version: 5 });
      }).pipe(Effect.provide(baseLayers)),
  );

  it.effect(
    "performs deterministic zero-LLM early history search and enforces cross-conversation, tombstone, and RPC scope isolation",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedMultiSegmentFixture;
        const query = yield* TimelineQuery.TimelineQuery;

        // Zero-LLM search hits segment 1 and segment 3 while excluding rolled-back runs and worker bindings.
        const page1 = yield* query.searchHistory({
          conversationId: CONV_MAIN,
          query: "obsidian monolith",
          limit: 1,
          order: "chronological",
        });
        expect(page1.totalHits).toBe(2);
        expect(page1.hasMore).toBe(true);
        expect(page1.hits[0]?.turnItemId).toBe("item-s1-2");
        expect(page1.hits[0]?.anchorId).toBe(fixture.earlyAnchorId);

        const matchCursor = yield* query.windowAround({
          conversationId: CONV_MAIN,
          bindingId: page1.hits[0]!.bindingId,
          turnItemId: page1.hits[0]!.turnItemId,
          beforeCount: 0,
          afterCount: 1,
        });
        const page2 = yield* query.searchHistory({
          conversationId: CONV_MAIN,
          query: "obsidian monolith",
          limit: 5,
          cursor: matchCursor.olderCursor,
        });
        expect(page2.hits.some((hit) => hit.turnItemId === "item-s3-5")).toBe(true);
        expect(page2.hits.some((hit) => hit.turnItemId === "item-s1-rolled-back")).toBe(false);
        expect(page2.hits.some((hit) => hit.turnItemId === "item-worker-1")).toBe(false);

        // Segment bindingId and from/to time bounds filter hits deterministically.
        const seg1Filtered = yield* query.searchHistory({
          conversationId: CONV_MAIN,
          query: "obsidian monolith",
          bindingId: BIND_1,
          from: isoAt(0) as never,
          to: isoAt(5) as never,
        });
        expect(seg1Filtered.totalHits).toBe(1);
        expect(seg1Filtered.hits[0]?.turnItemId).toBe("item-s1-2");
        expect(seg1Filtered.hits[0]?.sourceRef).toBeNull();

        const seg3WindowFiltered = yield* query.searchHistory({
          conversationId: CONV_MAIN,
          query: "obsidian monolith",
          from: isoAt(20) as never,
          to: isoAt(30) as never,
        });
        expect(seg3WindowFiltered.totalHits).toBe(1);
        expect(seg3WindowFiltered.hits[0]?.turnItemId).toBe("item-s3-5");

        // Strict timestamp validation rejects invalid single bounds, sub-millisecond bounds, and reversed ranges.
        for (const badBounds of [
          { from: "not-a-date" as never },
          { to: "2026-02-30T10:00:00.000Z" as never },
          { from: "12345" as never },
          { from: "2026-01-01T00:00:00.0009Z" as never },
          {
            from: "2026-01-01T00:00:00.0009Z" as never,
            to: "2026-01-01T00:00:00.0001Z" as never,
          },
          { from: isoAt(30) as never, to: isoAt(10) as never },
        ]) {
          const rangeErr = yield* Effect.flip(
            query.searchHistory({
              conversationId: CONV_MAIN,
              query: "obsidian monolith",
              ...badBounds,
            }),
          );
          expect(rangeErr).toEqual({
            _tag: "invalid_timeline_cursor",
            conversationId: CONV_MAIN,
          });
        }

        // Cross-conversation anchor rejection.
        const crossAnchorErr = yield* Effect.flip(
          query.windowAround({
            conversationId: CONV_MAIN,
            anchorId: fixture.otherConvAnchorId,
          }),
        );
        expect(crossAnchorErr).toEqual({
          _tag: "anchor_not_found",
          conversationId: CONV_MAIN,
          anchorId: fixture.otherConvAnchorId,
        });

        // Soft-deleted anchor rejection.
        const deletedErr = yield* Effect.flip(
          query.windowAround({
            conversationId: CONV_MAIN,
            anchorId: fixture.deletedAnchorId,
          }),
        );
        expect(deletedErr).toEqual({
          _tag: "anchor_not_found",
          conversationId: CONV_MAIN,
          anchorId: fixture.deletedAnchorId,
        });

        // RPC authorization and schema round-trip over ExodusTimelineRpcGroup.
        const rpcGroup = ExodusTimelineRpcGroup.middleware(RpcScopeAuthorization);
        const rpcHandlersLayer = rpcGroup.toLayer(TimelineQuery.makeTimelineRpcHandlers(query));
        const deniedClient = yield* RpcTest.makeClient(rpcGroup).pipe(
          Effect.provide(Layer.merge(rpcHandlersLayer, scopeLayerForTest([]))),
        );
        const deniedErr = yield* Effect.flip(
          deniedClient[EXODUS_TIMELINE_QUERY_METHODS.ruler]({ conversationId: CONV_MAIN }),
        );
        expect(deniedErr._tag).toBe("EnvironmentAuthorizationError");

        const authorizedClient = yield* RpcTest.makeClient(rpcGroup).pipe(
          Effect.provide(
            Layer.merge(rpcHandlersLayer, scopeLayerForTest([AuthOrchestrationReadScope])),
          ),
        );
        const rpcRuler = yield* authorizedClient[EXODUS_TIMELINE_QUERY_METHODS.ruler]({
          conversationId: CONV_MAIN,
          bucketCount: 5,
        });
        expect(rpcRuler.totalVisibleTurns).toBe(35);

        const rpcJump = yield* authorizedClient[EXODUS_TIMELINE_QUERY_METHODS.windowAround]({
          conversationId: CONV_MAIN,
          anchorId: AnchorId.make(fixture.switchAlphaAnchorId),
          beforeCount: 1,
          afterCount: 1,
        });
        expect(rpcJump.targetDisplayOrder).toBe(10);
      }).pipe(Effect.provide(baseLayers)),
  );

  it.effect(
    "projects fork cut-point and worker dispatch L1 anchors into ruler and windowAround without changing current bindings",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const query = yield* TimelineQuery.TimelineQuery;
        const fixture = yield* seedMultiSegmentFixture;

        const forkConvId = ConversationId.make("conv-timeline-fork-1");
        const forkBindId = BindingId.make("bind-timeline-fork-1");
        const forkThreadId = ThreadId.make("thread-timeline-fork-1");
        yield* sql`
          INSERT INTO exodus_conversations (
            conversation_id, kind, bot_id, room_id, version, created_at, updated_at
          ) VALUES (${forkConvId}, 'fork', ${BOT_ID}, NULL, 1, ${isoAt(18)}, ${isoAt(18)})
        `;
        yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id,
            cwd, thread_id, status, version, created_at, updated_at
          ) VALUES (
            ${forkBindId}, ${forkConvId}, ${BOT_ID}, 'bot_fork', 1, ${PROJ_ALPHA},
            '/tmp/proj-alpha', ${forkThreadId}, 'valid', 1, ${isoAt(18)}, ${isoAt(18)}
          )
        `;
        yield* sql`
          INSERT INTO exodus_forks (
            fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id,
            origin_thread_id, origin_cut_run_id, origin_turn_item_id, origin_display_order,
            mode, project_id, binding_id, title, status, failure_reason, version,
            created_at, updated_at
          ) VALUES (
            ${forkConvId}, ${BOT_ID}, ${CONV_MAIN}, ${BIND_2},
            ${THREAD_2}, 'run-s2-2', 'item-s2-2', 12,
            'native_fork', ${PROJ_ALPHA}, ${forkBindId}, 'Fork Parser Hypothesis', 'active', NULL, 1,
            ${isoAt(18)}, ${isoAt(18)}
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, title, goal, completion_condition,
            origin_conversation_id, origin_binding_id, origin_message_id,
            origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
            responsible_bot_id, project_id, status, waiting_reason, current_attempt_id,
            result_source_id, result_source_revision, artifacts_json, version,
            created_at, updated_at
          ) VALUES (
            'work-timeline-1', 'Audit schema indexes', 'Verify migration triggers', 'All checks pass',
            ${CONV_MAIN}, ${BIND_3}, 'msg-item-s3-4',
            'bot', ${BOT_ID}, '{"kind":"bot_private","botId":"bot-timeline"}',
            ${BOT_ID}, ${PROJ_BETA}, 'waiting', 'user_decision', NULL,
            NULL, NULL, '[]', 2, ${isoAt(29)}, ${isoAt(29)}
          )
        `;

        const beforeBindings = yield* sql`
          SELECT binding_id, conversation_id, version
          FROM exodus_current_bindings
          ORDER BY conversation_id, binding_kind
        `;

        const { queries, trace } = traceSqlRouting();
        const ruler = yield* query
          .readRuler({ conversationId: CONV_MAIN, bucketCount: 6 })
          .pipe(trace);
        expect(queries.length).toBeGreaterThan(0);
        expect(queries.every((entry) => entry.connection === "reader")).toBe(true);

        const forkAnchor = ruler.anchors.find((anchor) => anchor.kind === "fork_cut_point");
        expect(forkAnchor).toMatchObject({
          anchorId: "fork-cut:conv-timeline-fork-1",
          kind: "fork_cut_point",
          forkConversationId: forkConvId,
          forkBindingId: forkBindId,
          originCutRunId: "run-s2-2",
          displayOrder: 12,
          title: "Fork Parser Hypothesis",
        });

        const workerAnchor = ruler.anchors.find((anchor) => anchor.kind === "worker_dispatch");
        expect(workerAnchor).toMatchObject({
          anchorId: "worker-dispatch:work-timeline-1",
          kind: "worker_dispatch",
          workItemId: "work-timeline-1",
          workStatus: "waiting",
          waitingReason: "user_decision",
          turnItemId: "item-s3-4",
          displayOrder: 24,
          title: "Audit schema indexes",
        });

        const jumpedFork = yield* query.windowAround({
          conversationId: CONV_MAIN,
          anchorId: AnchorId.make("fork-cut:conv-timeline-fork-1"),
          beforeCount: 1,
          afterCount: 1,
        });
        expect(jumpedFork.anchor?.kind).toBe("fork_cut_point");
        expect(jumpedFork.targetDisplayOrder).toBe(12);
        expect(
          jumpedFork.anchorsInWindow.some((a) => a.anchorId === "fork-cut:conv-timeline-fork-1"),
        ).toBe(true);

        const jumpedWorker = yield* query.windowAround({
          conversationId: CONV_MAIN,
          anchorId: AnchorId.make("worker-dispatch:work-timeline-1"),
          beforeCount: 1,
          afterCount: 1,
        });
        expect(jumpedWorker.anchor?.kind).toBe("worker_dispatch");
        expect(jumpedWorker.targetDisplayOrder).toBe(24);
        expect(
          jumpedWorker.anchorsInWindow.some(
            (a) => a.anchorId === "worker-dispatch:work-timeline-1",
          ),
        ).toBe(true);

        const afterBindings = yield* sql`
          SELECT binding_id, conversation_id, version
          FROM exodus_current_bindings
          ORDER BY conversation_id, binding_kind
        `;
        expect(afterBindings).toEqual(beforeBindings);
        void fixture;
      }).pipe(Effect.provide(baseLayers)),
  );

  it.effect(
    "resolves resumed turnless project_switch anchors to the resumed position rather than snapping to the binding's first historical entry",
    () =>
      Effect.gen(function* () {
        yield* seedMultiSegmentFixture;
        const sql = yield* SqlClient.SqlClient;
        const query = yield* TimelineQuery.TimelineQuery;

        // Resuming BIND_1 after BIND_3 with turns already present at displayOrder 30..34 (isoAt(30..34)).
        const resumedWithTurns = yield* ChapterService.recordProjectSwitchAnchorInTx(sql, {
          conversationId: CONV_MAIN,
          bindingId: BIND_1,
          projectId: null,
          previousProjectId: PROJ_BETA,
          anchoredAt: isoAt(30),
          pointerTransition: true,
        });
        expect(resumedWithTurns.anchor.turnItemId).toBeNull();

        // Resuming BIND_2 again at the very end with NO new turns on BIND_2 after isoAt(40).
        const resumedAtTail = yield* ChapterService.recordProjectSwitchAnchorInTx(sql, {
          conversationId: CONV_MAIN,
          bindingId: BIND_2,
          projectId: PROJ_ALPHA,
          previousProjectId: null,
          projectName: "Alpha",
          anchoredAt: isoAt(40),
          pointerTransition: true,
        });
        expect(resumedAtTail.anchor.turnItemId).toBeNull();
        expect(resumedAtTail.anchor.displayOrder).toBe(35);

        const ruler = yield* query.readRuler({ conversationId: CONV_MAIN, bucketCount: 7 });
        const rulerResumedWithTurns = ruler.anchors.find(
          (a) => a.anchorId === resumedWithTurns.anchor.anchorId,
        );
        const rulerResumedAtTail = ruler.anchors.find(
          (a) => a.anchorId === resumedAtTail.anchor.anchorId,
        );
        expect(rulerResumedWithTurns?.displayOrder).toBe(30);
        expect(rulerResumedAtTail?.displayOrder).toBe(35);

        const jumpWithTurns = yield* query.windowAround({
          conversationId: CONV_MAIN,
          anchorId: resumedWithTurns.anchor.anchorId,
          beforeCount: 1,
          afterCount: 1,
        });
        expect(jumpWithTurns.targetDisplayOrder).toBe(30);
        expect(jumpWithTurns.items.map((item) => item.turnItemId)).toEqual([
          "item-s3-9",
          "item-s1-ret-0",
          "item-s1-ret-1",
        ]);

        const jumpAtTail = yield* query.windowAround({
          conversationId: CONV_MAIN,
          anchorId: resumedAtTail.anchor.anchorId,
          beforeCount: 1,
          afterCount: 0,
        });
        expect(jumpAtTail.targetDisplayOrder).toBe(34);
        expect(jumpAtTail.items.map((item) => item.turnItemId)).toEqual([
          "item-s1-ret-3",
          "item-s1-ret-4",
        ]);

        // Even after a rollback shifts displayOrder, timestamp resolution keeps the resumed anchor accurate.
        yield* sql`
          UPDATE orchestration_v2_projection_runs
          SET status = 'rolled_back'
          WHERE run_id = 'run-s2-0'
        `;
        const jumpAfterRollback = yield* query.windowAround({
          conversationId: CONV_MAIN,
          anchorId: resumedWithTurns.anchor.anchorId,
          beforeCount: 0,
          afterCount: 0,
        });
        expect(jumpAfterRollback.targetDisplayOrder).toBe(29);
        expect(jumpAfterRollback.items.map((item) => item.turnItemId)).toEqual(["item-s1-ret-0"]);
      }).pipe(Effect.provide(baseLayers)),
  );

  it.effect(
    "projects authoritative runtimeRequestStatus from runtime requests onto cancelled user_input_request window items",
    () =>
      Effect.gen(function* () {
        yield* seedMultiSegmentFixture;
        const sql = yield* SqlClient.SqlClient;
        const query = yield* TimelineQuery.TimelineQuery;

        const expiredItemId = TurnItemId.make("item-question-expired");
        const expiredRequestId = "req-question-expired";
        const timestamp = isoAt(50);
        const payload = JSON.stringify({
          id: expiredItemId,
          threadId: THREAD_1,
          runId: "run-s1-expired",
          nodeId: "node-question-expired",
          providerThreadId: "pi-thr",
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          type: "user_input_request",
          status: "cancelled",
          title: "Choose deployment target",
          ordinal: 300,
          startedAt: timestamp,
          completedAt: timestamp,
          updatedAt: timestamp,
          requestId: expiredRequestId,
          questions: [
            {
              id: "target",
              header: "Target",
              question: "Which environment should we deploy to?",
              options: [{ label: "Staging", description: "Pre-production", value: "staging" }],
              multiSelect: false,
              allowCustomAnswer: false,
            },
          ],
        });

        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_thread_id, status,
            requested_at, completed_at, payload_json, provider_instance_id
          ) VALUES (
            'run-s1-expired', ${THREAD_1}, 300, 'pi', 'pi-thr',
            'cancelled', ${timestamp}, ${timestamp}, '{}', 'pi-default'
          )
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
          ) VALUES (
            ${expiredItemId}, ${THREAD_1}, 'run-s1-expired', 'node-question-expired', 'pi-thr', NULL,
            NULL, 300, 'user_input_request', 'cancelled', ${timestamp}, ${payload}, 0
          )
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_runtime_requests (
            runtime_request_id, thread_id, node_id, provider_turn_id, kind, status,
            created_at, resolved_at, payload_json
          ) VALUES (
            ${expiredRequestId}, ${THREAD_1}, 'node-question-expired', NULL, 'user_input', 'expired',
            ${timestamp}, ${timestamp}, '{}'
          )
        `;

        const window = yield* query.windowAround({
          conversationId: CONV_MAIN,
          bindingId: BIND_1,
          turnItemId: expiredItemId,
          beforeCount: 0,
          afterCount: 0,
        });
        expect(window.items).toHaveLength(1);
        expect(window.items[0]?.item.type).toBe("user_input_request");
        expect(window.items[0]?.item.status).toBe("cancelled");
        expect(window.items[0]?.runtimeRequestStatus).toBe("expired");
      }).pipe(Effect.provide(baseLayers)),
  );
});

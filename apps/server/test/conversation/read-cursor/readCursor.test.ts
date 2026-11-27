// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary SQLite directory lifecycle in persistence restart tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary SQLite path resolution in persistence restart tests.
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import { BotPermanentDeleteCommand } from "@exodus/contracts/bot";
import {
  ConversationMarkAllReadCommand,
  ConversationMarkReadCommand,
  type ConversationReadAnchor,
} from "@exodus/contracts/conversation";
import { OrchestrationV2RunJson } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  EventId,
  IsoDateTime,
  MessageId as NativeMessageId,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  RequestId,
  RoomId,
  RunId,
  SourceId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  applyDomainProjectionStreamItem,
  emptyDomainProjectionState,
} from "../../../../../packages/client-runtime/src/protocol/projection/projectionReducer.ts";
import {
  verifyHumanReadPrincipal,
  type VerifiedHumanPrincipal,
} from "../../../src/access/session/HumanPrincipal.ts";
import { createBotInTx } from "../../../src/bot/identity/botStore.ts";
import { LifecycleService, layer as lifecycleLayer } from "../../../src/bot/lifecycle/lifecycleService.ts";
import { readDeletionJobInTx } from "../../../src/bot/lifecycle/lifecycleStore.ts";
import * as Persona from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { layerBotLifecycleParticipants } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { layerRichContentSources, layerSnapshotPersonaVersions } from "../../../src/composition/runtime/runtimePorts.ts";
import * as Migrations from "../../../src/composition/startup/migrations/Migrations.ts";
import { RichContentService } from "../../../src/content/rich/richContentService.ts";
import * as ConversationReadCursorObserver from "../../../src/conversation/read-cursor/readCursorObserver.ts";
import {
  advanceTimelineReadState,
  projectRoomReadState,
} from "../../../src/conversation/read-cursor/readCursorProjection.ts";
import { readConversationReadStatesPageInTx } from "../../../src/conversation/read-cursor/readCursorQuery.ts";
import {
  markConversationReadInTx,
  readConversationReadStateInTx,
} from "../../../src/conversation/read-cursor/readCursorStore.ts";
import { createRoomInTx } from "../../../src/conversation/room/crud/roomStore.ts";
import { beginRoomReply, commitRoomReply } from "../../../src/conversation/room/timeline/roomReplyPublisher.ts";
import { discloseRoomWorkerResult } from "../../../src/conversation/room/worker/roomWorkerDisclosure.ts";
import * as EventSink from "../../../src/execution/engine/commit/EventSink.ts";
import * as ThreadCommandExecutor from "../../../src/execution/engine/commit/ThreadCommandExecutor.ts";
import { makeDeleteProjectThread } from "../../../src/execution/engine/commands/thread/ThreadDeletion.ts";
import * as NativeEvents from "../../../src/execution/engine/journal/EventStore.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { makeProjectionSubscription } from "../../../src/transport/ws/exodus/ProjectionStream.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import {
  layerSourceAuthorizationWithFolders,
  operatorPrincipal,
} from "../../access/session/Authorization.testkit.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";

const T0 = "2026-11-26T10:00:00.000Z";
const T1 = "2026-11-26T10:01:00.000Z";
const T2 = "2026-11-26T10:02:00.000Z";
const T3 = "2026-11-26T10:03:00.000Z";
const T4 = "2026-11-26T10:04:00.000Z";
const POS_ONE = PositiveInt.make(1);

const BOT_ACTIVE = BotId.make("bot-rc-active");
const BOT_SECOND = BotId.make("bot-rc-second");
const BOT_ARCHIVED = BotId.make("bot-rc-archived");
const CONV_MAIN = ConversationId.make("conv-rc-main");
const CONV_FORK = ConversationId.make("conv-rc-fork");
const CONV_ARCHIVED_FORK = ConversationId.make("conv-rc-fork-archived");
const CONV_ARCHIVED_BOT = ConversationId.make("conv-rc-bot-archived");
const CONV_ROOM = ConversationId.make("conv-rc-room");
const ROOM_ID = RoomId.make("room-rc-1");

const BIND_MAIN_1 = BindingId.make("bind-rc-main-1");
const BIND_MAIN_2 = BindingId.make("bind-rc-main-2");
const BIND_FORK = BindingId.make("bind-rc-fork-1");
const BIND_ARCHIVED_FORK = BindingId.make("bind-rc-fork-archived");
const BIND_ARCHIVED_BOT = BindingId.make("bind-rc-bot-archived");
const BIND_ROOM_1 = BindingId.make("bind-rc-room-1");
const BIND_ROOM_2 = BindingId.make("bind-rc-room-2");
const BIND_WORK = BindingId.make("bind-rc-work-1");

const THREAD_MAIN_1 = ThreadId.make("thread-rc-main-1");
const THREAD_MAIN_2 = ThreadId.make("thread-rc-main-2");
const THREAD_FORK = ThreadId.make("thread-rc-fork-1");
const THREAD_ARCHIVED_FORK = ThreadId.make("thread-rc-fork-archived");
const THREAD_ARCHIVED_BOT = ThreadId.make("thread-rc-bot-archived");
const THREAD_ROOM_1 = ThreadId.make("thread-rc-room-1");
const THREAD_ROOM_2 = ThreadId.make("thread-rc-room-2");
const THREAD_WORK = ThreadId.make("thread-rc-work-1");

const makeDbTestLayer = <E>(dbLayer: Layer.Layer<SqlClient.SqlClient, E, never>) =>
  ConversationReadCursorObserver.layer.pipe(
    Layer.provideMerge(admissionLayer),
    Layer.provideMerge(dbLayer),
    Layer.provideMerge(NodeServices.layer),
  );

const memoryDbLayer = makeDbTestLayer(layerReaderDatabase);

const makeFileDbLayer = (dbPath: string) =>
  makeDbTestLayer(
    Sqlite.layerFromPath(dbPath).pipe(
      Layer.provide(Migrations.layerSqliteMigrator),
      Layer.provide(NodeServices.layer),
    ),
  );

function requireHumanPrincipal(
  principal: VerifiedHumanPrincipal | undefined,
): VerifiedHumanPrincipal {
  if (principal === undefined) {
    throw new Error("Expected verified human principal");
  }
  return principal;
}

const verifiedOperatorPrincipal = requireHumanPrincipal(operatorPrincipal);

const readOnlyPrincipal = requireHumanPrincipal(
  verifyHumanReadPrincipal({
    sessionId: "read-only-session",
    subject: "viewer",
    scopes: [AuthOrchestrationReadScope],
  }),
);

const encodeRunPayloadJson = Schema.encodeEffect(Schema.fromJsonString(OrchestrationV2RunJson));

const seedTimelineItem = Effect.fn("ReadCursorTest.seedTimelineItem")(function* (input: {
  readonly threadId: ThreadId;
  readonly runId: string;
  readonly runOrdinal: number;
  readonly turnItemId: string;
  readonly ordinal: number;
  readonly role: "user" | "assistant";
  readonly status: "completed" | "running";
  readonly streaming: boolean;
  readonly timestamp: string;
  readonly startedAt?: string;
  readonly text?: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const messageId = `msg-${input.turnItemId}`;
  const itemType = input.role === "assistant" ? "assistant_message" : "user_message";
  const startedAt = input.startedAt ?? input.timestamp;
  const runStatus = input.streaming ? "running" : "completed";
  const runCompletedAt = input.streaming ? null : input.timestamp;
  const runPayloadJson = yield* encodeRunPayloadJson({
    id: RunId.make(input.runId),
    threadId: input.threadId,
    ordinal: PositiveInt.make(input.runOrdinal),
    providerInstanceId: ProviderInstanceId.make("pi"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("pi"),
      model: TrimmedNonEmptyString.make("local/fixture"),
    },
    providerThreadId: ProviderThreadId.make("pi-thr-rc"),
    userMessageId: NativeMessageId.make(`msg-user-${input.runId}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: runStatus,
    requestedAt: DateTime.makeUnsafe(startedAt),
    startedAt: DateTime.makeUnsafe(startedAt),
    completedAt: runCompletedAt === null ? null : DateTime.makeUnsafe(runCompletedAt),
    checkpointId: null,
    contextHandoffId: null,
  }).pipe(Effect.orDie);
  const payloadJson = JSON.stringify({
    id: input.turnItemId,
    threadId: input.threadId,
    runId: input.runId,
    nodeId: null,
    parentItemId: null,
    type: itemType,
    status: input.status,
    ordinal: input.ordinal,
    updatedAt: input.timestamp,
    startedAt,
    messageId,
    text: input.text ?? input.turnItemId,
    attachments: [],
  });

  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status,
      requested_at, completed_at, payload_json, provider_instance_id
    ) VALUES (
      ${input.runId}, ${input.threadId}, ${input.runOrdinal}, 'pi', 'pi-thr-rc',
      ${runStatus}, ${startedAt},
      ${runCompletedAt}, ${runPayloadJson}, 'pi'
    )
    ON CONFLICT(run_id) DO UPDATE SET
      status = excluded.status,
      completed_at = excluded.completed_at,
      payload_json = excluded.payload_json
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${messageId}, ${input.threadId}, ${input.runId}, NULL, ${input.role},
      ${input.streaming ? 1 : 0}, ${startedAt}, ${input.timestamp},
      ${JSON.stringify({ text: input.text ?? input.turnItemId })}
    )
    ON CONFLICT(message_id) DO UPDATE SET
      streaming = excluded.streaming,
      updated_at = excluded.updated_at,
      payload_json = excluded.payload_json
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_items (
      turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
      parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
    ) VALUES (
      ${input.turnItemId}, ${input.threadId}, ${input.runId}, NULL, 'pi-thr-rc', NULL,
      NULL, ${input.ordinal}, ${itemType}, ${input.status}, ${input.timestamp}, ${payloadJson}, 0
    )
    ON CONFLICT(turn_item_id) DO UPDATE SET
      status = excluded.status,
      updated_at = excluded.updated_at,
      payload_json = excluded.payload_json
  `;
  return {
    turnItemId: TurnItemId.make(input.turnItemId),
    messageId: NativeMessageId.make(messageId),
  };
});

const seedBaseTopology = Effect.fn("ReadCursorTest.seedBaseTopology")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES
      (${BOT_ACTIVE}, 'Active', 'sage', 'active', 1, 1, ${T0}, ${T0}),
      (${BOT_SECOND}, 'Second', 'blue', 'active', 0, 1, ${T0}, ${T0}),
      (${BOT_ARCHIVED}, 'Archived', 'gray', 'archived', 0, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      (${CONV_MAIN}, 'main', ${BOT_ACTIVE}, NULL, 1, ${T0}, ${T0}),
      (${CONV_FORK}, 'fork', ${BOT_ACTIVE}, NULL, 1, ${T0}, ${T0}),
      (${CONV_ARCHIVED_FORK}, 'fork', ${BOT_ACTIVE}, NULL, 1, ${T0}, ${T0}),
      (${CONV_ARCHIVED_BOT}, 'main', ${BOT_ARCHIVED}, NULL, 1, ${T0}, ${T0}),
      (${CONV_ROOM}, 'room', NULL, ${ROOM_ID}, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
    ) VALUES (
      ${ROOM_ID}, ${CONV_ROOM}, 'Read Cursor Room', ${BOT_ACTIVE}, NULL, 1, 1, ${T0}, ${T0}
    )
  `;
  yield* sql`
    INSERT INTO exodus_room_members (
      room_id, bot_id, status, revision, joined_at, removed_at, updated_at
    ) VALUES
      (${ROOM_ID}, ${BOT_ACTIVE}, 'active', 1, ${T0}, NULL, ${T0}),
      (${ROOM_ID}, ${BOT_SECOND}, 'active', 1, ${T0}, NULL, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
      thread_id, status, version, created_at, updated_at
    ) VALUES
      (${BIND_MAIN_1}, ${CONV_MAIN}, ${BOT_ACTIVE}, 'bot_main', 1, NULL, '/ws', ${THREAD_MAIN_1}, 'valid', 1, ${T0}, ${T0}),
      (${BIND_MAIN_2}, ${CONV_MAIN}, ${BOT_ACTIVE}, 'bot_main', 2, NULL, '/ws', ${THREAD_MAIN_2}, 'valid', 1, ${T2}, ${T2}),
      (${BIND_FORK}, ${CONV_FORK}, ${BOT_ACTIVE}, 'bot_fork', 1, NULL, '/ws', ${THREAD_FORK}, 'valid', 1, ${T1}, ${T1}),
      (${BIND_ARCHIVED_FORK}, ${CONV_ARCHIVED_FORK}, ${BOT_ACTIVE}, 'bot_fork', 1, NULL, '/ws', ${THREAD_ARCHIVED_FORK}, 'valid', 1, ${T1}, ${T1}),
      (${BIND_ARCHIVED_BOT}, ${CONV_ARCHIVED_BOT}, ${BOT_ARCHIVED}, 'bot_main', 1, NULL, '/ws', ${THREAD_ARCHIVED_BOT}, 'valid', 1, ${T0}, ${T0}),
      (${BIND_ROOM_1}, ${CONV_ROOM}, ${BOT_ACTIVE}, 'room_member', 1, NULL, '/ws', ${THREAD_ROOM_1}, 'valid', 1, ${T0}, ${T0}),
      (${BIND_ROOM_2}, ${CONV_ROOM}, ${BOT_SECOND}, 'room_member', 1, NULL, '/ws', ${THREAD_ROOM_2}, 'valid', 1, ${T0}, ${T0}),
      (${BIND_WORK}, ${CONV_ROOM}, ${BOT_SECOND}, 'ephemeral_worker', 1, NULL, '/ws', ${THREAD_WORK}, 'valid', 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_forks (
      fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
      origin_cut_run_id, mode, project_id, binding_id, title, status, failure_reason,
      version, created_at, updated_at
    ) VALUES (
      ${CONV_ARCHIVED_FORK}, ${BOT_ACTIVE}, ${CONV_MAIN}, ${BIND_MAIN_1}, ${THREAD_MAIN_1},
      NULL, 'summary_continuation', NULL, ${BIND_ARCHIVED_FORK}, 'Archived Fork', 'archived', NULL,
      1, ${T1}, ${T1}
    )
  `;
  return sql;
});

const seedNativeThread = Effect.fn("ReadCursorTest.seedNativeThread")(function* (
  threadId: ThreadId,
  projectId: ProjectId,
  title: string,
) {
  const sink = yield* EventSink.EventSinkV2;
  const now = DateTime.makeUnsafe(T0);
  const instanceId = ProviderInstanceId.make("pi");
  yield* sink.write({
    events: [{
      id: EventId.make(`created:${threadId}`),
      type: "thread.created",
      threadId,
      occurredAt: now,
      payload: {
        id: threadId,
        title,
        projectId,
        createdBy: "user",
        creationSource: "web",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: TrimmedNonEmptyString.make("local/fixture") },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        lastVisitedAt: null,
      },
    }],
  });
});

const seedFinalizedReply = Effect.fn("ReadCursorTest.seedFinalizedReply")(function* (
  threadId: ThreadId,
  reply: string,
  ordinal: number,
  timestamp: string,
) {
  const sink = yield* EventSink.EventSinkV2;
  const runId = RunId.make(`run-${reply}`);
  const { messageId } = yield* seedTimelineItem({
    threadId, runId, runOrdinal: ordinal, turnItemId: reply, ordinal, timestamp,
    role: "assistant", status: "completed", streaming: false,
  });
  const now = DateTime.makeUnsafe(timestamp);
  yield* sink.write({
    events: [{
      id: EventId.make(`finalized:${reply}`),
      type: "message.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: messageId, threadId, runId, nodeId: null, role: "assistant", text: reply,
        attachments: [], streaming: false, createdAt: now, updatedAt: now,
        createdBy: "agent", creationSource: "provider",
      },
    }],
  });
});

const dispatchMarkRead = (input: {
  readonly requestId: string;
  readonly conversationId: ConversationId;
  readonly anchor: ConversationReadAnchor;
  readonly deviceSource?: string | null;
}) =>
  Effect.gen(function* () {
    const dispatch = yield* makeCommandDispatch(verifiedOperatorPrincipal);
    return yield* dispatch<typeof ConversationMarkReadCommand>({
      requestId: RequestId.make(input.requestId),
      command: ConversationMarkReadCommand,
      payload: {
        conversationId: input.conversationId,
        anchor: input.anchor,
        ...(input.deviceSource === undefined
          ? {}
          : {
              deviceSource:
                input.deviceSource === null ? null : TrimmedNonEmptyString.make(input.deviceSource),
            }),
      },
    });
  });

const dispatchMarkAllRead = (input: {
  readonly requestId: string;
  readonly conversationId?: ConversationId | null;
  readonly deviceSource?: string | null;
}) =>
  Effect.gen(function* () {
    const dispatch = yield* makeCommandDispatch(verifiedOperatorPrincipal);
    return yield* dispatch<typeof ConversationMarkAllReadCommand>({
      requestId: RequestId.make(input.requestId),
      command: ConversationMarkAllReadCommand,
      payload: {
        ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
        ...(input.deviceSource === undefined
          ? {}
          : {
              deviceSource:
                input.deviceSource === null ? null : TrimmedNonEmptyString.make(input.deviceSource),
            }),
      },
    });
  });

describe("conversation read cursor", () => {
  it.effect(
    "tracks cross-segment Main cursors, excludes streaming drafts, compacts read-ahead, and persists across restart",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-read-cursor-"));
          const dbPath = NodePath.join(dir, "state.sqlite");
          yield* Effect.ensuring(
            Effect.gen(function* () {
              let itemBot1Msg!: NativeMessageId;
              let itemStreamTurn!: TurnItemId;
              let itemBot2Msg!: NativeMessageId;

              yield* Effect.gen(function* () {
                const sql = yield* seedBaseTopology();
                yield* seedTimelineItem({
                  threadId: THREAD_MAIN_1,
                  runId: "run-m-1",
                  runOrdinal: 1,
                  turnItemId: "item-m-user-1",
                  ordinal: 1,
                  role: "user",
                  status: "completed",
                  streaming: false,
                  timestamp: T0,
                });
                itemBot1Msg = (yield* seedTimelineItem({
                  threadId: THREAD_MAIN_1,
                  runId: "run-m-1",
                  runOrdinal: 1,
                  turnItemId: "item-m-bot-1",
                  ordinal: 2,
                  role: "assistant",
                  status: "completed",
                  streaming: false,
                  timestamp: T1,
                })).messageId;
                itemStreamTurn = (yield* seedTimelineItem({
                  threadId: THREAD_MAIN_1,
                  runId: "run-m-2",
                  runOrdinal: 2,
                  turnItemId: "item-m-stream-2",
                  ordinal: 3,
                  role: "assistant",
                  status: "running",
                  streaming: true,
                  timestamp: T2,
                })).turnItemId;
                itemBot2Msg = (yield* seedTimelineItem({
                  threadId: THREAD_MAIN_2,
                  runId: "run-m-3",
                  runOrdinal: 1,
                  turnItemId: "item-m-bot-3",
                  ordinal: 1,
                  role: "assistant",
                  status: "completed",
                  streaming: false,
                  timestamp: T3,
                })).messageId;

                const initial = yield* readConversationReadStateInTx(sql, CONV_MAIN);
                assert.isDefined(initial);
                assert.isNull(initial!.cursor);
                assert.strictEqual(initial!.unreadCount, 2);
                assert.deepStrictEqual(initial!.firstUnreadAnchor, {
                  kind: "timeline_item",
                  bindingId: BIND_MAIN_1,
                  turnItemId: TurnItemId.make("item-m-bot-1"),
                  messageId: itemBot1Msg,
                });

                const draftReceipt = yield* dispatchMarkRead({
                  requestId: "req-mark-draft",
                  conversationId: CONV_MAIN,
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_1,
                    turnItemId: itemStreamTurn,
                  },
                });
                assert.deepStrictEqual(draftReceipt.outcome, {
                  kind: "error",
                  error: {
                    _tag: "target_invalidated",
                    detail: {
                      _tag: "conversation_read_cursor_invalid",
                      conversationId: CONV_MAIN,
                      reason: "anchor_not_finalized",
                    },
                  },
                });

                const missingReceipt = yield* dispatchMarkRead({
                  requestId: "req-mark-missing",
                  conversationId: ConversationId.make("conv-does-not-exist"),
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_1,
                    turnItemId: TurnItemId.make("item-m-bot-1"),
                  },
                });
                assert.deepStrictEqual(missingReceipt.outcome, {
                  kind: "error",
                  error: {
                    _tag: "target_invalidated",
                    detail: {
                      _tag: "conversation_read_cursor_invalid",
                      conversationId: ConversationId.make("conv-does-not-exist"),
                      reason: "conversation_not_found",
                    },
                  },
                });

                const markAhead = yield* dispatchMarkRead({
                  requestId: "req-mark-seg2",
                  conversationId: CONV_MAIN,
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_2,
                    turnItemId: TurnItemId.make("item-m-bot-3"),
                    messageId: itemBot2Msg,
                  },
                });
                assert.strictEqual(markAhead.outcome.kind, "success");
                if (markAhead.outcome.kind === "success") {
                  assert.isTrue(markAhead.outcome.value.advanced);
                  assert.strictEqual(markAhead.outcome.value.readState.unreadCount, 0);
                  assert.strictEqual(
                    markAhead.outcome.value.readState.lastDeviceSource,
                    verifiedOperatorPrincipal.sessionId,
                  );
                }

                const backward = yield* dispatchMarkRead({
                  requestId: "req-mark-backward",
                  conversationId: CONV_MAIN,
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_1,
                    turnItemId: TurnItemId.make("item-m-bot-1"),
                  },
                  deviceSource: "web-secondary",
                });
                assert.strictEqual(backward.outcome.kind, "success");
                if (backward.outcome.kind === "success") {
                  assert.isFalse(backward.outcome.value.advanced);
                  assert.strictEqual(
                    backward.outcome.value.readState.lastDeviceSource,
                    verifiedOperatorPrincipal.sessionId,
                  );
                }

                // Once the streaming draft finalizes, it becomes unread behind the read-ahead anchor.
                yield* seedTimelineItem({
                  threadId: THREAD_MAIN_1,
                  runId: "run-m-2",
                  runOrdinal: 2,
                  turnItemId: "item-m-stream-2",
                  ordinal: 3,
                  role: "assistant",
                  status: "completed",
                  streaming: false,
                  startedAt: T2,
                  timestamp: T4,
                });
                const afterStreamFinish = yield* readConversationReadStateInTx(sql, CONV_MAIN);
                assert.strictEqual(afterStreamFinish!.unreadCount, 1);
                assert.strictEqual(
                  afterStreamFinish!.firstUnreadAnchor?.kind === "timeline_item" &&
                    afterStreamFinish!.firstUnreadAnchor.turnItemId,
                  TurnItemId.make("item-m-stream-2"),
                );

                // Reading the delayed draft compacts read-ahead onto segment 2 watermark.
                const compacted = yield* dispatchMarkRead({
                  requestId: "req-mark-compact",
                  conversationId: CONV_MAIN,
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_1,
                    turnItemId: itemStreamTurn,
                  },
                  deviceSource: "web-primary",
                });
                assert.strictEqual(compacted.outcome.kind, "success");
                if (compacted.outcome.kind === "success") {
                  assert.isTrue(compacted.outcome.value.advanced);
                  assert.strictEqual(compacted.outcome.value.readState.unreadCount, 0);
                }

                const [row] = yield* sql<{
                  readonly anchorBindingId: string;
                  readonly anchorTurnItemId: string;
                  readonly readAheadAnchorsJson: string;
                }>`
                  SELECT anchor_binding_id AS anchorBindingId,
                         anchor_turn_item_id AS anchorTurnItemId,
                         read_ahead_anchors_json AS readAheadAnchorsJson
                  FROM exodus_conversation_read_cursors
                  WHERE conversation_id = ${CONV_MAIN}
                `;
                assert.deepStrictEqual(row, {
                  anchorBindingId: BIND_MAIN_2,
                  anchorTurnItemId: "item-m-bot-3",
                  readAheadAnchorsJson: "[]",
                });

                const [outboxRow] = yield* sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox
                `;
                assert.strictEqual(outboxRow!.count, 0);
              }).pipe(Effect.provide(Layer.fresh(makeFileDbLayer(dbPath))));

              // Reopen database from disk to verify persistence after server restart.
              yield* Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const persisted = yield* readConversationReadStateInTx(sql, CONV_MAIN);
                assert.isDefined(persisted);
                assert.strictEqual(persisted!.unreadCount, 0);
                assert.strictEqual(persisted!.lastDeviceSource, "web-primary");
                assert.deepStrictEqual(persisted!.cursor, {
                  kind: "timeline_item",
                  bindingId: BIND_MAIN_2,
                  turnItemId: TurnItemId.make("item-m-bot-3"),
                  messageId: itemBot2Msg,
                });
              }).pipe(Effect.provide(Layer.fresh(makeFileDbLayer(dbPath))));
            }),
            Effect.sync(() => {
              NodeFS.rmSync(dir, { recursive: true, force: true });
            }),
          );
        }),
      ),
  );

  it.effect(
    "tracks Room out-of-order commits, Room disclosure/reply deltas, and rejects unfinalized or wrong-kind anchors",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedBaseTopology();
        const events = yield* EventStore.OrchestrationEventStore;

        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            'src-room-u1', 'room', ${ROOM_ID}, 'room_message', ${ROOM_ID}, 'rmsg-user-1',
            'user', NULL, 1, 'd-u1', 'committed', ${T0}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
            publication_status, mentions_json, body_text, created_at, updated_at
          ) VALUES (
            'rmsg-user-1', ${ROOM_ID}, 1, 'user', NULL, 'src-room-u1', 1,
            'committed', '[]', 'User prompt', ${T0}, ${T0}
          )
        `;
        yield* sql`UPDATE exodus_rooms SET next_seq = 2 WHERE room_id = ${ROOM_ID}`;

        const replyAlpha = yield* beginRoomReply({
          roomId: ROOM_ID,
          botId: BOT_ACTIVE,
          bindingId: BIND_ROOM_1,
          bindingGeneration: POS_ONE,
          nativeThreadId: THREAD_ROOM_1,
          nativeRunId: RunId.make("run-room-alpha"),
          nativeMessageId: NativeMessageId.make("native-room-alpha"),
          bodyText: "Alpha streaming",
          requestId: RequestId.make("req-begin-alpha"),
        });
        assert.strictEqual(replyAlpha.kind, "published");
        if (replyAlpha.kind !== "published") return;
        assert.strictEqual(replyAlpha.message.seq, 2);

        const replyBeta = yield* beginRoomReply({
          roomId: ROOM_ID,
          botId: BOT_SECOND,
          bindingId: BIND_ROOM_2,
          bindingGeneration: POS_ONE,
          nativeThreadId: THREAD_ROOM_2,
          nativeRunId: RunId.make("run-room-beta"),
          nativeMessageId: NativeMessageId.make("native-room-beta"),
          bodyText: "Beta streaming",
          requestId: RequestId.make("req-begin-beta"),
        });
        assert.strictEqual(replyBeta.kind, "published");
        if (replyBeta.kind !== "published") return;
        assert.strictEqual(replyBeta.message.seq, 3);

        const publishingReceipt = yield* dispatchMarkRead({
          requestId: "req-room-publishing",
          conversationId: CONV_ROOM,
          anchor: { kind: "room_seq", roomId: ROOM_ID, seq: PositiveInt.make(2) },
        });
        assert.deepStrictEqual(publishingReceipt.outcome, {
          kind: "error",
          error: {
            _tag: "target_invalidated",
            detail: {
              _tag: "conversation_read_cursor_invalid",
              conversationId: CONV_ROOM,
              reason: "anchor_not_finalized",
            },
          },
        });

        const mismatchReceipt = yield* dispatchMarkRead({
          requestId: "req-room-mismatch",
          conversationId: CONV_ROOM,
          anchor: {
            kind: "timeline_item",
            bindingId: BIND_ROOM_1,
            turnItemId: TurnItemId.make("item-x"),
          },
        });
        assert.deepStrictEqual(mismatchReceipt.outcome, {
          kind: "error",
          error: {
            _tag: "target_invalidated",
            detail: {
              _tag: "conversation_read_cursor_invalid",
              conversationId: CONV_ROOM,
              reason: "anchor_kind_mismatch",
            },
          },
        });

        // Commit seq 3 FIRST while seq 2 is still publishing.
        const betaCommit = yield* commitRoomReply({
          roomId: ROOM_ID,
          messageId: replyBeta.message.messageId,
          botId: BOT_SECOND,
          bindingId: BIND_ROOM_2,
          bindingGeneration: POS_ONE,
          bodyText: "Beta committed first",
          requestId: RequestId.make("req-commit-beta"),
        });
        assert.strictEqual(betaCommit.kind, "committed");

        const eventsAfterBeta = yield* events.readExodusEventsPage({
          afterSequence: 0,
          throughSequence: yield* events.latestExodusSequence,
          limit: 20,
        });
        assert.isTrue(
          eventsAfterBeta.some(
            ({ event }) =>
              event.change.kind === "upsert" &&
              event.change.entity.entity === "conversation_read_state" &&
              event.change.entity.value.conversationId === CONV_ROOM &&
              event.change.entity.value.unreadCount === 1 &&
              event.change.entity.value.firstUnreadAnchor?.kind === "room_seq" &&
              event.change.entity.value.firstUnreadAnchor.seq === 3,
          ),
        );

        const markSeq3 = yield* dispatchMarkRead({
          requestId: "req-mark-seq-3",
          conversationId: CONV_ROOM,
          anchor: {
            kind: "room_seq",
            roomId: ROOM_ID,
            seq: PositiveInt.make(3),
            messageId: replyBeta.message.messageId,
          },
          deviceSource: "mobile-ios",
        });
        assert.strictEqual(markSeq3.outcome.kind, "success");
        if (markSeq3.outcome.kind === "success") {
          assert.isTrue(markSeq3.outcome.value.advanced);
          assert.strictEqual(markSeq3.outcome.value.readState.unreadCount, 0);
        }

        const [rowMid] = yield* sql<{
          readonly committedSeq: number;
          readonly readAheadJson: string;
        }>`
          SELECT room_committed_seq AS committedSeq, room_read_ahead_seqs_json AS readAheadJson
          FROM exodus_conversation_read_cursors
          WHERE conversation_id = ${CONV_ROOM}
        `;
        assert.deepStrictEqual(rowMid, { committedSeq: 1, readAheadJson: "[3]" });

        // Commit seq 2 SECOND -> becomes unread behind read-ahead seq 3.
        yield* commitRoomReply({
          roomId: ROOM_ID,
          messageId: replyAlpha.message.messageId,
          botId: BOT_ACTIVE,
          bindingId: BIND_ROOM_1,
          bindingGeneration: POS_ONE,
          bodyText: "Alpha committed second",
          requestId: RequestId.make("req-commit-alpha"),
        });
        const afterAlpha = yield* readConversationReadStateInTx(sql, CONV_ROOM);
        assert.strictEqual(afterAlpha!.unreadCount, 1);
        assert.strictEqual(
          afterAlpha!.firstUnreadAnchor?.kind === "room_seq" && afterAlpha!.firstUnreadAnchor.seq,
          2,
        );

        const markSeq2 = yield* dispatchMarkRead({
          requestId: "req-mark-seq-2",
          conversationId: CONV_ROOM,
          anchor: { kind: "room_seq", roomId: ROOM_ID, seq: PositiveInt.make(2) },
        });
        assert.strictEqual(markSeq2.outcome.kind, "success");
        const [rowCompacted] = yield* sql<{
          readonly committedSeq: number;
          readonly readAheadJson: string;
        }>`
          SELECT room_committed_seq AS committedSeq, room_read_ahead_seqs_json AS readAheadJson
          FROM exodus_conversation_read_cursors
          WHERE conversation_id = ${CONV_ROOM}
        `;
        assert.deepStrictEqual(rowCompacted, { committedSeq: 3, readAheadJson: "[]" });

        // Worker disclosure into Room emits conversation_read_state delta for seq 4.
        const workItemId = WorkItemId.make("wi-rc-1");
        const workSourceId = SourceId.make("src-wi-rc-1");
        const workMsgId = NativeMessageId.make("native-msg-wi-rc-1");
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES (
            ${workMsgId}, ${THREAD_WORK}, 'run-work-1', NULL, 'assistant', 0,
            ${T3}, ${T3}, '{"text":"Worker disclosure summary"}'
          )
        `;
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            ${workSourceId}, 'restricted_work', ${workItemId}, 'thread_message', ${THREAD_WORK}, ${workMsgId},
            'bot', ${BOT_SECOND}, 1, 'd-wi', 'committed', ${T3}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, title, goal, completion_condition, origin_conversation_id, origin_binding_id,
            origin_message_id, origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
            workflow_run_id, workflow_step_name, origin_audience_json, responsible_bot_id, project_id,
            status, waiting_reason, current_attempt_id, result_source_id, result_source_revision,
            artifacts_json, version, created_at, updated_at
          ) VALUES (
            ${workItemId}, 'Inspect', 'Summarize', 'Done', ${CONV_ROOM}, ${BIND_ROOM_2},
            ${replyBeta.message.messageId}, 'bot', ${BOT_SECOND}, NULL,
            NULL, NULL, ${JSON.stringify({ kind: "room", roomId: ROOM_ID })}, ${BOT_SECOND}, NULL,
            'completed', NULL, NULL, ${workSourceId}, 1, '[]', 1, ${T3}, ${T3}
          )
        `;
        const disclosed = yield* discloseRoomWorkerResult({
          workItemId,
          requestId: RequestId.make("req-disclose-rc"),
        });
        assert.strictEqual(disclosed.kind, "disclosed");
        const afterWorker = yield* readConversationReadStateInTx(sql, CONV_ROOM);
        assert.strictEqual(afterWorker!.unreadCount, 1);
        assert.strictEqual(
          afterWorker!.firstUnreadAnchor?.kind === "room_seq" &&
            afterWorker!.firstUnreadAnchor.seq,
          4,
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(memoryDbLayer))),
  );

  it.effect(
    "emits live Fork read states via ConversationReadCursorObserver and converges multi-client streams",
    () =>
      Effect.gen(function* () {
        yield* seedBaseTopology();
        const events = yield* EventStore.OrchestrationEventStore;
        const subscribe = yield* makeProjectionSubscription();

        // Allow ConversationReadCursorObserver fiber to finish initial cursor lookup and attach stream.
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow;

        const syncA = yield* Deferred.make<void>();
        const syncB = yield* Deferred.make<void>();
        const unreadDeltaSeen = yield* Deferred.make<void>();
        type DeltaStreamItem = Extract<DomainProjectionStreamItem, { kind: "delta" }>;
        const isReadStateDelta = (item: DomainProjectionStreamItem): item is DeltaStreamItem =>
          item.kind === "delta" &&
          item.delta.event.change.kind === "upsert" &&
          item.delta.event.change.entity.entity === "conversation_read_state";

        const clientAFiber = yield* subscribe({ after: null }).pipe(
          Stream.tap((item) => {
            if (item.kind === "synchronized") {
              return Effect.asVoid(Deferred.succeed(syncA, undefined));
            }
            if (isReadStateDelta(item)) {
              return Effect.asVoid(Deferred.succeed(unreadDeltaSeen, undefined));
            }
            return Effect.void;
          }),
          Stream.filter(isReadStateDelta),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const clientBFiber = yield* subscribe({ after: null }).pipe(
          Stream.tap((item) =>
            item.kind === "synchronized"
              ? Effect.asVoid(Deferred.succeed(syncB, undefined))
              : Effect.void,
          ),
          Stream.filter(isReadStateDelta),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(syncA);
        yield* Deferred.await(syncB);

        // Seed finalized assistant reply in Fork and publish finalized message.updated event.
        const forkItem = yield* seedTimelineItem({
          threadId: THREAD_FORK,
          runId: "run-fork-1",
          runOrdinal: 1,
          turnItemId: "item-fork-bot-1",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T2,
        });
        const [stored] = yield* events.appendAgentEvents({
          events: [
            {
              id: EventId.make("evt-fork-msg-final"),
              type: "message.updated",
              threadId: THREAD_FORK,
              occurredAt: DateTime.makeUnsafe(T2),
              payload: {
                id: forkItem.messageId,
                threadId: THREAD_FORK,
                runId: RunId.make("run-fork-1"),
                nodeId: null,
                role: "assistant",
                text: "Fork completed",
                attachments: [],
                streaming: false,
                createdAt: DateTime.makeUnsafe(T2),
                updatedAt: DateTime.makeUnsafe(T2),
                createdBy: "agent",
                creationSource: "provider",
              },
            },
          ],
        });
        yield* events.publishCommitted([stored!]);
        yield* Deferred.await(unreadDeltaSeen);

        yield* dispatchMarkRead({
          requestId: "req-stream-mark-fork",
          conversationId: CONV_FORK,
          anchor: {
            kind: "timeline_item",
            bindingId: BIND_FORK,
            turnItemId: forkItem.turnItemId,
          },
          deviceSource: "client-a",
        });

        const [itemsA, itemsB] = yield* Effect.all([
          Fiber.join(clientAFiber),
          Fiber.join(clientBFiber),
        ]);
        const deltasA = [...itemsA].filter(isReadStateDelta);
        const deltasB = [...itemsB].filter(isReadStateDelta);
        assert.strictEqual(deltasA.length, 2);
        assert.strictEqual(deltasB.length, 2);
        assert.deepStrictEqual(deltasA[0]!.delta.event.change, deltasB[0]!.delta.event.change);
        assert.deepStrictEqual(deltasA[1]!.delta.event.change, deltasB[1]!.delta.event.change);
        const finalChange = deltasA[1]!.delta.event.change;
        if (
          finalChange.kind === "upsert" &&
          finalChange.entity.entity === "conversation_read_state"
        ) {
          assert.strictEqual(finalChange.entity.value.conversationId, CONV_FORK);
          assert.strictEqual(finalChange.entity.value.unreadCount, 0);
        }
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(memoryDbLayer))),
  );

  it.effect(
    "enforces human-only authorization, handles markAllRead scope exclusions, and leaves work deliveries untouched",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedBaseTopology();
        yield* seedTimelineItem({
          threadId: THREAD_MAIN_1,
          runId: "run-ma-1",
          runOrdinal: 1,
          turnItemId: "item-ma-main",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        yield* seedTimelineItem({
          threadId: THREAD_FORK,
          runId: "run-ma-2",
          runOrdinal: 1,
          turnItemId: "item-ma-fork",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        yield* seedTimelineItem({
          threadId: THREAD_ARCHIVED_FORK,
          runId: "run-ma-3",
          runOrdinal: 1,
          turnItemId: "item-ma-arch-fork",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        yield* seedTimelineItem({
          threadId: THREAD_ARCHIVED_BOT,
          runId: "run-ma-4",
          runOrdinal: 1,
          turnItemId: "item-ma-arch-bot",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });

        // Seed work delivery on CONV_MAIN to assert strict orthogonality of work read tracking.
        const workId = WorkItemId.make("wi-ortho-1");
        const attemptId = WorkAttemptId.make("att-ortho-1");
        const resSource = SourceId.make("src-ortho-1");
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            ${resSource}, 'restricted_work', ${workId}, 'work_artifact', ${THREAD_WORK}, 'art-ortho',
            'bot', ${BOT_ACTIVE}, 1, 'd-ortho', 'committed', ${T1}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, title, goal, completion_condition, origin_conversation_id, origin_binding_id,
            origin_message_id, origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
            workflow_run_id, workflow_step_name, origin_audience_json, responsible_bot_id, project_id,
            status, waiting_reason, current_attempt_id, result_source_id, result_source_revision,
            artifacts_json, version, created_at, updated_at
          ) VALUES (
            ${workId}, 'Check', 'Goal', 'Done', ${CONV_MAIN}, ${BIND_MAIN_1},
            'orig-msg-1', 'bot', ${BOT_ACTIVE}, NULL,
            NULL, NULL, '{"kind":"main"}', ${BOT_ACTIVE}, NULL,
            'completed', NULL, NULL, ${resSource}, 1, '[]', 1, ${T1}, ${T1}
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_attempts (
            attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
            parent_run_id, delegated_task_id, phase, terminal_outcome, result_source_id,
            result_source_revision, is_archived_late_result, version, created_at, updated_at
          ) VALUES (
            ${attemptId}, ${workId}, 1, ${BIND_WORK}, ${THREAD_WORK}, 'idle_standalone',
            NULL, NULL, 'result_committed', 'completed', ${resSource}, 1, 0, 1, ${T1}, ${T1}
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_deliveries (
            delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id, kind,
            result_source_id, result_source_revision, published_at, ui_delivered_at,
            user_viewed_at, observed_by_run_id, observed_at, version
          ) VALUES (
            'deliv-ortho-1', ${workId}, ${attemptId}, ${CONV_MAIN}, ${BIND_MAIN_1}, 'result_published',
            ${resSource}, 1, ${T1}, ${T2}, NULL, 'run-parent-obs', ${T2}, 1
          )
        `;

        // Non-operate principal is rejected cleanly.
        const unauthDispatch = yield* makeCommandDispatch(readOnlyPrincipal);
        const denied = yield* unauthDispatch<typeof ConversationMarkAllReadCommand>({
          requestId: RequestId.make("req-denied-mark-all"),
          command: ConversationMarkAllReadCommand,
          payload: { conversationId: null },
        }).pipe(Effect.flip);
        assert.deepStrictEqual(denied, { _tag: "permission_denied" });

        // Single conversation markAllRead marks only the target conversation.
        const singleAll = yield* dispatchMarkAllRead({
          requestId: "req-mark-all-single",
          conversationId: CONV_FORK,
          deviceSource: "desktop-app",
        });
        assert.strictEqual(singleAll.outcome.kind, "success");
        if (singleAll.outcome.kind === "success") {
          assert.strictEqual(singleAll.outcome.value.advancedCount, 1);
          assert.strictEqual(singleAll.outcome.value.updatedStates[0]?.conversationId, CONV_FORK);
        }
        assert.strictEqual((yield* readConversationReadStateInTx(sql, CONV_MAIN))!.unreadCount, 1);

        // Global markAllRead skips archived bots and archived forks.
        const globalAll = yield* dispatchMarkAllRead({
          requestId: "req-mark-all-global",
          conversationId: null,
          deviceSource: "web-global",
        });
        assert.strictEqual(globalAll.outcome.kind, "success");
        if (globalAll.outcome.kind === "success") {
          assert.strictEqual(globalAll.outcome.value.advancedCount, 1);
          assert.strictEqual(globalAll.outcome.value.updatedStates[0]?.conversationId, CONV_MAIN);
        }

        // Archived targets were untouched and still retain unread state in both direct reads and snapshots.
        assert.strictEqual(
          (yield* readConversationReadStateInTx(sql, CONV_ARCHIVED_FORK))!.unreadCount,
          1,
        );
        assert.strictEqual(
          (yield* readConversationReadStateInTx(sql, CONV_ARCHIVED_BOT))!.unreadCount,
          1,
        );
        const snapshotPages = yield* readConversationReadStatesPageInTx(sql, undefined, 50);
        const snapshotIds = new Set(snapshotPages.map((item) => item.conversationId));
        assert.isTrue(snapshotIds.has(CONV_ARCHIVED_FORK));
        assert.isTrue(snapshotIds.has(CONV_ARCHIVED_BOT));

        // Transitioning the archived Bot into deletion barrier excludes its read states immediately.
        yield* sql`
          UPDATE exodus_bots
          SET lifecycle = 'deleting', deletion_barrier_at = ${T2}, version = version + 1, updated_at = ${T2}
          WHERE bot_id = ${BOT_ARCHIVED}
        `;
        const deletingSnapshotPages = yield* readConversationReadStatesPageInTx(sql, undefined, 50);
        const deletingSnapshotIds = new Set(deletingSnapshotPages.map((item) => item.conversationId));
        assert.isFalse(deletingSnapshotIds.has(CONV_ARCHIVED_BOT));

        // Idempotent second global markAllRead advances 0 conversations.
        const noopAll = yield* dispatchMarkAllRead({
          requestId: "req-mark-all-noop",
          conversationId: null,
        });
        assert.strictEqual(noopAll.outcome.kind, "success");
        if (noopAll.outcome.kind === "success") {
          assert.strictEqual(noopAll.outcome.value.advancedCount, 0);
          assert.deepStrictEqual(noopAll.outcome.value.updatedStates, []);
        }

        const [deliveryRow] = yield* sql<{
          readonly uiDeliveredAt: string | null;
          readonly userViewedAt: string | null;
          readonly observedByRunId: string | null;
          readonly observedAt: string | null;
          readonly version: number;
        }>`
          SELECT ui_delivered_at AS uiDeliveredAt, user_viewed_at AS userViewedAt,
                 observed_by_run_id AS observedByRunId, observed_at AS observedAt, version
          FROM exodus_work_deliveries
          WHERE delivery_id = 'deliv-ortho-1'
        `;
        assert.deepStrictEqual(deliveryRow, {
          uiDeliveredAt: T2,
          userViewedAt: null,
          observedByRunId: "run-parent-obs",
          observedAt: T2,
          version: 1,
        });
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(memoryDbLayer))),
  );

  it.effect(
    "bumps Room read-state version monotonically on committed to deleted and publishing to deleted",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedBaseTopology();
        const reply = yield* beginRoomReply({
          roomId: ROOM_ID,
          botId: BOT_ACTIVE,
          bindingId: BIND_ROOM_1,
          bindingGeneration: POS_ONE,
          nativeThreadId: THREAD_ROOM_1,
          nativeRunId: RunId.make("run-room-del"),
          nativeMessageId: NativeMessageId.make("native-room-del"),
          bodyText: "Committed reply before deletion",
          requestId: RequestId.make("req-begin-del"),
        });
        assert.strictEqual(reply.kind, "published");
        if (reply.kind !== "published") return;

        yield* commitRoomReply({
          roomId: ROOM_ID,
          messageId: reply.message.messageId,
          botId: BOT_ACTIVE,
          bindingId: BIND_ROOM_1,
          bindingGeneration: POS_ONE,
          bodyText: "Committed reply before deletion",
          requestId: RequestId.make("req-commit-del"),
        });

        const beforeDelete = yield* readConversationReadStateInTx(sql, CONV_ROOM);
        assert.strictEqual(beforeDelete!.unreadCount, 1);
        assert.strictEqual(
          beforeDelete!.firstUnreadAnchor?.kind === "room_seq" &&
            beforeDelete!.firstUnreadAnchor.seq,
          1,
        );

        yield* sql`
          UPDATE exodus_room_messages
          SET publication_status = 'deleted', revision = revision + 1, updated_at = ${T3}
          WHERE message_id = ${reply.message.messageId}
        `;

        const afterDelete = yield* readConversationReadStateInTx(sql, CONV_ROOM);
        assert.strictEqual(afterDelete!.unreadCount, 0);
        assert.isNull(afterDelete!.firstUnreadAnchor);
        assert.isTrue(afterDelete!.version > beforeDelete!.version);

        const publishingState = projectRoomReadState({
          conversation: {
            conversationId: CONV_ROOM,
            kind: "room",
            roomId: ROOM_ID,
            updatedAt: IsoDateTime.make(T0),
          },
          cursorRow: undefined,
          roomId: ROOM_ID,
          rows: [
            {
              messageId: reply.message.messageId,
              seq: 1,
              authorKind: "bot",
              publicationStatus: "publishing",
              updatedAt: IsoDateTime.make(T1),
            },
          ],
        });
        const deletedFromPublishing = projectRoomReadState({
          conversation: {
            conversationId: CONV_ROOM,
            kind: "room",
            roomId: ROOM_ID,
            updatedAt: IsoDateTime.make(T0),
          },
          cursorRow: undefined,
          roomId: ROOM_ID,
          rows: [
            {
              messageId: reply.message.messageId,
              seq: 1,
              authorKind: "bot",
              publicationStatus: "deleted",
              updatedAt: IsoDateTime.make(T2),
            },
          ],
        });
        assert.isTrue(deletedFromPublishing.version > publishingState.version);
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(memoryDbLayer))),
  );

  it.effect(
    "streams an advancing Main read-state version when a project child is deleted and Main continues",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedBaseTopology();
        const projectId = ProjectId.make("project-with-old-segment");
        yield* sql`
          UPDATE exodus_execution_bindings SET project_id = ${projectId}
          WHERE binding_id = ${BIND_MAIN_1}
        `;
        yield* seedNativeThread(THREAD_MAIN_1, projectId, "Old project segment");
        yield* seedNativeThread(THREAD_MAIN_2, ProjectId.make("other-project"), "Continuing segment");
        yield* seedFinalizedReply(THREAD_MAIN_1, "old reply", 1, T1);
        yield* seedFinalizedReply(THREAD_MAIN_1, "another old reply", 2, T2);
        yield* seedFinalizedReply(THREAD_MAIN_2, "continuing reply", 1, T3);

        const synchronized = yield* Deferred.make<void>();
        const deletionSeen = yield* Deferred.make<void>();
        const subscribe = yield* makeProjectionSubscription();
        let client = emptyDomainProjectionState;
        const fiber = yield* subscribe({ after: null }).pipe(
          Stream.mapEffect((item) => Effect.gen(function* () {
            client = applyDomainProjectionStreamItem(client, item);
            if (item.kind === "synchronized") yield* Deferred.succeed(synchronized, undefined);
            const change = item.kind === "delta" ? item.delta.event.change : undefined;
            if (
              change?.kind !== "upsert" ||
              change.entity.entity !== "conversation_read_state" ||
              change.entity.value.conversationId !== CONV_MAIN
            ) return false;
            const state = change.entity.value;
            assert.deepEqual(client.conversationReadStates[CONV_MAIN], state);
            if (state.unreadCount === 1) yield* Deferred.succeed(deletionSeen, undefined);
            return state.unreadCount === 2;
          })),
          Stream.takeUntil(Boolean),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* Deferred.await(synchronized);
        const before = client.conversationReadStates[CONV_MAIN]!;
        assert.equal(before.unreadCount, 3);

        const deleteProjectThread = makeDeleteProjectThread({
          eventSink: yield* EventSink.EventSinkV2,
          idAllocator: yield* IdAllocator.IdAllocatorV2,
          threadCommands: yield* ThreadCommandExecutor.ThreadCommandExecutor,
          threadProjections: yield* ProjectionStore.ProjectionStoreV2,
        });
        yield* deleteProjectThread({
          projectId,
          commandId: CommandId.make("force-delete-old-project"),
          threadId: THREAD_MAIN_1,
        });
        yield* Deferred.await(deletionSeen);
        const afterDeletion = client.conversationReadStates[CONV_MAIN]!;
        assert.equal(afterDeletion.unreadCount, 1);
        assert.isAbove(afterDeletion.version, before.version);
        assert.deepEqual(yield* readConversationReadStateInTx(sql, CONV_MAIN), afterDeletion);

        yield* seedFinalizedReply(THREAD_MAIN_2, "new reply", 2, T4);
        yield* Fiber.join(fiber);
        const afterReply = client.conversationReadStates[CONV_MAIN]!;
        assert.equal(afterReply.unreadCount, 2);
        assert.isAbove(afterReply.version, afterDeletion.version);
        assert.isNull(client.resync);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            EventSink.layer.pipe(
              Layer.provideMerge(
                Layer.merge(NativeEvents.layerFromOrchestrationEventStore, ProjectionStore.layer),
              ),
            ),
            IdAllocator.layer,
            ThreadCommandExecutor.layer,
          ).pipe(Layer.provideMerge(Layer.fresh(memoryDbLayer))),
        ),
      ),
  );

  it.effect(
    "keeps Main/Fork read-state version strictly monotonic across run rollback and subsequent reply",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedBaseTopology();
        const events = yield* EventStore.OrchestrationEventStore;
        const subscribe = yield* makeProjectionSubscription();

        for (let i = 0; i < 10; i++) yield* Effect.yieldNow;

        const synced = yield* Deferred.make<void>();
        type DeltaStreamItem = Extract<DomainProjectionStreamItem, { kind: "delta" }>;
        const isMainReadDelta = (item: DomainProjectionStreamItem): item is DeltaStreamItem =>
          item.kind === "delta" &&
          item.delta.event.change.kind === "upsert" &&
          item.delta.event.change.entity.entity === "conversation_read_state" &&
          item.delta.event.change.entity.value.conversationId === CONV_MAIN;

        const firstDeltaSeen = yield* Deferred.make<void>();
        const secondDeltaSeen = yield* Deferred.make<void>();
        let seenCount = 0;

        const subFiber = yield* subscribe({ after: null }).pipe(
          Stream.tap((item) => {
            if (item.kind === "synchronized") {
              return Effect.asVoid(Deferred.succeed(synced, undefined));
            }
            if (isMainReadDelta(item)) {
              seenCount += 1;
              if (seenCount === 1) return Effect.asVoid(Deferred.succeed(firstDeltaSeen, undefined));
              if (seenCount === 2) return Effect.asVoid(Deferred.succeed(secondDeltaSeen, undefined));
            }
            return Effect.void;
          }),
          Stream.filter(isMainReadDelta),
          Stream.take(3),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(synced);

        const firstItem = yield* seedTimelineItem({
          threadId: THREAD_MAIN_1,
          runId: "run-rb-1",
          runOrdinal: 1,
          turnItemId: "item-rb-bot-1",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        const [msgStored] = yield* events.appendAgentEvents({
          events: [
            {
              id: EventId.make("evt-rb-msg-1"),
              type: "message.updated",
              threadId: THREAD_MAIN_1,
              occurredAt: DateTime.makeUnsafe(T1),
              payload: {
                id: firstItem.messageId,
                threadId: THREAD_MAIN_1,
                runId: RunId.make("run-rb-1"),
                nodeId: null,
                role: "assistant",
                text: "First reply before rollback",
                attachments: [],
                streaming: false,
                createdAt: DateTime.makeUnsafe(T1),
                updatedAt: DateTime.makeUnsafe(T1),
                createdBy: "agent",
                creationSource: "provider",
              },
            },
          ],
        });
        yield* events.publishCommitted([msgStored!]);
        yield* Deferred.await(firstDeltaSeen);

        yield* sql`
          UPDATE orchestration_v2_projection_runs
          SET status = 'rolled_back',
              completed_at = ${T2},
              payload_json = json_set(payload_json, '$.status', 'rolled_back', '$.completedAt', ${T2})
          WHERE run_id = 'run-rb-1'
        `;
        const [rbStored] = yield* events.appendAgentEvents({
          events: [
            {
              id: EventId.make("evt-rb-run-1"),
              type: "run.updated",
              threadId: THREAD_MAIN_1,
              runId: RunId.make("run-rb-1"),
              occurredAt: DateTime.makeUnsafe(T2),
              payload: {
                id: RunId.make("run-rb-1"),
                threadId: THREAD_MAIN_1,
                ordinal: POS_ONE,
                providerInstanceId: ProviderInstanceId.make("pi"),
                modelSelection: {
                  instanceId: ProviderInstanceId.make("pi"),
                  model: TrimmedNonEmptyString.make("local/fixture"),
                },
                providerThreadId: ProviderThreadId.make("pi-thr-rc"),
                userMessageId: NativeMessageId.make("msg-rb-user-1"),
                rootNodeId: null,
                activeAttemptId: null,
                status: "rolled_back",
                requestedAt: DateTime.makeUnsafe(T1),
                startedAt: DateTime.makeUnsafe(T1),
                completedAt: DateTime.makeUnsafe(T2),
                checkpointId: null,
                contextHandoffId: null,
              },
            },
          ],
        });
        yield* events.publishCommitted([rbStored!]);
        yield* Deferred.await(secondDeltaSeen);

        const nextItem = yield* seedTimelineItem({
          threadId: THREAD_MAIN_1,
          runId: "run-rb-2",
          runOrdinal: 2,
          turnItemId: "item-rb-bot-2",
          ordinal: 2,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T3,
        });
        const [nextMsgStored] = yield* events.appendAgentEvents({
          events: [
            {
              id: EventId.make("evt-rb-msg-2"),
              type: "message.updated",
              threadId: THREAD_MAIN_1,
              occurredAt: DateTime.makeUnsafe(T3),
              payload: {
                id: nextItem.messageId,
                threadId: THREAD_MAIN_1,
                runId: RunId.make("run-rb-2"),
                nodeId: null,
                role: "assistant",
                text: "Next reply after rollback",
                attachments: [],
                streaming: false,
                createdAt: DateTime.makeUnsafe(T3),
                updatedAt: DateTime.makeUnsafe(T3),
                createdBy: "agent",
                creationSource: "provider",
              },
            },
          ],
        });
        yield* events.publishCommitted([nextMsgStored!]);

        const collected = yield* Fiber.join(subFiber);
        const states = [...collected].map((item) => {
          assert.strictEqual(item.delta.event.change.kind, "upsert");
          if (
            item.delta.event.change.kind === "upsert" &&
            item.delta.event.change.entity.entity === "conversation_read_state"
          ) {
            return item.delta.event.change.entity.value;
          }
          throw new Error("Expected conversation_read_state delta");
        });
        assert.strictEqual(states.length, 3);
        assert.strictEqual(states[0]!.unreadCount, 1);
        assert.strictEqual(states[1]!.unreadCount, 0);
        assert.isNull(states[1]!.firstUnreadAnchor);
        assert.isTrue(states[1]!.version > states[0]!.version);
        assert.strictEqual(states[2]!.unreadCount, 1);
        assert.strictEqual(
          states[2]!.firstUnreadAnchor?.kind === "timeline_item" &&
            states[2]!.firstUnreadAnchor.turnItemId,
          nextItem.turnItemId,
        );
        assert.isTrue(states[2]!.version > states[1]!.version);

        const marked = yield* dispatchMarkRead({
          requestId: "req-rb-mark-next",
          conversationId: CONV_MAIN,
          anchor: {
            kind: "timeline_item",
            bindingId: BIND_MAIN_1,
            turnItemId: nextItem.turnItemId,
          },
        });
        assert.strictEqual(marked.outcome.kind, "success");
        if (marked.outcome.kind === "success") {
          assert.isTrue(marked.outcome.value.advanced);
          assert.strictEqual(marked.outcome.value.readState.unreadCount, 0);
          assert.isTrue(marked.outcome.value.readState.version > states[2]!.version);
        }
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(memoryDbLayer))),
  );

  it.effect(
    "treats backward non-assistant anchors behind read-ahead as idempotent no-ops",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedBaseTopology();
        const streamTurn = (yield* seedTimelineItem({
          threadId: THREAD_MAIN_1,
          runId: "run-na-1",
          runOrdinal: 1,
          turnItemId: "item-na-stream",
          ordinal: 1,
          role: "assistant",
          status: "running",
          streaming: true,
          timestamp: T0,
        })).turnItemId;
        const userTurn = (yield* seedTimelineItem({
          threadId: THREAD_MAIN_1,
          runId: "run-na-2",
          runOrdinal: 2,
          turnItemId: "item-na-user",
          ordinal: 2,
          role: "user",
          status: "completed",
          streaming: false,
          timestamp: T1,
        })).turnItemId;
        const botTurn = (yield* seedTimelineItem({
          threadId: THREAD_MAIN_1,
          runId: "run-na-2",
          runOrdinal: 2,
          turnItemId: "item-na-bot",
          ordinal: 3,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T2,
        })).turnItemId;

        const ahead = yield* dispatchMarkRead({
          requestId: "req-na-ahead",
          conversationId: CONV_MAIN,
          anchor: { kind: "timeline_item", bindingId: BIND_MAIN_1, turnItemId: botTurn },
          deviceSource: "device-primary",
        });
        assert.strictEqual(ahead.outcome.kind, "success");
        if (ahead.outcome.kind !== "success") return;
        assert.isTrue(ahead.outcome.value.advanced);
        assert.strictEqual(ahead.outcome.value.readState.unreadCount, 0);

        const [cursorBefore] = yield* sql<{
          readonly cursorVersion: number;
          readonly lastDeviceSource: string | null;
          readonly readAheadAnchorsJson: string;
        }>`
          SELECT cursor_version AS cursorVersion,
                 last_device_source AS lastDeviceSource,
                 read_ahead_anchors_json AS readAheadAnchorsJson
          FROM exodus_conversation_read_cursors
          WHERE conversation_id = ${CONV_MAIN}
        `;

        const backwardUser = yield* dispatchMarkRead({
          requestId: "req-na-backward-user",
          conversationId: CONV_MAIN,
          anchor: { kind: "timeline_item", bindingId: BIND_MAIN_1, turnItemId: userTurn },
          deviceSource: "device-secondary",
        });
        assert.strictEqual(backwardUser.outcome.kind, "success");
        if (backwardUser.outcome.kind === "success") {
          assert.isFalse(backwardUser.outcome.value.advanced);
          assert.strictEqual(
            backwardUser.outcome.value.readState.version,
            ahead.outcome.value.readState.version,
          );
          assert.strictEqual(
            backwardUser.outcome.value.readState.lastDeviceSource,
            "device-primary",
          );
        }

        const [cursorAfter] = yield* sql<{
          readonly cursorVersion: number;
          readonly lastDeviceSource: string | null;
          readonly readAheadAnchorsJson: string;
        }>`
          SELECT cursor_version AS cursorVersion,
                 last_device_source AS lastDeviceSource,
                 read_ahead_anchors_json AS readAheadAnchorsJson
          FROM exodus_conversation_read_cursors
          WHERE conversation_id = ${CONV_MAIN}
        `;
        assert.deepStrictEqual(cursorAfter, cursorBefore);

        // Advancing from a higher non-assistant anchor to a later finalized reply preserves
        // the non-assistant anchor so marking an earlier non-assistant entry stays idempotent.
        const entries = [
          {
            displayOrder: 0,
            effectiveTimeMs: 1,
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN_1,
            bindingGeneration: POS_ONE,
            threadId: THREAD_MAIN_1,
            projectId: null,
            turnItemId: streamTurn,
            runId: RunId.make("run-na-1"),
            messageId: null,
            itemType: "assistant_message" as const,
            itemStatus: "running" as const,
            messageStreaming: true,
            ordinal: 1,
            updatedAt: T0,
            createdAt: T0,
          },
          {
            displayOrder: 1,
            effectiveTimeMs: 2,
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN_1,
            bindingGeneration: POS_ONE,
            threadId: THREAD_MAIN_1,
            projectId: null,
            turnItemId: userTurn,
            runId: RunId.make("run-na-2"),
            messageId: null,
            itemType: "user_message" as const,
            itemStatus: "completed" as const,
            messageStreaming: false,
            ordinal: 2,
            updatedAt: T1,
            createdAt: T1,
          },
          {
            displayOrder: 2,
            effectiveTimeMs: 3,
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN_1,
            bindingGeneration: POS_ONE,
            threadId: THREAD_MAIN_1,
            projectId: null,
            turnItemId: TurnItemId.make("item-na-user-2"),
            runId: RunId.make("run-na-3"),
            messageId: null,
            itemType: "user_message" as const,
            itemStatus: "completed" as const,
            messageStreaming: false,
            ordinal: 3,
            updatedAt: T2,
            createdAt: T2,
          },
          {
            displayOrder: 3,
            effectiveTimeMs: 4,
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN_1,
            bindingGeneration: POS_ONE,
            threadId: THREAD_MAIN_1,
            projectId: null,
            turnItemId: botTurn,
            runId: RunId.make("run-na-3"),
            messageId: null,
            itemType: "assistant_message" as const,
            itemStatus: "completed" as const,
            messageStreaming: false,
            ordinal: 4,
            updatedAt: T3,
            createdAt: T3,
          },
        ];
        const step1 = advanceTimelineReadState({
          conversation: {
            conversationId: CONV_MAIN,
            kind: "main",
            roomId: null,
            updatedAt: IsoDateTime.make(T0),
          },
          cursorRow: undefined,
          timelineSequence: 1,
          entries,
          anchor: {
            kind: "timeline_item",
            bindingId: BIND_MAIN_1,
            turnItemId: TurnItemId.make("item-na-user-2"),
          },
          deviceSource: null,
          now: IsoDateTime.make(T2),
        });
        assert.strictEqual(step1.kind, "ok");
        if (step1.kind !== "ok") return;
        const step2 = advanceTimelineReadState({
          conversation: {
            conversationId: CONV_MAIN,
            kind: "main",
            roomId: null,
            updatedAt: IsoDateTime.make(T0),
          },
          cursorRow: {
            conversationId: CONV_MAIN,
            conversationKind: "main",
            anchorBindingId: null,
            anchorTurnItemId: null,
            anchorMessageId: null,
            anchorEffectiveTimeMs: null,
            readAheadAnchors: step1.value.readAheadAnchors,
            roomId: null,
            roomCommittedSeq: null,
            roomMessageId: null,
            roomReadAheadSeqs: [],
            lastDeviceSource: null,
            cursorVersion: step1.value.cursorVersion,
            markedAt: step1.value.markedAt,
            updatedAt: step1.value.updatedAt,
          },
          entries,
          timelineSequence: 1,
          anchor: { kind: "timeline_item", bindingId: BIND_MAIN_1, turnItemId: botTurn },
          deviceSource: null,
          now: IsoDateTime.make(T3),
        });
        assert.strictEqual(step2.kind, "ok");
        if (step2.kind !== "ok") return;
        const step3 = advanceTimelineReadState({
          conversation: {
            conversationId: CONV_MAIN,
            kind: "main",
            roomId: null,
            updatedAt: IsoDateTime.make(T0),
          },
          cursorRow: {
            conversationId: CONV_MAIN,
            conversationKind: "main",
            anchorBindingId: null,
            anchorTurnItemId: null,
            anchorMessageId: null,
            anchorEffectiveTimeMs: null,
            readAheadAnchors: step2.value.readAheadAnchors,
            roomId: null,
            roomCommittedSeq: null,
            roomMessageId: null,
            roomReadAheadSeqs: [],
            lastDeviceSource: null,
            cursorVersion: step2.value.cursorVersion,
            markedAt: step2.value.markedAt,
            updatedAt: step2.value.updatedAt,
          },
          entries,
          timelineSequence: 1,
          anchor: { kind: "timeline_item", bindingId: BIND_MAIN_1, turnItemId: userTurn },
          deviceSource: null,
          now: IsoDateTime.make(T4),
        });
        assert.strictEqual(step3.kind, "ok");
        if (step3.kind === "ok") {
          assert.isFalse(step3.value.advanced);
        }
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(memoryDbLayer))),
  );

  it.effect(
    "reconciles pre-boot finalized assistant replies once on observer startup without duplicating across restarts",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-read-cursor-boot-"));
          const dbPath = NodePath.join(dir, "state.sqlite");
          const makeBareFileDbLayer = () =>
            admissionLayer.pipe(
              Layer.provideMerge(
                Sqlite.layerFromPath(dbPath).pipe(
                  Layer.provide(Migrations.layerSqliteMigrator),
                  Layer.provide(NodeServices.layer),
                ),
              ),
              Layer.provideMerge(NodeServices.layer),
            );

          yield* Effect.ensuring(
            Effect.gen(function* () {
              // Phase 1: commit a finalized reply while the observer is offline.
              yield* Effect.gen(function* () {
                const events = yield* EventStore.OrchestrationEventStore;
                yield* seedBaseTopology();
                yield* seedTimelineItem({
                  threadId: THREAD_MAIN_1,
                  runId: "run-boot-1",
                  runOrdinal: 1,
                  turnItemId: "item-boot-bot-1",
                  ordinal: 1,
                  role: "assistant",
                  status: "completed",
                  streaming: false,
                  timestamp: T1,
                });
                const initialEvents = yield* events.readExodusEventsPage({
                  afterSequence: 0,
                  throughSequence: yield* events.latestExodusSequence,
                  limit: 50,
                });
                assert.strictEqual(
                  initialEvents.filter(
                    ({ event }) =>
                      event.change.kind === "upsert" &&
                      event.change.entity.entity === "conversation_read_state",
                  ).length,
                  0,
                );
              }).pipe(Effect.provide(Layer.fresh(makeBareFileDbLayer())));

              // Phase 2: boot with observer and verify startup emits catch-up delta.
              yield* Effect.scoped(
                Effect.gen(function* () {
                  const events = yield* EventStore.OrchestrationEventStore;
                  const sub = yield* events.subscribeExodusCommits;
                  while (true) {
                    const page = yield* events.readExodusEventsPage({
                      afterSequence: 0,
                      throughSequence: yield* events.latestExodusSequence,
                      limit: 50,
                    });
                    const readStateEvents = page.filter(
                      ({ event }) =>
                        event.change.kind === "upsert" &&
                        event.change.entity.entity === "conversation_read_state" &&
                        event.change.entity.value.conversationId === CONV_MAIN,
                    );
                    if (readStateEvents.length > 0) {
                      assert.strictEqual(readStateEvents.length, 1);
                      const change = readStateEvents[0]!.event.change;
                      if (
                        change.kind === "upsert" &&
                        change.entity.entity === "conversation_read_state"
                      ) {
                        assert.strictEqual(change.entity.value.unreadCount, 1);
                      }
                      break;
                    }
                    yield* PubSub.take(sub.commits);
                  }
                }).pipe(Effect.provide(Layer.fresh(makeFileDbLayer(dbPath)))),
              );

              // Phase 3: restart again with no new replies and verify zero duplicate events.
              yield* Effect.gen(function* () {
                const events = yield* EventStore.OrchestrationEventStore;
                for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
                const page = yield* events.readExodusEventsPage({
                  afterSequence: 0,
                  throughSequence: yield* events.latestExodusSequence,
                  limit: 50,
                });
                const readStateEvents = page.filter(
                  ({ event }) =>
                    event.change.kind === "upsert" &&
                    event.change.entity.entity === "conversation_read_state" &&
                    event.change.entity.value.conversationId === CONV_MAIN,
                );
                assert.strictEqual(readStateEvents.length, 1);
              }).pipe(Effect.provide(Layer.fresh(makeFileDbLayer(dbPath))));
            }),
            Effect.sync(() => {
              NodeFS.rmSync(dir, { recursive: true, force: true });
            }),
          );
        }),
      ),
  );

  it.effect(
    "excludes deleting/deleted Bots and deleted threads from read-cursor queries and cleans up cursor rows on permanent deletion",
    () => {
      const makeDeletionTestLayer = () =>
        Layer.unwrap(
          Effect.gen(function* () {
            const { dbPath } = yield* ServerConfig.ServerConfig;
            const folders = Layer.mock(ManagedProjectFolders)({
              namedProjectsRoot: "/fixture",
              isScratchProject: () => Effect.succeed(true),
            });
            const authorization = layerSourceAuthorizationWithFolders(folders);
            const native = EventSink.layer.pipe(
              Layer.provideMerge(Layer.merge(NativeEvents.layer, ProjectionStore.layer)),
            );
            const domains = Layer.mergeAll(
              admissionLayer,
              layerBotLifecycleParticipants,
              native,
              IdAllocator.layer,
              RichContentService.layer.pipe(
                Layer.provide(layerRichContentSources),
                Layer.provideMerge(authorization),
              ),
            ).pipe(
              Layer.provideMerge(
                layerSnapshotPersonaVersions.pipe(Layer.provideMerge(Persona.layer)),
              ),
            );
            return lifecycleLayer.pipe(
              Layer.provideMerge(domains),
              Layer.provideMerge(EventStore.layer),
              Layer.provideMerge(
                Sqlite.layerFromPath(dbPath).pipe(Layer.provide(Migrations.layerSqliteMigrator)),
              ),
            );
          }),
        ).pipe(
          Layer.provideMerge(ServerConfig.layerTest("/fixture", { prefix: "exodus-rc-del-" })),
          Layer.provideMerge(NodeServices.layer),
        );

      return Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const lifecycle = yield* LifecycleService;
        yield* fs.makeDirectory(path.join(config.stateDir, "avatars"), { recursive: true });

        const { result: botARes } = yield* createBotInTx(
          { name: "BotA", identityColor: "sage" },
          undefined,
        );
        const { result: botBRes } = yield* createBotInTx(
          { name: "BotB", identityColor: "blue" },
          undefined,
        );
        const botA = botARes.bot.botId;
        const botB = botBRes.bot.botId;
        const convMainA = botARes.mainConversation.conversationId;
        const convMainB = botBRes.mainConversation.conversationId;
        const convForkA = ConversationId.make("conv-del-fork-a");

        const bindMainA = BindingId.make("bind-del-main-a");
        const bindForkA = BindingId.make("bind-del-fork-a");
        const bindMainB = BindingId.make("bind-del-main-b");
        const bindMainBDeleted = BindingId.make("bind-del-main-b-deleted");
        const threadMainA = ThreadId.make("thread-del-main-a");
        const threadForkA = ThreadId.make("thread-del-fork-a");
        const threadMainB = ThreadId.make("thread-del-main-b");
        const threadMainBDeleted = ThreadId.make("thread-del-main-b-deleted");

        yield* sql`
          INSERT INTO exodus_conversations (
            conversation_id, kind, bot_id, room_id, version, created_at, updated_at
          ) VALUES (${convForkA}, 'fork', ${botA}, NULL, 1, ${T0}, ${T0})
        `;
        yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
            thread_id, status, invalidation_reason, version, created_at, updated_at
          ) VALUES
            (${bindMainA}, ${convMainA}, ${botA}, 'bot_main', 1, NULL, '/ws', ${threadMainA}, 'valid', NULL, 1, ${T0}, ${T0}),
            (${bindForkA}, ${convForkA}, ${botA}, 'bot_fork', 1, NULL, '/ws', ${threadForkA}, 'valid', NULL, 1, ${T0}, ${T0}),
            (${bindMainB}, ${convMainB}, ${botB}, 'bot_main', 1, NULL, '/ws', ${threadMainB}, 'valid', NULL, 1, ${T0}, ${T0}),
            (${bindMainBDeleted}, ${convMainB}, ${botB}, 'bot_main', 2, NULL, '/ws', ${threadMainBDeleted}, 'invalidated', 'segment_restarted', 1, ${T0}, ${T0})
        `;
        yield* sql`
          INSERT INTO exodus_forks (
            fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
            mode, binding_id, title, status, version, created_at, updated_at
          ) VALUES (
            ${convForkA}, ${botA}, ${convMainA}, ${bindMainA}, ${threadMainA},
            'summary_continuation', ${bindForkA}, 'BotA Fork', 'active', 1, ${T0}, ${T0}
          )
        `;

        const projectId = ProjectId.make("test-project");
        yield* seedNativeThread(threadMainA, projectId, "BotA Main");
        yield* seedNativeThread(threadForkA, projectId, "BotA Fork");
        yield* seedNativeThread(threadMainB, projectId, "BotB Main");
        yield* seedNativeThread(threadMainBDeleted, projectId, "BotB Deleted Thread");

        const {
          result: { room },
        } = yield* createRoomInTx({
          name: "Shared Deletion Room",
          coordinatorBotId: botB,
          memberBotIds: [botA],
        });
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            'src-del-room-1', 'room', ${room.roomId}, 'room_message', ${room.roomId}, 'rmsg-del-1',
            'bot', ${botB}, 1, 'd-del-room', 'committed', ${T0}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
            publication_status, mentions_json, body_text, created_at, updated_at
          ) VALUES (
            'rmsg-del-1', ${room.roomId}, 1, 'bot', ${botB}, 'src-del-room-1', 1,
            'committed', '[]', 'Room message', ${T0}, ${T0}
          )
        `;

        yield* seedTimelineItem({
          threadId: threadMainA,
          runId: "run-del-main-a",
          runOrdinal: 1,
          turnItemId: "item-del-main-a",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        yield* seedTimelineItem({
          threadId: threadForkA,
          runId: "run-del-fork-a",
          runOrdinal: 1,
          turnItemId: "item-del-fork-a",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        yield* seedTimelineItem({
          threadId: threadMainB,
          runId: "run-del-main-b",
          runOrdinal: 1,
          turnItemId: "item-del-main-b",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        yield* seedTimelineItem({
          threadId: threadMainBDeleted,
          runId: "run-del-main-b-thr",
          runOrdinal: 1,
          turnItemId: "item-del-main-b-thr",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });

        yield* markConversationReadInTx(sql, {
          conversationId: convMainA,
          anchor: {
            kind: "timeline_item",
            bindingId: bindMainA,
            turnItemId: TurnItemId.make("item-del-main-a"),
          },
          deviceSource: null,
        });
        yield* markConversationReadInTx(sql, {
          conversationId: convForkA,
          anchor: {
            kind: "timeline_item",
            bindingId: bindForkA,
            turnItemId: TurnItemId.make("item-del-fork-a"),
          },
          deviceSource: null,
        });
        yield* markConversationReadInTx(sql, {
          conversationId: convMainB,
          anchor: {
            kind: "timeline_item",
            bindingId: bindMainB,
            turnItemId: TurnItemId.make("item-del-main-b"),
          },
          deviceSource: null,
        });
        yield* markConversationReadInTx(sql, {
          conversationId: room.conversationId,
          anchor: { kind: "room_seq", roomId: room.roomId, seq: POS_ONE },
          deviceSource: null,
        });

        // Deleted native thread turn items must not surface as unread replies.
        assert.strictEqual((yield* readConversationReadStateInTx(sql, convMainB))!.unreadCount, 1);
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET deleted_at = ${T2}
          WHERE thread_id = ${threadMainBDeleted}
        `;
        const convMainBState = yield* readConversationReadStateInTx(sql, convMainB);
        assert.strictEqual(convMainBState!.unreadCount, 0);

        const beforePages = yield* readConversationReadStatesPageInTx(sql, undefined, 50);
        const beforeIds = new Set(beforePages.map((item) => item.conversationId));
        assert.isTrue(beforeIds.has(convMainA));
        assert.isTrue(beforeIds.has(convForkA));
        assert.isTrue(beforeIds.has(convMainB));
        assert.isTrue(beforeIds.has(room.conversationId));

        const deleteReceipt = yield* lifecycle.dispatch({
          requestId: RequestId.make("req-del-bot-a"),
          command: BotPermanentDeleteCommand,
          payload: { botId: botA, successorMainBotId: botB },
        });
        assert.strictEqual(deleteReceipt.outcome.kind, "success");
        const job = yield* readDeletionJobInTx({ botId: botA });
        assert.strictEqual(job?.status, "completed");

        const remainingCursors = yield* sql<{ readonly conversationId: string }>`
          SELECT conversation_id AS conversationId
          FROM exodus_conversation_read_cursors
          ORDER BY conversation_id ASC
        `;
        assert.deepStrictEqual(
          remainingCursors.map((row) => row.conversationId),
          [convMainB, room.conversationId].sort(),
        );

        const afterPages = yield* readConversationReadStatesPageInTx(sql, undefined, 50);
        const afterIds = new Set(afterPages.map((item) => item.conversationId));
        assert.isFalse(afterIds.has(convMainA));
        assert.isFalse(afterIds.has(convForkA));
        assert.isTrue(afterIds.has(convMainB));
        assert.isTrue(afterIds.has(room.conversationId));
        assert.isUndefined(yield* readConversationReadStateInTx(sql, convMainA));
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(makeDeletionTestLayer())));
    },
  );
});

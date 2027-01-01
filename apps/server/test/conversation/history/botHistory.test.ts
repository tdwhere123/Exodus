import { describe, expect, it } from "@effect/vitest";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { ExecutionSnapshot } from "@exodus/contracts/execution";
import {
  BotHistoryCursor,
  BotHistoryToolNames,
  HistorySearchToolName,
  type BotHistoryReadResult,
} from "@exodus/contracts/conversation";
import {
  BindingId,
  BotId,
  ConversationId,
  IsoDateTime,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  RoomId,
  RunId,
  SourceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { parseHistoryLinkHref } from "@exodus/shared/historyLinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotHistoryService from "../../../src/conversation/history/BotHistoryService.ts";
import {
  encodeBotHistoryCursor,
  loadTimelineHistoryIndexInTx,
} from "../../../src/conversation/history/historyEntries.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import { readVisibleThreadTurnItemsInTx } from "../../../src/execution/projection/timeline/timelineIndex.ts";
import {
  HISTORY_RECORD_INACCESSIBLE_REASON,
  loadAuthorizedConversationsInTx,
  type BotHistoryPrincipal,
} from "../../../src/conversation/history/historyScope.ts";
import {
  associateExecutionRun,
  freezeExecutionSnapshot,
  SnapshotPersonaVersions,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { noPersonaVersions } from "../../../src/execution/context/stableContext.ts";
import * as ManagedProjectFolders from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { layerWithManagedFolders } from "../../access/session/Authorization.testkit.ts";
import { traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";

const decodeSnapshotAdmission = Schema.decodeEffect(
  ExecutionSnapshot.mapFields(({ personaVersionRefs: _refs, ...fields }) => fields),
);

const PROJ_ALPHA = ProjectId.make("proj-hist-alpha");
const PROVIDER_INSTANCE = ProviderInstanceId.make("pi-default");
const ALL_HISTORY_TOOLS = BotHistoryToolNames.map((name) => `mcp__exodus__${name}`);

const scratchFoldersLayer = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
  namedProjectsRoot: "/fixture",
});

const historyLayer = BotHistoryService.layer.pipe(
  Layer.provideMerge(layerWithManagedFolders(scratchFoldersLayer)),
);

const BASE = DateTime.makeUnsafe("2026-11-20T10:00:00.000Z");
const isoAt = (minutes: number) =>
  IsoDateTime.make(DateTime.formatIso(DateTime.add(BASE, { minutes })));

const BOT_A = BotId.make("bot-hist-a");
const BOT_B = BotId.make("bot-hist-b");
const CONV_A_MAIN = ConversationId.make("conv-hist-a-main");
const CONV_A_FORK = ConversationId.make("conv-hist-a-fork");
const CONV_A_PROJ_FORK = ConversationId.make("conv-hist-a-proj-fork");
const CONV_B_MAIN = ConversationId.make("conv-hist-b-main");
const CONV_ROOM_ACTIVE = ConversationId.make("conv-hist-room-active");
const CONV_ROOM_REMOVED = ConversationId.make("conv-hist-room-removed");
const ROOM_ACTIVE = RoomId.make("room-hist-active");
const ROOM_REMOVED = RoomId.make("room-hist-removed");

const BIND_A_SEG1 = BindingId.make("bind-hist-a-seg1");
const BIND_A_SEG2 = BindingId.make("bind-hist-a-seg2");
const BIND_A_FORK = BindingId.make("bind-hist-a-fork");
const BIND_A_PROJ_FORK = BindingId.make("bind-hist-a-proj-fork");
const BIND_A_ROOM = BindingId.make("bind-hist-a-room");
const BIND_A_WORKER = BindingId.make("bind-hist-a-worker");
const BIND_B_MAIN = BindingId.make("bind-hist-b-main");

const THREAD_A_SEG1 = ThreadId.make("thread-hist-a-seg1");
const THREAD_A_SEG2 = ThreadId.make("thread-hist-a-seg2");
const THREAD_A_FORK = ThreadId.make("thread-hist-a-fork");
const THREAD_A_PROJ_FORK = ThreadId.make("thread-hist-a-proj-fork");
const THREAD_A_ROOM = ThreadId.make("thread-hist-a-room");
const THREAD_A_WORKER = ThreadId.make("thread-hist-a-worker");
const THREAD_B_MAIN = ThreadId.make("thread-hist-b-main");

const callerAMain: ExecutionCallerContext = {
  bindingId: BIND_A_SEG2,
  conversationId: CONV_A_MAIN,
  botId: BOT_A,
  kind: "bot_main",
  generation: 2,
  projectId: PROJ_ALPHA,
  threadId: THREAD_A_SEG2,
};

const callerAFork: ExecutionCallerContext = {
  bindingId: BIND_A_FORK,
  conversationId: CONV_A_FORK,
  botId: BOT_A,
  kind: "bot_fork",
  generation: 1,
  projectId: null,
  threadId: THREAD_A_FORK,
};

const callerARoom: ExecutionCallerContext = {
  bindingId: BIND_A_ROOM,
  conversationId: CONV_ROOM_ACTIVE,
  botId: BOT_A,
  kind: "room_member",
  generation: 1,
  projectId: null,
  threadId: THREAD_A_ROOM,
};

const callerAWorker: ExecutionCallerContext = {
  bindingId: BIND_A_WORKER,
  conversationId: CONV_A_MAIN,
  botId: BOT_A,
  kind: "ephemeral_worker",
  generation: 1,
  projectId: PROJ_ALPHA,
  threadId: THREAD_A_WORKER,
};

const callerBMain: ExecutionCallerContext = {
  bindingId: BIND_B_MAIN,
  conversationId: CONV_B_MAIN,
  botId: BOT_B,
  kind: "bot_main",
  generation: 1,
  projectId: null,
  threadId: THREAD_B_MAIN,
};

const seedActiveRunPrincipal = Effect.fn("BotHistoryTest.seedActiveRunPrincipal")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly caller: ExecutionCallerContext;
    readonly runId: RunId;
    readonly ordinal: number;
    readonly allowedToolIds?: ReadonlyArray<string>;
    readonly status?: "running" | "completed";
  },
) {
  const { caller, runId, ordinal } = input;
  const status = input.status ?? "running";
  const ts = isoAt(40 + ordinal);
  const effectiveProjectId = caller.projectId ?? null;
  const workspaceJson =
    effectiveProjectId === null
      ? JSON.stringify({ kind: "scratch" })
      : JSON.stringify({ kind: "project", projectId: effectiveProjectId });
  yield* sql`
    INSERT OR IGNORE INTO exodus_threads (thread_id, payload_json) VALUES (
      ${caller.threadId}, json_object(
        'id', ${caller.threadId},
        'projectId', ${effectiveProjectId},
        'workspace', json(${workspaceJson}),
        'title', 'History Test',
        'providerInstanceId', ${PROVIDER_INSTANCE},
        'runtimeMode', 'full-access',
        'interactionMode', 'default',
        'createdAt', ${ts},
        'updatedAt', ${ts}
      )
    )
  `;
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status,
      requested_at, completed_at, payload_json, provider_instance_id
    ) VALUES (
      ${runId}, ${caller.threadId}, ${ordinal}, 'pi', 'pi-thr', ${status},
      ${ts}, ${status === "completed" ? ts : null}, '{}', ${PROVIDER_INSTANCE}
    )
  `;
  const snapshot = yield* decodeSnapshotAdmission({
    snapshotId: `snapshot:${runId}`,
    bindingId: caller.bindingId,
    bindingGeneration: caller.generation,
    conversationId: caller.conversationId,
    projectId: caller.projectId,
    t3ThreadId: caller.threadId,
    workspaceIdentity: {
      cwd: "/workspace",
      cwdSource: "projectRoot",
      trackedRoots: [],
      extraRoots: [],
    },
    modelSelection: {
      instanceId: PROVIDER_INSTANCE,
      model: "openai/gpt-5.4",
      effort: "medium",
    },
    allowedToolIds: [...(input.allowedToolIds ?? ALL_HISTORY_TOOLS)],
    allowedSkillIds: [],
    toolPolicyRevision: 1,
    createdAt: ts,
  });
  const frozen = yield* freezeExecutionSnapshot(snapshot).pipe(
    Effect.provideService(SnapshotPersonaVersions, {
      resolveVersionRefs: () => Effect.succeed(noPersonaVersions),
    }),
  );
  expect(frozen).toBe(true);
  const associated = yield* associateExecutionRun({
    snapshotId: snapshot.snapshotId,
    threadId: caller.threadId,
    runId,
  });
  expect(associated).toBe(true);
  return {
    kind: "credential" as const,
    credential: {
      threadId: caller.threadId,
      providerInstanceId: PROVIDER_INSTANCE,
      execution: {
        bindingId: caller.bindingId,
        bindingGeneration: caller.generation,
        runId,
      },
    },
  } satisfies BotHistoryPrincipal;
});

const seedTurn = Effect.fn("BotHistoryTest.seedTurn")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: ThreadId;
    readonly runId: string;
    readonly turnItemId: string;
    readonly messageId: string;
    readonly ordinal: number;
    readonly text: string;
    readonly minuteOffset: number;
    readonly role: "user" | "assistant";
    readonly createdBy?: "user" | "agent" | "system";
    readonly senderThreadId?: ThreadId;
    readonly sourceOwnerKind?: "bot_private" | "project";
    readonly sourceOwnerId?: string;
    readonly sourceAuthorBotId?: BotId | null;
    readonly sourceId?: SourceId;
    readonly deletedAt?: string | null;
  },
) {
  const ts = isoAt(input.minuteOffset);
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
          startedAt: ts,
          completedAt: ts,
          updatedAt: ts,
          messageId: input.messageId,
          text: input.text,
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
          createdBy: input.createdBy ?? "user",
          creationSource: input.createdBy === "agent" ? "server" : "web",
          ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
          inputIntent: "turn_start",
          status: "completed",
          title: null,
          ordinal: input.ordinal,
          startedAt: ts,
          completedAt: ts,
          updatedAt: ts,
          messageId: input.messageId,
          text: input.text,
          attachments: [],
        },
  );
  yield* sql`
    INSERT OR IGNORE INTO exodus_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status,
      requested_at, completed_at, payload_json, provider_instance_id
    ) VALUES (
      ${input.runId}, ${input.threadId}, ${input.ordinal}, 'pi', 'pi-thr',
      'completed', ${ts}, ${ts}, '{}', ${PROVIDER_INSTANCE}
    )
  `;
  yield* sql`
    INSERT INTO exodus_timeline_items (turn_item_id, thread_id, payload_json)
    VALUES (${input.turnItemId}, ${input.threadId}, ${payload})
  `;
  yield* sql`
    INSERT INTO exodus_messages (
      message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${input.messageId}, ${input.threadId}, ${input.runId}, ${input.role}, 0, ${ts}, ${ts},
      ${JSON.stringify({ id: input.messageId, role: input.role, text: input.text })}
    )
  `;
  if (input.sourceId !== undefined && input.sourceOwnerId !== undefined) {
    const ownerKind = input.sourceOwnerKind ?? "bot_private";
    const authorKind = input.role === "user" ? "user" : "bot";
    const authorBotId =
      input.sourceAuthorBotId !== undefined
        ? input.sourceAuthorBotId
        : authorKind === "user"
          ? null
          : input.sourceOwnerId;
    yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
      ) VALUES (
        ${input.sourceId}, ${ownerKind}, ${input.sourceOwnerId}, 'thread_message',
        ${input.threadId}, ${input.messageId}, ${authorKind}, ${authorBotId},
        1, ${mainMessageDigest(input.text)}, 'committed', ${ts}, ${input.deletedAt ?? null}
      )
    `;
  }
});

const seedRoomMessage = Effect.fn("BotHistoryTest.seedRoomMessage")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly roomId: RoomId;
    readonly messageId: string;
    readonly seq: number;
    readonly authorKind: "user" | "bot" | "system";
    readonly authorBotId: BotId | null;
    readonly sourceId: SourceId;
    readonly publicationStatus: "committed" | "publishing" | "interrupted" | "deleted";
    readonly bodyText: string;
    readonly minuteOffset: number;
  },
) {
  const ts = isoAt(input.minuteOffset);
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at
    ) VALUES (
      ${input.sourceId}, 'room', ${input.roomId}, 'room_message', ${input.roomId}, ${input.messageId},
      ${input.authorKind}, ${input.authorBotId}, 1, ${mainMessageDigest(input.bodyText)},
      ${input.publicationStatus === "committed" ? "committed" : "interrupted"}, ${ts}
    )
  `;
  yield* sql`
    INSERT INTO exodus_room_messages (
      message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
      publication_status, reply_to_message_id, mentions_json, body_text, created_at, updated_at
    ) VALUES (
      ${input.messageId}, ${input.roomId}, ${input.seq}, ${input.authorKind}, ${input.authorBotId},
      ${input.sourceId}, 1, ${input.publicationStatus}, NULL, '[]', ${input.bodyText}, ${ts}, ${ts}
    )
  `;
});

const seedHistoryWorld = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at) VALUES
      (${BOT_A}, 'Atlas', 'forest', 'active', 1, 1, ${isoAt(0)}, ${isoAt(0)}),
      (${BOT_B}, 'Boreal', 'blue', 'active', 0, 1, ${isoAt(0)}, ${isoAt(0)})
  `;
  yield* sql`
    INSERT INTO exodus_bot_project_grants (
      bot_id, project_id, status, revision, created_at, updated_at
    ) VALUES (
      ${BOT_A}, ${PROJ_ALPHA}, 'active', 1, ${isoAt(0)}, ${isoAt(0)}
    )
  `;
  yield* sql`
    INSERT INTO exodus_conversations (conversation_id, kind, bot_id, room_id, version, created_at, updated_at) VALUES
      (${CONV_A_MAIN}, 'main', ${BOT_A}, NULL, 1, ${isoAt(0)}, ${isoAt(0)}),
      (${CONV_A_FORK}, 'fork', ${BOT_A}, NULL, 1, ${isoAt(5)}, ${isoAt(5)}),
      (${CONV_A_PROJ_FORK}, 'fork', ${BOT_A}, NULL, 1, ${isoAt(14)}, ${isoAt(14)}),
      (${CONV_B_MAIN}, 'main', ${BOT_B}, NULL, 1, ${isoAt(0)}, ${isoAt(0)}),
      (${CONV_ROOM_ACTIVE}, 'room', NULL, ${ROOM_ACTIVE}, 1, ${isoAt(1)}, ${isoAt(1)}),
      (${CONV_ROOM_REMOVED}, 'room', NULL, ${ROOM_REMOVED}, 1, ${isoAt(1)}, ${isoAt(1)})
  `;

  // Segment 1 of Bot A Main is invalidated after switching to Segment 2 (project-bound).
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, invalidation_reason, version, created_at, updated_at
    ) VALUES
      (${BIND_A_SEG1}, ${CONV_A_MAIN}, ${BOT_A}, 'bot_main', 1, NULL, '/scratch', ${THREAD_A_SEG1}, 'invalidated', 'project_switched', 2, ${isoAt(0)}, ${isoAt(10)}),
      (${BIND_A_SEG2}, ${CONV_A_MAIN}, ${BOT_A}, 'bot_main', 2, ${PROJ_ALPHA}, '/alpha', ${THREAD_A_SEG2}, 'valid', NULL, 1, ${isoAt(10)}, ${isoAt(10)}),
      (${BIND_A_FORK}, ${CONV_A_FORK}, ${BOT_A}, 'bot_fork', 1, NULL, '/scratch', ${THREAD_A_FORK}, 'valid', NULL, 1, ${isoAt(5)}, ${isoAt(5)}),
      (${BIND_A_PROJ_FORK}, ${CONV_A_PROJ_FORK}, ${BOT_A}, 'bot_fork', 1, ${PROJ_ALPHA}, '/alpha', ${THREAD_A_PROJ_FORK}, 'valid', NULL, 1, ${isoAt(14)}, ${isoAt(14)}),
      (${BIND_A_ROOM}, ${CONV_ROOM_ACTIVE}, ${BOT_A}, 'room_member', 1, NULL, '/room', ${THREAD_A_ROOM}, 'valid', NULL, 1, ${isoAt(1)}, ${isoAt(1)}),
      (${BIND_A_WORKER}, ${CONV_A_MAIN}, ${BOT_A}, 'ephemeral_worker', 1, ${PROJ_ALPHA}, '/alpha', ${THREAD_A_WORKER}, 'valid', NULL, 1, ${isoAt(12)}, ${isoAt(12)}),
      (${BIND_B_MAIN}, ${CONV_B_MAIN}, ${BOT_B}, 'bot_main', 1, NULL, '/scratch-b', ${THREAD_B_MAIN}, 'valid', NULL, 1, ${isoAt(0)}, ${isoAt(0)})
  `;

  yield* sql`
    INSERT INTO exodus_forks (
      fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
      origin_cut_run_id, origin_turn_item_id, origin_display_order, mode, project_id, binding_id,
      title, status, failure_reason, version, created_at, updated_at
    ) VALUES
      (
        ${CONV_A_FORK}, ${BOT_A}, ${CONV_A_MAIN}, ${BIND_A_SEG1}, ${THREAD_A_SEG1},
        NULL, NULL, NULL, 'summary_continuation', NULL, ${BIND_A_FORK},
        'Protocol Exploration Fork', 'active', NULL, 1, ${isoAt(5)}, ${isoAt(5)}
      ),
      (
        ${CONV_A_PROJ_FORK}, ${BOT_A}, ${CONV_A_MAIN}, ${BIND_A_SEG2}, ${THREAD_A_SEG2},
        NULL, NULL, NULL, 'summary_continuation', ${PROJ_ALPHA}, ${BIND_A_PROJ_FORK},
        'Alpha Release Fork', 'active', NULL, 1, ${isoAt(14)}, ${isoAt(14)}
      )
  `;

  yield* sql`
    INSERT INTO exodus_rooms (room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at) VALUES
      (${ROOM_ACTIVE}, ${CONV_ROOM_ACTIVE}, 'Architecture Lounge', ${BOT_A}, NULL, 10, 1, ${isoAt(1)}, ${isoAt(1)}),
      (${ROOM_REMOVED}, ${CONV_ROOM_REMOVED}, 'Archived Syndicate', ${BOT_B}, NULL, 5, 1, ${isoAt(1)}, ${isoAt(1)})
  `;
  yield* sql`
    INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, removed_at, updated_at) VALUES
      (${ROOM_ACTIVE}, ${BOT_A}, 'active', 1, ${isoAt(1)}, NULL, ${isoAt(1)}),
      (${ROOM_ACTIVE}, ${BOT_B}, 'active', 1, ${isoAt(1)}, NULL, ${isoAt(1)}),
      (${ROOM_REMOVED}, ${BOT_B}, 'active', 1, ${isoAt(1)}, NULL, ${isoAt(1)}),
      (${ROOM_REMOVED}, ${BOT_A}, 'removed', 2, ${isoAt(1)}, ${isoAt(4)}, ${isoAt(4)})
  `;

  // Bot A Main Segment 1 (invalidated historical segment)
  const seg1Source = SourceId.make("main-message:msg-a-seg1-0");
  yield* seedTurn(sql, {
    threadId: THREAD_A_SEG1,
    runId: "run-a-s1-0",
    turnItemId: "item-a-s1-0",
    messageId: "msg-a-seg1-0",
    ordinal: 1,
    text: "Let us pick the cobalt lantern protocol for early history.",
    minuteOffset: 1,
    role: "user",
    sourceOwnerId: BOT_A,
    sourceId: seg1Source,
  });
  yield* seedTurn(sql, {
    threadId: THREAD_A_SEG1,
    runId: "run-a-s1-1",
    turnItemId: "item-a-s1-1",
    messageId: "msg-a-seg1-1",
    ordinal: 2,
    text: "Noted: cobalt lantern protocol captured in Segment 1.",
    minuteOffset: 2,
    role: "assistant",
  });

  // Bot A Main Segment 2 (active project-bound segment)
  const seg2UserSource = SourceId.make("main-message:msg-a-seg2-0");
  const seg2ProjectReplySource = SourceId.make("main-reply:msg-a-seg2-1");
  yield* seedTurn(sql, {
    threadId: THREAD_A_SEG2,
    runId: "run-a-s2-0",
    turnItemId: "item-a-s2-0",
    messageId: "msg-a-seg2-0",
    ordinal: 1,
    text: "Now inside Project Alpha, verify the cobalt lantern protocol.",
    minuteOffset: 11,
    role: "user",
    sourceOwnerId: BOT_A,
    sourceId: seg2UserSource,
  });
  yield* seedTurn(sql, {
    threadId: THREAD_A_SEG2,
    runId: "run-a-s2-1",
    turnItemId: "item-a-s2-1",
    messageId: "msg-a-seg2-1",
    ordinal: 2,
    text: "Checking Segment 1 and Room decisions now.",
    minuteOffset: 12,
    role: "assistant",
    sourceOwnerKind: "project",
    sourceOwnerId: PROJ_ALPHA,
    sourceAuthorBotId: BOT_A,
    sourceId: seg2ProjectReplySource,
  });

  // Bot A projectless Fork
  yield* seedTurn(sql, {
    threadId: THREAD_A_FORK,
    runId: "run-a-fork-0",
    turnItemId: "item-a-fork-0",
    messageId: "msg-a-fork-0",
    ordinal: 1,
    text: "Fork hypothesis comparing cobalt lantern against amber beacon.",
    minuteOffset: 6,
    role: "user",
    sourceOwnerId: BOT_A,
    sourceId: SourceId.make("main-message:msg-a-fork-0"),
  });

  // Bot A project-scoped Fork (scoped to PROJ_ALPHA)
  const projForkReplySource = SourceId.make("main-reply:msg-a-proj-fork-0");
  yield* seedTurn(sql, {
    threadId: THREAD_A_PROJ_FORK,
    runId: "run-a-proj-fork-0",
    turnItemId: "item-a-proj-fork-0",
    messageId: "msg-a-proj-fork-0",
    ordinal: 1,
    text: "Alpha fork deployment checklist for cobalt lantern rollout.",
    minuteOffset: 15,
    role: "assistant",
    sourceOwnerKind: "project",
    sourceOwnerId: PROJ_ALPHA,
    sourceAuthorBotId: BOT_A,
    sourceId: projForkReplySource,
  });

  // Active Room messages (2 committed + 1 publishing draft that must NEVER appear)
  const roomCommittedSource = SourceId.make("room-msg:rmsg-active-1");
  yield* seedRoomMessage(sql, {
    roomId: ROOM_ACTIVE,
    messageId: "rmsg-active-1",
    seq: 1,
    authorKind: "user",
    authorBotId: null,
    sourceId: roomCommittedSource,
    publicationStatus: "committed",
    bodyText: "Room decision: use cobalt lantern with strict read-only queries.",
    minuteOffset: 3,
  });
  yield* seedRoomMessage(sql, {
    roomId: ROOM_ACTIVE,
    messageId: "rmsg-active-2",
    seq: 2,
    authorKind: "bot",
    authorBotId: BOT_B,
    sourceId: SourceId.make("room-msg:rmsg-active-2"),
    publicationStatus: "committed",
    bodyText: "Boreal confirms the room checklist.",
    minuteOffset: 4,
  });
  yield* seedRoomMessage(sql, {
    roomId: ROOM_ACTIVE,
    messageId: "rmsg-active-draft",
    seq: 3,
    authorKind: "bot",
    authorBotId: BOT_B,
    sourceId: SourceId.make("room-msg:rmsg-active-draft"),
    publicationStatus: "publishing",
    bodyText: "Unpublished cobalt lantern scratchpad draft.",
    minuteOffset: 5,
  });

  // Removed Room message (Bot A was removed -> must NEVER appear for Bot A)
  const removedRoomSource = SourceId.make("room-msg:rmsg-removed-1");
  yield* seedRoomMessage(sql, {
    roomId: ROOM_REMOVED,
    messageId: "rmsg-removed-1",
    seq: 1,
    authorKind: "user",
    authorBotId: null,
    sourceId: removedRoomSource,
    publicationStatus: "committed",
    bodyText: "Secret cobalt lantern note inside removed room.",
    minuteOffset: 3,
  });

  // Bot B private Main message (must NEVER appear for Bot A)
  const botBSource = SourceId.make("main-message:msg-b-0");
  yield* seedTurn(sql, {
    threadId: THREAD_B_MAIN,
    runId: "run-b-0",
    turnItemId: "item-b-0",
    messageId: "msg-b-0",
    ordinal: 1,
    text: "Bot B private cobalt lantern diary.",
    minuteOffset: 7,
    role: "user",
    sourceOwnerId: BOT_B,
    sourceId: botBSource,
  });

  // Worker turn item attached to Bot A's conversation must never appear in Main history
  yield* seedTurn(sql, {
    threadId: THREAD_A_WORKER,
    runId: "run-a-worker-0",
    turnItemId: "item-a-worker-0",
    messageId: "msg-a-worker-0",
    ordinal: 1,
    text: "Worker private cobalt lantern output.",
    minuteOffset: 13,
    role: "assistant",
  });

  const principalAMain = yield* seedActiveRunPrincipal(sql, {
    caller: callerAMain,
    runId: RunId.make("run-active-a-main"),
    ordinal: 10,
  });
  const principalAFork = yield* seedActiveRunPrincipal(sql, {
    caller: callerAFork,
    runId: RunId.make("run-active-a-fork"),
    ordinal: 10,
  });
  const principalARoom = yield* seedActiveRunPrincipal(sql, {
    caller: callerARoom,
    runId: RunId.make("run-active-a-room"),
    ordinal: 10,
  });
  const principalAWorker = yield* seedActiveRunPrincipal(sql, {
    caller: callerAWorker,
    runId: RunId.make("run-active-a-worker"),
    ordinal: 10,
  });
  const principalBMain = yield* seedActiveRunPrincipal(sql, {
    caller: callerBMain,
    runId: RunId.make("run-active-b-main"),
    ordinal: 10,
  });

  return {
    sql,
    seg1Source,
    seg2UserSource,
    seg2ProjectReplySource,
    projForkReplySource,
    roomCommittedSource,
    removedRoomSource,
    botBSource,
    principalAMain,
    principalAFork,
    principalARoom,
    principalAWorker,
    principalBMain,
  };
});

const seedMatterHistoryWorld = Effect.gen(function* () {
  const fixture = yield* seedHistoryWorld;
  const { sql } = fixture;
  yield* sql`INSERT INTO exodus_matters (matter_id, version, status, draft_json, updated_at) VALUES
    ('history-matter-a', 1, 'active', '{}', ${isoAt(0)}),
    ('history-matter-b', 1, 'active', '{}', ${isoAt(0)})`;
  yield* sql`UPDATE exodus_execution_bindings SET matter_id = 'history-matter-a',
    project_id = ${PROJ_ALPHA} WHERE binding_id = ${BIND_A_SEG1}`;
  yield* sql`UPDATE exodus_execution_bindings SET matter_id = 'history-matter-b'
    WHERE binding_id = ${BIND_A_SEG2}`;
  const callerA: ExecutionCallerContext = {
    ...callerAMain,
    bindingId: BindingId.make("bind-hist-matter-a-resumed"),
    threadId: ThreadId.make("thread-hist-matter-a-resumed"),
    generation: 3,
    projectId: null,
  };
  const callerDaily: ExecutionCallerContext = {
    ...callerA,
    bindingId: BindingId.make("bind-hist-daily"),
    threadId: ThreadId.make("thread-hist-daily"),
    generation: 4,
  };
  for (const [caller, matterId, minute] of [
    [callerA, "history-matter-a", 20],
    [callerDaily, null, 30],
  ] as const) {
    yield* sql`INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at, matter_id
    ) VALUES (
      ${caller.bindingId}, ${CONV_A_MAIN}, ${BOT_A}, 'bot_main', ${caller.generation},
      NULL, '/scratch', ${caller.threadId}, 'valid', 1, ${isoAt(minute)}, ${isoAt(minute)}, ${matterId}
    )`;
  }
  const principalA = yield* seedActiveRunPrincipal(sql, {
    caller: callerA,
    runId: RunId.make("run-history-matter-a"),
    ordinal: 10,
  });
  const principalDaily = yield* seedActiveRunPrincipal(sql, {
    caller: callerDaily,
    runId: RunId.make("run-history-daily"),
    ordinal: 10,
  });
  for (const input of [
    { threadId: THREAD_A_SEG2, key: "matter-b", minute: 13, ordinal: 3 },
    { threadId: callerA.threadId, key: "matter-a-2", minute: 21, ordinal: 1 },
    { threadId: callerA.threadId, key: "matter-a-3", minute: 22, ordinal: 2 },
    { threadId: callerDaily.threadId, key: "daily", minute: 31, ordinal: 1 },
  ]) {
    yield* seedTurn(sql, {
      threadId: input.threadId,
      runId: `run-${input.key}`,
      turnItemId: `item-${input.key}`,
      messageId: `msg-${input.key}`,
      ordinal: input.ordinal,
      text: `cobalt lantern ${input.key}`,
      minuteOffset: input.minute,
      role: "user",
      sourceOwnerId: BOT_A,
      sourceId: SourceId.make(`main-message:msg-${input.key}`),
    });
  }
  // The mutable pointer deliberately disagrees with the A Run, then moves to daily.
  yield* sql`INSERT INTO exodus_current_bindings (
    binding_id, conversation_id, bot_id, binding_kind, version, updated_at
  ) VALUES (${BIND_A_SEG2}, ${CONV_A_MAIN}, ${BOT_A}, 'bot_main', 1, ${isoAt(40)})`;
  return { ...fixture, principalA, principalDaily, callerA, callerDaily };
});

describe("BotHistoryService", () => {
  it.effect.each([
    {
      withClues: true,
      name: "finds a prior correction by expanding a document or task hit from the same matter",
    },
    {
      withClues: false,
      name: "misses a readable correction when the only matching clues belong to another matter",
    },
  ])("$name", ({ withClues }) =>
    Effect.gen(function* () {
      const { sql, principalA, callerA } = yield* seedMatterHistoryWorld;
      const history = yield* BotHistoryService.BotHistoryService;
      const correction = "不能假设外部观察者掌握完整信息";
      const document = "observer-bounds-v2.md";
      const task = "最小反例验证";
      const clue = `继续核对 ${document} 的${task}任务，先把前提列清楚。`;
      yield* sql`UPDATE exodus_threads SET payload_json = json_set(payload_json, '$.title', '讨论证明')
            WHERE thread_id IN (${THREAD_A_SEG1}, ${callerA.threadId})`;
      for (const [threadId, key, ordinal, minuteOffset, text] of [
        [THREAD_A_SEG1, "clue", 3, 3, withClues ? clue : "先核对这版草稿里的边界条件。"],
        [THREAD_A_SEG1, "correction", 4, 4, correction],
        [THREAD_A_SEG2, "other", 4, 14, clue],
        [callerA.threadId, "later", 3, 23, "继续推进，检查现有前提有没有遗漏的限制。"],
      ] as const) {
        yield* seedTurn(sql, {
          threadId,
          ordinal,
          minuteOffset,
          text,
          role: "user",
          sourceOwnerId: BOT_A,
          runId: `run-recall-${key}`,
          turnItemId: `item-recall-${key}`,
          messageId: `msg-recall-${key}`,
          sourceId: SourceId.make(`main-message:msg-recall-${key}`),
        });
      }
      const sourceId = SourceId.make("main-message:msg-recall-correction");
      for (const query of [document, task]) {
        const search = yield* history.search(principalA, { query, scope: "current" });
        if (!withClues) {
          expect(search).toMatchObject({ totalHits: 0, hits: [] });
          continue;
        }
        expect(search.totalHits).toBe(1);
        const hit = search.hits[0]!;
        expect(hit.messageId).toBe("msg-recall-clue");
        const expanded = yield* history.context(principalA, {
          sourceId: hit.sourceRef!.sourceId,
          beforeCount: 0,
          afterCount: 1,
        });
        expect(expanded.entries[1]).toMatchObject({
          bindingId: BIND_A_SEG1,
          text: correction,
          author: { kind: "user" },
          sourceRef: { sourceId, revision: 1 },
        });
      }
      // A miss is meaningful only if the original correction is still readable.
      const original = yield* history.context(principalA, {
        sourceId,
        beforeCount: 0,
        afterCount: 0,
      });
      expect(original.entries.map((entry) => entry.text)).toEqual([correction]);
    }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );

  it.effect(
    "isolates interleaved Main matters before counting, pagination and anchor expansion while preserving cross-conversation history",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedMatterHistoryWorld;
        const history = yield* BotHistoryService.BotHistoryService;
        const expectedA = ["msg-a-seg1-0", "msg-a-seg1-1", "msg-matter-a-2", "msg-matter-a-3"];
        for (const scope of ["current", "main"] as const) {
          const first = yield* history.search(fixture.principalA, {
            query: "cobalt",
            scope,
            order: "chronological",
            limit: 2,
          });
          expect(first.totalHits).toBe(4);
          expect(first.hits.map((hit) => hit.messageId)).toEqual(expectedA.slice(0, 2));
          expect(first.hasMore).toBe(true);
          const second = yield* history.search(fixture.principalA, {
            query: "cobalt",
            scope,
            order: "chronological",
            limit: 2,
            cursor: first.nextCursor,
          });
          expect(second.totalHits).toBe(4);
          expect(second.hits.map((hit) => hit.messageId)).toEqual(expectedA.slice(2));
          expect(second.hasMore).toBe(false);
        }
        for (const scope of [undefined, "all"] as const) {
          const result = yield* history.search(fixture.principalA, {
            query: "cobalt",
            ...(scope === undefined ? {} : { scope }),
            limit: 50,
          });
          expect(result.totalHits).toBe(7);
          expect(
            result.hits
              .filter((hit) => hit.conversationId === CONV_A_MAIN)
              .map((hit) => hit.messageId)
              .sort(),
          ).toEqual([...expectedA].sort());
          expect(result.hits.some((hit) => hit.conversationKind === "room")).toBe(true);
          expect(result.hits.some((hit) => hit.conversationKind === "fork")).toBe(true);
        }
        const explicitMain = yield* history.search(fixture.principalA, {
          query: "cobalt",
          conversationId: CONV_A_MAIN,
        });
        expect(explicitMain.totalHits).toBe(4);
        let page = yield* history.read(fixture.principalA, {
          conversationId: CONV_A_MAIN,
          limit: 1,
        });
        const backwards = page.entries.map((entry) => entry.messageId);
        while (page.hasOlder) {
          page = yield* history.read(fixture.principalA, {
            conversationId: CONV_A_MAIN,
            limit: 1,
            cursor: page.olderCursor,
          });
          backwards.push(...page.entries.map((entry) => entry.messageId));
        }
        expect(backwards).toEqual([...expectedA].reverse());
        const forward = yield* history.read(fixture.principalA, {
          conversationId: CONV_A_MAIN,
          limit: 2,
          direction: "newer",
          cursor: page.newerCursor,
        });
        expect(forward.entries.map((entry) => entry.messageId)).toEqual(expectedA.slice(1, 3));
        for (const target of [
          { messageId: "msg-a-seg1-1", conversationId: CONV_A_MAIN },
          {
            bindingId: BIND_A_SEG1,
            turnItemId: TurnItemId.make("item-a-s1-1"),
            conversationId: CONV_A_MAIN,
          },
          { sourceId: fixture.seg1Source },
        ]) {
          const context = yield* history.context(fixture.principalA, {
            ...target,
            beforeCount: 2,
            afterCount: 3,
          });
          expect(context.entries.map((entry) => entry.messageId)).toEqual(expectedA);
        }
        const denied = { _tag: "capability_denied", reason: HISTORY_RECORD_INACCESSIBLE_REASON };
        for (const target of [
          { messageId: "msg-a-seg2-0", conversationId: CONV_A_MAIN },
          {
            bindingId: BIND_A_SEG2,
            turnItemId: TurnItemId.make("item-a-s2-0"),
            conversationId: CONV_A_MAIN,
          },
          { sourceId: fixture.seg2UserSource },
          { sourceId: fixture.seg2ProjectReplySource },
        ]) {
          expect(yield* Effect.flip(history.context(fixture.principalA, target))).toEqual(denied);
        }
        expect(
          (yield* history.read(fixture.principalA, {
            conversationId: CONV_A_MAIN,
            bindingId: BIND_A_SEG2,
          })).entries,
        ).toEqual([]);
        expect(
          (yield* history.search(fixture.principalA, {
            query: "cobalt",
            bindingId: BIND_A_SEG2,
            scope: "current",
          })).totalHits,
        ).toBe(0);

        yield* fixture.sql`UPDATE exodus_current_bindings SET binding_id = ${fixture.callerDaily.bindingId},
        version = 2 WHERE conversation_id = ${CONV_A_MAIN}`;
        expect(
          (yield* history.search(fixture.principalA, {
            query: "cobalt",
            scope: "current",
          })).totalHits,
        ).toBe(4);
        const daily = yield* history.read(fixture.principalDaily, { conversationId: CONV_A_MAIN });
        expect(daily.entries.map((entry) => entry.messageId)).toEqual(["msg-daily"]);
        expect(
          (yield* history.search(fixture.principalDaily, {
            query: "cobalt",
            scope: "current",
          })).totalHits,
        ).toBe(1);
        expect(
          yield* Effect.flip(
            history.context(fixture.principalDaily, {
              sourceId: fixture.seg1Source,
            }),
          ),
        ).toEqual(denied);
        const crossConversation = yield* history.read(fixture.principalAFork, {
          conversationId: CONV_A_MAIN,
          limit: 50,
        });
        expect(crossConversation.entries.some((entry) => entry.messageId === "msg-a-seg2-0")).toBe(
          true,
        );
        expect(crossConversation.entries.some((entry) => entry.messageId === "msg-daily")).toBe(
          true,
        );

        yield* fixture.sql`UPDATE exodus_bot_project_grants SET status = 'revoked', revision = 2
        WHERE bot_id = ${BOT_A} AND project_id = ${PROJ_ALPHA}`;
        expect(
          (yield* history.read(fixture.principalA, {
            conversationId: CONV_A_MAIN,
          })).entries.map((entry) => entry.messageId),
        ).toEqual(expectedA.slice(2));
        expect(
          (yield* history.search(fixture.principalA, {
            query: "cobalt",
            scope: "current",
          })).totalHits,
        ).toBe(2);
        expect(
          yield* Effect.flip(
            history.read(fixture.principalA, {
              conversationId: CONV_A_MAIN,
              cursor: page.newerCursor,
            }),
          ),
        ).toMatchObject({ _tag: "invalid_request" });
        expect(
          yield* Effect.flip(
            history.context(fixture.principalA, {
              sourceId: fixture.seg1Source,
            }),
          ),
        ).toEqual(denied);
      }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );

  it.effect(
    "rejects other-matter and legacy cursors and hydrates only the selected Main read window",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedMatterHistoryWorld;
        const history = yield* BotHistoryService.BotHistoryService;
        const bSearch = yield* history.search(fixture.principalAMain, {
          query: "cobalt",
          scope: "current",
          order: "chronological",
          limit: 1,
        });
        const bRead = yield* history.read(fixture.principalAMain, {
          conversationId: CONV_A_MAIN,
          direction: "newer",
          limit: 1,
        });
        expect(bSearch.nextCursor).not.toBeNull();
        expect(bRead.newerCursor).not.toBeNull();
        expect(
          yield* Effect.flip(
            history.search(fixture.principalA, {
              query: "cobalt",
              scope: "current",
              cursor: bSearch.nextCursor,
            }),
          ),
        ).toMatchObject({ _tag: "invalid_request" });
        expect(
          yield* Effect.flip(
            history.read(fixture.principalA, {
              conversationId: CONV_A_MAIN,
              cursor: bRead.newerCursor,
            }),
          ),
        ).toMatchObject({ _tag: "invalid_request" });
        const legacyRead = BotHistoryCursor.make(
          Buffer.from(
            JSON.stringify({
              v: 1,
              kind: "read",
              conversationId: CONV_A_MAIN,
              positionKey: "000000000000:old:missing",
              index: 100,
            }),
          ).toString("base64url"),
        );
        const legacySearch = BotHistoryCursor.make(
          Buffer.from(
            JSON.stringify({
              v: 1,
              kind: "search",
              conversationId: CONV_A_MAIN,
              positionKey: "000000000000:old:missing",
              sortTimeMs: Date.parse(isoAt(1)),
            }),
          ).toString("base64url"),
        );
        for (const cursor of [
          legacyRead,
          encodeBotHistoryCursor({
            v: 2,
            kind: "read",
            conversationId: CONV_A_MAIN,
            positionKey: "000000000000:old:missing",
            mainScope: JSON.stringify([CONV_A_MAIN, "history-matter-a"]),
          }),
        ]) {
          expect(
            yield* Effect.flip(
              history.read(fixture.principalA, {
                conversationId: CONV_A_MAIN,
                cursor,
              }),
            ),
          ).toMatchObject({ _tag: "invalid_request" });
        }
        expect(
          yield* Effect.flip(
            history.search(fixture.principalA, {
              query: "cobalt",
              cursor: legacySearch,
            }),
          ),
        ).toMatchObject({ _tag: "invalid_request" });
        yield* fixture.sql`UPDATE exodus_timeline_items SET payload_json = json_set(payload_json, '$.text', 7)
        WHERE turn_item_id = 'item-a-s2-0'`;
        expect(
          (yield* history.search(fixture.principalA, {
            query: "cobalt",
            scope: "current",
            limit: 1,
          })).totalHits,
        ).toBe(4);
        expect(
          yield* Effect.flip(
            history.context(fixture.principalA, {
              sourceId: fixture.seg2UserSource,
            }),
          ),
        ).toEqual({ _tag: "capability_denied", reason: HISTORY_RECORD_INACCESSIBLE_REASON });
        // Invalid payloads outside this window must neither be decoded nor break anchor reads.
        yield* fixture.sql`UPDATE exodus_timeline_items SET payload_json = json_set(payload_json, '$.text', 7)
        WHERE turn_item_id IN ('item-a-s1-0', 'item-a-s2-0')`;
        const latest = yield* history.read(fixture.principalA, {
          conversationId: CONV_A_MAIN,
          limit: 1,
        });
        expect(latest.entries.map((entry) => entry.messageId)).toEqual(["msg-matter-a-3"]);
        const anchored = yield* history.context(fixture.principalA, {
          conversationId: CONV_A_MAIN,
          messageId: "msg-matter-a-3",
          beforeCount: 0,
          afterCount: 0,
        });
        expect(anchored.entries.map((entry) => entry.messageId)).toEqual(["msg-matter-a-3"]);
        yield* fixture.sql`UPDATE exodus_execution_bindings SET status = 'invalidated',
        invalidation_reason = 'test_revocation' WHERE binding_id = ${fixture.callerA.bindingId}`;
        expect(
          yield* Effect.flip(
            history.read(fixture.principalA, {
              conversationId: CONV_A_MAIN,
            }),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
      }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );

  it.effect(
    "pages Main and Fork history by exact visible cross-binding order, retaining old cursors",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedHistoryWorld;
        const sql = fixture.sql;
        const history = yield* BotHistoryService.BotHistoryService;
        yield* sql`UPDATE exodus_timeline_items SET payload_json=json_set(payload_json,'$.startedAt',${isoAt(20)}) WHERE turn_item_id='item-a-s1-1'`;
        // A non-history reasoning row raises the prefix clock of later ordinals. Raw
        // time ordering (or filtering history types before the MAX window) would differ.
        yield* sql`INSERT INTO exodus_timeline_items(turn_item_id,thread_id,payload_json)
        SELECT 'fixture:reasoning',thread_id,json_set(payload_json,'$.id','fixture:reasoning','$.type','reasoning','$.ordinal',3,'$.startedAt',${isoAt(50)})
        FROM exodus_timeline_items WHERE turn_item_id='item-a-s1-1'`;
        // A hidden rolled-back or queued row cannot raise that clock or consume a rank.
        for (const [name, ordinal, status] of [
          ["rolled", 4, "rolled_back"],
          ["queued", 5, "queued"],
        ] as const) {
          yield* seedTurn(sql, {
            threadId: THREAD_A_SEG1,
            runId: `run:bounded:${name}`,
            turnItemId: `item:bounded:${name}`,
            messageId: `msg:bounded:${name}`,
            ordinal,
            text: name,
            minuteOffset: 99,
            role: "user",
          });
          yield* sql`UPDATE exodus_runs SET status=${status} WHERE run_id=${`run:bounded:${name}`}`;
          if (status === "queued")
            yield* sql`UPDATE exodus_timeline_items SET payload_json=json_set(payload_json,'$.inputIntent','queued_turn') WHERE turn_item_id=${`item:bounded:${name}`}`;
        }
        yield* sql`INSERT INTO exodus_run_attempts(attempt_id,thread_id,payload_json)
        VALUES ('attempt:bounded:legacy-interrupt',${THREAD_A_SEG1},json_object('id','attempt:bounded:legacy-interrupt','runId','run-a-s1-1','attemptOrdinal',1,'rootNodeId','node:bounded:legacy','providerThreadId','pi-thr','status','superseded'))`;
        yield* sql`INSERT INTO exodus_timeline_items(turn_item_id,thread_id,payload_json)
        SELECT 'fixture:old-interrupt',thread_id,json_set(payload_json,'$.id','fixture:old-interrupt','$.type','run_interrupt_result','$.nodeId','node:bounded:legacy','$.ordinal',6,'$.startedAt',${isoAt(99)})
        FROM exodus_timeline_items WHERE turn_item_id='item-a-s1-1'`;
        yield* seedTurn(sql, {
          threadId: THREAD_A_SEG1,
          runId: "run:bounded:late",
          turnItemId: "item:bounded:late",
          messageId: "msg:bounded:late",
          ordinal: 7,
          text: "早期分段晚到的回复",
          minuteOffset: 4,
          role: "assistant",
          sourceId: SourceId.make("source:bounded:late"),
          sourceOwnerId: BOT_A,
        });
        yield* seedTurn(sql, {
          threadId: THREAD_A_SEG2,
          runId: "run:bounded:between",
          turnItemId: "item:bounded:between",
          messageId: "msg:bounded:between",
          ordinal: 3,
          text: "第二分段",
          minuteOffset: 35,
          role: "assistant",
        });
        // A large non-body history still contributes exact visible ranks but must not
        // be loaded into a JS position array for a two-row history read.
        yield* sql`WITH RECURSIVE offsets(n) AS (VALUES(8) UNION ALL SELECT n+1 FROM offsets WHERE n<167)
          INSERT INTO exodus_timeline_items(turn_item_id,thread_id,payload_json)
          SELECT 'fixture:old-reasoning:' || n, item.thread_id,
            json_set(item.payload_json,'$.id','fixture:old-reasoning:' || n,'$.ordinal',n)
          FROM offsets JOIN exodus_timeline_items AS item ON item.turn_item_id='fixture:reasoning'`;
        const visible = yield* readVisibleThreadTurnItemsInTx(sql, [THREAD_A_SEG1, THREAD_A_SEG2]);
        expect(visible.some((entry) => entry.turnItemId === "fixture:reasoning")).toBe(true);
        expect(
          visible.some((entry) =>
            ["item:bounded:rolled", "item:bounded:queued", "fixture:old-interrupt"].includes(
              entry.turnItemId,
            ),
          ),
        ).toBe(false);
        const { conversations, activeProjectIds, mainScope } =
          yield* loadAuthorizedConversationsInTx(sql, callerAMain);
        const conversation = conversations.find((c) => c.conversationId === CONV_A_MAIN)!;
        const original = yield* loadTimelineHistoryIndexInTx(sql, conversation, {
          activeProjectIds,
        });
        const originalEntries = (yield* original.read(original.positions)).map(
          (record) => record.entry,
        );
        expect(originalEntries.map((entry) => entry.messageId)).toEqual([
          "msg-a-seg1-0",
          "msg-a-seg2-0",
          "msg-a-seg2-1",
          "msg-a-seg1-1",
          "msg:bounded:between",
          "msg:bounded:late",
        ]);
        // The old ordinal-rank cursor includes every visible type. Its original key must
        // still be accepted by the new bounded path, with the same selected page.
        const oldCursor = encodeBotHistoryCursor({
          v: 2,
          kind: "read",
          conversationId: CONV_A_MAIN,
          positionKey: original.positions[2]!.positionKey,
          ...(mainScope === undefined ? {} : { mainScope }),
        });
        const { queries, trace } = traceSqlRouting();
        const next = yield* history
          .read(fixture.principalAMain, {
            conversationId: CONV_A_MAIN,
            cursor: oldCursor,
            direction: "newer",
            limit: 2,
          })
          .pipe(trace);
        expect(next.entries).toEqual(originalEntries.slice(3, 5));
        const gathered: typeof originalEntries = [];
        let cursor: BotHistoryCursor | null = null;
        for (;;) {
          const page: BotHistoryReadResult = yield* history
            .read(fixture.principalAMain, {
              conversationId: CONV_A_MAIN,
              limit: 2,
              cursor,
            })
            .pipe(trace);
          gathered.unshift(...page.entries);
          if (!page.hasOlder) break;
          cursor = page.olderCursor;
        }
        expect(gathered).toEqual(originalEntries);
        const around = yield* history
          .context(fixture.principalAMain, {
            conversationId: CONV_A_MAIN,
            bindingId: BIND_A_SEG1,
            turnItemId: TurnItemId.make("item-a-s1-1"),
            beforeCount: 1,
            afterCount: 2,
          })
          .pipe(trace);
        expect(around.entries).toEqual(originalEntries.slice(2));
        expect(around.targetIndex).toBe(1);
        const fork = yield* history
          .read(fixture.principalAMain, { conversationId: CONV_A_FORK, limit: 1 })
          .pipe(trace);
        expect(fork.entries[0]?.messageId).toBe("msg-a-fork-0");
        const rankQueries = queries.filter((q) => q.query.includes("ROW_NUMBER() OVER"));
        expect(rankQueries.length).toBeGreaterThan(4);
        expect(rankQueries.every((q) => q.connection === "reader" && /LIMIT/i.test(q.query))).toBe(
          true,
        );
        expect(queries.some((q) => q.query.includes("MAX(MAX(b.binding_created_at_ms"))).toBe(true);
        // Force the exact fallback with a different ISO notation for the same instant.
        yield* sql`UPDATE exodus_timeline_items SET payload_json=json_set(payload_json,'$.startedAt','2026-11-20T11:20:00+01:00') WHERE turn_item_id='item-a-s1-1'`;
        const fallback = traceSqlRouting();
        const afterFallback = yield* history
          .read(fixture.principalAMain, {
            conversationId: CONV_A_MAIN,
            direction: "newer",
            cursor: oldCursor,
            limit: 2,
          })
          .pipe(fallback.trace);
        expect(afterFallback.entries.map((entry) => entry.messageId)).toEqual(
          next.entries.map((entry) => entry.messageId),
        );
        expect(fallback.queries.some((q) => q.query.includes("ROW_NUMBER() OVER"))).toBe(false);
        expect(
          fallback.queries.some((q) => q.query.includes("strftime('%Y-%m-%dT%H:%M:%fZ'")),
        ).toBe(true);
      }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );

  it.effect("pages committed Room messages by sequence without loading every body", () =>
    Effect.gen(function* () {
      const fixture = yield* seedHistoryWorld;
      const history = yield* BotHistoryService.BotHistoryService;
      const { queries, trace } = traceSqlRouting();
      for (let seq = 4; seq <= 135; seq += 1) {
        yield* seedRoomMessage(fixture.sql, {
          roomId: ROOM_ACTIVE,
          messageId: `room-page-${seq}`,
          seq,
          authorKind: "bot",
          authorBotId: BOT_B,
          sourceId: SourceId.make(`room-msg:room-page-${seq}`),
          publicationStatus: "committed",
          bodyText: `正式交付 ${seq} ` + "history ".repeat(128),
          minuteOffset: seq + 4,
        });
      }
      const latest = yield* history
        .read(fixture.principalAMain, {
          conversationId: CONV_ROOM_ACTIVE,
          limit: 2,
        })
        .pipe(trace);
      expect(latest.entries.map((entry) => entry.roomSeq)).toEqual([134, 135]);
      expect(latest.entries[0]).toMatchObject({
        author: { kind: "bot", botId: BOT_B },
        sourceRef: { sourceId: "room-msg:room-page-134", revision: 1 },
      });
      expect(latest.hasOlder).toBe(true);
      expect(latest.hasNewer).toBe(false);
      const older = yield* history
        .read(fixture.principalAMain, {
          conversationId: CONV_ROOM_ACTIVE,
          limit: 2,
          cursor: latest.olderCursor,
        })
        .pipe(trace);
      expect(older.entries.map((entry) => entry.roomSeq)).toEqual([132, 133]);
      expect(older.hasNewer).toBe(true);
      const forward = yield* history
        .read(fixture.principalAMain, {
          conversationId: CONV_ROOM_ACTIVE,
          direction: "newer",
          cursor: older.newerCursor,
          limit: 2,
        })
        .pipe(trace);
      expect(forward.entries.map((entry) => entry.roomSeq)).toEqual([134, 135]);
      const range = yield* history
        .read(fixture.principalAMain, {
          conversationId: CONV_ROOM_ACTIVE,
          direction: "newer",
          from: isoAt(4),
          to: isoAt(8),
          limit: 2,
        })
        .pipe(trace);
      expect(range.entries.map((entry) => entry.roomSeq)).toEqual([2, 4]);
      expect(range.hasOlder).toBe(false);
      expect(range.hasNewer).toBe(false);
      const matched = yield* history
        .search(fixture.principalAMain, {
          conversationId: CONV_ROOM_ACTIVE,
          query: "正式交付",
          order: "chronological",
          limit: 1,
        })
        .pipe(trace);
      expect(matched.totalHits).toBe(132);
      expect(matched.hits[0]?.roomSeq).toBe(4);
      const matchNext = yield* history
        .search(fixture.principalAMain, {
          conversationId: CONV_ROOM_ACTIVE,
          query: "正式交付",
          order: "chronological",
          limit: 1,
          cursor: matched.nextCursor,
        })
        .pipe(trace);
      expect(matchNext.totalHits).toBe(132);
      expect(matchNext.hits[0]?.roomSeq).toBe(5);
      const context = yield* history
        .context(fixture.principalAMain, {
          conversationId: CONV_ROOM_ACTIVE,
          roomSeq: 101,
          beforeCount: 2,
          afterCount: 2,
        })
        .pipe(trace);
      expect(context.target.roomSeq).toBe(101);
      expect(context.targetIndex).toBe(2);
      expect(context.entries.map((entry) => entry.roomSeq)).toEqual([99, 100, 101, 102, 103]);
      expect(context.hasOlder && context.hasNewer).toBe(true);
      // All queries actually executed to obtain room bodies were bounded, including pivot validation.
      const roomBodyQueries = queries.filter(
        (entry) =>
          entry.query.includes("m.body_text") &&
          entry.query.includes("FROM exodus_room_messages AS m"),
      );
      expect(roomBodyQueries.length).toBeGreaterThan(0);
      expect(
        roomBodyQueries.every(
          (entry) => entry.connection === "reader" && /LIMIT/i.test(entry.query),
        ),
      ).toBe(true);
      yield* fixture.sql`UPDATE exodus_source_refs SET deleted_at = ${isoAt(40)} WHERE source_id = 'room-msg:room-page-134'`;
      expect(
        yield* Effect.flip(
          history.read(fixture.principalAMain, {
            conversationId: CONV_ROOM_ACTIVE,
            cursor: latest.olderCursor,
          }),
        ),
      ).toMatchObject({ _tag: "invalid_request" });
      expect(
        yield* Effect.flip(
          history.read(fixture.principalAMain, {
            conversationId: CONV_ROOM_REMOVED,
          }),
        ),
      ).toMatchObject({ _tag: "capability_denied" });
    }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );

  it.effect(
    "searches across switched Segments, Forks, and active Rooms while enforcing strict read-only reader routing and zero side effects",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedHistoryWorld;
        const history = yield* BotHistoryService.BotHistoryService;
        const { queries, trace } = traceSqlRouting();

        const beforeCursors =
          yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_conversation_read_cursors`;
        const beforeWork = yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_work_items`;
        const beforeOutbox = yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_effect_outbox`;
        const beforeDeps =
          yield* fixture.sql`SELECT binding_id, project_id FROM exodus_binding_source_dependencies`;

        // 1. Search across all authorized scopes for Bot A Main
        const allSearch = yield* history
          .search(fixture.principalAMain, {
            query: "cobalt lantern",
            order: "chronological",
            limit: 10,
          })
          .pipe(trace);

        expect(allSearch.totalHits).toBe(6);
        expect(allSearch.hits.map((hit) => hit.messageId)).toEqual([
          "msg-a-seg1-0",
          "msg-a-seg1-1",
          "rmsg-active-1",
          "msg-a-fork-0",
          "msg-a-seg2-0",
          "msg-a-proj-fork-0",
        ]);
        // Never leaks Bot B private, removed Room, unpublished Room draft, or worker item
        expect(allSearch.hits.some((hit) => hit.conversationId === CONV_B_MAIN)).toBe(false);
        expect(allSearch.hits.some((hit) => hit.conversationId === CONV_ROOM_REMOVED)).toBe(false);
        expect(allSearch.hits.some((hit) => hit.messageId === "rmsg-active-draft")).toBe(false);
        expect(allSearch.hits.some((hit) => hit.messageId === "msg-a-worker-0")).toBe(false);

        // Verify canonical Bot-centric shape (zero threadId) and parseable exodus://history links
        const firstHit = allSearch.hits[0]!;
        expect("threadId" in firstHit).toBe(false);
        expect(firstHit.bindingId).toBe(BIND_A_SEG1);
        expect(firstHit.sourceRef).toEqual({ sourceId: fixture.seg1Source, revision: 1 });
        expect(parseHistoryLinkHref(firstHit.link)).toMatchObject({
          conversationId: CONV_A_MAIN,
          bindingId: BIND_A_SEG1,
          turnItemId: TurnItemId.make("item-a-s1-0"),
          sourceId: fixture.seg1Source,
        });

        const roomHit = allSearch.hits.find((hit) => hit.conversationId === CONV_ROOM_ACTIVE)!;
        expect(roomHit.bindingId).toBeNull();
        expect(roomHit.roomSeq).toBe(1);
        expect(roomHit.sourceRef).toEqual({ sourceId: fixture.roomCommittedSource, revision: 1 });
        expect(parseHistoryLinkHref(roomHit.link)).toMatchObject({
          conversationId: CONV_ROOM_ACTIVE,
          roomSeq: PositiveInt.make(1),
          messageId: "rmsg-active-1",
        });

        // 2. Scope filters (forks, time range, bindingId, pagination)
        const forkOnly = yield* history
          .search(fixture.principalAMain, {
            query: "cobalt",
            scope: "forks",
            order: "chronological",
          })
          .pipe(trace);
        expect(forkOnly.hits.map((h) => h.conversationId)).toEqual([CONV_A_FORK, CONV_A_PROJ_FORK]);

        const seg1Only = yield* history
          .search(fixture.principalAMain, {
            query: "cobalt",
            conversationId: CONV_A_MAIN,
            bindingId: BIND_A_SEG1,
            from: isoAt(0),
            to: isoAt(5),
            order: "chronological",
            limit: 1,
          })
          .pipe(trace);
        expect(seg1Only.totalHits).toBe(2);
        expect(seg1Only.hasMore).toBe(true);
        expect(seg1Only.hits.map((h) => h.messageId)).toEqual(["msg-a-seg1-0"]);

        const seg1Page2 = yield* history
          .search(fixture.principalAMain, {
            query: "cobalt",
            conversationId: CONV_A_MAIN,
            bindingId: BIND_A_SEG1,
            from: isoAt(0),
            to: isoAt(5),
            order: "chronological",
            cursor: seg1Only.nextCursor,
            limit: 5,
          })
          .pipe(trace);
        expect(seg1Page2.hasMore).toBe(false);
        expect(seg1Page2.hits.map((h) => h.messageId)).toEqual(["msg-a-seg1-1"]);

        // 3. Read pagination across switched Segments (Segment 2 -> Segment 1)
        const latestPage = yield* history
          .read(fixture.principalAMain, {
            conversationId: CONV_A_MAIN,
            direction: "older",
            limit: 2,
          })
          .pipe(trace);
        expect(latestPage.entries.map((e) => e.messageId)).toEqual([
          "msg-a-seg2-0",
          "msg-a-seg2-1",
        ]);
        expect(latestPage.hasOlder).toBe(true);
        expect(latestPage.hasNewer).toBe(false);

        const olderPage = yield* history
          .read(fixture.principalAMain, {
            conversationId: CONV_A_MAIN,
            direction: "older",
            cursor: latestPage.olderCursor,
            limit: 2,
          })
          .pipe(trace);
        expect(olderPage.entries.map((e) => e.messageId)).toEqual(["msg-a-seg1-0", "msg-a-seg1-1"]);
        expect(olderPage.hasOlder).toBe(false);
        expect(olderPage.hasNewer).toBe(true);

        // 4. Context expansion via read-only SourceReader for bot_private, project, and active Room sources
        const seg1Context = yield* history
          .context(fixture.principalAMain, {
            sourceId: fixture.seg1Source,
            beforeCount: 1,
            afterCount: 2,
          })
          .pipe(trace);
        expect(seg1Context.target.messageId).toBe("msg-a-seg1-0");
        expect(seg1Context.targetIndex).toBe(0);
        expect(seg1Context.entries.map((e) => e.messageId)).toEqual([
          "msg-a-seg1-0",
          "msg-a-seg1-1",
          "msg-a-seg2-0",
        ]);

        const projectReplyContext = yield* history
          .context(fixture.principalAMain, {
            sourceId: fixture.seg2ProjectReplySource,
            beforeCount: 1,
            afterCount: 0,
          })
          .pipe(trace);
        expect(projectReplyContext.target.messageId).toBe("msg-a-seg2-1");
        expect(projectReplyContext.entries.map((e) => e.messageId)).toEqual([
          "msg-a-seg2-0",
          "msg-a-seg2-1",
        ]);

        const roomContextBySource = yield* history
          .context(fixture.principalAMain, {
            sourceId: fixture.roomCommittedSource,
            beforeCount: 1,
            afterCount: 1,
          })
          .pipe(trace);
        expect(roomContextBySource.conversationKind).toBe("room");
        expect(roomContextBySource.entries.map((e) => e.roomSeq)).toEqual([1, 2]);

        // 5. Fork caller can also inspect Bot A's Main, Forks, and active Rooms
        const forkSearch = yield* history
          .search(fixture.principalAFork, { query: "cobalt", scope: "main" })
          .pipe(trace);
        expect(forkSearch.totalHits).toBe(3);

        // 6. Verify 100% reader connection routing and zero side-effect mutations
        expect(queries.length).toBeGreaterThan(0);
        for (const q of queries) {
          const upper = q.query.trim().toUpperCase();
          expect(/\b(INSERT|UPDATE|DELETE)\b/.test(upper)).toBe(false);
          if (upper.startsWith("SELECT")) {
            expect(q.connection).toBe("reader");
          }
        }
        expect(
          yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_conversation_read_cursors`,
        ).toEqual(beforeCursors);
        expect(yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_work_items`).toEqual(
          beforeWork,
        );
        expect(yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_effect_outbox`).toEqual(
          beforeOutbox,
        );
        expect(
          yield* fixture.sql`SELECT binding_id, project_id FROM exodus_binding_source_dependencies`,
        ).toEqual(beforeDeps);
      }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );

  it.effect(
    "enforces BotProjectGrant revocation across project Segments, project Forks, and project-owned thread_message sources",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedHistoryWorld;
        const history = yield* BotHistoryService.BotHistoryService;

        // While PROJ_ALPHA is granted, Fork caller can expand project-owned thread_message sources and search project Segments/Forks.
        const beforeRevokeCtx = yield* history.context(fixture.principalAFork, {
          sourceId: fixture.seg2ProjectReplySource,
          beforeCount: 0,
          afterCount: 0,
        });
        expect(beforeRevokeCtx.target.messageId).toBe("msg-a-seg2-1");

        const beforeRevokeForkCtx = yield* history.context(fixture.principalAFork, {
          sourceId: fixture.projForkReplySource,
          beforeCount: 0,
          afterCount: 0,
        });
        expect(beforeRevokeForkCtx.target.messageId).toBe("msg-a-proj-fork-0");

        // Revoke PROJ_ALPHA grant for Bot A.
        yield* fixture.sql`
          UPDATE exodus_bot_project_grants
          SET status = 'revoked', revision = 2, updated_at = ${isoAt(60)}
          WHERE bot_id = ${BOT_A} AND project_id = ${PROJ_ALPHA}
        `;

        // Project-owned thread_message, project-bound bot_private thread_message, and project Fork are all denied.
        const inaccessible = {
          _tag: "capability_denied",
          reason: HISTORY_RECORD_INACCESSIBLE_REASON,
        };
        expect(
          yield* Effect.flip(
            history.context(fixture.principalAFork, { sourceId: fixture.seg2ProjectReplySource }),
          ),
        ).toEqual(inaccessible);
        expect(
          yield* Effect.flip(
            history.context(fixture.principalAFork, { sourceId: fixture.seg2UserSource }),
          ),
        ).toEqual(inaccessible);
        expect(
          yield* Effect.flip(
            history.context(fixture.principalAFork, { sourceId: fixture.projForkReplySource }),
          ),
        ).toEqual(inaccessible);
        expect(
          yield* Effect.flip(
            history.read(fixture.principalAFork, { conversationId: CONV_A_PROJ_FORK }),
          ),
        ).toEqual(inaccessible);

        // Search and Main read exclude revoked PROJ_ALPHA Segment 2 and PROJ_ALPHA Fork while retaining projectless Segment 1, Fork, and active Room.
        const afterRevokeSearch = yield* history.search(fixture.principalAFork, {
          query: "cobalt lantern",
          order: "chronological",
        });
        expect(afterRevokeSearch.hits.map((h) => h.messageId)).toEqual([
          "msg-a-seg1-0",
          "msg-a-seg1-1",
          "rmsg-active-1",
          "msg-a-fork-0",
        ]);

        const afterRevokeMainRead = yield* history.read(fixture.principalAFork, {
          conversationId: CONV_A_MAIN,
          direction: "older",
          limit: 10,
        });
        expect(afterRevokeMainRead.entries.map((e) => e.messageId)).toEqual([
          "msg-a-seg1-0",
          "msg-a-seg1-1",
        ]);
      }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );

  it.effect(
    "eliminates private source existence oracle, enforces Run credentials & tool ceiling, excludes tombstoned thread_message, attributes agent messages, and validates timestamps",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedHistoryWorld;
        const history = yield* BotHistoryService.BotHistoryService;

        // Seed tombstoned thread_message + agent-originated user_message entries in Segment 1.
        const tombstonedSource = SourceId.make("main-message:msg-a-seg1-tombstoned");
        yield* seedTurn(fixture.sql, {
          threadId: THREAD_A_SEG1,
          runId: "run-a-s1-2",
          turnItemId: "item-a-s1-tombstoned",
          messageId: "msg-a-seg1-tombstoned",
          ordinal: 3,
          text: "Deleted obsidian secret cobalt lantern entry.",
          minuteOffset: 3,
          role: "user",
          sourceOwnerId: BOT_A,
          sourceId: tombstonedSource,
          deletedAt: isoAt(4),
        });
        yield* seedTurn(fixture.sql, {
          threadId: THREAD_A_SEG1,
          runId: "run-a-s1-3",
          turnItemId: "item-a-s1-agent-bot",
          messageId: "msg-a-seg1-agent-bot",
          ordinal: 4,
          text: "Agent relay message from Boreal.",
          minuteOffset: 4,
          role: "user",
          createdBy: "agent",
          senderThreadId: THREAD_B_MAIN,
        });
        yield* seedTurn(fixture.sql, {
          threadId: THREAD_A_SEG1,
          runId: "run-a-s1-4",
          turnItemId: "item-a-s1-agent-unknown",
          messageId: "msg-a-seg1-agent-unknown",
          ordinal: 5,
          text: "Agent relay message without bound thread.",
          minuteOffset: 5,
          role: "user",
          createdBy: "agent",
          senderThreadId: ThreadId.make("thread-unbound-external"),
        });

        // 1. Uniform inaccessible error eliminates private source & conversation existence oracle.
        const expectedInaccessible = {
          _tag: "capability_denied",
          reason: HISTORY_RECORD_INACCESSIBLE_REASON,
        };
        const nonexistentSourceErr = yield* Effect.flip(
          history.context(fixture.principalAMain, {
            sourceId: SourceId.make("main-message:does-not-exist"),
          }),
        );
        const otherBotSourceErr = yield* Effect.flip(
          history.context(fixture.principalAMain, { sourceId: fixture.botBSource }),
        );
        const deletedSourceErr = yield* Effect.flip(
          history.context(fixture.principalAMain, { sourceId: tombstonedSource }),
        );
        const removedRoomSourceErr = yield* Effect.flip(
          history.context(fixture.principalAMain, { sourceId: fixture.removedRoomSource }),
        );
        expect(nonexistentSourceErr).toEqual(expectedInaccessible);
        expect(otherBotSourceErr).toEqual(nonexistentSourceErr);
        expect(deletedSourceErr).toEqual(nonexistentSourceErr);
        expect(removedRoomSourceErr).toEqual(nonexistentSourceErr);

        const nonexistentConvErr = yield* Effect.flip(
          history.read(fixture.principalAMain, {
            conversationId: ConversationId.make("conv-does-not-exist"),
          }),
        );
        const otherBotConvErr = yield* Effect.flip(
          history.read(fixture.principalAMain, { conversationId: CONV_B_MAIN }),
        );
        const removedRoomConvErr = yield* Effect.flip(
          history.read(fixture.principalAMain, { conversationId: CONV_ROOM_REMOVED }),
        );
        expect(nonexistentConvErr).toEqual(expectedInaccessible);
        expect(otherBotConvErr).toEqual(nonexistentConvErr);
        expect(removedRoomConvErr).toEqual(nonexistentConvErr);

        // 2. Tombstoned thread_message is excluded from search and read; agent user_messages carry accurate authors.
        const seg1Search = yield* history.search(fixture.principalAMain, {
          query: "obsidian secret",
          conversationId: CONV_A_MAIN,
        });
        expect(seg1Search.totalHits).toBe(0);

        const seg1Read = yield* history.read(fixture.principalAMain, {
          conversationId: CONV_A_MAIN,
          bindingId: BIND_A_SEG1,
          direction: "newer",
          limit: 10,
        });
        expect(seg1Read.entries.some((e) => e.messageId === "msg-a-seg1-tombstoned")).toBe(false);
        const userEntry = seg1Read.entries.find((e) => e.messageId === "msg-a-seg1-0");
        const agentBotEntry = seg1Read.entries.find((e) => e.messageId === "msg-a-seg1-agent-bot");
        const agentFallbackEntry = seg1Read.entries.find(
          (e) => e.messageId === "msg-a-seg1-agent-unknown",
        );
        expect(userEntry?.author).toEqual({ kind: "user" });
        expect(agentBotEntry?.author).toEqual({ kind: "bot", botId: BOT_B });
        expect(agentFallbackEntry?.author).toEqual({ kind: "system" });

        // 3. Frozen tool ceiling and Run liveness are strictly enforced per invoked history tool.
        const searchOnlyPrincipal = yield* seedActiveRunPrincipal(fixture.sql, {
          caller: callerAFork,
          runId: RunId.make("run-active-a-fork-search-only"),
          ordinal: 11,
          allowedToolIds: [`mcp__exodus__${HistorySearchToolName}`],
        });
        const searchAllowed = yield* history.search(searchOnlyPrincipal, { query: "cobalt" });
        expect(searchAllowed.totalHits).toBeGreaterThan(0);
        expect(
          yield* Effect.flip(history.read(searchOnlyPrincipal, { conversationId: CONV_A_MAIN })),
        ).toMatchObject({ _tag: "capability_denied" });
        expect(
          yield* Effect.flip(
            history.context(searchOnlyPrincipal, { sourceId: fixture.seg1Source }),
          ),
        ).toMatchObject({ _tag: "capability_denied" });

        const staleCompletedPrincipal = yield* seedActiveRunPrincipal(fixture.sql, {
          caller: callerBMain,
          runId: RunId.make("run-completed-b"),
          ordinal: 11,
          status: "completed",
        });
        expect(
          yield* Effect.flip(history.search(staleCompletedPrincipal, { query: "cobalt" })),
        ).toMatchObject({ _tag: "capability_denied" });

        // 4. room_member privacy boundary and Worker denial.
        const roomMemberSearch = yield* history.search(fixture.principalARoom, {
          query: "cobalt",
          scope: "all",
        });
        expect(roomMemberSearch.hits.map((h) => h.conversationId)).toEqual([CONV_ROOM_ACTIVE]);
        expect(
          yield* Effect.flip(history.read(fixture.principalARoom, { conversationId: CONV_A_MAIN })),
        ).toEqual(expectedInaccessible);
        expect(
          yield* Effect.flip(
            history.context(fixture.principalARoom, { sourceId: fixture.seg1Source }),
          ),
        ).toEqual(expectedInaccessible);
        const roomMemberCtx = yield* history.context(fixture.principalARoom, {
          sourceId: fixture.roomCommittedSource,
          beforeCount: 0,
          afterCount: 1,
        });
        expect(roomMemberCtx.entries.map((e) => e.roomSeq)).toEqual([1, 2]);

        expect(
          yield* Effect.flip(history.search(fixture.principalAWorker, { query: "cobalt" })),
        ).toMatchObject({ _tag: "capability_denied" });
        expect(
          yield* Effect.flip(
            history.read(fixture.principalAWorker, { conversationId: CONV_A_MAIN }),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
        expect(
          yield* Effect.flip(
            history.context(fixture.principalAWorker, { sourceId: fixture.seg1Source }),
          ),
        ).toMatchObject({ _tag: "capability_denied" });

        // 5. Strict timestamp validation rejects invalid single bounds, sub-millisecond bounds, and reversed ranges on both search and read.
        for (const badBounds of [
          { from: IsoDateTime.make("not-a-date") },
          { to: IsoDateTime.make("2026-02-30T10:00:00.000Z") },
          { from: IsoDateTime.make("12345") },
          { from: IsoDateTime.make("2026-01-01T00:00:00.0009Z") },
          {
            from: IsoDateTime.make("2026-01-01T00:00:00.0009Z"),
            to: IsoDateTime.make("2026-01-01T00:00:00.0001Z"),
          },
          { from: isoAt(20), to: isoAt(10) },
        ]) {
          expect(
            yield* Effect.flip(
              history.search(fixture.principalAMain, { query: "cobalt", ...badBounds }),
            ),
          ).toMatchObject({ _tag: "invalid_request" });
          expect(
            yield* Effect.flip(
              history.read(fixture.principalAMain, { conversationId: CONV_A_MAIN, ...badBounds }),
            ),
          ).toMatchObject({ _tag: "invalid_request" });
        }

        // 6. Archived Bot is denied immediately.
        yield* fixture.sql`
          UPDATE exodus_bots SET lifecycle = 'archived', is_main = 0 WHERE bot_id = ${BOT_A}
        `;
        expect(
          yield* Effect.flip(history.search(fixture.principalAMain, { query: "cobalt" })),
        ).toMatchObject({ _tag: "capability_denied" });
      }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );
});

it.effect(
  "looks up only safe authorized chapters of a closed own matter without restoring it",
  () =>
    Effect.gen(function* () {
      const fixture = yield* seedMatterHistoryWorld;
      const { sql, callerDaily, principalDaily } = fixture;
      const history = yield* BotHistoryService.BotHistoryService;
      yield* sql`UPDATE exodus_matters SET manager_bot_id=${BOT_A},status='completed' WHERE matter_id='history-matter-b'`;
      yield* sql`UPDATE exodus_execution_bindings SET matter_id='history-matter-b',cwd='/alpha' WHERE binding_id=${BIND_A_SEG1}`;
      const later: ExecutionCallerContext = {
        ...callerAMain,
        bindingId: BindingId.make("bind-closed-latest"),
        threadId: ThreadId.make("thread-closed-latest"),
        generation: 5,
      };
      yield* sql`INSERT INTO exodus_execution_bindings(binding_id,conversation_id,bot_id,kind,generation,project_id,cwd,thread_id,status,version,created_at,updated_at,matter_id) VALUES(${later.bindingId},${CONV_A_MAIN},${BOT_A},'bot_main',5,${PROJ_ALPHA},'/alpha',${later.threadId},'valid',1,${isoAt(35)},${isoAt(35)},'history-matter-b')`;
      yield* seedActiveRunPrincipal(sql, {
        caller: later,
        runId: RunId.make("run-closed-latest"),
        ordinal: 10,
        status: "completed",
      });
      yield* seedTurn(sql, {
        threadId: later.threadId,
        runId: "run-closed-latest-message",
        turnItemId: "item-closed-latest",
        messageId: "msg-closed-latest",
        ordinal: 1,
        text: "cobalt final decision",
        minuteOffset: 36,
        role: "user",
        sourceOwnerId: BOT_A,
        sourceId: SourceId.make("main-message:msg-closed-latest"),
      });
      yield* sql`UPDATE exodus_current_bindings SET binding_id=${callerDaily.bindingId},version=2 WHERE conversation_id=${CONV_A_MAIN}`;
      const original = principalDaily.credential.execution.runId;
      yield* seedTurn(sql, {
        threadId: callerDaily.threadId,
        runId: original,
        turnItemId: "item-closed-lookup",
        messageId: "msg-closed-lookup",
        ordinal: 10,
        text: "Compare matter-b here",
        minuteOffset: 55,
        role: "user",
        sourceOwnerId: BOT_A,
        sourceId: SourceId.make("main-message:msg-closed-lookup"),
      });
      yield* sql`UPDATE exodus_runs SET payload_json=json_set(payload_json,'$.userMessageId','msg-closed-lookup') WHERE run_id=${original}`;
      const query = { query: "cobalt", topic: "matter-b", limit: 50 };
      const expected = ["msg-a-seg2-0", "msg-matter-b", "msg-closed-latest"].sort();
      for (const status of ["completed", "paused"] as const) {
        yield* sql`UPDATE exodus_matters SET status=${status} WHERE matter_id='history-matter-b'`;
        const result = yield* history.search(principalDaily, query);
        expect(result.hits.map((hit) => hit.messageId).sort()).toEqual(expected);
        const context = yield* history.context(principalDaily, {
          topic: "matter-b",
          sourceId: fixture.seg2UserSource,
          beforeCount: 0,
          afterCount: 0,
        });
        expect(context.entries.map((entry) => entry.messageId)).toEqual(["msg-a-seg2-0"]);
        expect(
          (yield* sql`SELECT binding_id AS bindingId,version FROM exodus_current_bindings WHERE conversation_id=${CONV_A_MAIN}`)[0],
        ).toMatchObject({ bindingId: callerDaily.bindingId, version: 2 });
        expect(
          (yield* history.search(principalDaily, { query: "cobalt", scope: "current" })).hits.some(
            (hit) => hit.messageId === "msg-matter-b",
          ),
        ).toBe(false);
      }
      yield* seedTurn(sql, {
        threadId: later.threadId,
        runId: "run-closed-topic-anchor",
        turnItemId: "item-closed-topic-anchor",
        messageId: "msg-closed-topic-anchor",
        ordinal: 2,
        text: "matter-b follow-up",
        minuteOffset: 37,
        role: "user",
        sourceOwnerId: BOT_A,
        sourceId: SourceId.make("main-message:msg-closed-topic-anchor"),
      });
      yield* sql`INSERT INTO exodus_handoff_evidence(handoff_id,conversation_id,source_binding_id,target_binding_id,target_run_id,reason,included_sources_json,created_at)
        VALUES ('handoff:closed-unsafe-older',${CONV_A_MAIN},${BIND_A_SEG1},${BIND_A_SEG2},'run-a-s2-0','project_switch_resume',${JSON.stringify([{ sourceId: fixture.seg1Source, revision: 1 }])},${isoAt(38)})`;
      // The target remains valid, but inherited evidence from an invalidated source is excluded.
      expect(
        (yield* sql`SELECT status FROM exodus_execution_bindings WHERE binding_id=${BIND_A_SEG2}`)[0],
      ).toMatchObject({ status: "valid" });
      expect(
        (yield* history.search(principalDaily, query)).hits.map((hit) => hit.messageId),
      ).toEqual(["msg-closed-latest"]);
      expect(
        yield* Effect.flip(
          history.context(principalDaily, { topic: "matter-b", sourceId: fixture.seg2UserSource }),
        ),
      ).toMatchObject({ _tag: "capability_denied" });
      yield* sql`DELETE FROM exodus_handoff_evidence WHERE handoff_id='handoff:closed-unsafe-older'`;
      expect(
        yield* Effect.flip(
          history.context(principalDaily, { topic: "matter-b", sourceId: fixture.seg1Source }),
        ),
      ).toMatchObject({ _tag: "capability_denied" });
      expect(
        yield* Effect.flip(
          history.context(principalDaily, { topic: "matter-b", sourceId: fixture.botBSource }),
        ),
      ).toMatchObject({ _tag: "capability_denied" });
      yield* sql`UPDATE exodus_matters SET manager_bot_id=${BOT_B} WHERE matter_id='history-matter-b'`;
      expect(yield* Effect.flip(history.search(principalDaily, query))).toMatchObject({
        _tag: "capability_denied",
      });
      yield* sql`UPDATE exodus_matters SET manager_bot_id=${BOT_A} WHERE matter_id='history-matter-b'`;
      yield* sql`UPDATE exodus_bot_project_grants SET status='revoked',revision=2 WHERE bot_id=${BOT_A} AND project_id=${PROJ_ALPHA}`;
      expect(yield* Effect.flip(history.search(principalDaily, query))).toMatchObject({
        _tag: "capability_denied",
      });
    }).pipe(Effect.provide(Layer.fresh(historyLayer))),
);

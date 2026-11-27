import {
  ReceiptId,
  RequestId,
  SourceId,
  type ProjectId,
  type BotId,
  type RoomId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { MessageId, type RoomMessage } from "@exodus/contracts/conversation";
import { WorkStartWorkerCommand, type WorkItem } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { fingerprintRequest, insertInternalReceipt } from "../../../protocol/command/CommandReceipts.ts";
import { readWorkItemInTx } from "../../../work/item/workStore.ts";
import type { WorkerActor } from "../../../work/attempt/workAdmission.ts";
import { WorkService } from "../../../work/item/workService.ts";
import { readRoomReadStateChangeInTx } from "../../read-cursor/readCursorStore.ts";
import {
  ROOM_MESSAGE_COLUMNS,
  type RoomMessageRow,
  commitRoomTimelineChanges,
  computeRoomMessageDigest,
  decodeRoomMessageRow,
  resolveRoomTimelineNow,
  roomMessageChange,
} from "../timeline/roomReplyPublisher.ts";

export type RoomWorkerDisclosureBlockReason =
  | "work_item_not_found"
  | "work_origin_not_room"
  | "work_not_completed"
  | "room_not_found"
  | "room_project_mount_changed"
  | "room_member_removed"
  | "project_grant_revoked"
  | "work_result_missing"
  | "mentions_encode_failed";

export type RoomWorkerDisclosureResult =
  | {
      readonly kind: "disclosed";
      readonly disclosedToRoom: true;
      readonly created: boolean;
      readonly message: RoomMessage;
      readonly roomId: RoomId;
      readonly workItemId: WorkItemId;
    }
  | {
      readonly kind: "restricted";
      readonly disclosedToRoom: false;
      readonly reason: RoomWorkerDisclosureBlockReason;
      readonly roomId: RoomId | null;
      readonly workItemId: WorkItemId;
    };

export interface DiscloseRoomWorkerInput {
  readonly workItemId: WorkItemId;
  readonly requestId?: RequestId | null;
}

const MentionsJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      kind: Schema.Literal("resource"),
      resourceKind: Schema.Literal("source"),
      sourceRef: Schema.Struct({
        sourceId: SourceId,
        revision: Schema.Number,
      }),
    }),
  ),
);
const encodeWorkerResultMentions = Schema.encodeEffect(MentionsJson);

const resultMessagePrefix = "room-worker-result:";
const roomWorkerResultMessageId = (workItemId: WorkItemId): MessageId =>
  MessageId.make(`${resultMessagePrefix}${workItemId}`);

const roomWorkerResultSourceId = (workItemId: WorkItemId): SourceId =>
  SourceId.make(`room-message:${roomWorkerResultMessageId(workItemId)}`);

const disclosureCommand = "room.worker.disclosure";
const blockReceiptPrefix = "room-worker-block:";
const blockReceiptId = (workItemId: WorkItemId) =>
  ReceiptId.make(`${blockReceiptPrefix}${workItemId}`);
const DisclosureBlockReason = Schema.Literals([
  "room_not_found",
  "room_project_mount_changed",
  "room_member_removed",
  "project_grant_revoked",
]);
const decodeBlockReason = Schema.decodeUnknownEffect(DisclosureBlockReason);

const recordDisclosureBlockInTx = Effect.fn("RoomWorkerDisclosure.recordBlock")(function* (
  sql: SqlClient.SqlClient,
  workItemId: WorkItemId,
  reason: typeof DisclosureBlockReason.Type,
) {
  const requestId = RequestId.make(uuidV4Unsafe());
  const request = {
    command: disclosureCommand,
    payload: { workItemId },
  };
  yield* insertInternalReceipt(
    sql,
    disclosureCommand,
    fingerprintRequest(request),
    {
      requestId,
      receiptId: blockReceiptId(workItemId),
      createdAt: yield* resolveRoomTimelineNow(),
      outcome: { kind: "success", value: { reason } },
    },
    { attemptId: null, nativeCommands: [] },
  ).pipe(Effect.catchTags({ SchemaError: Effect.die }));
});

export const startRoomWorker = Effect.fn("RoomWorkerDisclosure.startWorker")(function* (
  envelope: CommandEnvelope,
  actor: WorkerActor,
) {
  if (envelope.command !== WorkStartWorkerCommand) {
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  }
  const work = yield* WorkService;
  return yield* work.startWorker(envelope, actor);
});

const verifyLiveDisclosurePermissionsInTx = Effect.fn("RoomWorkerDisclosure.verifyLivePermissions")(
  function* (workItem: WorkItem, roomId: RoomId) {
    const sql = yield* SqlClient.SqlClient;
    const [room] = yield* sql<{ readonly projectId: ProjectId | null }>`
    SELECT project_id AS projectId FROM exodus_rooms WHERE room_id = ${roomId} LIMIT 1
  `;
    if (room === undefined) return "room_not_found" as const;
    if (room.projectId !== workItem.projectId) {
      return "room_project_mount_changed" as const;
    }

    const [member] = yield* sql<{ readonly botId: BotId }>`
    SELECT m.bot_id AS botId
    FROM exodus_room_members AS m
    JOIN exodus_bots AS b ON b.bot_id = m.bot_id
    WHERE m.room_id = ${roomId}
      AND m.bot_id = ${workItem.responsibleBotId}
      AND m.status = 'active'
      AND b.lifecycle = 'active'
      AND b.deletion_barrier_at IS NULL
    LIMIT 1
  `;
    if (member === undefined) return "room_member_removed" as const;

    if (workItem.projectId !== null) {
      const [grant] = yield* sql`
      SELECT 1 FROM exodus_bot_project_grants
      WHERE bot_id = ${workItem.responsibleBotId}
        AND project_id = ${workItem.projectId}
        AND status = 'active'
      LIMIT 1
    `;
      if (grant === undefined) return "project_grant_revoked" as const;
    }
    return "ok" as const;
  },
);

const readWorkerResultBodyInTx = Effect.fn("RoomWorkerDisclosure.readResultBody")(function* (
  workItem: WorkItem,
) {
  if (workItem.result === null) return undefined;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly bodyText: string | null }>`
    SELECT json_extract(m.payload_json, '$.text') AS bodyText
    FROM exodus_source_refs AS s
    JOIN orchestration_v2_projection_messages AS m
      ON s.native_kind = 'thread_message'
      AND m.thread_id = s.native_scope_id
      AND m.message_id = s.native_id
    WHERE s.source_id = ${workItem.result.sourceId}
      AND s.revision = ${workItem.result.revision}
      AND s.owner_kind = 'restricted_work'
      AND s.owner_id = ${workItem.workItemId}
      AND s.publication_status = 'committed'
      AND s.deleted_at IS NULL
    LIMIT 1
  `;
  const text = row?.bodyText?.trim();
  return text === undefined || text.length === 0 ? undefined : text;
});

const restrictedDisclosure = (
  reason: RoomWorkerDisclosureBlockReason,
  roomId: RoomId | null,
  workItemId: WorkItemId,
) => ({
  value: {
    kind: "restricted",
    disclosedToRoom: false,
    reason,
    roomId,
    workItemId,
  } satisfies RoomWorkerDisclosureResult,
  changes: [] as const,
});

const insertDisclosedWorkerMessageInTx = Effect.fn("RoomWorkerDisclosure.insertMessage")(function* (
  workItem: WorkItem,
  roomId: RoomId,
  bodyText: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [seqRow] = yield* sql<{ readonly allocatedSeq: number }>`
    UPDATE exodus_rooms SET next_seq = next_seq + 1 WHERE room_id = ${roomId}
    RETURNING next_seq - 1 AS allocatedSeq
  `;
  if (seqRow === undefined) {
    return restrictedDisclosure("room_not_found", roomId, workItem.workItemId);
  }
  const now = yield* resolveRoomTimelineNow();
  const messageId = roomWorkerResultMessageId(workItem.workItemId);
  const sourceId = roomWorkerResultSourceId(workItem.workItemId);
  const digest = computeRoomMessageDigest(bodyText);
  const mentionsJson = yield* encodeWorkerResultMentions([
    { kind: "resource", resourceKind: "source", sourceRef: workItem.result! },
  ]).pipe(Effect.orDie);

  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
    ) VALUES (
      ${sourceId}, 'room', ${roomId}, 'room_message', ${roomId}, ${messageId},
      'bot', ${workItem.responsibleBotId}, 1, ${digest}, 'committed', ${now}, NULL
    )
  `;
  const [row] = yield* sql<RoomMessageRow>`
    INSERT INTO exodus_room_messages (
      message_id, room_id, seq, author_kind, author_bot_id, source_id,
      revision, publication_status, reply_to_message_id, mentions_json, body_text,
      native_thread_id, native_run_id, native_message_id, created_at, updated_at
    ) VALUES (
      ${messageId}, ${roomId}, ${seqRow.allocatedSeq}, 'bot', ${workItem.responsibleBotId},
      ${sourceId}, 1, 'committed', NULL, ${mentionsJson}, ${bodyText},
      NULL, NULL, NULL, ${now}, ${now}
    )
    RETURNING ${sql.unsafe(ROOM_MESSAGE_COLUMNS)}
  `;
  const message = yield* decodeRoomMessageRow(row!);
  const readStateChange = yield* readRoomReadStateChangeInTx(sql, roomId);
  return {
    value: {
      kind: "disclosed",
      disclosedToRoom: true,
      created: true,
      message,
      roomId,
      workItemId: workItem.workItemId,
    } satisfies RoomWorkerDisclosureResult,
    changes: [
      roomMessageChange(message),
      ...(readStateChange === undefined ? [] : [readStateChange]),
    ],
  };
});

const discloseRoomWorkerResultInTx = Effect.fn("RoomWorkerDisclosure.discloseInTx")(function* (
  input: DiscloseRoomWorkerInput,
) {
  const sql = yield* SqlClient.SqlClient;
  const workItem = yield* readWorkItemInTx(input.workItemId).pipe(Effect.catchTags({ SchemaError: Effect.die }));
  if (workItem === undefined) {
    return restrictedDisclosure("work_item_not_found", null, input.workItemId);
  }
  if (workItem.origin.audience.kind !== "room") {
    return restrictedDisclosure("work_origin_not_room", null, workItem.workItemId);
  }
  const { roomId } = workItem.origin.audience;
  if (workItem.status !== "completed" || workItem.result === null) {
    return restrictedDisclosure("work_not_completed", roomId, workItem.workItemId);
  }
  const messageId = roomWorkerResultMessageId(workItem.workItemId);
  const [existing] = yield* sql<RoomMessageRow>`
      SELECT ${sql.unsafe(ROOM_MESSAGE_COLUMNS)} FROM exodus_room_messages
      WHERE room_id = ${roomId} AND message_id = ${messageId}
      LIMIT 1
    `;
  if (existing !== undefined) {
    const message = yield* decodeRoomMessageRow(existing);
    return {
      value: {
        kind: "disclosed",
        disclosedToRoom: true,
        created: false,
        message,
        roomId,
        workItemId: workItem.workItemId,
      } satisfies RoomWorkerDisclosureResult,
      changes: [],
    };
  }

  const [block] = yield* sql<{ reason: unknown }>`
    SELECT json_extract(outcome_json, '$.value.reason') AS reason
    FROM exodus_command_receipts
    WHERE receipt_id = ${blockReceiptId(workItem.workItemId)} AND command = ${disclosureCommand}
  `;
  if (block !== undefined) {
    const reason = yield* decodeBlockReason(block.reason).pipe(Effect.orDie);
    return restrictedDisclosure(reason, roomId, workItem.workItemId);
  }
  const permission = yield* verifyLiveDisclosurePermissionsInTx(workItem, roomId);
  if (permission !== "ok") {
    yield* recordDisclosureBlockInTx(sql, workItem.workItemId, permission);
    return restrictedDisclosure(permission, roomId, workItem.workItemId);
  }

  const bodyText = yield* readWorkerResultBodyInTx(workItem);
  if (bodyText === undefined) {
    return restrictedDisclosure("work_result_missing", roomId, workItem.workItemId);
  }
  return yield* insertDisclosedWorkerMessageInTx(workItem, roomId, bodyText);
});

export const discloseRoomWorkerResult = Effect.fn("RoomWorkerDisclosure.disclose")(function* (
  input: DiscloseRoomWorkerInput,
): Effect.fn.Return<RoomWorkerDisclosureResult, SqlError, SqlClient.SqlClient> {
  const committed = yield* commitRoomTimelineChanges(
    discloseRoomWorkerResultInTx(input),
    input.requestId ?? null,
  );
  return committed.value;
});

export const reconcileRoomWorkerDisclosures = Effect.fn("RoomWorkerDisclosure.reconcile")(
  function* (roomId?: RoomId) {
    const sql = yield* SqlClient.SqlClient;
    const candidates = yield* sql<{ workItemId: WorkItemId }>`
      SELECT item.work_item_id AS workItemId
      FROM exodus_work_items AS item
      WHERE item.status = 'completed' AND item.result_source_id IS NOT NULL
        AND json_extract(item.origin_audience_json, '$.kind') = 'room'
        ${roomId === undefined ? sql`` : sql`AND json_extract(item.origin_audience_json, '$.roomId') = ${roomId}`}
        AND NOT EXISTS (
          SELECT 1 FROM exodus_room_messages
          WHERE message_id = ${resultMessagePrefix} || item.work_item_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM exodus_command_receipts
          WHERE receipt_id = ${blockReceiptPrefix} || item.work_item_id
            AND command = ${disclosureCommand}
        )
      ORDER BY item.updated_at, item.work_item_id
    `;
    for (const { workItemId } of candidates) {
      yield* discloseRoomWorkerResult({ workItemId });
    }
  },
);

// @effect-diagnostics-next-line nodeBuiltinImport:off -- Match message bytes synchronously inside SQLite transactions.
import * as NodeCrypto from "node:crypto";
import {
  EventId,
  PositiveInt,
  SourceId,
  type IsoDateTime,
  type MessageId as NativeMessageId,
  type RunId,
  type ThreadId,
  type BindingId,
  type BotId,
  type ConversationId,
  type RequestId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import type { DomainEvent, DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import {
  MessageId,
  RoomMention,
  RoomMessage,
  type RoomMessagePublicationStatus,
} from "@exodus/contracts/conversation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { isRoomReplyRunLiveInTx } from "../../../access/disclosure/roomInvitationAuthority.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import * as DomainEvents from "../../../platform/sqlite/DomainEvents.ts";
import { readRoomReadStateChangeInTx } from "../../read-cursor/readCursorStore.ts";
import { registerRoomAttachments, type RoomAttachment } from "./roomAttachmentSources.ts";

type PositiveIntValue = typeof PositiveInt.Type;

export interface RoomMessageRow {
  readonly messageId: string;
  readonly roomId: string;
  readonly seq: number;
  readonly authorKind: string;
  readonly authorBotId: string | null;
  readonly sourceId: string;
  readonly revision: number;
  readonly publicationStatus: string;
  readonly replyToMessageId: string | null;
  readonly mentionsJson: string;
  readonly recordOnly: number | null;
  readonly bodyText: string;
  readonly nativeThreadId: string | null;
  readonly nativeRunId: string | null;
  readonly nativeMessageId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const ROOM_MESSAGE_COLUMNS = `
  message_id AS messageId, room_id AS roomId, seq,
  author_kind AS authorKind, author_bot_id AS authorBotId,
  source_id AS sourceId, revision, publication_status AS publicationStatus,
  reply_to_message_id AS replyToMessageId, mentions_json AS mentionsJson,
  record_only AS recordOnly,
  body_text AS bodyText, native_thread_id AS nativeThreadId,
  native_run_id AS nativeRunId, native_message_id AS nativeMessageId,
  created_at AS createdAt, updated_at AS updatedAt
`;

const MentionsJson = Schema.fromJsonString(Schema.Array(RoomMention));
const decodeMentionsJson = Schema.decodeUnknownEffect(MentionsJson);
const encodeMentionsJson = Schema.encodeEffect(MentionsJson);
const decodeRoomMessage = Schema.decodeUnknownEffect(RoomMessage);

export const computeRoomMessageDigest = (bodyText: string): string =>
  NodeCrypto.createHash("sha256").update(bodyText).digest("hex");

export const resolveRoomTimelineNow = (now?: IsoDateTime): Effect.Effect<IsoDateTime> =>
  now === undefined ? Effect.map(DateTime.now, DateTime.formatIso) : Effect.succeed(now);

export const roomMessageChange = (value: RoomMessage): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "room_message", value },
});

export const decodeRoomMessageRow = Effect.fn("RoomReplyPublisher.decodeRow")(function* (
  row: RoomMessageRow,
) {
  const mentions = yield* decodeMentionsJson(row.mentionsJson);
  return yield* decodeRoomMessage({
    messageId: row.messageId,
    roomId: row.roomId,
    seq: row.seq,
    author:
      row.authorKind === "bot" ? { kind: "bot", botId: row.authorBotId } : { kind: row.authorKind },
    sourceId: row.sourceId,
    revision: row.revision,
    publicationStatus: row.publicationStatus,
    ...(row.recordOnly === null ? {} : { recordOnly: row.recordOnly === 1 }),
    replyToMessageId: row.replyToMessageId,
    mentions,
    bodyText: row.bodyText,
    nativeSource:
      row.nativeThreadId === null
        ? null
        : { threadId: row.nativeThreadId, runId: row.nativeRunId, messageId: row.nativeMessageId },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}, Effect.orDie);

export const commitRoomTimelineChanges = Effect.fn("RoomReplyPublisher.commitChanges")(function* <
  A extends { readonly changes: ReadonlyArray<DomainProjectionChange> },
  E,
>(
  runWrite: Effect.Effect<A, E | SqlError, SqlClient.SqlClient>,
  requestId: RequestId | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  const eventStore = Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore));

  return yield* Effect.uninterruptibleMask((restore) =>
    sql
      .withTransaction(
        restore(
          Effect.gen(function* () {
            const committed = yield* runWrite;
            if (committed.changes.length > 0) {
              const occurredAt = DateTime.formatIso(yield* DateTime.now);
              const domainEvents: ReadonlyArray<DomainEvent> = committed.changes.map((change) => ({
                eventId: EventId.make(uuidV4Unsafe()),
                requestId,
                occurredAt,
                change,
              }));
              if (eventStore !== undefined) {
                yield* eventStore.appendExodusEvents(domainEvents).pipe(Effect.orDie);
              } else {
                yield* DomainEvents.append(sql, domainEvents).pipe(Effect.orDie);
              }
            }
            return committed;
          }),
        ),
      )
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.tap(({ changes }) =>
          changes.length > 0 && eventStore !== undefined
            ? eventStore.notifyExodusCommitted
            : Effect.void,
        ),
      ),
  );
});

export type RoomPublicationBlockReason =
  | "room_not_found"
  | "bot_not_active"
  | "member_not_active"
  | "binding_invalidated"
  | "message_not_found"
  | "author_mismatch"
  | "reply_not_publishing"
  | "source_deleted"
  | "invitation_revoked";

export interface RoomPublicationBlockedResult {
  readonly kind: "room_publication_blocked";
  readonly reason: RoomPublicationBlockReason;
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly currentStatus?: RoomMessagePublicationStatus;
  readonly message?: RoomMessage;
  readonly changes: ReadonlyArray<DomainProjectionChange>;
}

export interface BeginRoomReplyInput {
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly bindingGeneration: PositiveIntValue;
  readonly nativeThreadId: ThreadId;
  readonly nativeRunId: RunId;
  readonly nativeMessageId: NativeMessageId | null;
  readonly bodyText?: string;
  readonly replyToMessageId?: MessageId | null;
  readonly mentions?: ReadonlyArray<RoomMention>;
  readonly messageId?: MessageId;
  readonly sourceId?: SourceId;
  readonly now?: IsoDateTime;
  readonly requestId?: RequestId | null;
}

export type BeginRoomReplyResult =
  | {
      readonly kind: "published";
      readonly message: RoomMessage;
      readonly created: boolean;
      readonly changes: ReadonlyArray<DomainProjectionChange>;
    }
  | RoomPublicationBlockedResult;

export interface UpdatePublishingRoomReplyInput {
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly bindingGeneration: PositiveIntValue;
  readonly bodyText: string;
  readonly nativeMessageId?: NativeMessageId | null;
  readonly now?: IsoDateTime;
  readonly requestId?: RequestId | null;
}

export type UpdatePublishingRoomReplyResult =
  | {
      readonly kind: "updated";
      readonly message: RoomMessage;
      readonly changes: ReadonlyArray<DomainProjectionChange>;
    }
  | RoomPublicationBlockedResult;

export interface CommitRoomReplyInput {
  readonly attachments?: ReadonlyArray<RoomAttachment>;
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly bindingGeneration: PositiveIntValue;
  readonly bodyText: string;
  readonly mentions?: ReadonlyArray<RoomMention>;
  readonly nativeMessageId?: NativeMessageId | null;
  readonly now?: IsoDateTime;
  readonly requestId?: RequestId | null;
}

export type CommitRoomReplyResult =
  | {
      readonly kind: "committed";
      readonly message: RoomMessage;
      readonly changes: ReadonlyArray<DomainProjectionChange>;
    }
  | RoomPublicationBlockedResult;

const blockedResult = (input: {
  readonly reason: RoomPublicationBlockReason;
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly currentStatus?: RoomMessagePublicationStatus;
  readonly message?: RoomMessage;
}): RoomPublicationBlockedResult => ({
  kind: "room_publication_blocked",
  reason: input.reason,
  roomId: input.roomId,
  botId: input.botId,
  bindingId: input.bindingId,
  ...(input.currentStatus === undefined ? {} : { currentStatus: input.currentStatus }),
  ...(input.message === undefined ? {} : { message: input.message }),
  changes: [],
});

const verifyLiveRoomAuthorInTx = Effect.fn("RoomReplyPublisher.verifyLiveAuthor")(
  function* (input: {
    readonly roomId: RoomId;
    readonly botId: BotId;
    readonly bindingId: BindingId;
    readonly bindingGeneration: PositiveIntValue;
    readonly nativeThreadId: ThreadId | null;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const [room] = yield* sql<{ readonly conversationId: ConversationId }>`
    SELECT conversation_id AS conversationId FROM exodus_rooms WHERE room_id = ${input.roomId} LIMIT 1
  `;
    if (room === undefined) return { ok: false, reason: "room_not_found" } as const;
    const [bot] = yield* sql<{ readonly botId: string }>`
    SELECT bot_id AS botId FROM exodus_bots
    WHERE bot_id = ${input.botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL LIMIT 1
  `;
    if (bot === undefined) return { ok: false, reason: "bot_not_active" } as const;
    const [member] = yield* sql<{ readonly status: string }>`
    SELECT status FROM exodus_room_members
    WHERE room_id = ${input.roomId} AND bot_id = ${input.botId} AND status = 'active' LIMIT 1
  `;
    if (member === undefined) return { ok: false, reason: "member_not_active" } as const;
    const [binding] = yield* sql<{ readonly bindingId: string }>`
    SELECT binding_id AS bindingId FROM exodus_execution_bindings
    WHERE binding_id = ${input.bindingId} AND conversation_id = ${room.conversationId}
      AND bot_id = ${input.botId} AND kind = 'room_member'
      AND generation = ${input.bindingGeneration} AND status = 'valid'
      ${input.nativeThreadId === null ? sql`` : sql`AND thread_id = ${input.nativeThreadId}`}
    LIMIT 1
  `;
    if (binding === undefined) return { ok: false, reason: "binding_invalidated" } as const;
    return { ok: true, conversationId: room.conversationId } as const;
  },
);

const readExistingReplyByNativeKeyInTx = Effect.fn("RoomReplyPublisher.readExistingByNativeKey")(
  function* (input: {
    readonly roomId: RoomId;
    readonly botId: BotId;
    readonly nativeRunId: RunId;
    readonly nativeMessageId: NativeMessageId | null;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<RoomMessageRow>`
      SELECT ${sql.unsafe(ROOM_MESSAGE_COLUMNS)} FROM exodus_room_messages
      WHERE room_id = ${input.roomId} AND author_kind = 'bot' AND author_bot_id = ${input.botId}
        AND native_run_id = ${input.nativeRunId}
        AND ${input.nativeMessageId === null ? sql`native_message_id IS NULL` : sql`native_message_id = ${input.nativeMessageId}`}
      LIMIT 1
    `;
    return row === undefined ? undefined : yield* decodeRoomMessageRow(row);
  },
);

export interface InterruptFailedRoomReplyInput {
  readonly roomId: RoomId;
  readonly nativeRunId: RunId;
  readonly nativeThreadId?: ThreadId;
  readonly botId?: BotId;
  readonly messageId?: MessageId;
  readonly now?: IsoDateTime;
  readonly requestId?: RequestId | null;
}

export interface InterruptFailedRoomReplyResult {
  readonly interruptedMessages: ReadonlyArray<RoomMessage>;
  readonly changes: ReadonlyArray<DomainProjectionChange>;
}

export const markMessagesInterruptedInTx = Effect.fn("RoomReplyPublisher.markMessagesInterrupted")(
  function* (rows: ReadonlyArray<RoomMessageRow>) {
    const sql = yield* SqlClient.SqlClient;
    const sorted = rows.toSorted(
      (left, right) => left.seq - right.seq || left.messageId.localeCompare(right.messageId),
    );
    const messages = yield* Effect.forEach(sorted, decodeRoomMessageRow);
    for (const message of messages) {
      yield* sql`
        UPDATE exodus_source_refs
        SET publication_status = 'interrupted', revision = revision + 1,
            digest = ${computeRoomMessageDigest(message.bodyText)}, updated_at = ${message.updatedAt}
        WHERE source_id = ${message.sourceId} AND deleted_at IS NULL
      `;
    }
    return messages;
  },
);

export const interruptFailedRoomReplyInTx = Effect.fn(
  "RoomReplyPublisher.interruptFailedReplyInTx",
)(function* (
  input: InterruptFailedRoomReplyInput,
): Effect.fn.Return<InterruptFailedRoomReplyResult, SqlError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* resolveRoomTimelineNow(input.now);
  const rows = yield* sql<RoomMessageRow>`
    UPDATE exodus_room_messages
    SET publication_status = 'interrupted', revision = revision + 1, updated_at = ${now}
    WHERE room_id = ${input.roomId} AND native_run_id = ${input.nativeRunId}
      AND publication_status = 'publishing'
      ${input.nativeThreadId === undefined ? sql`` : sql`AND native_thread_id = ${input.nativeThreadId}`}
      ${input.botId === undefined ? sql`` : sql`AND author_kind = 'bot' AND author_bot_id = ${input.botId}`}
      ${input.messageId === undefined ? sql`` : sql`AND message_id = ${input.messageId}`}
    RETURNING ${sql.unsafe(ROOM_MESSAGE_COLUMNS)}
  `;
  const interruptedMessages = yield* markMessagesInterruptedInTx(rows);
  return { interruptedMessages, changes: interruptedMessages.map(roomMessageChange) };
});

export const interruptFailedRoomReply = Effect.fn("RoomReplyPublisher.interruptFailedReply")(
  function* (input: InterruptFailedRoomReplyInput) {
    return yield* commitRoomTimelineChanges(
      interruptFailedRoomReplyInTx(input),
      input.requestId ?? null,
    );
  },
);

// A previously displayed prefix keeps its sequence and bytes but is not a completed source.
const blockRevokedReplyInTx = Effect.fn("RoomReplyPublisher.blockRevokedReply")(function* (
  input: InterruptFailedRoomReplyInput & {
    readonly bindingId: BindingId;
    readonly botId: BotId;
  },
) {
  const interrupted = yield* interruptFailedRoomReplyInTx(input);
  return {
    ...blockedResult({ ...input, reason: "invitation_revoked" }),
    changes: interrupted.changes,
  };
});

const readReplyForMutationInTx = Effect.fn("RoomReplyPublisher.readForMutation")(function* (input: {
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly bindingGeneration: PositiveIntValue;
}) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<RoomMessageRow>`
    SELECT ${sql.unsafe(ROOM_MESSAGE_COLUMNS)} FROM exodus_room_messages
    WHERE message_id = ${input.messageId} AND room_id = ${input.roomId} LIMIT 1
  `;
  if (row === undefined) {
    return {
      ok: false,
      blocked: blockedResult({ ...input, reason: "message_not_found" }),
    } as const;
  }
  const message = yield* decodeRoomMessageRow(row);
  if (message.author.kind !== "bot" || message.author.botId !== input.botId) {
    return {
      ok: false,
      blocked: blockedResult({
        ...input,
        reason: "author_mismatch",
        currentStatus: message.publicationStatus,
        message,
      }),
    } as const;
  }
  if (message.publicationStatus !== "publishing") {
    return {
      ok: false,
      blocked: blockedResult({
        ...input,
        reason: "reply_not_publishing",
        currentStatus: message.publicationStatus,
        message,
      }),
    } as const;
  }
  const auth = yield* verifyLiveRoomAuthorInTx({
    ...input,
    nativeThreadId: message.nativeSource?.threadId ?? null,
  });
  if (!auth.ok) {
    return {
      ok: false,
      blocked: blockedResult({
        ...input,
        reason: auth.reason,
        currentStatus: message.publicationStatus,
        message,
      }),
    } as const;
  }
  const nativeSource = message.nativeSource;
  if (
    nativeSource?.runId != null &&
    !(yield* isRoomReplyRunLiveInTx(nativeSource.threadId, nativeSource.runId))
  ) {
    const blocked = yield* blockRevokedReplyInTx({
      ...input,
      nativeThreadId: nativeSource.threadId,
      nativeRunId: nativeSource.runId,
    });
    return { ok: false, blocked } as const;
  }
  return { ok: true, message } as const;
});

export const beginRoomReplyInTx = Effect.fn("RoomReplyPublisher.beginInTx")(function* (
  input: BeginRoomReplyInput,
): Effect.fn.Return<BeginRoomReplyResult, SqlError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* verifyLiveRoomAuthorInTx(input);
  if (!auth.ok) return blockedResult({ ...input, reason: auth.reason });
  if (!(yield* isRoomReplyRunLiveInTx(input.nativeThreadId, input.nativeRunId))) {
    return yield* blockRevokedReplyInTx(input);
  }

  const existing = yield* readExistingReplyByNativeKeyInTx(input);
  if (existing !== undefined) {
    return { kind: "published", message: existing, created: false, changes: [] };
  }

  const [seqRow] = yield* sql<{ readonly allocatedSeq: number }>`
    UPDATE exodus_rooms SET next_seq = next_seq + 1 WHERE room_id = ${input.roomId}
    RETURNING next_seq - 1 AS allocatedSeq
  `;
  const now = yield* resolveRoomTimelineNow(input.now);
  const messageId = input.messageId ?? MessageId.make(uuidV4Unsafe());
  const sourceId = input.sourceId ?? SourceId.make(`room-message:${messageId}`);
  const bodyText = input.bodyText ?? "";
  const digest = computeRoomMessageDigest(bodyText);
  const mentionsJson = yield* encodeMentionsJson(input.mentions ?? []).pipe(Effect.orDie);

  // SourceRef status starts as 'interrupted' while the message is 'publishing' so formal
  // committed-source readers never treat an in-flight streaming reply as committed.
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
    ) VALUES (
      ${sourceId}, 'room', ${input.roomId}, 'room_message', ${input.roomId}, ${messageId},
      'bot', ${input.botId}, 1, ${digest}, 'interrupted', ${now}, NULL
    )
  `;
  const [row] = yield* sql<RoomMessageRow>`
    INSERT INTO exodus_room_messages (
      message_id, room_id, seq, author_kind, author_bot_id, source_id,
      revision, publication_status, reply_to_message_id, mentions_json, body_text,
      native_thread_id, native_run_id, native_message_id, created_at, updated_at
    ) VALUES (
      ${messageId}, ${input.roomId}, ${seqRow!.allocatedSeq}, 'bot', ${input.botId}, ${sourceId},
      1, 'publishing', ${input.replyToMessageId ?? null}, ${mentionsJson}, ${bodyText},
      ${input.nativeThreadId}, ${input.nativeRunId}, ${input.nativeMessageId}, ${now}, ${now}
    )
    RETURNING ${sql.unsafe(ROOM_MESSAGE_COLUMNS)}
  `;
  const message = yield* decodeRoomMessageRow(row!);
  return { kind: "published", message, created: true, changes: [roomMessageChange(message)] };
});

export const updatePublishingRoomReplyInTx = Effect.fn("RoomReplyPublisher.updatePublishingInTx")(
  function* (
    input: UpdatePublishingRoomReplyInput,
  ): Effect.fn.Return<UpdatePublishingRoomReplyResult, SqlError, SqlClient.SqlClient> {
    const sql = yield* SqlClient.SqlClient;
    const guard = yield* readReplyForMutationInTx(input);
    if (!guard.ok) return guard.blocked;

    const now = yield* resolveRoomTimelineNow(input.now);
    const digest = computeRoomMessageDigest(input.bodyText);
    const updatedSources = yield* sql<{ readonly sourceId: string }>`
      UPDATE exodus_source_refs SET revision = revision + 1, digest = ${digest}, updated_at = ${now}
      WHERE source_id = ${guard.message.sourceId} AND deleted_at IS NULL RETURNING source_id AS sourceId
    `;
    if (updatedSources.length === 0) {
      return blockedResult({
        ...input,
        reason: "source_deleted",
        currentStatus: guard.message.publicationStatus,
        message: guard.message,
      });
    }
    const [row] = yield* sql<RoomMessageRow>`
      UPDATE exodus_room_messages
      SET body_text = ${input.bodyText}, revision = revision + 1,
          native_message_id = COALESCE(native_message_id, ${input.nativeMessageId ?? null}), updated_at = ${now}
      WHERE message_id = ${input.messageId} AND room_id = ${input.roomId} AND publication_status = 'publishing'
      RETURNING ${sql.unsafe(ROOM_MESSAGE_COLUMNS)}
    `;
    const message = yield* decodeRoomMessageRow(row!);
    return { kind: "updated", message, changes: [roomMessageChange(message)] };
  },
);

export const commitRoomReplyInTx = Effect.fn("RoomReplyPublisher.commitInTx")(function* (
  input: CommitRoomReplyInput,
): Effect.fn.Return<CommitRoomReplyResult, SqlError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const guard = yield* readReplyForMutationInTx(input);
  if (!guard.ok) return guard.blocked;

  const now = yield* resolveRoomTimelineNow(input.now);
  const digest = computeRoomMessageDigest(input.bodyText);
  const updatedSources = yield* sql<{ readonly sourceId: string }>`
    UPDATE exodus_source_refs SET revision = revision + 1, digest = ${digest}, publication_status = 'committed', updated_at = ${now}
    WHERE source_id = ${guard.message.sourceId} AND deleted_at IS NULL RETURNING source_id AS sourceId
  `;
  if (updatedSources.length === 0) {
    return blockedResult({
      ...input,
      reason: "source_deleted",
      currentStatus: guard.message.publicationStatus,
      message: guard.message,
    });
  }
  const mentionsJson =
    input.mentions === undefined
      ? null
      : yield* encodeMentionsJson(input.mentions).pipe(Effect.orDie);
  const [row] = yield* sql<RoomMessageRow>`
    UPDATE exodus_room_messages
    SET body_text = ${input.bodyText}, mentions_json = COALESCE(${mentionsJson}, mentions_json),
        revision = revision + 1, publication_status = 'committed',
        native_message_id = COALESCE(native_message_id, ${input.nativeMessageId ?? null}), updated_at = ${now}
    WHERE message_id = ${input.messageId} AND room_id = ${input.roomId} AND publication_status = 'publishing'
    RETURNING ${sql.unsafe(ROOM_MESSAGE_COLUMNS)}
  `;
  const message = yield* decodeRoomMessageRow(row!);
  yield* registerRoomAttachments(message, input.attachments ?? []).pipe(
    Effect.catchTags({ SchemaError: Effect.die }),
  );
  const readStateChange = yield* readRoomReadStateChangeInTx(sql, input.roomId);
  return {
    kind: "committed",
    message,
    changes: [
      roomMessageChange(message),
      ...(readStateChange === undefined ? [] : [readStateChange]),
    ],
  };
});

export const beginRoomReply = Effect.fn("RoomReplyPublisher.begin")(function* (
  input: BeginRoomReplyInput,
) {
  return yield* commitRoomTimelineChanges(beginRoomReplyInTx(input), input.requestId ?? null);
});

export const updatePublishingRoomReply = Effect.fn("RoomReplyPublisher.updatePublishing")(
  function* (input: UpdatePublishingRoomReplyInput) {
    return yield* commitRoomTimelineChanges(
      updatePublishingRoomReplyInTx(input),
      input.requestId ?? null,
    );
  },
);

export const commitRoomReply = Effect.fn("RoomReplyPublisher.commit")(function* (
  input: CommitRoomReplyInput,
) {
  return yield* commitRoomTimelineChanges(commitRoomReplyInTx(input), input.requestId ?? null);
});

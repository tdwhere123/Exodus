import type { DatabaseSync } from "node:sqlite";
import { ErrorCode } from "@exodus/contracts";
import { ensureRoom, getRoom, listRooms } from "./entities.js";
import {
  commitBusinessIntent,
  countMessages,
  getMessage,
  listMessagesPage,
  listOutboxForMessage,
} from "./journal.js";
import { fingerprintBusinessIntent } from "./migrate.js";
import {
  MESSAGE_VISIBILITIES,
  MessageIdempotencyError,
  type HostActor,
  type MessagePayload,
  type MessageVisibility,
  type OutboxRow,
  type OutboxStatus,
  type RoomKind,
  type RoomRow,
} from "./types.js";

export class RoomMessageError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "RoomMessageError";
    this.code = code;
  }
}

export type PostRoomMessageCommand = {
  /** Client/request idempotency key — also the durable dedupe_key. */
  requestId: string;
  roomId: string;
  /** Ignored if present — author is bound from hostActor only. */
  author?: { kind?: string; id?: string } | null;
  content?: string;
  contentParts?: MessagePayload["contentParts"];
  recipientAgentIds?: string[];
  replyTo?: string | null;
  threadId?: string | null;
  workItemId?: string | null;
  causationId?: string | null;
  correlationId?: string | null;
  sourceRef?: unknown | null;
  visibility?: MessageVisibility;
  /**
   * Queued delivery targets. deliveryId defaults to `${requestId}:${logicalSessionId}`
   * (stable Pi requestId). Empty = persist message only (display container, no outbox).
   */
  deliveries?: Array<{ logicalSessionId: string; deliveryId?: string }>;
};

export type DeliveryAckSummary = {
  deliveryId: string;
  logicalSessionId: string;
  status: OutboxStatus;
  piSubmissionId: string | null;
  lastError: string | null;
};

export type PostRoomMessageResult = {
  outcome: "committed" | "deduped";
  requestId: string;
  messageId: string;
  roomId: string;
  author: HostActor;
  payload: MessagePayload;
  createdAt: string;
  /** Derived from outbox rows — not a dual-written column. */
  deliveryState: {
    total: number;
    byStatus: Record<OutboxStatus, number>;
    items: DeliveryAckSummary[];
  };
  outbox: OutboxRow[];
};

function requireHostActor(hostActor: HostActor): HostActor {
  if (!hostActor || typeof hostActor !== "object") {
    throw new RoomMessageError(ErrorCode.UNAUTHORIZED, "hostActor required");
  }
  const kind = hostActor.kind;
  const id = typeof hostActor.id === "string" ? hostActor.id.trim() : "";
  if (!kind || !["user", "agent", "worker", "system"].includes(kind)) {
    throw new RoomMessageError(ErrorCode.UNAUTHORIZED, "hostActor.kind invalid");
  }
  if (!id) {
    throw new RoomMessageError(ErrorCode.UNAUTHORIZED, "hostActor.id required");
  }
  return { kind, id };
}

function buildPayload(cmd: PostRoomMessageCommand): MessagePayload {
  const visibility = cmd.visibility ?? "members";
  if (!(MESSAGE_VISIBILITIES as readonly string[]).includes(visibility)) {
    throw new RoomMessageError(ErrorCode.VALIDATION, `invalid visibility: ${visibility}`);
  }
  let contentParts = cmd.contentParts;
  if (!contentParts || contentParts.length === 0) {
    if (typeof cmd.content === "string") {
      contentParts = [{ type: "text", text: cmd.content }];
    } else {
      throw new RoomMessageError(ErrorCode.VALIDATION, "content or contentParts required");
    }
  }
  const textPart = contentParts.find(
    (p) => p && p.type === "text" && typeof p.text === "string",
  );
  const payload: MessagePayload = {
    schemaVersion: 1,
    contentParts,
    recipientAgentIds: [...(cmd.recipientAgentIds ?? [])].map(String),
    replyTo: cmd.replyTo ?? null,
    threadId: cmd.threadId ?? null,
    causationId: cmd.causationId ?? null,
    correlationId: cmd.correlationId ?? null,
    sourceRef: cmd.sourceRef ?? null,
    visibility,
  };
  if (textPart && typeof textPart.text === "string") {
    payload.text = textPart.text;
  }
  return payload;
}

function summarizeOutbox(outbox: OutboxRow[]): PostRoomMessageResult["deliveryState"] {
  const byStatus: Record<OutboxStatus, number> = {
    pending: 0,
    delivered: 0,
    failed: 0,
    blocked: 0,
  };
  const items: DeliveryAckSummary[] = outbox.map((row) => {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    return {
      deliveryId: row.delivery_id,
      logicalSessionId: row.logical_session_id,
      status: row.status,
      piSubmissionId: row.pi_submission_id,
      lastError: row.last_error,
    };
  });
  return { total: outbox.length, byStatus, items };
}

function toResult(
  requestId: string,
  outcome: "committed" | "deduped",
  messageId: string,
  outbox: OutboxRow[],
  db: DatabaseSync,
): PostRoomMessageResult {
  const msg = getMessage(db, messageId);
  if (!msg) {
    throw new RoomMessageError(
      ErrorCode.STORAGE_UNAVAILABLE,
      `message missing after commit: ${messageId}`,
    );
  }
  const payload = msg.payload as MessagePayload;
  return {
    outcome,
    requestId,
    messageId,
    roomId: msg.room_id,
    author: { kind: msg.author_kind as HostActor["kind"], id: msg.author_id },
    payload,
    createdAt: msg.created_at,
    deliveryState: summarizeOutbox(outbox),
    outbox,
  };
}

/**
 * Host-bound room message API.
 * Author is taken exclusively from hostActor; any cmd.author is ignored.
 * Idempotent on requestId: same content → original ack; different → IDEMPOTENCY_CONFLICT.
 */
export function postRoomMessage(
  db: DatabaseSync,
  hostActor: HostActor,
  cmd: PostRoomMessageCommand,
): PostRoomMessageResult {
  const author = requireHostActor(hostActor);
  const requestId = typeof cmd.requestId === "string" ? cmd.requestId.trim() : "";
  if (!requestId) {
    throw new RoomMessageError(ErrorCode.VALIDATION, "requestId required");
  }
  const roomId = typeof cmd.roomId === "string" ? cmd.roomId.trim() : "";
  if (!roomId) {
    throw new RoomMessageError(ErrorCode.VALIDATION, "roomId required");
  }
  if (!getRoom(db, roomId)) {
    throw new RoomMessageError(ErrorCode.NOT_FOUND, `room not found: ${roomId}`);
  }

  const payload = buildPayload(cmd);
  const fingerprint = fingerprintBusinessIntent({
    roomId,
    authorKind: author.kind,
    authorId: author.id,
    workItemId: cmd.workItemId ?? null,
    payload,
  });

  const deliveries = (cmd.deliveries ?? []).map((d) => {
    if (!d.logicalSessionId) {
      throw new RoomMessageError(ErrorCode.VALIDATION, "delivery.logicalSessionId required");
    }
    return {
      logicalSessionId: d.logicalSessionId,
      deliveryId: (d.deliveryId?.trim() || `${requestId}:${d.logicalSessionId}`),
    };
  });

  // Stable-ish id for first commit; replays return the originally stored id.
  const messageId = `msg.${requestId}`;

  try {
    const committed = commitBusinessIntent(db, {
      dedupeKey: requestId,
      roomId,
      messageId,
      authorKind: author.kind,
      authorId: author.id,
      payload,
      workItemId: cmd.workItemId ?? null,
      deliveries,
      contentFingerprint: fingerprint,
    });
    return toResult(requestId, committed.outcome, committed.messageId, committed.outbox, db);
  } catch (err) {
    if (err instanceof MessageIdempotencyError) throw err;
    throw err;
  }
}

export function getRoomMessage(db: DatabaseSync, messageId: string) {
  return getMessage(db, messageId);
}

export function listRoomMessages(
  db: DatabaseSync,
  roomId: string,
  opts?: Parameters<typeof listMessagesPage>[2],
) {
  return listMessagesPage(db, roomId, opts);
}

export function getMessageDeliveryAck(
  db: DatabaseSync,
  messageId: string,
): PostRoomMessageResult["deliveryState"] {
  return summarizeOutbox(listOutboxForMessage(db, messageId));
}

export {
  ensureRoom,
  getRoom,
  listRooms,
  countMessages,
  MessageIdempotencyError,
};

export type { RoomKind, RoomRow, HostActor, MessagePayload };

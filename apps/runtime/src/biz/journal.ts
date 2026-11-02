import type { DatabaseSync } from "node:sqlite";
import { getRoom } from "./entities.js";
import { getSessionMap } from "./maps.js";
import { OUTBOX_STATUSES, type BizMessageRow, type OutboxRow, type OutboxStatus } from "./types.js";

function nowIso(): string {
  return new Date().toISOString();
}

export function getMessage(
  db: DatabaseSync,
  messageId: string,
): (BizMessageRow & { payload: unknown }) | undefined {
  const row = db.prepare(`SELECT * FROM biz_messages WHERE message_id = ?`).get(messageId) as
    | BizMessageRow
    | undefined;
  if (!row) return undefined;
  return { ...row, payload: JSON.parse(row.payload_json) };
}

export function listOutboxForMessage(db: DatabaseSync, messageId: string): OutboxRow[] {
  return db
    .prepare(`SELECT * FROM outbox WHERE message_id = ? ORDER BY delivery_id`)
    .all(messageId) as OutboxRow[];
}

export function listPendingOutbox(db: DatabaseSync): OutboxRow[] {
  return db
    .prepare(`SELECT * FROM outbox WHERE status = 'pending' ORDER BY created_at, delivery_id`)
    .all() as OutboxRow[];
}

export function getOutbox(db: DatabaseSync, deliveryId: string): OutboxRow | undefined {
  return db.prepare(`SELECT * FROM outbox WHERE delivery_id = ?`).get(deliveryId) as
    | OutboxRow
    | undefined;
}

export function countOutboxByStatus(db: DatabaseSync): Record<OutboxStatus, number> {
  const rows = db
    .prepare(`SELECT status, COUNT(*) AS n FROM outbox GROUP BY status`)
    .all() as Array<{ status: OutboxStatus; n: number }>;
  const out = Object.fromEntries(OUTBOX_STATUSES.map((s) => [s, 0])) as Record<OutboxStatus, number>;
  for (const r of rows) out[r.status] = r.n;
  return out;
}

export function markOutbox(
  db: DatabaseSync,
  deliveryId: string,
  input: { status: OutboxStatus; piSubmissionId?: string | null; lastError?: string | null },
): OutboxRow {
  if (!OUTBOX_STATUSES.includes(input.status)) {
    throw new Error(`invalid outbox status: ${input.status}`);
  }
  const ts = nowIso();
  db.prepare(
    `UPDATE outbox SET status = ?, pi_submission_id = COALESCE(?, pi_submission_id), last_error = ?, updated_at = ?
     WHERE delivery_id = ?`,
  ).run(input.status, input.piSubmissionId ?? null, input.lastError ?? null, ts, deliveryId);
  return getOutbox(db, deliveryId)!;
}

export function countMessages(db: DatabaseSync, roomId?: string): number {
  if (roomId) {
    return (
      db.prepare(`SELECT COUNT(*) AS n FROM biz_messages WHERE room_id = ?`).get(roomId) as {
        n: number;
      }
    ).n;
  }
  return (db.prepare(`SELECT COUNT(*) AS n FROM biz_messages`).get() as { n: number }).n;
}

/**
 * Bounded history page — never pushes into a process-global array.
 * Cursor is (created_at, message_id); returns newer-first page.
 */
export function listMessagesPage(
  db: DatabaseSync,
  roomId: string,
  opts: { limit: number; before?: { createdAt: string; messageId: string } | null } = {
    limit: 50,
  },
): { items: BizMessageRow[]; nextBefore: { createdAt: string; messageId: string } | null } {
  const limit = Math.max(1, Math.min(opts.limit, 200));
  let rows: BizMessageRow[];
  if (opts.before) {
    rows = db
      .prepare(
        `SELECT * FROM biz_messages
         WHERE room_id = ?
           AND (created_at < ? OR (created_at = ? AND message_id < ?))
         ORDER BY created_at DESC, message_id DESC
         LIMIT ?`,
      )
      .all(
        roomId,
        opts.before.createdAt,
        opts.before.createdAt,
        opts.before.messageId,
        limit,
      ) as BizMessageRow[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM biz_messages
         WHERE room_id = ?
         ORDER BY created_at DESC, message_id DESC
         LIMIT ?`,
      )
      .all(roomId, limit) as BizMessageRow[];
  }
  const oldest = rows.length === limit ? rows[rows.length - 1] : undefined;
  return {
    items: rows,
    nextBefore: oldest
      ? { createdAt: oldest.created_at, messageId: oldest.message_id }
      : null,
  };
}

export function commitBusinessIntent(
  db: DatabaseSync,
  intent: {
    dedupeKey: string;
    roomId: string;
    messageId: string;
    authorKind: string;
    authorId: string;
    payload: unknown;
    workItemId?: string | null;
    deliveries: Array<{ logicalSessionId: string; deliveryId: string }>;
  },
  hooks: { crashBeforeCommit?: boolean } = {},
): { outcome: "deduped" | "committed"; messageId: string; outbox: OutboxRow[] } {
  const {
    dedupeKey,
    roomId,
    messageId,
    authorKind,
    authorId,
    payload,
    workItemId,
    deliveries,
  } = intent;
  if (!dedupeKey || !roomId || !messageId || !Array.isArray(deliveries) || deliveries.length === 0) {
    throw new Error("commitBusinessIntent: missing required fields");
  }
  for (const d of deliveries) {
    if (!d.logicalSessionId || !d.deliveryId) {
      throw new Error("delivery needs logicalSessionId + deliveryId");
    }
  }

  const existingDedupe = db
    .prepare(`SELECT message_id FROM dedupe_registry WHERE dedupe_key = ?`)
    .get(dedupeKey) as { message_id: string } | undefined;
  if (existingDedupe) {
    return {
      outcome: "deduped",
      messageId: existingDedupe.message_id,
      outbox: listOutboxForMessage(db, existingDedupe.message_id),
    };
  }

  if (!getRoom(db, roomId)) {
    throw Object.assign(new Error(`missing room ${roomId}`), { code: "MISSING_ROOM" });
  }

  const ts = nowIso();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO biz_messages(message_id, room_id, author_kind, author_id, payload_json, work_item_id, created_at)
       VALUES(?,?,?,?,?,?,?)`,
    ).run(
      messageId,
      roomId,
      authorKind,
      authorId,
      JSON.stringify(payload ?? {}),
      workItemId ?? null,
      ts,
    );

    db.prepare(`INSERT INTO dedupe_registry(dedupe_key, message_id, created_at) VALUES(?,?,?)`).run(
      dedupeKey,
      messageId,
      ts,
    );

    for (const d of deliveries) {
      const map = getSessionMap(db, d.logicalSessionId);
      if (!map) {
        throw Object.assign(new Error(`missing session_map for ${d.logicalSessionId}`), {
          code: "MISSING_SESSION_MAP",
        });
      }
      db.prepare(
        `INSERT INTO outbox(delivery_id, message_id, logical_session_id, status, pi_submission_id, last_error, created_at, updated_at)
         VALUES(?,?,?,'pending',NULL,NULL,?,?)`,
      ).run(d.deliveryId, messageId, d.logicalSessionId, ts, ts);
    }

    if (hooks.crashBeforeCommit) {
      throw Object.assign(new Error("injected-crash-before-commit"), { code: "INJECTED_CRASH" });
    }

    db.exec("COMMIT");
    return {
      outcome: "committed",
      messageId,
      outbox: listOutboxForMessage(db, messageId),
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* ignore */
    }
    throw err;
  }
}

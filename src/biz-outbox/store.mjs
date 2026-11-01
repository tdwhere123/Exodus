/**
 * Independent Exodus business SQLite + Outbox.
 * Pi calls stay outside the business transaction (no cross-API atomicity).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL = readFileSync(join(__dirname, "schema.sql"), "utf8");

const OUTBOX_STATUSES = Object.freeze(["pending", "delivered", "failed", "blocked"]);

function nowIso() {
  return new Date().toISOString();
}

export function openBizStore(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA_SQL);
  return new BizStore(db, dbPath);
}

export class BizStore {
  /** @param {import('node:sqlite').DatabaseSync} db */
  constructor(db, dbPath) {
    this.db = db;
    this.dbPath = dbPath;
  }

  close() {
    this.db.close();
  }

  upsertSessionMap({ logicalSessionId, piConversationId, status = "active", note = null }) {
    if (!["active", "blocked", "retired"].includes(status)) {
      throw new Error(`invalid session_map status: ${status}`);
    }
    // Pi conversation ids are numeric in-process; persist as text to avoid SQLite numeric affinity drift.
    piConversationId = String(piConversationId);
    logicalSessionId = String(logicalSessionId);
    const existing = this.db
      .prepare("SELECT logical_session_id, pi_conversation_id, status FROM session_map WHERE logical_session_id = ?")
      .get(logicalSessionId);
    if (existing && existing.pi_conversation_id !== piConversationId) {
      const err = new Error(
        `map-conflict: logical=${logicalSessionId} already maps to ${existing.pi_conversation_id}, not ${piConversationId}`,
      );
      err.code = "MAP_CONFLICT";
      err.existing = existing;
      throw err;
    }
    const byPi = this.db
      .prepare("SELECT logical_session_id, pi_conversation_id FROM session_map WHERE pi_conversation_id = ?")
      .get(piConversationId);
    if (byPi && byPi.logical_session_id !== logicalSessionId) {
      const err = new Error(
        `map-conflict: piConversation=${piConversationId} already bound to ${byPi.logical_session_id}`,
      );
      err.code = "MAP_CONFLICT";
      err.existing = byPi;
      throw err;
    }
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO session_map(logical_session_id, pi_conversation_id, status, note, updated_at)
         VALUES(?,?,?,?,?)
         ON CONFLICT(logical_session_id) DO UPDATE SET
           status=excluded.status,
           note=excluded.note,
           updated_at=excluded.updated_at`,
      )
      .run(logicalSessionId, piConversationId, status, note, ts);
    return this.getSessionMap(logicalSessionId);
  }

  getSessionMap(logicalSessionId) {
    return this.db.prepare("SELECT * FROM session_map WHERE logical_session_id = ?").get(logicalSessionId);
  }

  getSessionMapByPi(piConversationId) {
    return this.db.prepare("SELECT * FROM session_map WHERE pi_conversation_id = ?").get(piConversationId);
  }

  /**
   * Atomic business commit: document change + message + outbox row(s) + dedupe.
   * Pi submit is NOT part of this transaction.
   *
   * @param {object} intent
   * @param {string} intent.dedupeKey
   * @param {string} intent.docId
   * @param {string} intent.docKind
   * @param {object} intent.docBody
   * @param {string} intent.messageId
   * @param {object} intent.payload
   * @param {Array<{logicalSessionId:string, deliveryId:string}>} intent.deliveries
   * @param {{ crashBeforeCommit?: boolean }} [hooks]
   */
  commitBusinessIntent(intent, hooks = {}) {
    const {
      dedupeKey,
      docId,
      docKind = "biz.doc",
      docBody,
      messageId,
      payload,
      deliveries,
    } = intent;
    if (!dedupeKey || !docId || !messageId || !Array.isArray(deliveries) || deliveries.length === 0) {
      throw new Error("commitBusinessIntent: missing required fields");
    }
    for (const d of deliveries) {
      if (!d.logicalSessionId || !d.deliveryId) throw new Error("delivery needs logicalSessionId + deliveryId");
    }

    const existingDedupe = this.db.prepare("SELECT message_id FROM dedupe_registry WHERE dedupe_key = ?").get(dedupeKey);
    if (existingDedupe) {
      return {
        outcome: "deduped",
        messageId: existingDedupe.message_id,
        outbox: this.listOutboxForMessage(existingDedupe.message_id),
      };
    }

    const ts = nowIso();
    const run = this.db.prepare("BEGIN IMMEDIATE");
    run.run();
    try {
      const prev = this.db.prepare("SELECT version FROM biz_documents WHERE doc_id = ?").get(docId);
      const version = prev ? prev.version + 1 : 1;
      this.db
        .prepare(
          `INSERT INTO biz_documents(doc_id, kind, body_json, version, updated_at)
           VALUES(?,?,?,?,?)
           ON CONFLICT(doc_id) DO UPDATE SET
             kind=excluded.kind,
             body_json=excluded.body_json,
             version=excluded.version,
             updated_at=excluded.updated_at`,
        )
        .run(docId, docKind, JSON.stringify(docBody), version, ts);

      this.db
        .prepare(
          `INSERT INTO biz_messages(message_id, doc_id, payload_json, created_at)
           VALUES(?,?,?,?)`,
        )
        .run(messageId, docId, JSON.stringify(payload), ts);

      this.db
        .prepare(`INSERT INTO dedupe_registry(dedupe_key, message_id, created_at) VALUES(?,?,?)`)
        .run(dedupeKey, messageId, ts);

      for (const d of deliveries) {
        // Ensure map row exists (may be active or later blocked); FK requires it.
        const map = this.getSessionMap(d.logicalSessionId);
        if (!map) {
          throw Object.assign(new Error(`missing session_map for ${d.logicalSessionId}`), {
            code: "MISSING_SESSION_MAP",
          });
        }
        this.db
          .prepare(
            `INSERT INTO outbox(delivery_id, message_id, logical_session_id, status, pi_submission_id, last_error, created_at, updated_at)
             VALUES(?,?,?,'pending',NULL,NULL,?,?)`,
          )
          .run(d.deliveryId, messageId, d.logicalSessionId, ts, ts);
      }

      if (hooks.crashBeforeCommit) {
        throw Object.assign(new Error("injected-crash-before-commit"), { code: "INJECTED_CRASH" });
      }

      this.db.exec("COMMIT");
      return {
        outcome: "committed",
        messageId,
        docVersion: version,
        outbox: this.listOutboxForMessage(messageId),
      };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  listOutboxForMessage(messageId) {
    return this.db.prepare("SELECT * FROM outbox WHERE message_id = ? ORDER BY delivery_id").all(messageId);
  }

  listPendingOutbox() {
    return this.db.prepare("SELECT * FROM outbox WHERE status = 'pending' ORDER BY created_at, delivery_id").all();
  }

  getOutbox(deliveryId) {
    return this.db.prepare("SELECT * FROM outbox WHERE delivery_id = ?").get(deliveryId);
  }

  getDocument(docId) {
    const row = this.db.prepare("SELECT * FROM biz_documents WHERE doc_id = ?").get(docId);
    if (!row) return undefined;
    return { ...row, body: JSON.parse(row.body_json) };
  }

  getMessage(messageId) {
    const row = this.db.prepare("SELECT * FROM biz_messages WHERE message_id = ?").get(messageId);
    if (!row) return undefined;
    return { ...row, payload: JSON.parse(row.payload_json) };
  }

  countMessages() {
    return this.db.prepare("SELECT COUNT(*) AS n FROM biz_messages").get().n;
  }

  countOutboxByStatus() {
    const rows = this.db.prepare("SELECT status, COUNT(*) AS n FROM outbox GROUP BY status").all();
    const out = Object.fromEntries(OUTBOX_STATUSES.map((s) => [s, 0]));
    for (const r of rows) out[r.status] = r.n;
    return out;
  }

  markOutbox(deliveryId, { status, piSubmissionId = null, lastError = null }) {
    if (!OUTBOX_STATUSES.includes(status)) throw new Error(`invalid outbox status: ${status}`);
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE outbox SET status = ?, pi_submission_id = COALESCE(?, pi_submission_id), last_error = ?, updated_at = ?
         WHERE delivery_id = ?`,
      )
      .run(status, piSubmissionId, lastError, ts, deliveryId);
    return this.getOutbox(deliveryId);
  }

  /**
   * Deliver one pending outbox row via Pi public API.
   * Passes delivery_id as requestId. Never opens Pi private tables.
   *
   * @param {object} deps
   * @param {(piConversationId: string) => Promise<{submit: Function, id: string}|undefined>} deps.getConversation
   * @param {object} deps.context chord Context
   * @param {{ skipPi?: boolean, crashAfterSubmitBeforeMark?: boolean, afterBizMark?: () => void }} [hooks]
   */
  async deliverOne(deliveryId, deps, hooks = {}) {
    const row = this.getOutbox(deliveryId);
    if (!row) throw new Error(`outbox not found: ${deliveryId}`);
    if (row.status === "delivered") {
      return { outcome: "already-delivered", row };
    }
    if (row.status === "blocked") {
      return { outcome: "already-blocked", row };
    }

    const map = this.getSessionMap(row.logical_session_id);
    if (!map || map.status !== "active") {
      const updated = this.markOutbox(deliveryId, {
        status: "blocked",
        lastError: map ? `session status=${map.status}` : "missing-target-session",
      });
      return { outcome: "blocked", reason: "missing-or-inactive-session", row: updated };
    }

    if (hooks.skipPi) {
      // Crash-after-biz-before-pi: leave pending; caller simulates process death.
      return { outcome: "skipped-pi", row };
    }

    const message = this.getMessage(row.message_id);
    const content =
      typeof message?.payload?.text === "string"
        ? message.payload.text
        : JSON.stringify(message?.payload ?? { deliveryId });

    let conversation;
    try {
      conversation = await deps.getConversation(map.pi_conversation_id);
    } catch (err) {
      const updated = this.markOutbox(deliveryId, { status: "failed", lastError: String(err?.message || err) });
      return { outcome: "failed", reason: "get-conversation", row: updated, error: String(err?.message || err) };
    }
    if (!conversation) {
      const updated = this.markOutbox(deliveryId, {
        status: "blocked",
        lastError: "missing-target-session: pi conversation absent",
      });
      return { outcome: "blocked", reason: "missing-target-session", row: updated };
    }

    try {
      const sub = await conversation.submit(
        { type: "input", content, requestId: row.delivery_id },
        deps.context,
      );
      if (hooks.crashAfterSubmitBeforeMark) {
        // Crash window: Pi submit already succeeded; leave outbox pending (no mark delivered).
        return {
          outcome: "crashed-after-submit-before-mark",
          row: this.getOutbox(deliveryId),
          submissionId: sub.id,
        };
      }
      const updated = this.markOutbox(deliveryId, {
        status: "delivered",
        piSubmissionId: sub.id,
        lastError: null,
      });
      if (hooks.afterBizMark) hooks.afterBizMark();
      return { outcome: "delivered", row: updated, submissionId: sub.id };
    } catch (err) {
      // Unknown external side effect path: pause for verification (blocked), do not invent success.
      const updated = this.markOutbox(deliveryId, {
        status: "blocked",
        lastError: `external-side-effect-pause: ${String(err?.message || err)}`,
      });
      return { outcome: "blocked", reason: "unknown-external-side-effect", row: updated, error: String(err?.message || err) };
    }
  }

  async deliverAllPending(deps, hooks = {}) {
    const pending = this.listPendingOutbox();
    const results = [];
    for (const row of pending) {
      results.push(await this.deliverOne(row.delivery_id, deps, hooks));
    }
    return results;
  }
}

export { OUTBOX_STATUSES };

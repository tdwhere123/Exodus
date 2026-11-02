import type { DatabaseSync } from "node:sqlite";
import {
  MapConflictError,
  SESSION_MAP_STATUSES,
  type SessionMapRow,
  type SessionMapStatus,
  type TaskMapRow,
} from "./types.js";

function nowIso(): string {
  return new Date().toISOString();
}

export function getSessionMap(
  db: DatabaseSync,
  logicalSessionId: string,
): SessionMapRow | undefined {
  return db
    .prepare(`SELECT * FROM session_map WHERE logical_session_id = ?`)
    .get(logicalSessionId) as SessionMapRow | undefined;
}

export function getSessionMapByPi(
  db: DatabaseSync,
  piConversationId: string,
): SessionMapRow | undefined {
  return db
    .prepare(`SELECT * FROM session_map WHERE pi_conversation_id = ?`)
    .get(String(piConversationId)) as SessionMapRow | undefined;
}

export function upsertSessionMap(
  db: DatabaseSync,
  input: {
    logicalSessionId: string;
    piConversationId: string;
    roomId?: string | null;
    status?: SessionMapStatus;
    note?: string | null;
  },
): SessionMapRow {
  const status = input.status ?? "active";
  if (!SESSION_MAP_STATUSES.includes(status)) {
    throw new Error(`invalid session_map status: ${status}`);
  }
  const piConversationId = String(input.piConversationId);
  const logicalSessionId = String(input.logicalSessionId);
  const existing = getSessionMap(db, logicalSessionId);
  if (existing && existing.pi_conversation_id !== piConversationId) {
    throw new MapConflictError(
      `map-conflict: logical=${logicalSessionId} already maps to ${existing.pi_conversation_id}, not ${piConversationId}`,
      existing,
    );
  }
  const byPi = getSessionMapByPi(db, piConversationId);
  if (byPi && byPi.logical_session_id !== logicalSessionId) {
    throw new MapConflictError(
      `map-conflict: piConversation=${piConversationId} already bound to ${byPi.logical_session_id}`,
      byPi,
    );
  }
  const ts = nowIso();
  db.prepare(
    `INSERT INTO session_map(logical_session_id, pi_conversation_id, room_id, status, note, updated_at)
     VALUES(?,?,?,?,?,?)
     ON CONFLICT(logical_session_id) DO UPDATE SET
       status=excluded.status,
       note=excluded.note,
       room_id=COALESCE(excluded.room_id, session_map.room_id),
       updated_at=excluded.updated_at`,
  ).run(
    logicalSessionId,
    piConversationId,
    input.roomId ?? null,
    status,
    input.note ?? null,
    ts,
  );
  return getSessionMap(db, logicalSessionId)!;
}

export function getTaskMap(
  db: DatabaseSync,
  workItemId: string,
  attemptId: string,
): TaskMapRow | undefined {
  return db
    .prepare(`SELECT * FROM task_map WHERE work_item_id = ? AND attempt_id = ?`)
    .get(workItemId, attemptId) as TaskMapRow | undefined;
}

export function getTaskMapByPi(db: DatabaseSync, piTaskId: string): TaskMapRow | undefined {
  return db
    .prepare(`SELECT * FROM task_map WHERE pi_task_id = ?`)
    .get(String(piTaskId)) as TaskMapRow | undefined;
}

export function upsertTaskMap(
  db: DatabaseSync,
  input: {
    workItemId: string;
    attemptId: string;
    piTaskId: string;
    configRevision: string;
    piConversationId?: string | null;
    status?: SessionMapStatus;
    note?: string | null;
  },
): TaskMapRow {
  const status = input.status ?? "active";
  if (!SESSION_MAP_STATUSES.includes(status)) {
    throw new Error(`invalid task_map status: ${status}`);
  }
  const piTaskId = String(input.piTaskId);
  const existing = getTaskMap(db, input.workItemId, input.attemptId);
  if (existing && existing.pi_task_id !== piTaskId) {
    throw new MapConflictError(
      `map-conflict: workItem=${input.workItemId} attempt=${input.attemptId} already maps to ${existing.pi_task_id}`,
      existing,
    );
  }
  const byPi = getTaskMapByPi(db, piTaskId);
  if (
    byPi &&
    (byPi.work_item_id !== input.workItemId || byPi.attempt_id !== input.attemptId)
  ) {
    throw new MapConflictError(
      `map-conflict: piTask=${piTaskId} already bound to ${byPi.work_item_id}/${byPi.attempt_id}`,
      byPi,
    );
  }
  const ts = nowIso();
  db.prepare(
    `INSERT INTO task_map(
       work_item_id, attempt_id, pi_task_id, pi_conversation_id, config_revision, status, note, updated_at
     ) VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(work_item_id, attempt_id) DO UPDATE SET
       status=excluded.status,
       note=excluded.note,
       config_revision=excluded.config_revision,
       pi_conversation_id=COALESCE(excluded.pi_conversation_id, task_map.pi_conversation_id),
       updated_at=excluded.updated_at`,
  ).run(
    input.workItemId,
    input.attemptId,
    piTaskId,
    input.piConversationId ?? null,
    input.configRevision,
    status,
    input.note ?? null,
    ts,
  );
  return getTaskMap(db, input.workItemId, input.attemptId)!;
}

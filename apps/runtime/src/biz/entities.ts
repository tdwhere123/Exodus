import type { DatabaseSync } from "node:sqlite";
import {
  APPROVAL_STATUSES,
  ROOM_KINDS,
  WORK_ITEM_STATUSES,
  type ApprovalRow,
  type ApprovalStatus,
  type AttemptRow,
  type RoomKind,
  type RoomRow,
  type WorkItemRow,
  type WorkItemStatus,
} from "./types.js";

function nowIso(): string {
  return new Date().toISOString();
}

export function createRoom(
  db: DatabaseSync,
  input: { roomId: string; kind: RoomKind; title?: string | null },
): RoomRow {
  if (!ROOM_KINDS.includes(input.kind)) throw new Error(`invalid room kind: ${input.kind}`);
  const ts = nowIso();
  db.prepare(
    `INSERT INTO rooms(room_id, kind, title, status, revision, created_at, updated_at)
     VALUES(?,?,?,'active',1,?,?)`,
  ).run(input.roomId, input.kind, input.title ?? null, ts, ts);
  return getRoom(db, input.roomId)!;
}

export function getRoom(db: DatabaseSync, roomId: string): RoomRow | undefined {
  return db.prepare(`SELECT * FROM rooms WHERE room_id = ?`).get(roomId) as RoomRow | undefined;
}

/**
 * Get-or-create a room used as DM / group / peer display container.
 * Kind/title of an existing room are not silently overwritten.
 */
export function ensureRoom(
  db: DatabaseSync,
  input: { roomId: string; kind: RoomKind; title?: string | null },
): RoomRow {
  const existing = getRoom(db, input.roomId);
  if (existing) return existing;
  return createRoom(db, input);
}

export function listRooms(
  db: DatabaseSync,
  opts: { status?: "active" | "archived" | "all" } = {},
): RoomRow[] {
  const status = opts.status ?? "active";
  if (status === "all") {
    return db.prepare(`SELECT * FROM rooms ORDER BY created_at, room_id`).all() as RoomRow[];
  }
  return db
    .prepare(`SELECT * FROM rooms WHERE status = ? ORDER BY created_at, room_id`)
    .all(status) as RoomRow[];
}

export function createWorkItem(
  db: DatabaseSync,
  input: {
    workItemId: string;
    title: string;
    goal: unknown;
    roomId?: string | null;
    status?: WorkItemStatus;
    assigneeAgentId?: string | null;
  },
): WorkItemRow {
  const status = input.status ?? "draft";
  if (!WORK_ITEM_STATUSES.includes(status)) throw new Error(`invalid work_item status: ${status}`);
  const ts = nowIso();
  db.prepare(
    `INSERT INTO work_items(
       work_item_id, room_id, title, goal_json, status, assignee_agent_id,
       assignment_epoch, revision, created_at, updated_at
     ) VALUES(?,?,?,?,?,?,0,1,?,?)`,
  ).run(
    input.workItemId,
    input.roomId ?? null,
    input.title,
    JSON.stringify(input.goal ?? {}),
    status,
    input.assigneeAgentId ?? null,
    ts,
    ts,
  );
  return getWorkItem(db, input.workItemId)!;
}

export function getWorkItem(db: DatabaseSync, workItemId: string): WorkItemRow | undefined {
  return db.prepare(`SELECT * FROM work_items WHERE work_item_id = ?`).get(workItemId) as
    | WorkItemRow
    | undefined;
}

export function updateWorkItemStatus(
  db: DatabaseSync,
  workItemId: string,
  status: WorkItemStatus,
): WorkItemRow {
  if (!WORK_ITEM_STATUSES.includes(status)) throw new Error(`invalid work_item status: ${status}`);
  const ts = nowIso();
  db.prepare(
    `UPDATE work_items SET status = ?, revision = revision + 1, updated_at = ? WHERE work_item_id = ?`,
  ).run(status, ts, workItemId);
  const row = getWorkItem(db, workItemId);
  if (!row) throw new Error(`work_item not found: ${workItemId}`);
  return row;
}

export function listWorkItems(db: DatabaseSync): WorkItemRow[] {
  return db
    .prepare(`SELECT * FROM work_items ORDER BY updated_at DESC, work_item_id`)
    .all() as WorkItemRow[];
}

export function createAttempt(
  db: DatabaseSync,
  input: {
    attemptId: string;
    workItemId: string;
    agentId: string;
    configRevision: string;
    status?: string;
    piConversationId?: string | null;
  },
): AttemptRow {
  const ts = nowIso();
  db.prepare(
    `INSERT INTO attempts(
       attempt_id, work_item_id, agent_id, config_revision, status,
       pi_conversation_id, started_at, ended_at, summary, created_at, updated_at
     ) VALUES(?,?,?,?,?,?,NULL,NULL,NULL,?,?)`,
  ).run(
    input.attemptId,
    input.workItemId,
    input.agentId,
    input.configRevision,
    input.status ?? "pending",
    input.piConversationId ?? null,
    ts,
    ts,
  );
  return getAttempt(db, input.attemptId)!;
}

export function getAttempt(db: DatabaseSync, attemptId: string): AttemptRow | undefined {
  return db.prepare(`SELECT * FROM attempts WHERE attempt_id = ?`).get(attemptId) as
    | AttemptRow
    | undefined;
}

export function createApproval(
  db: DatabaseSync,
  input: {
    approvalId: string;
    actionKind: string;
    targetSummary: string;
    workItemId?: string | null;
    attemptId?: string | null;
    expiresAt?: string | null;
  },
): ApprovalRow {
  const ts = nowIso();
  db.prepare(
    `INSERT INTO approvals(
       approval_id, work_item_id, attempt_id, action_kind, target_summary,
       status, decision_note, expires_at, created_at, updated_at
     ) VALUES(?,?,?,?,?,'pending',NULL,?,?,?)`,
  ).run(
    input.approvalId,
    input.workItemId ?? null,
    input.attemptId ?? null,
    input.actionKind,
    input.targetSummary,
    input.expiresAt ?? null,
    ts,
    ts,
  );
  return getApproval(db, input.approvalId)!;
}

export function getApproval(db: DatabaseSync, approvalId: string): ApprovalRow | undefined {
  return db.prepare(`SELECT * FROM approvals WHERE approval_id = ?`).get(approvalId) as
    | ApprovalRow
    | undefined;
}

export function decideApproval(
  db: DatabaseSync,
  approvalId: string,
  status: Exclude<ApprovalStatus, "pending">,
  note?: string | null,
): ApprovalRow {
  const allowed = APPROVAL_STATUSES.filter((s) => s !== "pending");
  if (!(allowed as readonly string[]).includes(status)) {
    throw new Error(`invalid approval decision: ${status}`);
  }
  const current = getApproval(db, approvalId);
  if (!current) throw new Error(`approval not found: ${approvalId}`);
  if (current.status !== "pending") {
    throw Object.assign(new Error(`approval already ${current.status}`), {
      code: "APPROVAL_NOT_PENDING",
    });
  }
  const ts = nowIso();
  db.prepare(
    `UPDATE approvals SET status = ?, decision_note = ?, updated_at = ? WHERE approval_id = ?`,
  ).run(status, note ?? null, ts, approvalId);
  return getApproval(db, approvalId)!;
}

export function listApprovalsByStatus(db: DatabaseSync, status: ApprovalStatus): ApprovalRow[] {
  return db
    .prepare(`SELECT * FROM approvals WHERE status = ? ORDER BY created_at, approval_id`)
    .all(status) as ApprovalRow[];
}

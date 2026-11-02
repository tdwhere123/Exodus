import type { DatabaseSync } from "node:sqlite";
import type { WorkOutcome } from "@exodus/contracts";
import {
  APPROVAL_STATUSES,
  ATTEMPT_STATUSES,
  ATTEMPT_TERMINAL_STATUSES,
  AttemptTransitionError,
  ROOM_KINDS,
  WORK_ITEM_STATUSES,
  WorkOutcomeConflictError,
  type ApprovalRow,
  type ApprovalStatus,
  type AttemptRow,
  type AttemptStatus,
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
    acceptance?: unknown;
    roomId?: string | null;
    status?: WorkItemStatus;
    assigneeAgentId?: string | null;
    waitingReason?: string | null;
  },
): WorkItemRow {
  const status = input.status ?? "draft";
  if (!WORK_ITEM_STATUSES.includes(status)) throw new Error(`invalid work_item status: ${status}`);
  if (status === "waiting" && !(input.waitingReason && String(input.waitingReason).trim())) {
    throw new Error("waiting_reason required when work_item status is waiting");
  }
  const ts = nowIso();
  const waitingReason =
    status === "waiting" ? String(input.waitingReason).trim() : (input.waitingReason ?? null);
  db.prepare(
    `INSERT INTO work_items(
       work_item_id, room_id, title, goal_json, acceptance_json, status, assignee_agent_id,
       assignment_epoch, waiting_reason, revision, created_at, updated_at
     ) VALUES(?,?,?,?,?,?,?,0,?,1,?,?)`,
  ).run(
    input.workItemId,
    input.roomId ?? null,
    input.title,
    JSON.stringify(input.goal ?? {}),
    JSON.stringify(input.acceptance ?? {}),
    status,
    input.assigneeAgentId ?? null,
    waitingReason,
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
  opts: { waitingReason?: string | null } = {},
): WorkItemRow {
  if (!WORK_ITEM_STATUSES.includes(status)) throw new Error(`invalid work_item status: ${status}`);
  const current = getWorkItem(db, workItemId);
  if (!current) throw new Error(`work_item not found: ${workItemId}`);
  let waitingReason: string | null = current.waiting_reason;
  if (status === "waiting") {
    const reason = opts.waitingReason ?? current.waiting_reason;
    if (!(reason && String(reason).trim())) {
      throw new Error("waiting_reason required when work_item status is waiting");
    }
    waitingReason = String(reason).trim();
  } else if (opts.waitingReason !== undefined) {
    waitingReason = opts.waitingReason;
  } else {
    waitingReason = null;
  }
  const ts = nowIso();
  db.prepare(
    `UPDATE work_items
     SET status = ?, waiting_reason = ?, revision = revision + 1, updated_at = ?
     WHERE work_item_id = ?`,
  ).run(status, waitingReason, ts, workItemId);
  return getWorkItem(db, workItemId)!;
}

export function updateWorkItem(
  db: DatabaseSync,
  workItemId: string,
  patch: {
    title?: string;
    goal?: unknown;
    acceptance?: unknown;
    assigneeAgentId?: string | null;
    status?: WorkItemStatus;
    waitingReason?: string | null;
  },
): WorkItemRow {
  const current = getWorkItem(db, workItemId);
  if (!current) throw new Error(`work_item not found: ${workItemId}`);
  const title = patch.title ?? current.title;
  const goalJson =
    patch.goal !== undefined ? JSON.stringify(patch.goal ?? {}) : current.goal_json;
  const acceptanceJson =
    patch.acceptance !== undefined
      ? JSON.stringify(patch.acceptance ?? {})
      : current.acceptance_json;
  const assignee =
    patch.assigneeAgentId !== undefined ? patch.assigneeAgentId : current.assignee_agent_id;
  const status = patch.status ?? current.status;
  if (!WORK_ITEM_STATUSES.includes(status)) throw new Error(`invalid work_item status: ${status}`);
  let waitingReason: string | null =
    patch.waitingReason !== undefined ? patch.waitingReason : current.waiting_reason;
  if (status === "waiting") {
    if (!(waitingReason && String(waitingReason).trim())) {
      throw new Error("waiting_reason required when work_item status is waiting");
    }
    waitingReason = String(waitingReason).trim();
  } else if (patch.status !== undefined && patch.waitingReason === undefined) {
    waitingReason = null;
  }
  const ts = nowIso();
  db.prepare(
    `UPDATE work_items
     SET title = ?, goal_json = ?, acceptance_json = ?, assignee_agent_id = ?,
         status = ?, waiting_reason = ?, revision = revision + 1, updated_at = ?
     WHERE work_item_id = ?`,
  ).run(title, goalJson, acceptanceJson, assignee, status, waitingReason, ts, workItemId);
  return getWorkItem(db, workItemId)!;
}

/**
 * Bump assignment_epoch so in-flight Attempt outcomes cannot overwrite current results.
 * Does not rewrite Attempt rows; stale outcomes fail closed in applyWorkOutcome.
 */
export function bumpAssignmentEpoch(db: DatabaseSync, workItemId: string): WorkItemRow {
  const current = getWorkItem(db, workItemId);
  if (!current) throw new Error(`work_item not found: ${workItemId}`);
  const ts = nowIso();
  db.prepare(
    `UPDATE work_items
     SET assignment_epoch = assignment_epoch + 1, revision = revision + 1, updated_at = ?
     WHERE work_item_id = ?`,
  ).run(ts, workItemId);
  return getWorkItem(db, workItemId)!;
}

/** Reassign owner and invalidate prior execution authority in one step. */
export function assignWorkItem(
  db: DatabaseSync,
  workItemId: string,
  assigneeAgentId: string | null,
): WorkItemRow {
  const current = getWorkItem(db, workItemId);
  if (!current) throw new Error(`work_item not found: ${workItemId}`);
  const ts = nowIso();
  db.prepare(
    `UPDATE work_items
     SET assignee_agent_id = ?, assignment_epoch = assignment_epoch + 1,
         revision = revision + 1, updated_at = ?
     WHERE work_item_id = ?`,
  ).run(assigneeAgentId, ts, workItemId);
  return getWorkItem(db, workItemId)!;
}

export function listWorkItems(db: DatabaseSync): WorkItemRow[] {
  return db
    .prepare(`SELECT * FROM work_items ORDER BY updated_at DESC, work_item_id`)
    .all() as WorkItemRow[];
}

function assertAttemptStatus(status: string): asserts status is AttemptStatus {
  if (!(ATTEMPT_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`invalid attempt status: ${status}`);
  }
}

function isTerminalAttempt(status: AttemptStatus): boolean {
  return (ATTEMPT_TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** Legal Attempt transitions (domain). Terminal states do not leave. */
function canTransitionAttempt(from: AttemptStatus, to: AttemptStatus): boolean {
  if (from === to) return true;
  if (isTerminalAttempt(from)) return false;
  switch (from) {
    case "pending":
      return to === "running" || to === "cancelled";
    case "running":
      return (
        to === "waiting" ||
        to === "succeeded" ||
        to === "failed" ||
        to === "cancelled" ||
        to === "unknown"
      );
    case "waiting":
      return (
        to === "running" ||
        to === "succeeded" ||
        to === "failed" ||
        to === "cancelled" ||
        to === "unknown"
      );
    default:
      return false;
  }
}

export function createAttempt(
  db: DatabaseSync,
  input: {
    attemptId: string;
    workItemId: string;
    agentId: string;
    configRevision: string;
    status?: AttemptStatus;
    piConversationId?: string | null;
    /** Defaults to the WorkItem's current assignment_epoch (frozen on the Attempt). */
    assignmentEpoch?: number;
  },
): AttemptRow {
  const workItem = getWorkItem(db, input.workItemId);
  if (!workItem) throw new Error(`work_item not found: ${input.workItemId}`);
  const status = input.status ?? "pending";
  assertAttemptStatus(status);
  const epoch =
    input.assignmentEpoch !== undefined ? input.assignmentEpoch : workItem.assignment_epoch;
  if (!Number.isInteger(epoch) || epoch < 0) {
    throw new Error(`invalid assignment_epoch: ${epoch}`);
  }
  const ts = nowIso();
  const startedAt = status === "running" || status === "waiting" ? ts : null;
  db.prepare(
    `INSERT INTO attempts(
       attempt_id, work_item_id, agent_id, config_revision, assignment_epoch, status,
       waiting_reason, pi_conversation_id, started_at, ended_at, summary, created_at, updated_at
     ) VALUES(?,?,?,?,?,?,NULL,?,?,NULL,NULL,?,?)`,
  ).run(
    input.attemptId,
    input.workItemId,
    input.agentId,
    input.configRevision,
    epoch,
    status,
    input.piConversationId ?? null,
    startedAt,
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

export function listAttemptsByWorkItem(db: DatabaseSync, workItemId: string): AttemptRow[] {
  return db
    .prepare(
      `SELECT * FROM attempts WHERE work_item_id = ? ORDER BY created_at, attempt_id`,
    )
    .all(workItemId) as AttemptRow[];
}

export function updateAttemptStatus(
  db: DatabaseSync,
  attemptId: string,
  status: AttemptStatus,
  opts: {
    summary?: string | null;
    waitingReason?: string | null;
    piConversationId?: string | null;
  } = {},
): AttemptRow {
  assertAttemptStatus(status);
  const current = getAttempt(db, attemptId);
  if (!current) throw new Error(`attempt not found: ${attemptId}`);
  if (!canTransitionAttempt(current.status, status)) {
    throw new AttemptTransitionError(attemptId, current.status, status);
  }
  let waitingReason: string | null = current.waiting_reason;
  if (status === "waiting") {
    const reason = opts.waitingReason ?? current.waiting_reason;
    if (!(reason && String(reason).trim())) {
      throw new Error("waiting_reason required when attempt status is waiting");
    }
    waitingReason = String(reason).trim();
  } else if (opts.waitingReason !== undefined) {
    waitingReason = opts.waitingReason;
  } else {
    waitingReason = null;
  }

  const ts = nowIso();
  let startedAt = current.started_at;
  let endedAt = current.ended_at;
  if (
    (status === "running" || status === "waiting") &&
    !startedAt &&
    current.status === "pending"
  ) {
    startedAt = ts;
  }
  if (isTerminalAttempt(status)) {
    endedAt = endedAt ?? ts;
  }
  const summary = opts.summary !== undefined ? opts.summary : current.summary;
  const piConversationId =
    opts.piConversationId !== undefined ? opts.piConversationId : current.pi_conversation_id;

  db.prepare(
    `UPDATE attempts
     SET status = ?, waiting_reason = ?, summary = ?, pi_conversation_id = ?,
         started_at = ?, ended_at = ?, updated_at = ?
     WHERE attempt_id = ?`,
  ).run(
    status,
    waitingReason,
    summary,
    piConversationId,
    startedAt,
    endedAt,
    ts,
    attemptId,
  );
  return getAttempt(db, attemptId)!;
}

/**
 * Native process/Pi abort is not business success.
 * Marks Attempt cancelled (or unknown if already ambiguous); never promotes WorkItem to succeeded.
 */
export function applyNativeAbort(
  db: DatabaseSync,
  attemptId: string,
  opts: { summary?: string; asUnknown?: boolean } = {},
): { attempt: AttemptRow; workItem: WorkItemRow } {
  const attempt = getAttempt(db, attemptId);
  if (!attempt) throw new Error(`attempt not found: ${attemptId}`);
  const workItem = getWorkItem(db, attempt.work_item_id);
  if (!workItem) throw new Error(`work_item not found: ${attempt.work_item_id}`);

  const target: AttemptStatus = opts.asUnknown ? "unknown" : "cancelled";
  let nextAttempt = attempt;
  if (!isTerminalAttempt(attempt.status)) {
    nextAttempt = updateAttemptStatus(db, attemptId, target, {
      summary: opts.summary ?? attempt.summary ?? "native abort",
    });
  } else if (attempt.status === "succeeded") {
    // Refuse to reinterpret a prior succeeded attempt as abort; caller must bump epoch.
    throw new AttemptTransitionError(attemptId, attempt.status, target);
  }

  // WorkItem must not become succeeded because of abort.
  if (workItem.status === "succeeded") {
    return { attempt: nextAttempt, workItem };
  }
  if (workItem.status === "running" || workItem.status === "waiting" || workItem.status === "ready") {
    const updated = updateWorkItemStatus(db, workItem.work_item_id, "cancelled", {
      waitingReason: null,
    });
    return { attempt: nextAttempt, workItem: updated };
  }
  return { attempt: nextAttempt, workItem };
}

export type ApplyWorkOutcomeResult =
  | {
      ok: true;
      workItem: WorkItemRow;
      attempt: AttemptRow;
    }
  | {
      ok: false;
      code: "ASSIGNMENT_EPOCH_STALE" | "NOT_FOUND" | "ATTEMPT_MISMATCH";
      error: Error;
      workItem?: WorkItemRow;
      attempt?: AttemptRow;
    };

/**
 * Apply a WorkOutcome under assignment_epoch guard.
 * Stale epoch → reject; current WorkItem/Attempt terminal success is not overwritten.
 */
export function applyWorkOutcome(db: DatabaseSync, outcome: WorkOutcome): ApplyWorkOutcomeResult {
  const workItem = getWorkItem(db, outcome.workItemId);
  if (!workItem) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: new Error(`work_item not found: ${outcome.workItemId}`),
    };
  }
  const attempt = getAttempt(db, outcome.attemptId);
  if (!attempt) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: new Error(`attempt not found: ${outcome.attemptId}`),
      workItem,
    };
  }
  if (attempt.work_item_id !== outcome.workItemId) {
    return {
      ok: false,
      code: "ATTEMPT_MISMATCH",
      error: new Error(
        `attempt ${outcome.attemptId} belongs to ${attempt.work_item_id}, not ${outcome.workItemId}`,
      ),
      workItem,
      attempt,
    };
  }

  if (outcome.assignmentEpoch !== workItem.assignment_epoch) {
    const error = new WorkOutcomeConflictError(
      `assignment epoch stale: outcome=${outcome.assignmentEpoch} current=${workItem.assignment_epoch}`,
      {
        workItemId: outcome.workItemId,
        attemptId: outcome.attemptId,
        outcomeEpoch: outcome.assignmentEpoch,
        currentEpoch: workItem.assignment_epoch,
      },
    );
    return { ok: false, code: "ASSIGNMENT_EPOCH_STALE", error, workItem, attempt };
  }
  if (outcome.assignmentEpoch !== attempt.assignment_epoch) {
    const error = new WorkOutcomeConflictError(
      `outcome epoch ${outcome.assignmentEpoch} does not match attempt frozen epoch ${attempt.assignment_epoch}`,
      {
        workItemId: outcome.workItemId,
        attemptId: outcome.attemptId,
        outcomeEpoch: outcome.assignmentEpoch,
        currentEpoch: attempt.assignment_epoch,
      },
    );
    return { ok: false, code: "ASSIGNMENT_EPOCH_STALE", error, workItem, attempt };
  }

  // Map outcome → attempt status (ready/waiting/failed/unknown stay distinct).
  const attemptStatus: AttemptStatus = outcome.status;
  let nextAttempt: AttemptRow;
  if (attempt.status === attemptStatus && isTerminalAttempt(attempt.status)) {
    // Idempotent replay of same terminal outcome: refresh summary only.
    const ts = nowIso();
    db.prepare(
      `UPDATE attempts SET summary = ?, ended_at = COALESCE(ended_at, ?), updated_at = ?
       WHERE attempt_id = ?`,
    ).run(outcome.summary, ts, ts, attempt.attempt_id);
    nextAttempt = getAttempt(db, attempt.attempt_id)!;
  } else {
    nextAttempt = updateAttemptStatus(db, attempt.attempt_id, attemptStatus, {
      summary: outcome.summary,
      waitingReason: null,
    });
  }

  // WorkItem projection from outcome — never treat unknown as succeeded.
  let wiStatus: WorkItemStatus;
  switch (outcome.status) {
    case "succeeded":
      wiStatus = "succeeded";
      break;
    case "failed":
      wiStatus = "failed";
      break;
    case "cancelled":
      wiStatus = "cancelled";
      break;
    case "unknown":
      wiStatus = "review";
      break;
    default: {
      const _exhaustive: never = outcome.status;
      throw new Error(`unexpected outcome status: ${_exhaustive}`);
    }
  }

  const ts = nowIso();
  const waitingReason =
    wiStatus === "review" && outcome.unresolved.length > 0
      ? `unresolved:${outcome.unresolved.join(",")}`
      : null;
  db.prepare(
    `UPDATE work_items
     SET status = ?, waiting_reason = ?, revision = revision + 1, updated_at = ?
     WHERE work_item_id = ?`,
  ).run(wiStatus, waitingReason, ts, workItem.work_item_id);

  return {
    ok: true,
    workItem: getWorkItem(db, workItem.work_item_id)!,
    attempt: nextAttempt,
  };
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

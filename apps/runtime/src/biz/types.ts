export const OUTBOX_STATUSES = Object.freeze([
  "pending",
  "delivered",
  "failed",
  "blocked",
] as const);
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const SESSION_MAP_STATUSES = Object.freeze([
  "active",
  "blocked",
  "retired",
] as const);
export type SessionMapStatus = (typeof SESSION_MAP_STATUSES)[number];

export const WORK_ITEM_STATUSES = Object.freeze([
  "draft",
  "ready",
  "running",
  "waiting",
  "review",
  "succeeded",
  "failed",
  "cancelled",
] as const);
export type WorkItemStatus = (typeof WORK_ITEM_STATUSES)[number];

export const ATTEMPT_STATUSES = Object.freeze([
  "pending",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
  "unknown",
] as const);
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

/** Terminal attempt statuses — no further domain transitions. */
export const ATTEMPT_TERMINAL_STATUSES = Object.freeze([
  "succeeded",
  "failed",
  "cancelled",
  "unknown",
] as const);

export const APPROVAL_STATUSES = Object.freeze([
  "pending",
  "approved",
  "rejected",
  "expired",
  "revoked",
] as const);
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const ROOM_KINDS = Object.freeze(["dm", "group", "peer"] as const);
export type RoomKind = (typeof ROOM_KINDS)[number];

export type RoomRow = {
  room_id: string;
  kind: RoomKind;
  title: string | null;
  status: "active" | "archived";
  revision: number;
  created_at: string;
  updated_at: string;
};

export type WorkItemRow = {
  work_item_id: string;
  room_id: string | null;
  title: string;
  goal_json: string;
  acceptance_json: string;
  status: WorkItemStatus;
  assignee_agent_id: string | null;
  assignment_epoch: number;
  waiting_reason: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
};

export type AttemptRow = {
  attempt_id: string;
  work_item_id: string;
  agent_id: string;
  config_revision: string;
  assignment_epoch: number;
  status: AttemptStatus;
  waiting_reason: string | null;
  pi_conversation_id: string | null;
  started_at: string | null;
  ended_at: string | null;
  summary: string | null;
  created_at: string;
  updated_at: string;
};

export type ApprovalRow = {
  approval_id: string;
  work_item_id: string | null;
  attempt_id: string | null;
  action_kind: string;
  target_summary: string;
  status: ApprovalStatus;
  decision_note: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
};

export type BizMessageRow = {
  message_id: string;
  room_id: string;
  author_kind: string;
  author_id: string;
  payload_json: string;
  work_item_id: string | null;
  created_at: string;
};

export type SessionMapRow = {
  logical_session_id: string;
  pi_conversation_id: string;
  room_id: string | null;
  status: SessionMapStatus;
  note: string | null;
  updated_at: string;
};

export type TaskMapRow = {
  work_item_id: string;
  attempt_id: string;
  pi_task_id: string;
  pi_conversation_id: string | null;
  config_revision: string;
  status: SessionMapStatus;
  note: string | null;
  updated_at: string;
};

export type OutboxRow = {
  delivery_id: string;
  message_id: string;
  logical_session_id: string;
  status: OutboxStatus;
  pi_submission_id: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

/** Injected Pi public-surface deps — no direct Pi private tables. */
export type DeliveryConversation = {
  id: string;
  submit: Function;
  /** Optional abort for stop-reply; wired from Conversation.abort when Pi is open. */
  abort?: (context?: unknown) => void | Promise<void>;
};

export type DeliveryDeps = {
  context: unknown;
  getConversation: (
    piConversationId: string,
  ) => Promise<DeliveryConversation | undefined>;
  /** Optional observable: whether a prior submit with this requestId exists. */
  findSubmissionByRequest?: (
    piConversationId: string,
    requestId: string,
  ) => Promise<{ id: string } | undefined>;
  /**
   * When a live Pi generation is opened for outbox delivery, register a cancel
   * handle so POST .../sessions/:id/stop can reach it (never global-stop).
   */
  registerActiveGeneration?: (
    logicalSessionId: string,
    cancel: () => void | Promise<void>,
  ) => void;
  unregisterActiveGeneration?: (logicalSessionId: string) => void;
};

export class MapConflictError extends Error {
  readonly code = "MAP_CONFLICT";
  readonly existing: unknown;
  constructor(message: string, existing: unknown) {
    super(message);
    this.name = "MapConflictError";
    this.existing = existing;
  }
}

/**
 * Stale assignment epoch (or related outcome apply conflict).
 * Domain code; HTTP surfaces may map to REVISION_CONFLICT.
 */
export class WorkOutcomeConflictError extends Error {
  readonly code = "ASSIGNMENT_EPOCH_STALE";
  readonly workItemId: string;
  readonly attemptId: string;
  readonly outcomeEpoch: number;
  readonly currentEpoch: number;
  constructor(
    message: string,
    detail: {
      workItemId: string;
      attemptId: string;
      outcomeEpoch: number;
      currentEpoch: number;
    },
  ) {
    super(message);
    this.name = "WorkOutcomeConflictError";
    this.workItemId = detail.workItemId;
    this.attemptId = detail.attemptId;
    this.outcomeEpoch = detail.outcomeEpoch;
    this.currentEpoch = detail.currentEpoch;
  }
}

export class AttemptTransitionError extends Error {
  readonly code = "ATTEMPT_TRANSITION_INVALID";
  readonly attemptId: string;
  readonly from: string;
  readonly to: string;
  constructor(attemptId: string, from: string, to: string, message?: string) {
    super(message ?? `invalid attempt transition ${from} → ${to} for ${attemptId}`);
    this.name = "AttemptTransitionError";
    this.attemptId = attemptId;
    this.from = from;
    this.to = to;
  }
}

export const AGENT_STATUSES = Object.freeze(["active", "archived"] as const);
export type AgentStatus = (typeof AGENT_STATUSES)[number];

/** Opaque model reference (provider/model or provider-specific id). Not an agentId. */
export type ModelRefString = string;

/** Thinking / reasoning profile label stored on a config revision. */
export type ThinkingProfile = string;

export type AgentRow = {
  agent_id: string;
  name: string;
  description: string | null;
  status: AgentStatus;
  is_default: number;
  current_config_revision: number;
  created_at: string;
  updated_at: string;
};

/** Immutable snapshot of agent configuration at a revision. */
export type AgentConfigRevisionRow = {
  agent_id: string;
  revision: number;
  model_ref: string;
  thinking_profile: string;
  instructions: string;
  enabled_skill_ids: string;
  tool_policy_ref: string | null;
  resource_profile_ref: string | null;
  default_workspace_id: string | null;
  created_at: string;
};

/** Domain view: identity + current (or selected) revision payload. */
export type AgentRecord = {
  agentId: string;
  name: string;
  description: string | null;
  status: AgentStatus;
  isDefault: boolean;
  configRevision: number;
  modelRef: string;
  thinkingProfile: string;
  instructions: string;
  enabledSkillIds: string[];
  toolPolicyRef: string | null;
  resourceProfileRef: string | null;
  defaultWorkspaceId: string | null;
  createdAt: string;
  updatedAt: string;
};

export class AgentRegistryError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AgentRegistryError";
    this.code = code;
  }
}

/** Host-trusted actor — never taken from client-claimed author fields. */
export type HostActor = {
  kind: "user" | "agent" | "worker" | "system";
  id: string;
};

/** Visibility of a business message within a room. */
export const MESSAGE_VISIBILITIES = Object.freeze(["members", "author", "system"] as const);
export type MessageVisibility = (typeof MESSAGE_VISIBILITIES)[number];

/**
 * Authoritative message body schema stored in biz_messages.payload_json.
 * Columns hold identity/query keys only — do not dual-write these fields.
 */
export type MessagePayload = {
  schemaVersion: 1;
  contentParts: Array<{ type: string; text?: string; [k: string]: unknown }>;
  recipientAgentIds: string[];
  replyTo: string | null;
  threadId: string | null;
  causationId: string | null;
  correlationId: string | null;
  sourceRef: unknown | null;
  visibility: MessageVisibility;
  /** Convenience text mirror when a single text part exists; not compared separately. */
  text?: string;
};

export class MessageIdempotencyError extends Error {
  readonly code = "IDEMPOTENCY_CONFLICT";
  readonly requestId: string;
  readonly existingMessageId: string;
  constructor(message: string, requestId: string, existingMessageId: string) {
    super(message);
    this.name = "MessageIdempotencyError";
    this.requestId = requestId;
    this.existingMessageId = existingMessageId;
  }
}


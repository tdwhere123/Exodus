import type { ActorRef, WorkOutcome } from "@exodus/contracts";
import type {
  Conversation,
  ConversationId,
  EntryRecord,
  SettledTask,
  TaskRecord,
} from "@earendil-works/pi-durable";

/** Exodus-facing conversation handle summary. */
export type ConversationDto = {
  readonly conversationId: string;
  readonly ownershipKind: "root" | "ownerless" | "task" | "unknown";
};

export type EntryDto = {
  readonly entryId: string;
  readonly conversationId: string;
  readonly kind: string;
  readonly actor: ActorRef;
};

export type TaskDto = {
  readonly taskId: string;
  readonly conversationId: string;
  readonly kind: string;
  readonly status: string;
  readonly attemptHint: number | null;
};

export type SettledTaskDto = {
  readonly taskId: string;
  readonly status: "completed" | "failed" | "aborted" | "orphaned" | "faulted" | "unknown";
  readonly summary: string;
};

export function mapConversation(
  conversation: Conversation,
  ownershipKind: ConversationDto["ownershipKind"] = "unknown",
): ConversationDto {
  return {
    conversationId: String(conversation.id),
    ownershipKind,
  };
}

export function mapConversationId(id: ConversationId): string {
  return String(id);
}

export function mapEntry(entry: EntryRecord): EntryDto {
  const kind = String(entry.kind);
  const actor: ActorRef =
    kind.includes("user")
      ? { kind: "user", id: "session" }
      : kind.includes("assistant")
        ? { kind: "agent", id: "conversation" }
        : { kind: "system", id: "runtime" };

  return {
    entryId: String(entry.id),
    conversationId: String(entry.conversationId),
    kind,
    actor,
  };
}

export function mapTask(task: TaskRecord<unknown, unknown, unknown>): TaskDto {
  const checkpoint =
    task.state.status === "pending" ||
    task.state.status === "running" ||
    task.state.status === "waiting" ||
    task.state.status === "sleeping"
      ? (task.state.checkpoint as { attempt?: number } | undefined)
      : undefined;
  return {
    taskId: String(task.id),
    conversationId: String(task.conversationId),
    kind: String(task.kind),
    status: String(task.state.status),
    attemptHint: typeof checkpoint?.attempt === "number" ? checkpoint.attempt : null,
  };
}

export function mapSettledTask(settled: SettledTask<unknown>): SettledTaskDto {
  const outcome = settled.state.outcome;
  const status = outcome.status;
  const normalized =
    status === "completed" ||
    status === "failed" ||
    status === "aborted" ||
    status === "orphaned" ||
    status === "faulted"
      ? status
      : "unknown";
  let summary = normalized;
  if (normalized === "failed" || normalized === "faulted") {
    summary = `${normalized}:${outcome.error?.message ?? ""}`;
  } else if (normalized === "aborted" || normalized === "orphaned") {
    summary = `${normalized}:${outcome.reason ?? ""}`;
  }
  return {
    taskId: String(settled.id),
    status: normalized,
    summary,
  };
}

/**
 * Map a settled task into a WorkOutcome-shaped DTO.
 * attemptId/workItemId are host-assigned; adapter fills status/summary.
 */
export function toWorkOutcomeSketch(
  settled: SettledTaskDto,
  ids: { workItemId: string; attemptId: string; assignmentEpoch: number },
): WorkOutcome {
  const status =
    settled.status === "completed"
      ? "succeeded"
      : settled.status === "aborted"
        ? "cancelled"
        : settled.status === "failed" || settled.status === "faulted"
          ? "failed"
          : "unknown";
  return {
    workItemId: ids.workItemId,
    attemptId: ids.attemptId,
    assignmentEpoch: ids.assignmentEpoch,
    status,
    summary: settled.summary,
    artifactIds: [],
    verificationIds: [],
    unresolved: status === "unknown" ? ["settlement"] : [],
  };
}

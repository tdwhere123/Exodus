import {
  ScheduledTaskError,
  scheduledTaskThreadMode,
  type ScheduledTask,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertInput,
} from "@exodus/contracts/legacy-ade";
import type { ProjectId, ScheduledTaskId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { OrchestratorDispatchError } from "../../../execution/engine/commands/router/errors.ts";
import { userFacingDispatchErrorMessage } from "../../../execution/engine/policy/messages/UserFacingErrors.ts";
import type { ThreadManagementService } from "../../../execution/engine/threads/ThreadManagementService.ts";

const isOrchestratorDispatchError = Schema.is(OrchestratorDispatchError);

export function errorMessage(error: unknown): string {
  const failure = Cause.isCause(error) ? Cause.squash(error) : error;
  return failure instanceof Error ? failure.message : String(failure);
}

export function dispatchErrorMessage(cause: Cause.Cause<unknown>): string {
  const failure = Cause.squash(cause);
  // Direct orchestration refusals are user-facing; nested defects can contain private data.
  return isOrchestratorDispatchError(failure) && typeof failure.cause === "string"
    ? (userFacingDispatchErrorMessage(failure.cause) ?? errorMessage(failure))
    : errorMessage(failure);
}

export type ScheduledTaskTarget = Pick<ScheduledTask, "projectId" | "threadId" | "createdAt">;

/**
 * Clients that predate thread modes send none, and may send a thread loaded before the first run
 * bound one. An edit keeps the stored mode; binding a thread to a new-thread task continues it.
 */
export function resolveThreadMode(
  input: Pick<ScheduledTaskUpsertInput, "threadId" | "threadMode">,
  existing: Pick<ScheduledTask, "threadId" | "threadMode"> | null,
): ScheduledTaskThreadMode {
  if (input.threadMode !== undefined) return input.threadMode;
  const stored = existing === null ? "new_thread" : scheduledTaskThreadMode(existing);
  return stored === "new_thread" && input.threadId != null ? "continue" : stored;
}

export const isExpectedTarget = (
  task: ScheduledTask | null,
  expected: ScheduledTaskTarget | undefined,
) =>
  expected === undefined ||
  (task?.projectId === expected.projectId &&
    task.threadId === expected.threadId &&
    task.createdAt === expected.createdAt);

export function taskError(message: string, input?: { taskId?: ScheduledTaskId; cause?: unknown }) {
  return new ScheduledTaskError({
    message,
    ...(input?.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

// Reads every run row but only the queued runs' messages, so the cost per
// due interval tracks the thread's run count, not its transcript.
export const queuedOccurrence = Effect.fn("ScheduledTaskService.queuedOccurrence")(function* (
  threadManagement: ThreadManagementService["Service"],
  taskId: ScheduledTaskId,
  threadId: ThreadId,
) {
  const { runs } = yield* threadManagement.getThreadRecords(threadId, ["runs"]);
  const queued = runs.filter((run) => run.status === "queued");
  if (queued.length === 0) return null;
  const queuedMessageIds = new Set(queued.map((run) => run.userMessageId));
  const { messages } = yield* threadManagement.getThreadRecords(threadId, ["messages"], {
    messageIds: [...queuedMessageIds],
  });
  const taskMessageIds = new Set(
    messages.filter((message) => message.scheduledTaskId === taskId).map((message) => message.id),
  );
  const occurrences = queued.filter((run) => taskMessageIds.has(run.userMessageId));
  return occurrences.some((run) => run.queueHeld === true)
    ? "held"
    : occurrences.length > 0
      ? "queued"
      : null;
});

const requireUnprotectedDestinationThread = Effect.fn(
  "ScheduledTaskService.requireUnprotectedDestinationThread",
)(function* (sql: SqlClient.SqlClient, threadId: ThreadId, taskId: ScheduledTaskId) {
  const [protectedBinding] = yield* sql`
    SELECT 1 FROM exodus_execution_bindings WHERE thread_id = ${threadId}
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError((cause) =>
      taskError("Could not verify the native schedule destination.", { taskId, cause }),
    ),
  );
  if (protectedBinding !== undefined) {
    return yield* taskError("This destination requires an Automation execution rule.", { taskId });
  }
});

export const requireDestinationThread = Effect.fn("ScheduledTaskService.requireDestinationThread")(
  function* (
    sql: SqlClient.SqlClient,
    threadManagement: ThreadManagementService["Service"],
    threadId: ThreadId,
    projectId: ProjectId,
    taskId: ScheduledTaskId,
  ) {
    const thread = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(
        Effect.mapError((cause) =>
          taskError("Could not read the destination thread.", { taskId, cause }),
        ),
      );
    if (thread === null || thread.deletedAt !== null) {
      return yield* taskError("That thread no longer exists.", { taskId });
    }
    if (thread.archivedAt !== null) {
      return yield* taskError(
        "That thread is archived. Unarchive it or pick another destination.",
        { taskId },
      );
    }
    if (thread.projectId !== projectId) {
      return yield* taskError("That thread belongs to a different project.", { taskId });
    }
    yield* requireUnprotectedDestinationThread(sql, threadId, taskId);
  },
);

export const verifyScheduledDestinationThread = Effect.fn(
  "ScheduledTaskService.verifyScheduledDestinationThread",
)(function* (
  sql: SqlClient.SqlClient,
  threadManagement: ThreadManagementService["Service"],
  threadId: ThreadId,
  projectId: ProjectId,
  taskId: ScheduledTaskId,
  existingTask: Pick<ScheduledTask, "threadId" | "projectId"> | null,
) {
  if (threadId !== existingTask?.threadId || projectId !== existingTask?.projectId) {
    yield* requireDestinationThread(sql, threadManagement, threadId, projectId, taskId);
  } else {
    yield* requireUnprotectedDestinationThread(sql, threadId, taskId);
  }
});

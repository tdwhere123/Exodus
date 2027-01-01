import { liveRoomWorkMembership } from "../../access/disclosure/roomSourceAuthorization.ts";
import { projectGrantExists } from "../../access/project-grants/ProjectGrants.ts";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  ExecutionSnapshotId,
  ToolId,
  type ExecutionServerCommand,
} from "@exodus/contracts/execution";
import {
  MessageId,
  type BindingId,
  type BotId,
  type NodeId,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  freezeExecutionSnapshot,
  readExecutionSnapshot,
  SnapshotPersonaVersions,
} from "./executionSnapshots.ts";
import { workerRunLineage } from "./continuation/workerRunLineage.ts";
import { checkWorkerWakeBudget, isWorkerDelegationId } from "./workerCausality.ts";

type MessageDispatch = Extract<ExecutionServerCommand, { type: "message.dispatch" }>;

export const prepareOriginNoticeExecutionSnapshot = Effect.fn(
  "ExodusSystemWake.prepareOriginNotice",
)(function* (origin: ExecutionCallerContext, messageId: MessageId, parentRunId: RunId | null) {
  const sql = yield* SqlClient.SqlClient;
  const binding = yield* readWakeBinding(origin.threadId);
  if (
    binding?.available !== 1 ||
    binding.bindingId !== origin.bindingId ||
    binding.generation !== origin.generation ||
    binding.botId !== origin.botId
  ) {
    return yield* Effect.fail("Worker notice origin is unavailable.");
  }
  const [row] = yield* sql<{ snapshotId: ExecutionSnapshotId }>`
      SELECT snapshot_id AS snapshotId FROM exodus_execution_snapshots
      WHERE binding_id = ${origin.bindingId} AND binding_generation = ${origin.generation}
        AND thread_id = ${origin.threadId}
        AND (${parentRunId} IS NULL OR run_id = ${parentRunId})
      ORDER BY rowid DESC LIMIT 1
    `;
  const baseline = row === undefined ? undefined : yield* readExecutionSnapshot(row);
  if (
    baseline === undefined ||
    baseline.fileTaskReview !== undefined ||
    baseline.conversationId !== origin.conversationId ||
    baseline.projectId !== origin.projectId
  ) {
    return yield* Effect.fail("Worker notice origin has no frozen execution.");
  }
  const snapshotId = ExecutionSnapshotId.make(`worker-notice:${messageId}`);
  const existing = yield* readExecutionSnapshot({ snapshotId });
  if (existing !== undefined) {
    if (
      existing.bindingId !== origin.bindingId ||
      existing.bindingGeneration !== origin.generation ||
      existing.t3ThreadId !== origin.threadId
    ) {
      return yield* Effect.fail("Worker notice snapshot belongs to a different origin.");
    }
    return snapshotId;
  }
  const frozen = yield* freezeExecutionSnapshot({
    snapshotId,
    bindingId: origin.bindingId,
    bindingGeneration: origin.generation,
    conversationId: origin.conversationId,
    projectId: origin.projectId,
    t3ThreadId: origin.threadId,
    workspaceIdentity: baseline.workspaceIdentity,
    modelSelection: baseline.modelSelection,
    allowedToolIds: baseline.allowedToolIds,
    toolPolicyRevision: baseline.toolPolicyRevision,
    allowedSkillIds: baseline.allowedSkillIds,
    origin: { kind: "bot", botId: origin.botId },
    createdAt: DateTime.formatIso(yield* DateTime.now),
  });
  if (!frozen) return yield* Effect.fail("Worker notice origin could not be frozen.");
  return snapshotId;
});

const questionWakePrefix = "message:delegated-task-question:";

export const questionWakeMessageId = (threadId: ThreadId, requestId: RuntimeRequestId) =>
  MessageId.make(`${questionWakePrefix}${threadId}:${requestId}`);

const isDelegatedTaskQuestionWake = (command: MessageDispatch): boolean =>
  command.notification?.source.kind === "delegated_task" &&
  command.messageId.startsWith(questionWakePrefix);

export const isServerDelegatedWake = (command: MessageDispatch): boolean =>
  command.createdBy === "agent" &&
  command.creationSource === "server" &&
  (command.delegatedCompletion !== undefined || isDelegatedTaskQuestionWake(command));

export function isServerWorkerWake(command: MessageDispatch): boolean {
  if (!isServerDelegatedWake(command)) return false;
  const source = command.notification?.source;
  return (
    command.delegatedCompletion?.taskIds ??
    (source?.kind === "delegated_task" ? source.taskIds : [])
  ).some(isWorkerDelegationId);
}

export class SystemWakeDisposed extends Schema.TaggedError<SystemWakeDisposed>()(
  "SystemWakeDisposed",
  { reason: Schema.String },
) {}

export const isSystemWakeDisposed = Schema.is(SystemWakeDisposed);

export const DisposeSystemWake = Context.Reference<MessageId | undefined>(
  "@exodus/server/execution/binding/systemWakeSnapshot/DisposeSystemWake",
  { defaultValue: () => undefined },
);

const readWakeBinding = Effect.fn("ExodusSystemWake.readBinding")(function* (
  threadId: MessageDispatch["threadId"],
) {
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql<{
    bindingId: BindingId;
    botId: BotId;
    generation: number;
    available: 0 | 1;
  }>`
    SELECT binding.binding_id AS bindingId, binding.bot_id AS botId, binding.generation,
      COALESCE(
        binding.status = 'valid'
        AND binding.kind IN ('bot_main', 'bot_fork', 'room_member')
        AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
        AND conversation.conversation_id IS NOT NULL
        AND thread.thread_id IS NOT NULL AND thread.archived_at IS NULL AND thread.deleted_at IS NULL
        AND (binding.kind <> 'bot_fork' OR EXISTS (
          SELECT 1 FROM exodus_forks fork
          WHERE fork.fork_conversation_id = conversation.conversation_id
            AND fork.binding_id = binding.binding_id AND fork.status = 'active'
        ))
        AND (binding.kind <> 'room_member' OR EXISTS (
          ${liveRoomWorkMembership(sql, sql`conversation.room_id`, sql`binding.bot_id`, sql`binding.project_id`)}
        ))
        AND (binding.project_id IS NULL OR ${projectGrantExists(sql, sql`binding.bot_id`, sql`binding.project_id`, "active")}), 0
      ) AS available
    FROM exodus_execution_bindings binding
    LEFT JOIN exodus_bots bot ON bot.bot_id = binding.bot_id
    LEFT JOIN exodus_conversations conversation ON conversation.conversation_id = binding.conversation_id
    LEFT JOIN exodus_threads thread ON thread.thread_id = binding.thread_id
    WHERE binding.thread_id = ${threadId}
  `;
  return binding;
});

const readWakeOwners = Effect.fn("ExodusSystemWake.readOwners")(function* (
  command: MessageDispatch,
) {
  const sql = yield* SqlClient.SqlClient;
  if (command.delegatedCompletion !== undefined) {
    return yield* sql<{ runId: RunId; taskId: NodeId }>`
      SELECT run.run_id AS runId, task.value AS taskId
      FROM exodus_runs run,
        json_each(run.payload_json, '$.delegatedCompletion.delivery.taskIds') task
      WHERE run.thread_id = ${command.threadId}
        AND json_extract(run.payload_json, '$.delegatedCompletion.disposition') = 'open'
        AND json_extract(run.payload_json, '$.delegatedCompletion.delivery.messageId') = ${command.messageId}
      ORDER BY run.ordinal
    `;
  }
  const source = command.notification?.source;
  if (
    source?.kind !== "delegated_task" ||
    source.taskIds.length === 0 ||
    source.childThreadId == null
  ) {
    return [];
  }
  return yield* sql<{ runId: RunId; taskId: NodeId }>`
    ${workerRunLineage(sql, source.childThreadId)}
    SELECT attempt.parent_run_id AS runId, attempt.delegated_task_id AS taskId
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.current_attempt_id = attempt.attempt_id AND work.work_item_id = attempt.work_item_id
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
    JOIN exodus_runs parent ON parent.run_id = attempt.parent_run_id AND parent.thread_id = origin.thread_id
    JOIN owned ON owned.initial_id = attempt.execution_snapshot_id
    JOIN exodus_runtime_interactions request ON request.run_id = owned.run_id
      AND request.thread_id = attempt.child_thread_id AND request.kind = 'user_input'
      AND request.status = 'pending' AND json_extract(request.payload_json, '$.escalatedToUserAt') IS NULL
    WHERE origin.thread_id = ${command.threadId} AND attempt.child_thread_id = ${source.childThreadId}
      AND work.origin_initiator_kind = 'bot' AND work.origin_initiator_bot_id = origin.bot_id
      AND attempt.delegated_task_id IN ${sql.in(source.taskIds)} AND attempt.phase <> 'result_committed'
      AND attempt.completion_wake = 'origin' AND attempt.launch_mode = 'parent_run_delegation'
      AND attempt.target_environment_id = 'local'
      AND work.status IN ('open','running','waiting')
      AND ${questionWakePrefix} || origin.thread_id || ':' || request.runtime_request_id = ${command.messageId}
  `;
});

const encodeWakeRoots = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        rootId: Schema.String,
        depth: Schema.Number,
      }),
    ),
  ),
);

export const prepareSystemWakeExecutionSnapshot = Effect.fn("ExodusSystemWake.prepareSnapshot")(
  function* (command: MessageDispatch) {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const binding = yield* readWakeBinding(command.threadId);
        if (binding === undefined) {
          const [admittedWorker] = yield* sql`
            SELECT 1 FROM exodus_work_attempts attempt
            JOIN exodus_runs parent ON parent.run_id = attempt.parent_run_id
            WHERE parent.thread_id = ${command.threadId} LIMIT 1
          `;
          if (admittedWorker === undefined) return undefined;
          return yield* new SystemWakeDisposed({ reason: "Worker wake target is unavailable." });
        }
        if (binding.available !== 1) {
          return yield* new SystemWakeDisposed({ reason: "Worker wake target is unavailable." });
        }
        const owners = yield* readWakeOwners(command);
        const taskIds = [...new Set(owners.map(({ taskId }) => taskId))];
        if (taskIds.length === 0) {
          return yield* new SystemWakeDisposed({ reason: "Worker wake has no open owner." });
        }
        const workerTaskIds = taskIds.filter(isWorkerDelegationId);
        if (workerTaskIds.length === 0) {
          return yield* new SystemWakeDisposed({
            reason: "Worker wake has no admitted Worker owner.",
          });
        }
        const causal = yield* checkWorkerWakeBudget(
          command.threadId,
          command.messageId,
          workerTaskIds,
          command.delegatedCompletion === undefined ? "question" : "completion",
        );
        if (!causal.allowed) return yield* new SystemWakeDisposed({ reason: causal.reason });

        const snapshotId = ExecutionSnapshotId.make(`worker-wake:${command.messageId}`);
        const existing = yield* readExecutionSnapshot({ snapshotId });
        if (existing !== undefined) return snapshotId;
        const owner = owners[0];
        const baseline =
          owner === undefined ? undefined : yield* readExecutionSnapshot({ runId: owner.runId });
        if (
          baseline === undefined ||
          baseline.fileTaskReview !== undefined ||
          baseline.bindingId !== binding.bindingId ||
          baseline.bindingGeneration !== binding.generation ||
          baseline.t3ThreadId !== command.threadId
        ) {
          return yield* new SystemWakeDisposed({
            reason: "Worker wake target has no frozen execution.",
          });
        }
        const persona = yield* Effect.serviceOption(SnapshotPersonaVersions);
        const frozen = yield* freezeExecutionSnapshot({
          snapshotId,
          bindingId: baseline.bindingId,
          bindingGeneration: baseline.bindingGeneration,
          conversationId: baseline.conversationId,
          projectId: baseline.projectId,
          t3ThreadId: baseline.t3ThreadId,
          workspaceIdentity: baseline.workspaceIdentity,
          modelSelection: baseline.modelSelection,
          allowedToolIds: [
            ...new Set([
              ...baseline.allowedToolIds,
              ToolId.make(
                command.delegatedCompletion === undefined
                  ? "mcp__exodus__exodus_pending_request"
                  : "mcp__exodus__task_status",
              ),
            ]),
          ],
          toolPolicyRevision: baseline.toolPolicyRevision,
          allowedSkillIds: baseline.allowedSkillIds,
          origin: { kind: "bot", botId: binding.botId },
          createdAt: DateTime.formatIso(yield* DateTime.now),
        }).pipe(
          Effect.provideService(
            SnapshotPersonaVersions,
            Option.getOrElse(persona, () => ({
              resolveVersionRefs: () => Effect.succeed(baseline.personaVersionRefs),
            })),
          ),
        );
        if (!frozen) {
          return yield* new SystemWakeDisposed({ reason: "Worker wake binding changed." });
        }
        const roots = yield* encodeWakeRoots(causal.roots);
        yield* sql`
          UPDATE exodus_execution_snapshots
          SET snapshot_json = json_set(snapshot_json, '$.workerWakeRoots', json(${roots}))
          WHERE snapshot_id = ${snapshotId}
        `;
        return snapshotId;
      }),
    );
  },
);

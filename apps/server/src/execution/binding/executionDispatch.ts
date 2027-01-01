import { projectGrantExists } from "../../access/project-grants/ProjectGrants.ts";
import {
  liveRoomWorkMembership,
  staleRoomWorkOrigin,
} from "../../access/disclosure/roomSourceAuthorization.ts";
import {
  MessageId,
  type CommandId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  ExecutionSnapshotId,
  type ExecutionAppThread,
  type ExecutionServerCommand,
  type ExecutionSubagent,
} from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import {
  workerContinuationSnapshotPrefix,
  workerRunLineage,
} from "./continuation/workerRunLineage.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  DispatchExecutionSnapshot,
  hasMessageBoundPermission,
  readExecutionSnapshot,
} from "./executionSnapshots.ts";
import { authorizeWorkflowWorkerContinuationInTx } from "./continuation/workflowWorkerContinuation.ts";
import { executionDispatchSelection } from "./executionStart.ts";
import { OriginNoticeAdmission } from "../kernel/BindingExecution.ts";
import { isServerWorkerWake, prepareSystemWakeExecutionSnapshot } from "./systemWakeSnapshot.ts";

export const ReturnUnreadSteer = Context.Reference<
  { readonly runId: RunId; readonly interruptCommandId: CommandId | undefined } | undefined
>("@exodus/server/execution/binding/executionDispatch/ReturnUnreadSteer", {
  defaultValue: () => undefined,
});

export const runtimeResponseMessageId = (requestId: string) =>
  MessageId.make(`async-answer:${requestId}`);

export const workerOverrideMessageId = (commandId: CommandId) =>
  MessageId.make(`human-override:${commandId}`);

export type RuntimeRequestResponseActor = "user" | "agent" | "system";

export const RuntimeRequestActor = Context.Reference<RuntimeRequestResponseActor>(
  "@exodus/server/execution/commands/thread/runtimeRequests/RuntimeRequestActor",
  { defaultValue: () => "user" },
);

export const RuntimeRequestBotActor = Context.Reference<ExecutionCallerContext | undefined>(
  "@exodus/server/execution/commands/thread/runtimeRequests/RuntimeRequestBotActor",
  { defaultValue: () => undefined },
);

const workerResponseModel = Symbol("workerResponseModel");
type WorkerResponseModel = ReturnType<typeof executionDispatchSelection>;
export const workerQuestionEscalation = Symbol("workerQuestionEscalation");
type RuntimeResponse = Extract<ExecutionServerCommand, { type: "runtime-request.respond" }>;

// Escalation shares the response's thread lock and receipt without exposing a wire command.
export function escalateWorkerQuestion({
  reason,
  ...target
}: Pick<RuntimeResponse, "commandId" | "threadId" | "requestId"> & {
  readonly reason?: string | undefined;
}): RuntimeResponse {
  const command = {
    ...target,
    type: "runtime-request.respond" as const,
    [workerQuestionEscalation]: reason?.trim() || null,
  };
  return command;
}

export const hasEphemeralWorkerExecutionBinding = Effect.fn(
  "ExodusExecution.hasEphemeralWorkerExecutionBinding",
)(function* (threadId: ThreadId) {
  const authorization = yield* Effect.serviceOption(SourceAuthorization);
  if (
    Option.isSome(authorization) &&
    authorization.value.isWorkerThread !== undefined &&
    (yield* authorization.value.isWorkerThread(threadId))
  ) {
    return true;
  }
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (sql === undefined) return false;
  const [table] = yield* sql`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'exodus_execution_bindings'
  `;
  if (table === undefined) return false;
  const [binding] = yield* sql`
    SELECT 1 FROM exodus_execution_bindings
    WHERE thread_id = ${threadId} AND kind = 'ephemeral_worker'
  `;
  return binding !== undefined;
});

export const isNonWakingWorkerSubagent = (input: {
  readonly childThreadId: ThreadId;
  readonly forkedFrom: ExecutionAppThread["forkedFrom"];
  readonly parentSubagents: ReadonlyArray<
    Pick<ExecutionSubagent, "id" | "origin" | "completionWake" | "childThreadId">
  >;
  readonly taskIds?: Iterable<string>;
}) => {
  const forkedTaskId = input.forkedFrom?.type === "node" ? input.forkedFrom.nodeId : undefined;
  const taskIdSet = input.taskIds === undefined ? undefined : new Set(input.taskIds);
  return input.parentSubagents.some(
    (candidate) =>
      candidate.origin === "app_owned" &&
      candidate.completionWake === "never" &&
      (candidate.id === forkedTaskId ||
        candidate.childThreadId === input.childThreadId ||
        taskIdSet?.has(candidate.id) === true),
  );
};

// The request's Run must belong to the current attempt's frozen execution, including
// admitted answer continuations. Thread lineage and subagent projections are not credentials.
export const isWorkerQuestionOrigin = Effect.fn("ExodusExecution.isWorkerQuestionOrigin")(
  function* (threadId: ThreadId, caller: ExecutionCallerContext, requestRunId?: RunId) {
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    if (sql === undefined || caller.kind === "ephemeral_worker") return false;
    const [origin] = yield* sql`
      ${workerRunLineage(sql, threadId)}
      SELECT 1
      FROM exodus_work_attempts attempt
      JOIN exodus_work_items work ON work.current_attempt_id = attempt.attempt_id
        AND work.work_item_id = attempt.work_item_id
      JOIN exodus_execution_bindings worker ON worker.binding_id = attempt.binding_id
      JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = attempt.execution_snapshot_id
        AND frozen.binding_id = worker.binding_id AND frozen.binding_generation = worker.generation
        AND frozen.thread_id = worker.thread_id
        AND (attempt.run_id IS NULL OR frozen.run_id = attempt.run_id)
      JOIN owned ON owned.initial_id = frozen.snapshot_id AND owned.run_id = COALESCE(${requestRunId ?? null}, frozen.run_id)
      JOIN exodus_execution_snapshots response ON response.run_id = owned.run_id
      JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
      JOIN exodus_bots bot ON bot.bot_id = origin.bot_id
      JOIN exodus_bots responsible ON responsible.bot_id = worker.bot_id
      JOIN exodus_threads parent ON parent.thread_id = origin.thread_id
      JOIN exodus_threads child ON child.thread_id = worker.thread_id
      WHERE attempt.child_thread_id = ${threadId} AND worker.thread_id = ${threadId}
        AND worker.kind = 'ephemeral_worker' AND worker.status = 'valid'
        AND worker.bot_id = work.responsible_bot_id AND worker.project_id IS work.project_id
        AND worker.project_id IS json_extract(frozen.snapshot_json, '$.projectId')
        AND worker.project_id IS json_extract(response.snapshot_json, '$.projectId')
        AND work.origin_initiator_kind = 'bot' AND work.origin_initiator_bot_id = ${caller.botId}
        AND work.status IN ('open', 'running', 'waiting') AND attempt.phase <> 'result_committed'
        AND origin.bot_id = ${caller.botId} AND origin.thread_id = ${caller.threadId}
        AND origin.binding_id = ${caller.bindingId} AND origin.generation = ${caller.generation}
        AND origin.conversation_id = ${caller.conversationId} AND origin.project_id IS ${caller.projectId}
        AND origin.kind = ${caller.kind} AND origin.kind <> 'ephemeral_worker' AND origin.status = 'valid'
        AND NOT EXISTS (${staleRoomWorkOrigin(sql, sql`origin.binding_id`)})
        AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
        AND responsible.lifecycle = 'active' AND responsible.deletion_barrier_at IS NULL
        AND parent.archived_at IS NULL AND parent.deleted_at IS NULL
        AND child.archived_at IS NULL AND child.deleted_at IS NULL
        AND (worker.project_id IS NULL OR (
          ${projectGrantExists(sql, sql`origin.bot_id`, sql`worker.project_id`, "active")}
          AND ${projectGrantExists(sql, sql`worker.bot_id`, sql`worker.project_id`, "active")}
        ))
      LIMIT 1
    `;
    return origin !== undefined;
  },
);

export const workerResponseDispatchModel = (
  command: Extract<ExecutionServerCommand, { type: "runtime-request.respond" }>,
) =>
  (command as typeof command & { readonly [workerResponseModel]?: WorkerResponseModel })[
    workerResponseModel
  ];

const prepareWorkerResponse = Effect.fn("ExodusExecution.prepareWorkerResponse")(function* (
  sql: SqlClient.SqlClient,
  command: Extract<ExecutionServerCommand, { type: "runtime-request.respond" }>,
) {
  if (command.decision === "decline" || command.decision === "cancel") return { command };
  const actor = yield* RuntimeRequestActor;
  const canPrepare =
    actor === "user"
      ? command.answeredBy?.kind !== "bot"
      : actor === "agent" && (yield* RuntimeRequestBotActor) !== undefined;
  if (!canPrepare) return { command };
  const canOverride =
    actor === "user" && command.decision === undefined && command.feedback === undefined;
  const [worker] = yield* sql<{
    snapshotId: ExecutionSnapshotId | null;
    responseRunId: RunId | null;
  }>`
    SELECT attempt.execution_snapshot_id AS snapshotId, request.run_id AS responseRunId
    FROM exodus_runtime_interactions AS request
    JOIN exodus_execution_bindings AS binding ON binding.thread_id = request.thread_id
    LEFT JOIN exodus_work_attempts AS attempt ON attempt.binding_id = binding.binding_id
    WHERE request.thread_id = ${command.threadId} AND request.runtime_request_id = ${command.requestId}
      AND request.kind = 'user_input' AND (
        (request.status = 'pending'
          AND json_extract(request.payload_json, '$.responseCapability.type') = 'message')
        OR (${canOverride ? 1 : 0} = 1 AND request.status = 'resolved'
          AND json_extract(request.payload_json, '$.answeredBy.kind') = 'bot'
          AND json_extract(request.payload_json, '$.responseCapability.type') IN ('live', 'message')
          AND binding.status = 'valid' AND attempt.phase <> 'result_committed' AND EXISTS (
            SELECT 1 FROM exodus_work_items AS work
            WHERE work.current_attempt_id = attempt.attempt_id AND work.status IN ('open', 'running', 'waiting')
          ))
      )
      AND binding.kind = 'ephemeral_worker'
  `;
  if (worker === undefined) return { command };
  const rejection = "The Worker question no longer has an authorized frozen execution.";
  if (worker.snapshotId === null || worker.responseRunId === null)
    return yield* Effect.fail(rejection);

  const prefix = workerContinuationSnapshotPrefix(worker.snapshotId);
  const snapshotId = ExecutionSnapshotId.make(`${prefix}${command.commandId}`);
  const rows = yield* sql`
    ${workerRunLineage(sql, command.threadId)}
    INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
    SELECT ${snapshotId}, json_set(frozen.snapshot_json, '$.snapshotId', ${snapshotId})
    FROM exodus_execution_snapshots AS frozen
    JOIN owned ON owned.initial_id = frozen.snapshot_id AND owned.run_id = ${worker.responseRunId}
    JOIN exodus_work_attempts AS attempt ON attempt.execution_snapshot_id = frozen.snapshot_id
    JOIN exodus_work_items AS work ON work.current_attempt_id = attempt.attempt_id
      AND work.status IN ('open', 'running', 'waiting')
    JOIN exodus_execution_bindings AS binding ON binding.binding_id = frozen.binding_id
      AND binding.binding_id = attempt.binding_id AND binding.kind = 'ephemeral_worker'
      AND binding.generation = frozen.binding_generation AND binding.status = 'valid'
    JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
    JOIN exodus_threads AS thread ON thread.thread_id = frozen.thread_id
      AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
    WHERE frozen.snapshot_id = ${worker.snapshotId}
      AND attempt.phase <> 'result_committed' AND attempt.child_thread_id = ${command.threadId}
      AND binding.project_id IS work.project_id
      AND binding.project_id IS json_extract(frozen.snapshot_json, '$.projectId')
      AND (work.project_id IS NULL OR ${projectGrantExists(sql, sql`binding.bot_id`, sql`work.project_id`, "active")})
    ON CONFLICT(snapshot_id) DO UPDATE SET snapshot_json = excluded.snapshot_json
      WHERE exodus_execution_snapshots.snapshot_json = excluded.snapshot_json
    RETURNING snapshot_id
  `;
  if (rows.length !== 1) return yield* Effect.fail(rejection);
  const snapshot = yield* readExecutionSnapshot({ snapshotId }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  if (snapshot === undefined) return yield* Effect.fail(rejection);
  const workerCommand = {
    ...command,
    [workerResponseModel]: executionDispatchSelection(snapshot.modelSelection),
  };
  return { command: workerCommand, snapshotId };
});

const freezeReturnedSteer = Effect.fn("ExodusExecution.freezeReturnedSteer")(function* (
  sql: SqlClient.SqlClient,
  command: Extract<ExecutionServerCommand, { type: "message.dispatch" }>,
  runId: RunId,
) {
  const snapshot = yield* readExecutionSnapshot({ runId }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  if (snapshot === undefined) return undefined;
  if (
    snapshot.t3ThreadId !== command.threadId ||
    hasMessageBoundPermission(snapshot) ||
    command.steerFollowUpOfRunId !== runId ||
    command.dispatchMode.type !== "queue_after_active"
  ) {
    return yield* Effect.fail("The stopped execution cannot be used by this steer return.");
  }
  const snapshotId = ExecutionSnapshotId.make(`snapshot:${command.commandId}`);
  const rows = yield* sql`
    INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
    SELECT ${snapshotId}, json_set(source.snapshot_json, '$.snapshotId', ${snapshotId})
    FROM exodus_execution_snapshots AS source
    JOIN exodus_execution_bindings AS binding ON binding.binding_id = source.binding_id
      AND binding.generation = source.binding_generation
      AND binding.thread_id = source.thread_id AND binding.status = 'valid'
    WHERE source.run_id = ${runId}
    ON CONFLICT(snapshot_id) DO UPDATE SET snapshot_json = excluded.snapshot_json
      WHERE exodus_execution_snapshots.snapshot_json = excluded.snapshot_json
    RETURNING snapshot_id
  `;
  if (rows.length !== 1) {
    return yield* Effect.fail("The stopped execution is no longer valid for steer return.");
  }
  return snapshotId;
});

const freezeManualContinuation = Effect.fn("ExodusExecution.freezeManualContinuation")(function* (
  sql: SqlClient.SqlClient,
  command: Extract<ExecutionServerCommand, { type: "message.dispatch" }>,
  runId: RunId,
) {
  const snapshot = yield* readExecutionSnapshot({ runId }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  if (snapshot === undefined) return undefined;
  if (
    snapshot.t3ThreadId !== command.threadId ||
    hasMessageBoundPermission(snapshot) ||
    command.dispatchMode.type !== "start_immediately"
  ) {
    return yield* Effect.fail("The failed execution cannot be retried by this dispatch.");
  }
  const snapshotId = ExecutionSnapshotId.make(`snapshot:${command.commandId}`);
  const rows = yield* sql`
    INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
    SELECT ${snapshotId}, json_set(source.snapshot_json, '$.snapshotId', ${snapshotId})
    FROM exodus_execution_snapshots AS source
    JOIN exodus_execution_bindings AS binding ON binding.binding_id = source.binding_id
      AND binding.generation = source.binding_generation
      AND binding.thread_id = source.thread_id
      AND binding.status = 'valid'
      AND binding.kind IN ('bot_main', 'bot_fork', 'room_member')
    JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
    JOIN exodus_conversations AS conversation ON conversation.conversation_id = binding.conversation_id
    JOIN exodus_threads AS thread ON thread.thread_id = source.thread_id
      AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
    WHERE source.run_id = ${runId}
      AND binding.project_id IS json_extract(source.snapshot_json, '$.projectId')
      AND (binding.kind <> 'bot_fork' OR EXISTS (
        SELECT 1 FROM exodus_forks AS fork
        WHERE fork.fork_conversation_id = conversation.conversation_id
          AND fork.binding_id = binding.binding_id AND fork.status = 'active'
      ))
      AND (binding.kind <> 'room_member' OR EXISTS (
        ${liveRoomWorkMembership(sql, sql`conversation.room_id`, sql`binding.bot_id`, sql`binding.project_id`)}
      ))
      AND (binding.project_id IS NULL OR ${projectGrantExists(sql, sql`binding.bot_id`, sql`binding.project_id`, "active")})
    ON CONFLICT(snapshot_id) DO UPDATE SET snapshot_json = excluded.snapshot_json
      WHERE exodus_execution_snapshots.snapshot_json = excluded.snapshot_json
    RETURNING snapshot_id
  `;
  if (rows.length !== 1) {
    return yield* Effect.fail("The failed execution is no longer valid for manual retry.");
  }
  return snapshotId;
});

const prepareDelegatedTaskDispatch = Effect.fn("ExodusExecution.prepareDelegatedTaskDispatch")(
  function* (
    command: Extract<ExecutionServerCommand, { type: "delegated_task.request" }>,
    sql: SqlClient.SqlClient | undefined,
    authorization: SourceAuthorization["Service"] | undefined,
  ) {
    const snapshotId = yield* DispatchExecutionSnapshot;
    if (snapshotId === undefined) {
      const access = yield* (
        authorization?.authorizeExecution({ threadId: command.parentThreadId }) ?? Effect.undefined
      );
      if (
        command.completionWake === "never" ||
        "projectId" in command ||
        access?.decision === "deny"
      ) {
        return yield* Effect.fail("Protected delegation requires an admitted Worker snapshot.");
      }
      return { command };
    }
    if (sql === undefined || !("projectId" in command)) {
      return yield* Effect.fail("Worker delegation requires an explicit target.");
    }
    const snapshot = yield* readExecutionSnapshot({ snapshotId }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    const [admitted] = yield* sql`
      SELECT 1 FROM exodus_work_attempts AS attempt
      JOIN exodus_work_items AS work ON work.work_item_id = attempt.work_item_id
      JOIN exodus_execution_bindings AS worker ON worker.binding_id = attempt.binding_id
      JOIN exodus_execution_bindings AS origin ON origin.binding_id = work.origin_binding_id
      WHERE attempt.execution_snapshot_id = ${snapshotId}
        AND attempt.parent_run_id = ${command.parentRunId}
        AND attempt.launch_mode = 'parent_run_delegation'
        AND origin.thread_id = ${command.parentThreadId} AND origin.status = 'valid'
        AND NOT EXISTS (${staleRoomWorkOrigin(sql, sql`origin.binding_id`)})
        AND worker.kind = 'ephemeral_worker' AND worker.status = 'valid'
        AND worker.thread_id = attempt.child_thread_id
        AND worker.binding_id = ${snapshot?.bindingId ?? null}
        AND worker.project_id IS ${snapshot?.projectId ?? null}
        AND (worker.project_id IS NULL OR worker.project_id = ${command.projectId})
        AND work.current_attempt_id = attempt.attempt_id AND work.status <> 'cancelled'
        AND (
          (work.origin_initiator_kind = 'bot' AND ${command.completionWake ?? null} = 'always')
          OR (work.origin_initiator_kind IN ('automation', 'workflow_step')
            AND ${command.completionWake ?? null} = 'never')
        )
    `;
    if (
      snapshot === undefined ||
      admitted === undefined ||
      snapshot.t3ThreadId !== derive.delegatedTaskThread({ commandId: command.commandId })
    ) {
      return yield* Effect.fail("The frozen execution cannot be used by this Worker delegation.");
    }
    return {
      snapshotId,
      command: { ...command, modelSelection: executionDispatchSelection(snapshot.modelSelection) },
    };
  },
);

export const provideDispatchContext =
  (
    command: ExecutionServerCommand,
    sql: Option.Option<SqlClient.SqlClient>,
    snapshotId: typeof DispatchExecutionSnapshot.Service,
  ) =>
  <A, E>(dispatch: Effect.Effect<A, E>) => {
    const withSnapshot = Effect.provideService(dispatch, DispatchExecutionSnapshot, snapshotId);
    return (command.type === "thread.stop" ||
      command.type === "queued-run.edit" ||
      command.type === "queued-message.promote-to-steer" ||
      command.type === "runtime-request.respond" ||
      command.type === "thread.user-input.dismiss") &&
      Option.isSome(sql)
      ? Effect.provideService(withSnapshot, SqlClient.SqlClient, sql.value)
      : withSnapshot;
  };

const prepareProtectedSteer = Effect.fn("ExodusExecution.prepareProtectedSteer")(function* (
  command: Extract<ExecutionServerCommand, { type: "message.dispatch" }>,
  sql: SqlClient.SqlClient | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
) {
  const disposition = yield* (
    authorization?.authorizeExecution({ threadId: command.threadId }) ?? Effect.undefined
  );
  if (disposition?.decision !== "deny") return { command };

  const rejection = "Protected execution requires a frozen snapshot or its live steering Run.";
  if (
    command.dispatchMode.type !== "steer_active" ||
    sql === undefined ||
    authorization === undefined
  ) {
    return yield* Effect.fail(rejection);
  }
  const runId = command.dispatchMode.targetRunId;
  const snapshot = yield* readExecutionSnapshot({ runId }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  if (snapshot === undefined || hasMessageBoundPermission(snapshot))
    return yield* Effect.fail(rejection);
  const decision = yield* authorization.authorizeExecution({
    threadId: command.threadId,
    providerInstanceId: snapshot.modelSelection.instanceId,
    execution: {
      runId,
      bindingId: snapshot.bindingId,
      bindingGeneration: snapshot.bindingGeneration,
    },
  });
  if (decision.decision !== "allow") return yield* Effect.fail(rejection);
  return {
    protectedSteer: true,
    command: { ...command, modelSelection: executionDispatchSelection(snapshot.modelSelection) },
  };
});

export const prepareExecutionDispatch = Effect.fn("ExodusExecution.prepareDispatch")(function* (
  command: ExecutionServerCommand,
  sql: SqlClient.SqlClient | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
) {
  if (command.type === "thread.stop" && sql !== undefined && command.stopDelegatedTasks !== false) {
    const [binding] = yield* sql`
      SELECT 1 FROM exodus_execution_bindings
      WHERE thread_id = ${command.threadId} AND kind IN ('bot_main', 'bot_fork', 'room_member')
    `;
    if (binding !== undefined) return { command: { ...command, stopDelegatedTasks: false } };
  }
  if (
    command.type === "runtime-request.respond" &&
    sql !== undefined &&
    !(workerQuestionEscalation in command)
  ) {
    return { ...(yield* prepareWorkerResponse(sql, command)), protectedSteer: undefined };
  }
  if (command.type === "delegated_task.request") {
    return yield* prepareDelegatedTaskDispatch(command, sql, authorization);
  }
  if (command.type !== "message.dispatch") return { command };

  const returnRunId = (yield* ReturnUnreadSteer)?.runId;
  const originNotice = yield* OriginNoticeAdmission;
  if (
    originNotice !== undefined &&
    (originNotice.threadId !== command.threadId ||
      originNotice.messageId !== command.messageId ||
      command.createdBy !== "agent" ||
      command.creationSource !== "server" ||
      command.notification?.source.kind !== "command" ||
      command.dispatchMode.type !== "queue_after_active")
  )
    return yield* Effect.fail("Worker notice admission does not match this command.");
  let snapshotId =
    returnRunId === undefined
      ? yield* DispatchExecutionSnapshot
      : sql === undefined
        ? undefined
        : yield* freezeReturnedSteer(sql, command, returnRunId);
  if (originNotice !== undefined) snapshotId = yield* originNotice.prepare;
  if (
    sql !== undefined &&
    returnRunId === undefined &&
    snapshotId === undefined &&
    command.manualContinuationOfRunId !== undefined
  ) {
    snapshotId = yield* freezeManualContinuation(sql, command, command.manualContinuationOfRunId);
  }
  if (sql !== undefined && returnRunId === undefined && isServerWorkerWake(command)) {
    const wakeSnapshot = yield* prepareSystemWakeExecutionSnapshot(command).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    snapshotId = wakeSnapshot ?? snapshotId;
  }
  if (snapshotId !== undefined) {
    const snapshot =
      sql === undefined
        ? undefined
        : yield* readExecutionSnapshot({ snapshotId }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          );
    if (snapshot?.t3ThreadId !== command.threadId || command.dispatchMode.type === "steer_active") {
      return yield* Effect.fail("The frozen execution cannot be used by this dispatch.");
    }
    if (
      snapshot.fileTaskReview &&
      (snapshot.fileTaskReview.messageId !== command.messageId ||
        command.createdBy !== "user" ||
        command.senderThreadId !== undefined ||
        command.linkedSender !== undefined ||
        command.dispatchMode.type !== "start_immediately" ||
        command.manualContinuationOfRunId !== undefined ||
        command.restartContinuationOfRunId !== undefined ||
        command.usageLimitContinuationOfRunId !== undefined ||
        command.steerFollowUpOfRunId !== undefined)
    )
      return yield* Effect.fail("A file review task cannot be continued or steered.");
    if (snapshot.workflowContinuation !== undefined) {
      const { origin } = snapshot;
      if (sql === undefined || origin?.kind !== "workflow_step" || !snapshot.workerCausality) {
        return yield* Effect.fail("The workflow Worker continuation is no longer authorized.");
      }
      const target = yield* sql
        .withTransaction(
          authorizeWorkflowWorkerContinuationInTx({
            ...snapshot.workflowContinuation,
            dispatchSnapshotId: snapshotId,
            frozenRoots: snapshot.workerCausality.roots,
            runId: origin.runId,
            stepName: origin.stepName,
            threadId: command.threadId,
          }),
        )
        .pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError((error) =>
            error._tag === "SqlError"
              ? error
              : "The workflow Worker continuation is no longer authorized.",
          ),
        );
      if (target.bindingId !== snapshot.bindingId || target.projectId !== snapshot.projectId) {
        return yield* Effect.fail("The workflow Worker continuation is no longer authorized.");
      }
    }
    return {
      snapshotId,
      command: { ...command, modelSelection: executionDispatchSelection(snapshot.modelSelection) },
    };
  }

  return { ...(yield* prepareProtectedSteer(command, sql, authorization)), snapshotId: undefined };
});

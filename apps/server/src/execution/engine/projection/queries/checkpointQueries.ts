import {
  ThreadId,
  ProjectId,
  type CheckpointId,
  type CheckpointScopeId,
  type ProviderThreadId,
  type RunAttemptId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Checkpoint,
  OrchestrationV2CheckpointScope,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import type { SchemaError } from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import {
  decodeCheckpointContext,
  decodeCheckpointPayload,
  decodeCheckpointScopePayload,
  decodeContextHandoffPayload,
  decodeContextTransferPayload,
  decodeMessagePayload,
  decodeNodePayload,
  decodePlanJson,
  decodeProviderSessionPayload,
  decodeProviderThreadPayload,
  decodeProviderTurnPayload,
  decodeRollbackTargetAttempts,
  decodeRows,
  decodeRunAttemptPayload,
  decodeRunPayload,
  decodeRuntimeRequestPayload,
  decodeSubagentPayload,
  decodeThreadPayload,
  decodeTurnItemPayload,
  type PayloadRow,
  type RollbackTargetAttempt,
} from "../codecs.ts";
import {
  isProjectionStoreThreadNotFoundError,
  ProjectionStoreReadError,
  ProjectionStoreSetupError,
  ProjectionStoreThreadNotFoundError,
} from "../errors.ts";
import { controlReadError, type makeControlQueries } from "./controlQueries.ts";

export interface ProjectionCheckpointCaptureContext {
  readonly run: OrchestrationV2Run | undefined;
  readonly rootNode: OrchestrationV2ExecutionNode | undefined;
  readonly scope: OrchestrationV2CheckpointScope | undefined;
  readonly providerThread: OrchestrationV2ProviderThread | undefined;
  /**
   * Ordinals a runless baseline must not overwrite: ready snapshots, and missing checkpoints pinning
   * a run. Without file snapshots that run link is what rewind uses. Stale rows are rebaselined.
   */
  readonly preservedCheckpointOrdinals: ReadonlyArray<number>;
  /** Side chats share their parent's worktree and never snapshot it. */
  readonly sideChat: boolean;
  /** What resolves the tracked folders the thread reaches. */
  readonly thread: Pick<OrchestrationV2AppThread, "projectId" | "worktreePath"> | undefined;
  /** Every repository scope the thread has recorded so far. */
  readonly repositoryScopes: ReadonlyArray<OrchestrationV2CheckpointScope>;
  /** Repository scopes whose baseline for this run a runless baseline must not overwrite. */
  readonly repositoryScopesWithBaseline: ReadonlyArray<CheckpointScopeId>;
}

export interface ProjectionCheckpointRollbackContext {
  readonly thread: OrchestrationV2AppThread;
  readonly providerThread: OrchestrationV2ProviderThread | undefined;
  readonly providerSession: OrchestrationV2ThreadProjection["providerSessions"][number] | undefined;
  readonly checkpoint: OrchestrationV2Checkpoint | undefined;
  readonly scope: OrchestrationV2CheckpointScope | undefined;
  readonly targetAttempt: RollbackTargetAttempt | undefined;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly rolledBackAttemptIds: ReadonlyArray<RunAttemptId>;
  readonly runsToRollback: ReadonlyArray<OrchestrationV2Run>;
  readonly rootNodes: ReadonlyArray<OrchestrationV2ExecutionNode>;
  /** Ready checkpoints of the target scope and of repository scopes that the rollback discards. */
  readonly staleCheckpoints: ReadonlyArray<OrchestrationV2Checkpoint>;
}

function checkpointValidationTables(forkChildren: Map<ThreadId, ThreadId[]>) {
  const tables: ReadonlyArray<{
    readonly name: string;
    readonly id: string;
    readonly decode: (payload: string, entityId: string) => Effect.Effect<unknown, SchemaError>;
  }> = [
    {
      name: "orchestration_v2_projection_threads",
      id: "thread_id",
      decode: (payload: string, entityId: string) =>
        decodeThreadPayload(payload).pipe(
          Effect.tap((thread) =>
            Effect.sync(() => {
              if (thread.forkedFrom?.type !== "run") return;
              const sourceId = thread.forkedFrom.threadId;
              const children = forkChildren.get(sourceId) ?? [];
              children.push(ThreadId.make(entityId));
              forkChildren.set(sourceId, children);
            }),
          ),
        ),
    },
    { name: "exodus_runs", id: "run_id", decode: (payload) => decodeRunPayload(payload) },
    {
      name: "orchestration_v2_projection_run_attempts",
      id: "attempt_id",
      decode: (payload) => decodeRunAttemptPayload(payload),
    },
    {
      name: "orchestration_v2_projection_nodes",
      id: "node_id",
      decode: (payload) => decodeNodePayload(payload),
    },
    {
      name: "orchestration_v2_projection_subagents",
      id: "subagent_id",
      decode: (payload) => decodeSubagentPayload(payload),
    },
    {
      name: "orchestration_v2_projection_provider_sessions",
      id: "provider_session_id",
      decode: (payload) => decodeProviderSessionPayload(payload),
    },
    {
      name: "orchestration_v2_projection_provider_threads",
      id: "provider_thread_id",
      decode: (payload) => decodeProviderThreadPayload(payload),
    },
    {
      name: "orchestration_v2_projection_provider_turns",
      id: "provider_turn_id",
      decode: (payload) => decodeProviderTurnPayload(payload),
    },
    {
      name: "exodus_runtime_interactions",
      id: "runtime_request_id",
      decode: (payload) => decodeRuntimeRequestPayload(payload),
    },
    {
      name: "exodus_messages",
      id: "message_id",
      decode: (payload) => decodeMessagePayload(payload),
    },
    {
      name: "orchestration_v2_projection_plans",
      id: "plan_id",
      decode: (payload) => decodePlanJson(payload),
    },
    {
      name: "orchestration_v2_projection_turn_items",
      id: "turn_item_id",
      decode: (payload) => decodeTurnItemPayload(payload),
    },
    {
      name: "orchestration_v2_projection_checkpoint_scopes",
      id: "scope_id",
      decode: (payload) => decodeCheckpointScopePayload(payload),
    },
    {
      name: "orchestration_v2_projection_checkpoints",
      id: "checkpoint_id",
      decode: (payload) => decodeCheckpointPayload(payload),
    },
    {
      name: "orchestration_v2_projection_context_handoffs",
      id: "context_handoff_id",
      decode: (payload) => decodeContextHandoffPayload(payload),
    },
    {
      name: "orchestration_v2_projection_context_transfers",
      id: "context_transfer_id",
      decode: (payload) => decodeContextTransferPayload(payload),
    },
  ];
  return tables;
}

export function makeCheckpointQueries(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly getThread: ReturnType<typeof makeControlQueries>["getThread"];
  readonly nodesOwningProviderThreads: (threadId: ThreadId) => Statement.Fragment;
}) {
  const { sql, getThread, nodesOwningProviderThreads } = deps;

  const getCheckpointContext = (threadId: ThreadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const threads = yield* sql<{ readonly thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads
            WHERE thread_id = ${threadId} LIMIT 1
          `;
          if (threads.length === 0) {
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          }
          // Select checkpoint metadata only; diffs need neither transcripts nor large run/checkpoint JSON.
          const [runs, checkpointScopes, checkpoints] = yield* Effect.all([
            sql`
              SELECT run_id AS id, ordinal, status
              FROM exodus_runs
              WHERE thread_id = ${threadId}
              ORDER BY ordinal ASC
            `,
            sql`
              SELECT scope_id AS id, run_id AS "runId", kind,
                json_extract(payload_json, '$.cwd') AS cwd,
                json_extract(payload_json, '$.label') AS label,
                json_extract(payload_json, '$.repositoryPath') AS "repositoryPath"
              FROM orchestration_v2_projection_checkpoint_scopes
              WHERE thread_id = ${threadId}
              ORDER BY ordinal_within_parent ASC, scope_id ASC
            `,
            sql`
              SELECT checkpoint_id AS id, scope_id AS "scopeId", run_id AS "runId",
                ordinal_within_scope AS "ordinalWithinScope",
                app_run_ordinal AS "appRunOrdinal", status,
                json_extract(payload_json, '$.ref') AS ref
              FROM orchestration_v2_projection_checkpoints
              WHERE thread_id = ${threadId}
              ORDER BY scope_id ASC, ordinal_within_scope ASC
            `,
          ]);
          return yield* decodeCheckpointContext({ runs, checkpointScopes, checkpoints });
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  const getCheckpointCaptureContext = (
    threadId: ThreadId,
    target: { readonly runId: RunId; readonly scopeId: CheckpointScopeId },
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const threadRows = yield* sql<{
            readonly side_chat: number | null;
            readonly project_id: ProjectId;
            readonly worktree_path: string | null;
          }>`
          SELECT json_extract(payload_json, '$.lineage.sideChat') AS side_chat,
            json_extract(payload_json, '$.projectId') AS project_id,
            json_extract(payload_json, '$.worktreePath') AS worktree_path
          FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId} LIMIT 1`;
          if (threadRows[0] === undefined) {
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          }
          const runRows = yield* sql<PayloadRow>`
          SELECT payload_json FROM exodus_runs
          WHERE thread_id = ${threadId} AND run_id = ${target.runId}`;
          const run =
            runRows[0] === undefined ? undefined : yield* decodeRunPayload(runRows[0].payload_json);
          const preservedCheckpoint = sql`(status = 'ready' OR (status IN ('missing', 'error') AND run_id IS NOT NULL))`;
          const [
            nodeRows,
            scopeRows,
            providerRows,
            preservedRows,
            repositoryScopeRows,
            repositoryBaselineRows,
          ] = yield* Effect.all([
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_nodes
            WHERE thread_id = ${threadId} AND node_id = ${run?.rootNodeId ?? null}`,
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
            WHERE thread_id = ${threadId} AND scope_id = ${target.scopeId}`,
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_threads
            WHERE provider_thread_id = ${run?.providerThreadId ?? null}
              AND (thread_id = ${threadId}
                OR owner_node_id IN (${nodesOwningProviderThreads(threadId)})
                OR provider_thread_id IN (SELECT provider_thread_id FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId}))`,
            sql<{ readonly ordinal: number }>`SELECT ordinal_within_scope AS ordinal
            FROM orchestration_v2_projection_checkpoints
            WHERE thread_id = ${threadId} AND scope_id = ${target.scopeId}
              AND ${preservedCheckpoint}`,
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
            WHERE thread_id = ${threadId} AND kind = 'manual' ORDER BY scope_id ASC`,
            sql<{ readonly scope_id: CheckpointScopeId }>`SELECT scope_id
            FROM orchestration_v2_projection_checkpoints
            WHERE thread_id = ${threadId}
              AND ordinal_within_scope = ${Math.max(0, (run?.ordinal ?? 0) - 1)}
              AND scope_id IN (SELECT scope_id FROM orchestration_v2_projection_checkpoint_scopes
                WHERE thread_id = ${threadId} AND kind = 'manual')
              AND ${preservedCheckpoint}`,
          ]);
          return {
            run,
            rootNode:
              nodeRows[0] === undefined
                ? undefined
                : yield* decodeNodePayload(nodeRows[0].payload_json),
            scope:
              scopeRows[0] === undefined
                ? undefined
                : yield* decodeCheckpointScopePayload(scopeRows[0].payload_json),
            providerThread:
              providerRows[0] === undefined
                ? undefined
                : yield* decodeProviderThreadPayload(providerRows[0].payload_json),
            preservedCheckpointOrdinals: preservedRows.map(({ ordinal }) => ordinal),
            sideChat: threadRows[0].side_chat === 1,
            thread: {
              projectId: threadRows[0].project_id,
              worktreePath: threadRows[0].worktree_path,
            },
            repositoryScopes: yield* decodeRows(
              decodeCheckpointScopePayload,
              threadId,
            )(repositoryScopeRows),
            repositoryScopesWithBaseline: repositoryBaselineRows.map((row) => row.scope_id),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getCheckpointRollbackContext = (
    threadId: ThreadId,
    target: {
      readonly providerThreadId: ProviderThreadId;
      readonly checkpointId: CheckpointId;
      readonly scopeId: CheckpointScopeId;
    },
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const thread = yield* getThread(threadId);
          const [providerRows, checkpointRows, scopeRows] = yield* Effect.all([
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_threads
            WHERE provider_thread_id = ${target.providerThreadId}
              AND (thread_id = ${threadId}
                OR owner_node_id IN (${nodesOwningProviderThreads(threadId)})
                OR provider_thread_id IN (SELECT provider_thread_id FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId}))`,
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_checkpoints
            WHERE thread_id = ${threadId} AND checkpoint_id = ${target.checkpointId}`,
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
            WHERE thread_id = ${threadId} AND scope_id = ${target.scopeId}`,
          ]);
          const providerThread =
            providerRows[0] === undefined
              ? undefined
              : yield* decodeProviderThreadPayload(providerRows[0].payload_json);
          const checkpoint =
            checkpointRows[0] === undefined
              ? undefined
              : yield* decodeCheckpointPayload(checkpointRows[0].payload_json);
          const scope =
            scopeRows[0] === undefined
              ? undefined
              : yield* decodeCheckpointScopePayload(scopeRows[0].payload_json);
          const context: ProjectionCheckpointRollbackContext = {
            thread,
            providerThread,
            checkpoint,
            scope,
            providerSession: undefined,
            targetAttempt: undefined,
            providerTurns: [],
            rolledBackAttemptIds: [],
            runsToRollback: [],
            rootNodes: [],
            staleCheckpoints: [],
          };
          if (
            providerThread === undefined ||
            providerThread.providerSessionId === null ||
            checkpoint === undefined ||
            scope === undefined ||
            checkpoint.scopeId !== scope.id ||
            checkpoint.status === "stale" ||
            providerThread.id !== thread.activeProviderThreadId ||
            providerThread.providerInstanceId !== thread.modelSelection.instanceId
          )
            return context;

          const targetOrdinal = checkpoint.appRunOrdinal ?? 0;
          const [attemptRows, runRows, sessionRows, rolledBackAttempts, staleRows] =
            yield* Effect.all([
              sql`SELECT attempt.attempt_id AS id, attempt.provider_turn_id AS "providerTurnId"
            FROM orchestration_v2_projection_run_attempts AS attempt
            JOIN exodus_runs AS run
              ON attempt.attempt_id = json_extract(run.payload_json, '$.activeAttemptId')
            WHERE run.thread_id = ${threadId} AND run.ordinal = ${targetOrdinal}
              AND run.status != 'rolled_back' AND attempt.thread_id = ${threadId}`,
              sql<PayloadRow>`SELECT payload_json FROM exodus_runs
            WHERE thread_id = ${threadId} AND ordinal > ${targetOrdinal}
              AND status IN ('completed', 'interrupted', 'failed', 'cancelled')
            ORDER BY ordinal ASC`,
              sql<PayloadRow>`SELECT session.payload_json
            FROM orchestration_v2_projection_provider_sessions AS session
            JOIN orchestration_v2_projection_provider_session_bindings AS binding
              ON binding.provider_session_id = session.provider_session_id
            WHERE binding.thread_id = ${threadId}
              AND session.provider_session_id = ${providerThread.providerSessionId}`,
              sql<{ readonly id: RunAttemptId }>`SELECT attempt.attempt_id AS id
            FROM orchestration_v2_projection_run_attempts AS attempt
            JOIN exodus_runs AS run ON run.run_id = attempt.run_id
            WHERE run.thread_id = ${threadId} AND run.status = 'rolled_back'
              AND attempt.thread_id = ${threadId}`,
              sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_checkpoints
            WHERE thread_id = ${threadId} AND status = 'ready'
              AND ((scope_id = ${scope.id} AND app_run_ordinal > ${targetOrdinal})
                -- Repository checkpoints carry no app run ordinal; theirs is the run's ordinal.
                OR (ordinal_within_scope > ${targetOrdinal} AND scope_id IN (
                  SELECT scope_id FROM orchestration_v2_projection_checkpoint_scopes
                  WHERE thread_id = ${threadId} AND kind = 'manual')))
            ORDER BY scope_id = ${scope.id} DESC, scope_id ASC, ordinal_within_scope ASC`,
            ]);
          const targetAttempt = (yield* decodeRollbackTargetAttempts(attemptRows))[0];
          const runsToRollback = yield* decodeRows(decodeRunPayload, threadId)(runRows);
          const [nodeRows, turnRows] = yield* Effect.all([
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_nodes
            WHERE thread_id = ${threadId} AND ${sql.in(
              "node_id",
              runsToRollback.map((run) => run.rootNodeId),
            )}
            ORDER BY node_id ASC`,
            sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_turns
            WHERE thread_id = ${threadId} AND (
              provider_thread_id = ${providerThread.id}
              OR provider_turn_id = ${targetAttempt?.providerTurnId ?? null}
              OR run_attempt_id = ${targetAttempt?.id ?? null})
            ORDER BY provider_thread_id ASC, ordinal ASC`,
          ]);
          return {
            ...context,
            targetAttempt,
            runsToRollback,
            providerSession:
              sessionRows[0] === undefined
                ? undefined
                : yield* decodeProviderSessionPayload(sessionRows[0].payload_json),
            rolledBackAttemptIds: rolledBackAttempts.map(({ id }) => id),
            rootNodes: yield* decodeRows(decodeNodePayload, threadId)(nodeRows),
            providerTurns: yield* decodeRows(decodeProviderTurnPayload, threadId)(turnRows),
            staleCheckpoints: yield* decodeRows(decodeCheckpointPayload, threadId)(staleRows),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getUnreadableThreadIds = Effect.fn("ProjectionStore.getUnreadableThreadIds")(
    function* () {
      const actualThreadIds = new Set<ThreadId>();
      const unreadable = new Set<ThreadId>();
      const forkChildren = new Map<ThreadId, Array<ThreadId>>();
      const tables = checkpointValidationTables(forkChildren);
      const pageSize = 500;
      for (const table of tables) {
        const isTransfer = table.name === "orchestration_v2_projection_context_transfers";
        let afterRowId = 0;
        while (true) {
          const rows = yield* sql<{
            readonly row_id: number;
            readonly entity_id: string;
            readonly thread_id: string | null;
            readonly target_thread_id: string | null;
            readonly payload_json: string;
          }>`
              SELECT rowid AS row_id, ${sql(table.id)} AS entity_id,
                ${sql(isTransfer ? "source_thread_id" : "thread_id")} AS thread_id,
                ${isTransfer ? sql`target_thread_id` : sql`NULL`} AS target_thread_id,
                payload_json
              FROM ${sql(table.name)}
              WHERE rowid > ${afterRowId}
              ORDER BY rowid ASC LIMIT ${pageSize}
            `;
          for (const row of rows) {
            if (table.name === "orchestration_v2_projection_threads") {
              actualThreadIds.add(ThreadId.make(row.entity_id));
            }
            const decoded = yield* Effect.exit(
              Effect.suspend(() => table.decode(row.payload_json, row.entity_id)),
            );
            if (decoded._tag === "Success") continue;
            if (table.name === "orchestration_v2_projection_provider_sessions") {
              const bindings = yield* sql<{ readonly thread_id: string }>`
                  SELECT thread_id FROM orchestration_v2_projection_provider_session_bindings
                  WHERE provider_session_id = ${row.entity_id}
                `;
              for (const binding of bindings) unreadable.add(ThreadId.make(binding.thread_id));
            } else {
              if (row.thread_id !== null) unreadable.add(ThreadId.make(row.thread_id));
              if (row.target_thread_id !== null)
                unreadable.add(ThreadId.make(row.target_thread_id));
            }
            if (table.name === "orchestration_v2_projection_provider_threads") {
              const owners = yield* sql<{ readonly thread_id: string }>`
                  SELECT thread_id FROM orchestration_v2_projection_nodes
                  WHERE node_id = (
                    SELECT owner_node_id FROM orchestration_v2_projection_provider_threads
                    WHERE provider_thread_id = ${row.entity_id}
                  )
                  UNION
                  SELECT thread_id FROM orchestration_v2_projection_subagents
                  WHERE provider_thread_id = ${row.entity_id}
                `;
              for (const owner of owners) unreadable.add(ThreadId.make(owner.thread_id));
            }
          }
          if (rows.length < pageSize) break;
          afterRowId = rows[rows.length - 1]!.row_id;
          yield* Effect.yieldNow;
        }
      }
      const pending = [
        ...unreadable,
        ...[...forkChildren.keys()].filter((sourceId) => !actualThreadIds.has(sourceId)),
      ];
      for (let index = 0; index < pending.length; index += 1) {
        for (const childId of forkChildren.get(pending[index]!) ?? []) {
          if (unreadable.has(childId)) continue;
          unreadable.add(childId);
          pending.push(childId);
        }
      }
      return [...unreadable].filter((threadId) => actualThreadIds.has(threadId)).sort();
    },
    Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })),
  );

  return {
    getCheckpointContext,
    getCheckpointCaptureContext,
    getCheckpointRollbackContext,
    getUnreadableThreadIds,
  };
}

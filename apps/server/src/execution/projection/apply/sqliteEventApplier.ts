import * as Schema from "effect/Schema";
import {
  ExecutionQueuePause,
  applyExecutionThreadVisit,
  type ExecutionAppThread,
  type ExecutionCheckpoint,
  type ExecutionCheckpointScope,
  type ExecutionContextHandoff,
  type ExecutionContextTransfer,
  type ExecutionDomainEvent,
  type ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { NodeId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { applyThreadPullRequestLinkUpdate } from "../../../workspace/source-control/forge/threadPullRequests.ts";
import {
  encodeCheckpointPayload,
  encodeCheckpointScopePayload,
  encodeContextHandoffPayload,
  encodeContextTransferPayload,
  encodeThreadPayload,
  encodeThreadUpdatedAt,
  encodeTurnItemPayload,
  parseEncodedPayload,
  stringField,
} from "../codecs.ts";
import { ProjectionStoreApplyEventError, type ProjectionStoreV2Error } from "../errors.ts";
import * as records from "../../kernel/executionRecords.ts";
import { makeSqliteRunWriter } from "./sqliteRunWriter.ts";

// The provider batch owns the writer, so no other write can change these rows before it commits.
export interface ProviderBatchProjection {
  readonly nodeReads: Map<NodeId, string | undefined>;
  /** Thread `updated_at` bumps, written once by `writeThreadTouches` before the batch commits. */
  readonly threadTouches: Map<ThreadId, string>;
}
export class ProviderBatchProjectionState extends Context.Reference<
  ProviderBatchProjection | undefined
>("@exodus/server/execution/projection/apply/sqliteEventApplier/ProviderBatchProjectionState", {
  defaultValue: () => undefined,
}) {}

export function recordThreadTouch(
  touches: Map<ThreadId, string>,
  threadId: ThreadId,
  updatedAt: string,
) {
  const previous = touches.get(threadId);
  if (previous === undefined || previous < updatedAt) touches.set(threadId, updatedAt);
}

// These events rewrite the thread row from what they read, so a deferred bump must land first.
const threadRowRewrittenBy = (event: ExecutionDomainEvent) =>
  event.type.startsWith("thread.")
    ? event.threadId
    : event.type === "provider-thread.updated"
      ? event.payload.appThreadId
      : null;

const encodeThreadTouches = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

// Runs per projected event or once per batch; the projection or batch commit span traces it.
export const writeThreadTouches = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  touches: ReadonlyMap<ThreadId, string>,
) {
  if (touches.size === 0) return;
  const updates = yield* encodeThreadTouches(Object.fromEntries(touches)).pipe(Effect.orDie);
  yield* sql`
    UPDATE exodus_threads AS thread
    SET payload_json = json_set(thread.payload_json, '$.updatedAt', touch.value)
    FROM json_each(${updates}) AS touch
    WHERE thread.thread_id = touch.key AND thread.updated_at <= touch.value
  `;
});

// Dynamic tool output the client renders inline (HTML, viewed images, delegated
// tasks, messages sent to the user), so its work group never defers. Mirrors the LIKE backfill
// in migration 095, where a tool name counts anywhere after the first toolName. Searching from
// that first one once avoids rescanning the payload for every nested toolName.
const INLINE_WORK_OUTPUT = /htmlRender|"viewedImagePath"|sentMessage/i;
const TOOL_NAME_PREFIX = /"toolName":"/i;
const INLINE_TOOL_NAME = /(?:delegate.task|send.to.user)"/is;

const isInlineWorkOutput = (payloadJson: string) => {
  if (INLINE_WORK_OUTPUT.test(payloadJson)) return true;
  const toolName = TOOL_NAME_PREFIX.exec(payloadJson);
  return (
    toolName !== null &&
    INLINE_TOOL_NAME.test(payloadJson.slice(toolName.index + toolName[0].length))
  );
};

const encodeQueuePause = Schema.encodeEffect(Schema.fromJsonString(ExecutionQueuePause));

const upsertThreadRow = Effect.fn("ProjectionStore.upsertThreadRow")(function* (
  sql: SqlClient.SqlClient,
  thread: ExecutionAppThread,
) {
  const payloadJson = yield* encodeThreadPayload(thread);
  yield* sql`
      INSERT INTO exodus_threads (thread_id, payload_json)
      VALUES (${thread.id}, ${payloadJson})
      ON CONFLICT(thread_id) DO UPDATE SET
        payload_json = CASE
          WHEN json_type(exodus_threads.payload_json, '$.queuePause') IS NOT NULL
          THEN json_set(
            excluded.payload_json,
            '$.queuePause',
            json_extract(exodus_threads.payload_json, '$.queuePause')
          )
          ELSE excluded.payload_json
        END
    `;
});

const applyQueuePause = Effect.fn("ProjectionStore.applyQueuePause")(function* (
  sql: SqlClient.SqlClient,
  event: Extract<ExecutionDomainEvent, { type: "thread.queue-pause-updated" }>,
) {
  const updatedAt = yield* encodeThreadUpdatedAt(event.occurredAt);
  const pause = yield* encodeQueuePause(event.payload);
  yield* sql`
              UPDATE exodus_threads
              SET payload_json = json_set(
                    payload_json, '$.queuePause', json(${pause}),
                    '$.updatedAt', ${updatedAt}
                  )
              WHERE thread_id = ${event.threadId}
            `;
});

const isSubagentThread = Effect.fn("ProjectionStore.isSubagentThread")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const rows = yield* sql`
      SELECT 1 FROM exodus_threads
      WHERE thread_id = ${threadId}
        AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
    `;
  return rows.length > 0;
});

const upsertTurnItemRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  item: ExecutionTurnItem,
) {
  const payloadJson = yield* encodeTurnItemPayload(item);
  yield* sql`
    INSERT INTO exodus_timeline_items (turn_item_id, thread_id, payload_json, inline_work_output)
    VALUES (
      ${item.id}, ${item.threadId}, ${payloadJson},
      ${item.type === "dynamic_tool" && isInlineWorkOutput(payloadJson) ? 1 : 0}
    )
    ON CONFLICT(turn_item_id) DO UPDATE SET
      thread_id = excluded.thread_id,
      payload_json = excluded.payload_json,
      inline_work_output = excluded.inline_work_output
  `;
});

const upsertCheckpointScopeRow = Effect.fn("WorkspaceCheckpoints.writeScope")(function* (
  sql: SqlClient.SqlClient,
  scope: ExecutionCheckpointScope,
) {
  const payload = yield* encodeCheckpointScopePayload(scope);
  yield* sql`
    INSERT INTO exodus_checkpoint_scopes (scope_id, payload_json) VALUES (${scope.id}, ${payload})
    ON CONFLICT(scope_id) DO UPDATE SET payload_json = excluded.payload_json
  `;
});

const upsertCheckpointRow = Effect.fn("WorkspaceCheckpoints.writeCheckpoint")(function* (
  sql: SqlClient.SqlClient,
  checkpoint: ExecutionCheckpoint,
) {
  const payload = yield* encodeCheckpointPayload(checkpoint);
  yield* sql`
    INSERT INTO exodus_checkpoints (checkpoint_id, payload_json) VALUES (${checkpoint.id}, ${payload})
    ON CONFLICT(checkpoint_id) DO UPDATE SET payload_json = excluded.payload_json
  `;
});

const upsertRuntimeEvidence = Effect.fn("HandoffEvidence.upsertRuntimeEvidence")(function* (
  sql: SqlClient.SqlClient,
  evidence: ExecutionContextHandoff | ExecutionContextTransfer,
) {
  const transfer = "sourceThreadId" in evidence;
  const payloadJson = yield* transfer
    ? encodeContextTransferPayload(evidence)
    : encodeContextHandoffPayload(evidence);
  const payload = parseEncodedPayload(payloadJson);
  yield* sql`
    INSERT INTO exodus_handoff_evidence (
      context_handoff_id, thread_id, context_transfer_id, source_thread_id, target_thread_id,
      type, target_run_id, status, updated_at, payload_json
    ) VALUES (
      ${transfer ? null : evidence.id}, ${transfer ? null : evidence.threadId},
      ${transfer ? evidence.id : null}, ${transfer ? evidence.sourceThreadId : null},
      ${transfer ? evidence.targetThreadId : null}, ${transfer ? evidence.type : null},
      ${evidence.targetRunId}, ${evidence.status}, ${stringField(payload, "updatedAt")}, ${payloadJson}
    )
    ON CONFLICT(${sql(transfer ? "context_transfer_id" : "context_handoff_id")})
    DO UPDATE SET
      thread_id = excluded.thread_id,
      source_thread_id = excluded.source_thread_id,
      target_thread_id = excluded.target_thread_id,
      target_run_id = excluded.target_run_id,
      type = excluded.type,
      status = excluded.status,
      updated_at = excluded.updated_at,
      payload_json = excluded.payload_json
  `;
});

type SqliteEventHandlerContext = {
  readonly sql: SqlClient.SqlClient;
  readonly getThread: (
    threadId: ThreadId,
  ) => Effect.Effect<ExecutionAppThread, ProjectionStoreV2Error>;
  readonly writeExecutionEvent: ReturnType<typeof makeSqliteRunWriter>["writeExecutionEvent"];
  readonly batch: ProviderBatchProjection | undefined;
};

type SqliteEventHandlerError = ProjectionStoreV2Error | Schema.SchemaError | SqlError.SqlError;

type SqliteEventHandler<T extends ExecutionDomainEvent["type"]> = (
  ctx: SqliteEventHandlerContext,
  event: Extract<ExecutionDomainEvent, { type: T }>,
) => Effect.Effect<unknown, SqliteEventHandlerError>;

type SqliteEventHandlerTable = {
  readonly [K in ExecutionDomainEvent["type"]]: SqliteEventHandler<K>;
};

const upsertThreadEvent = (
  ctx: SqliteEventHandlerContext,
  event: { readonly payload: ExecutionAppThread },
) => upsertThreadRow(ctx.sql, event.payload);

const writeProviderExecutionEvent = (
  ctx: SqliteEventHandlerContext,
  event: Parameters<ReturnType<typeof makeSqliteRunWriter>["writeExecutionEvent"]>[0],
) => ctx.writeExecutionEvent(event, ctx.batch?.nodeReads);

const upsertRuntimeEvidenceEvent = (
  ctx: SqliteEventHandlerContext,
  event: { readonly payload: ExecutionContextHandoff | ExecutionContextTransfer },
) => upsertRuntimeEvidence(ctx.sql, event.payload);

const sqliteEventHandlers = {
  "thread.created": upsertThreadEvent,
  "thread.archived": upsertThreadEvent,
  "thread.unarchived": upsertThreadEvent,
  "thread.deleted": upsertThreadEvent,
  "thread.settled": upsertThreadEvent,
  "thread.unsettled": upsertThreadEvent,
  "thread.snoozed": upsertThreadEvent,
  "thread.unsnoozed": upsertThreadEvent,
  "thread.auto-settle-set": upsertThreadEvent,
  "thread.pinned": upsertThreadEvent,
  "thread.unpinned": upsertThreadEvent,
  "thread.pin-reordered": upsertThreadEvent,
  "thread.active-reordered": upsertThreadEvent,
  "thread.tags-updated": upsertThreadEvent,
  "thread.visited": upsertThreadEvent,
  "thread.marked-unread": upsertThreadEvent,
  "thread.metadata-updated": upsertThreadEvent,
  "thread.pull-request-synced": upsertThreadEvent,
  "thread.issue-synced": upsertThreadEvent,
  "thread.runtime-mode-updated": upsertThreadEvent,
  "thread.interaction-mode-updated": upsertThreadEvent,
  "thread.model-selection-updated": upsertThreadEvent,
  "thread.provider-switched": upsertThreadEvent,
  "thread.queue-pause-updated": (ctx, event) => applyQueuePause(ctx.sql, event),
  "thread.pull-request-link-updated": Effect.fnUntraced(function* (
    ctx: SqliteEventHandlerContext,
    event: Extract<ExecutionDomainEvent, { type: "thread.pull-request-link-updated" }>,
  ) {
    const thread = yield* ctx.getThread(event.threadId);
    yield* upsertThreadRow(ctx.sql, applyThreadPullRequestLinkUpdate(thread, event.payload));
  }),
  "thread.visit-recorded": Effect.fnUntraced(function* (
    ctx: SqliteEventHandlerContext,
    event: Extract<ExecutionDomainEvent, { type: "thread.visit-recorded" }>,
  ) {
    const thread = yield* ctx.getThread(event.threadId);
    yield* upsertThreadRow(ctx.sql, applyExecutionThreadVisit(thread, event.payload));
  }),
  "run.created": (ctx, event) => records.upsertRun(ctx.sql, event),
  "run.updated": (ctx, event) => records.upsertRun(ctx.sql, event),
  "run.background-work-cancelled": (ctx, event) => records.cancelRunBackgroundWork(ctx.sql, event),
  "run.output-submitted": (ctx, event) => records.submitRunOutput(ctx.sql, event),
  "run-attempt.created": writeProviderExecutionEvent,
  "run-attempt.updated": writeProviderExecutionEvent,
  "node.updated": writeProviderExecutionEvent,
  "subagent.updated": writeProviderExecutionEvent,
  "provider-session.attached": writeProviderExecutionEvent,
  "provider-session.updated": writeProviderExecutionEvent,
  "provider-session.detached": writeProviderExecutionEvent,
  "provider-thread.updated": writeProviderExecutionEvent,
  "provider-turn.updated": writeProviderExecutionEvent,
  "runtime-request.updated": (ctx, event) => records.upsertRuntimeRequest(ctx.sql, event),
  "message.updated": (ctx, event) =>
    records.upsertMessageRow(ctx.sql, event.payload, isSubagentThread(ctx.sql, event.threadId)),
  "turn-item.updated": (ctx, event) => upsertTurnItemRow(ctx.sql, event.payload),
  "checkpoint-scope.created": (ctx, event) => upsertCheckpointScopeRow(ctx.sql, event.payload),
  "checkpoint.captured": (ctx, event) => upsertCheckpointRow(ctx.sql, event.payload),
  "checkpoint.rollback-requested": () => Effect.void,
  "context-handoff.updated": upsertRuntimeEvidenceEvent,
  "context-transfer.created": upsertRuntimeEvidenceEvent,
  "context-transfer.updated": upsertRuntimeEvidenceEvent,
} satisfies SqliteEventHandlerTable;

const dispatchSqliteEvent = (
  ctx: SqliteEventHandlerContext,
  event: ExecutionDomainEvent,
): Effect.Effect<unknown, SqliteEventHandlerError> => {
  if (!Object.hasOwn(sqliteEventHandlers, event.type)) {
    return Effect.fail(
      new ProjectionStoreApplyEventError({
        eventType: String(event.type),
        cause: new Error(`Unhandled execution domain event type: ${String(event.type)}`),
      }),
    );
  }
  const handler = sqliteEventHandlers[event.type] as SqliteEventHandler<typeof event.type>;
  return handler(ctx, event);
};

export function makeSqliteEventApplier(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly getThread: (
    threadId: ThreadId,
  ) => Effect.Effect<ExecutionAppThread, ProjectionStoreV2Error>;
  readonly invalidateThread: (threadId: ThreadId) => void;
}) {
  const { sql, getThread, invalidateThread } = deps;
  const { writeExecutionEvent } = makeSqliteRunWriter(sql);

  const apply: (event: ExecutionDomainEvent) => Effect.Effect<void, ProjectionStoreV2Error> =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(
      function* (event: ExecutionDomainEvent) {
        invalidateThread(event.threadId);
        const batch = yield* ProviderBatchProjectionState;
        const rewrittenThreadId = threadRowRewrittenBy(event);
        const deferredUpdatedAt =
          rewrittenThreadId === null ? undefined : batch?.threadTouches.get(rewrittenThreadId);
        if (batch !== undefined && rewrittenThreadId !== null && deferredUpdatedAt !== undefined) {
          batch.threadTouches.delete(rewrittenThreadId);
          yield* writeThreadTouches(sql, new Map([[rewrittenThreadId, deferredUpdatedAt]]));
        }

        yield* dispatchSqliteEvent({ sql, getThread, writeExecutionEvent, batch }, event);

        if (!event.type.startsWith("thread.")) {
          const updatedAt = yield* encodeThreadUpdatedAt(event.occurredAt);
          if (batch !== undefined)
            recordThreadTouch(batch.threadTouches, event.threadId, updatedAt);
          else yield* writeThreadTouches(sql, new Map([[event.threadId, updatedAt]]));
        }
      },
      (effect, event) =>
        effect.pipe(
          Effect.mapError((cause) =>
            cause._tag === "ProjectionStoreApplyEventError"
              ? cause
              : new ProjectionStoreApplyEventError({
                  eventType: event.type,
                  cause,
                }),
          ),
        ),
    );

  return { apply } as const;
}

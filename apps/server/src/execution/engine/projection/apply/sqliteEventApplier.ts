import * as Schema from "effect/Schema";
import {
  OrchestrationV2QueuePause,
  applyOrchestrationV2ThreadVisit,
  type OrchestrationV2AppThread,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { NodeId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { applyThreadPullRequestLinkUpdate } from "../../../../workspace/source-control/forge/threadPullRequests.ts";
import {
  isSearchEligibleMessage,
  normalizeMessageSearchText,
} from "../../history/messageSearchIndex.ts";
import {
  booleanInt,
  encodeCheckpointPayload,
  encodeCheckpointScopePayload,
  encodeContextHandoffPayload,
  encodeContextTransferPayload,
  encodeMessagePayload,
  encodePayloadTimestamp,
  encodePlanPayload,
  encodeThreadPayload,
  encodeThreadUpdatedAt,
  encodeTurnItemPayload,
  nullableStringField,
  parseEncodedPayload,
  stringField,
} from "../codecs.ts";
import { ProjectionStoreApplyEventError, type ProjectionStoreV2Error } from "../errors.ts";
import { makeSqliteRunWriter } from "./sqliteRunWriter.ts";

// The provider batch owns the writer, so no other write can change these rows before it commits.
export interface ProviderBatchProjection {
  readonly nodeReads: Map<NodeId, string | undefined>;
  /** Thread `updated_at` bumps, written once by `writeThreadTouches` before the batch commits. */
  readonly threadTouches: Map<ThreadId, string>;
}
export class ProviderBatchProjectionState extends Context.Reference<
  ProviderBatchProjection | undefined
>(
  "@exodus/server/execution/engine/projection/apply/sqliteEventApplier/ProviderBatchProjectionState",
  {
    defaultValue: () => undefined,
  },
) {}

export function recordThreadTouch(
  touches: Map<ThreadId, string>,
  threadId: ThreadId,
  updatedAt: string,
) {
  const previous = touches.get(threadId);
  if (previous === undefined || previous < updatedAt) touches.set(threadId, updatedAt);
}

// These events rewrite the thread row from what they read, so a deferred bump must land first.
const threadRowRewrittenBy = (event: OrchestrationV2DomainEvent) =>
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
    UPDATE orchestration_v2_projection_threads AS thread
    SET updated_at = touch.value,
        payload_json = json_set(thread.payload_json, '$.updatedAt', touch.value)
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

const encodeQueuePause = Schema.encodeEffect(Schema.fromJsonString(OrchestrationV2QueuePause));

const upsertThreadRow = Effect.fn("ProjectionStore.upsertThreadRow")(function* (
  sql: SqlClient.SqlClient,
  thread: OrchestrationV2AppThread,
) {
  const payloadJson = yield* encodeThreadPayload(thread);
  const payload = parseEncodedPayload(payloadJson);
  yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id,
        project_id,
        title,
        default_provider,
        provider_instance_id,
        runtime_mode,
        interaction_mode,
        active_provider_thread_id,
        created_at,
        updated_at,
        archived_at,
        deleted_at,
        payload_json
      )
      VALUES (
        ${thread.id},
        ${thread.projectId},
        ${thread.title},
        ${thread.providerInstanceId},
        ${thread.providerInstanceId},
        ${thread.runtimeMode},
        ${thread.interactionMode},
        ${thread.activeProviderThreadId},
        ${stringField(payload, "createdAt")},
        ${stringField(payload, "updatedAt")},
        ${nullableStringField(payload, "archivedAt")},
        ${nullableStringField(payload, "deletedAt")},
        ${payloadJson}
      )
      ON CONFLICT(thread_id)
      DO UPDATE SET
        project_id = excluded.project_id,
        title = excluded.title,
        default_provider = excluded.default_provider,
        provider_instance_id = excluded.provider_instance_id,
        runtime_mode = excluded.runtime_mode,
        interaction_mode = excluded.interaction_mode,
        active_provider_thread_id = excluded.active_provider_thread_id,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        archived_at = excluded.archived_at,
        deleted_at = excluded.deleted_at,
        payload_json = CASE
          WHEN json_type(orchestration_v2_projection_threads.payload_json, '$.queuePause') IS NOT NULL
          THEN json_set(
            excluded.payload_json,
            '$.queuePause',
            json_extract(orchestration_v2_projection_threads.payload_json, '$.queuePause')
          )
          ELSE excluded.payload_json
        END
    `;
});

const applyQueuePause = Effect.fn("ProjectionStore.applyQueuePause")(function* (
  sql: SqlClient.SqlClient,
  event: Extract<OrchestrationV2DomainEvent, { type: "thread.queue-pause-updated" }>,
) {
  const updatedAt = yield* encodeThreadUpdatedAt(event.occurredAt);
  const pause = yield* encodeQueuePause(event.payload);
  yield* sql`
              UPDATE orchestration_v2_projection_threads
              SET updated_at = ${updatedAt},
                  payload_json = json_set(
                    payload_json, '$.queuePause', json(${pause}),
                    '$.updatedAt', ${updatedAt}
                  )
              WHERE thread_id = ${event.threadId}
            `;
});

const resolveMessageSearchText = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  message: OrchestrationV2ConversationMessage,
) {
  if (!isSearchEligibleMessage(message)) return null;
  // Primary-key lookup only when finalizing a search-eligible message, never during streaming deltas.
  const rows = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present
    FROM orchestration_v2_projection_threads
    WHERE thread_id = ${message.threadId}
      AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
    LIMIT 1
  `;
  return normalizeMessageSearchText(message, { isSubagentThread: rows.length > 0 });
});

export function makeSqliteEventApplier(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly getThread: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2AppThread, ProjectionStoreV2Error>;
  readonly invalidateThread: (threadId: ThreadId) => void;
}) {
  const { sql, getThread, invalidateThread } = deps;
  const { writeExecutionEvent } = makeSqliteRunWriter(sql);

  const upsertMessageRow = Effect.fnUntraced(function* (
    message: OrchestrationV2ConversationMessage,
  ) {
    const payloadJson = yield* encodeMessagePayload(message);
    const createdAt = yield* encodePayloadTimestamp(message.createdAt);
    const updatedAt = yield* encodePayloadTimestamp(message.updatedAt);
    const searchText = yield* resolveMessageSearchText(sql, message);
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id,
        thread_id,
        run_id,
        node_id,
        role,
        streaming,
        created_at,
        updated_at,
        payload_json,
        search_text
      )
      VALUES (
        ${message.id},
        ${message.threadId},
        ${message.runId},
        ${message.nodeId},
        ${message.role},
        ${booleanInt(message.streaming)},
        ${createdAt},
        ${updatedAt},
        ${payloadJson},
        ${searchText}
      )
      ON CONFLICT(message_id)
      DO UPDATE SET
        thread_id = excluded.thread_id,
        run_id = excluded.run_id,
        node_id = excluded.node_id,
        role = excluded.role,
        streaming = excluded.streaming,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json,
        search_text = excluded.search_text
    `;
  });

  const upsertPlanRow = Effect.fnUntraced(function* (plan: OrchestrationV2PlanArtifact) {
    const payloadJson = yield* encodePlanPayload(plan);
    yield* sql`
      INSERT INTO orchestration_v2_projection_plans (
        plan_id,
        thread_id,
        run_id,
        node_id,
        kind,
        status,
        payload_json
      )
      VALUES (
        ${plan.id},
        ${plan.threadId},
        ${plan.runId},
        ${plan.nodeId},
        ${plan.kind},
        ${plan.status},
        ${payloadJson}
      )
      ON CONFLICT(plan_id)
      DO UPDATE SET
        thread_id = excluded.thread_id,
        run_id = excluded.run_id,
        node_id = excluded.node_id,
        kind = excluded.kind,
        status = excluded.status,
        payload_json = excluded.payload_json
    `;
  });

  const upsertTurnItemRow = Effect.fnUntraced(function* (item: OrchestrationV2TurnItem) {
    const payloadJson = yield* encodeTurnItemPayload(item);
    const updatedAt = yield* encodePayloadTimestamp(item.updatedAt);
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id,
        thread_id,
        run_id,
        node_id,
        provider_thread_id,
        provider_turn_id,
        parent_item_id,
        ordinal,
        type,
        status,
        updated_at,
        payload_json,
        inline_work_output
      )
      VALUES (
        ${item.id},
        ${item.threadId},
        ${item.runId},
        ${item.nodeId},
        ${item.providerThreadId},
        ${item.providerTurnId},
        ${item.parentItemId},
        ${item.ordinal},
        ${item.type},
        ${item.status},
        ${updatedAt},
        ${payloadJson},
        ${item.type === "dynamic_tool" && isInlineWorkOutput(payloadJson) ? 1 : 0}
      )
      ON CONFLICT(turn_item_id)
      DO UPDATE SET
        thread_id = excluded.thread_id,
        run_id = excluded.run_id,
        node_id = excluded.node_id,
        provider_thread_id = excluded.provider_thread_id,
        provider_turn_id = excluded.provider_turn_id,
        parent_item_id = excluded.parent_item_id,
        ordinal = excluded.ordinal,
        type = excluded.type,
        status = excluded.status,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json,
        inline_work_output = excluded.inline_work_output
    `;
  });

  const upsertCheckpointScopeRow = Effect.fnUntraced(function* (
    scope: OrchestrationV2CheckpointScope,
  ) {
    const payloadJson = yield* encodeCheckpointScopePayload(scope);
    const payload = parseEncodedPayload(payloadJson);
    yield* sql`
      INSERT INTO orchestration_v2_projection_checkpoint_scopes (
        scope_id,
        thread_id,
        run_id,
        node_id,
        provider_thread_id,
        kind,
        ordinal_within_parent,
        advances_app_run_count,
        created_at,
        payload_json
      )
      VALUES (
        ${scope.id},
        ${scope.threadId},
        ${scope.runId},
        ${scope.nodeId},
        ${scope.providerThreadId},
        ${scope.kind},
        ${scope.ordinalWithinParent},
        ${booleanInt(scope.advancesAppRunCount)},
        ${stringField(payload, "createdAt")},
        ${payloadJson}
      )
      ON CONFLICT(scope_id)
      DO UPDATE SET
        thread_id = excluded.thread_id,
        run_id = excluded.run_id,
        node_id = excluded.node_id,
        provider_thread_id = excluded.provider_thread_id,
        kind = excluded.kind,
        ordinal_within_parent = excluded.ordinal_within_parent,
        advances_app_run_count = excluded.advances_app_run_count,
        created_at = excluded.created_at,
        payload_json = excluded.payload_json
    `;
  });

  const upsertCheckpointRow = Effect.fnUntraced(function* (checkpoint: OrchestrationV2Checkpoint) {
    const payloadJson = yield* encodeCheckpointPayload(checkpoint);
    const payload = parseEncodedPayload(payloadJson);
    yield* sql`
      INSERT INTO orchestration_v2_projection_checkpoints (
        checkpoint_id,
        thread_id,
        scope_id,
        run_id,
        node_id,
        ordinal_within_scope,
        app_run_ordinal,
        status,
        captured_at,
        payload_json
      )
      VALUES (
        ${checkpoint.id},
        ${checkpoint.threadId},
        ${checkpoint.scopeId},
        ${checkpoint.runId},
        ${checkpoint.nodeId},
        ${checkpoint.ordinalWithinScope},
        ${checkpoint.appRunOrdinal},
        ${checkpoint.status},
        ${stringField(payload, "capturedAt")},
        ${payloadJson}
      )
      ON CONFLICT(checkpoint_id)
      DO UPDATE SET
        thread_id = excluded.thread_id,
        scope_id = excluded.scope_id,
        run_id = excluded.run_id,
        node_id = excluded.node_id,
        ordinal_within_scope = excluded.ordinal_within_scope,
        app_run_ordinal = excluded.app_run_ordinal,
        status = excluded.status,
        captured_at = excluded.captured_at,
        payload_json = excluded.payload_json
    `;
  });

  const upsertContextHandoffRow = Effect.fnUntraced(function* (
    handoff: OrchestrationV2ContextHandoff,
  ) {
    const payloadJson = yield* encodeContextHandoffPayload(handoff);
    const payload = parseEncodedPayload(payloadJson);
    yield* sql`
      INSERT INTO orchestration_v2_projection_context_handoffs (
        context_handoff_id,
        thread_id,
        target_run_id,
        to_provider_thread_id,
        strategy,
        status,
        updated_at,
        payload_json
      )
      VALUES (
        ${handoff.id},
        ${handoff.threadId},
        ${handoff.targetRunId},
        ${handoff.toProviderThreadId},
        ${handoff.strategy},
        ${handoff.status},
        ${stringField(payload, "updatedAt")},
        ${payloadJson}
      )
      ON CONFLICT(context_handoff_id)
      DO UPDATE SET
        thread_id = excluded.thread_id,
        target_run_id = excluded.target_run_id,
        to_provider_thread_id = excluded.to_provider_thread_id,
        strategy = excluded.strategy,
        status = excluded.status,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json
    `;
  });

  const upsertContextTransferRow = Effect.fnUntraced(function* (
    transfer: OrchestrationV2ContextTransfer,
  ) {
    const payloadJson = yield* encodeContextTransferPayload(transfer);
    const payload = parseEncodedPayload(payloadJson);
    yield* sql`
      INSERT INTO orchestration_v2_projection_context_transfers (
        context_transfer_id,
        source_thread_id,
        target_thread_id,
        target_run_id,
        type,
        status,
        updated_at,
        payload_json
      )
      VALUES (
        ${transfer.id},
        ${transfer.sourceThreadId},
        ${transfer.targetThreadId},
        ${transfer.targetRunId},
        ${transfer.type},
        ${transfer.status},
        ${stringField(payload, "updatedAt")},
        ${payloadJson}
      )
      ON CONFLICT(context_transfer_id)
      DO UPDATE SET
        source_thread_id = excluded.source_thread_id,
        target_thread_id = excluded.target_thread_id,
        target_run_id = excluded.target_run_id,
        type = excluded.type,
        status = excluded.status,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json
    `;
  });

  const apply: (event: OrchestrationV2DomainEvent) => Effect.Effect<void, ProjectionStoreV2Error> =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(
      function* (event: OrchestrationV2DomainEvent) {
        invalidateThread(event.threadId);
        const batch = yield* ProviderBatchProjectionState;
        const rewrittenThreadId = threadRowRewrittenBy(event);
        const deferredUpdatedAt =
          rewrittenThreadId === null ? undefined : batch?.threadTouches.get(rewrittenThreadId);
        if (batch !== undefined && rewrittenThreadId !== null && deferredUpdatedAt !== undefined) {
          batch.threadTouches.delete(rewrittenThreadId);
          yield* writeThreadTouches(sql, new Map([[rewrittenThreadId, deferredUpdatedAt]]));
        }

        switch (event.type) {
          case "thread.queue-pause-updated":
            yield* applyQueuePause(sql, event);
            break;
          case "thread.pull-request-link-updated": {
            const thread = yield* getThread(event.threadId);
            yield* apply({
              ...event,
              type: "thread.pull-request-synced",
              payload: applyThreadPullRequestLinkUpdate(thread, event.payload),
            });
            break;
          }
          case "thread.visit-recorded": {
            const thread = yield* getThread(event.threadId);
            yield* apply({
              ...event,
              type: "thread.visited",
              payload: applyOrchestrationV2ThreadVisit(thread, event.payload),
            });
            break;
          }
          case "thread.created":
          case "thread.archived":
          case "thread.unarchived":
          case "thread.deleted":
          case "thread.settled":
          case "thread.unsettled":
          case "thread.snoozed":
          case "thread.unsnoozed":
          case "thread.auto-settle-set":
          case "thread.pinned":
          case "thread.unpinned":
          case "thread.pin-reordered":
          case "thread.active-reordered":
          case "thread.tags-updated":
          case "thread.visited":
          case "thread.marked-unread":
          case "thread.metadata-updated":
          case "thread.pull-request-synced":
          case "thread.issue-synced":
          case "thread.runtime-mode-updated":
          case "thread.interaction-mode-updated":
          case "thread.model-selection-updated":
          case "thread.provider-switched":
            yield* upsertThreadRow(sql, event.payload);
            break;
          case "run.created":
          case "run.updated":
          case "run.background-work-cancelled":
          case "run.output-submitted":
          case "run-attempt.created":
          case "run-attempt.updated":
          case "node.updated":
          case "subagent.updated":
          case "provider-session.attached":
          case "provider-session.updated":
          case "provider-session.detached":
          case "provider-thread.updated":
          case "provider-turn.updated":
          case "runtime-request.updated":
            yield* writeExecutionEvent(event, batch?.nodeReads);
            break;
          case "message.updated":
            yield* upsertMessageRow(event.payload);
            break;
          case "plan.updated":
            yield* upsertPlanRow(event.payload);
            break;
          case "turn-item.updated":
            yield* upsertTurnItemRow(event.payload);
            break;
          case "checkpoint-scope.created":
            yield* upsertCheckpointScopeRow(event.payload);
            break;
          case "checkpoint.captured":
            yield* upsertCheckpointRow(event.payload);
            break;
          case "checkpoint.rollback-requested":
            break;
          case "context-handoff.updated":
            yield* upsertContextHandoffRow(event.payload);
            break;
          case "context-transfer.created":
          case "context-transfer.updated":
            yield* upsertContextTransferRow(event.payload);
            break;
        }

        if (!event.type.startsWith("thread.")) {
          const updatedAt = yield* encodeThreadUpdatedAt(event.occurredAt);
          if (batch !== undefined)
            recordThreadTouch(batch.threadTouches, event.threadId, updatedAt);
          else yield* writeThreadTouches(sql, new Map([[event.threadId, updatedAt]]));
        }
      },
      (effect, event) =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new ProjectionStoreApplyEventError({
                eventType: event.type,
                cause,
              }),
          ),
        ),
    );

  return { apply } as const;
}

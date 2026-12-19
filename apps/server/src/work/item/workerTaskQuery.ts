import { OrchestrationV2RunJson } from "@exodus/contracts/execution";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import { workerDelegationCommandId } from "../../protocol/command/DispatchEffect.ts";
import type { NodeId, RunId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import { workerRunLineage } from "../../execution/binding/continuation/workerRunLineage.ts";
import { readAttemptAdmissionInTx } from "../attempt/attemptSettlement.ts";
import { WorkReconciler } from "../attempt/workReconciler.ts";
import {
  listWorkDeliveriesForItemInTx,
  readWorkAttemptByDelegatedTaskInTx,
  readWorkItemInTx,
} from "./workStore.ts";

type Credential = Parameters<SourceAuthorization["Service"]["authorizeExecution"]>[0];
const decodeRun = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2RunJson));

export const makeWorkerTaskQuery = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const authorization = yield* SourceAuthorization;
  const reconciler = yield* WorkReconciler;

  const readIdentity = Effect.fn("WorkerTaskQuery.readIdentity")(
    function* (taskId: NodeId, credential: Credential) {
      const attempt = yield* readWorkAttemptByDelegatedTaskInTx(taskId);
      // Absence is the only fallback to the non-product query. A local product
      // identity that fails authorization must never fall through to legacy data.
      if (attempt === undefined || (attempt.targetEnvironmentId ?? "local") !== "local") {
        return { kind: "other" } as const;
      }
      const denied = { kind: "denied" } as const;
      if (
        credential.execution === undefined ||
        (yield* authorization.authorizeExecution(credential)).decision !== "allow"
      )
        return denied;
      const work = yield* readWorkItemInTx(attempt.workItemId);
      if (
        work === undefined ||
        work.currentAttemptId !== attempt.attemptId ||
        work.origin.bindingId !== credential.execution.bindingId ||
        attempt.launchMode !== "parent_run_delegation" ||
        attempt.parentRunId === null ||
        attempt.executionSnapshotId === null
      )
        return denied;
      // The initial Run identifies the delegation by its admitted prompt. Only
      // follow-ups necessarily carry an explicit delegatedTaskId on the Run.
      const commandId = workerDelegationCommandId(attempt.executionSnapshotId);
      if (derive.delegatedTaskNode({ commandId }) !== taskId) return denied;
      const [owned] = yield* sql`
        SELECT 1 FROM exodus_execution_bindings origin
        JOIN exodus_runs parent ON parent.run_id = ${attempt.parentRunId} AND parent.thread_id = origin.thread_id
        JOIN exodus_execution_bindings child ON child.binding_id = ${attempt.bindingId}
          AND child.thread_id = ${attempt.childThreadId} AND child.kind = 'ephemeral_worker'
        JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = ${attempt.executionSnapshotId}
          AND frozen.binding_id = child.binding_id AND frozen.thread_id = child.thread_id
        WHERE origin.binding_id = ${work.origin.bindingId} AND origin.thread_id = ${credential.threadId}
          AND origin.status = 'valid'
          AND origin.conversation_id = ${work.origin.conversationId}
          AND child.bot_id = ${work.responsibleBotId} AND child.project_id IS ${work.projectId}
          AND frozen.binding_generation = child.generation
      `;
      if (owned === undefined) return denied;
      const snapshot = yield* readExecutionSnapshot({ snapshotId: attempt.executionSnapshotId });
      if (snapshot === undefined) return denied;
      const admission = yield* readAttemptAdmissionInTx(attempt);
      if (admission.runId !== null) {
        const [delegation] = yield* sql`
          SELECT 1 FROM exodus_runs WHERE run_id = ${admission.runId}
            AND thread_id = ${attempt.childThreadId}
            AND (json_type(payload_json, '$.delegatedTaskId') IS NULL
              OR json_extract(payload_json, '$.delegatedTaskId') = ${taskId})
        `;
        if (delegation === undefined) return denied;
      }
      const runs =
        admission.runId === null
          ? []
          : yield* sql<{ payload: string; pending: number }>`
        ${workerRunLineage(sql, attempt.childThreadId, { snapshotId: attempt.executionSnapshotId, runId: admission.runId })}
        SELECT run.payload_json AS payload, EXISTS (
          SELECT 1 FROM owned previous
          JOIN exodus_runtime_interactions question ON question.run_id = previous.run_id
            AND question.thread_id = ${attempt.childThreadId}
          WHERE question.kind = 'user_input' AND question.status = 'pending'
            AND (json_extract(question.payload_json, '$.responseCapability.type') = 'message'
              OR (question.run_id = run.run_id AND json_extract(question.payload_json, '$.responseCapability.type') = 'live'))
        ) AS pending FROM owned
        JOIN exodus_runs run ON run.run_id = owned.run_id AND run.thread_id = ${attempt.childThreadId}
        ORDER BY run.ordinal DESC LIMIT 1
      `;
      const run = runs[0] === undefined ? undefined : yield* decodeRun(runs[0].payload);
      const deliveries = yield* listWorkDeliveriesForItemInTx(attempt.workItemId);
      const notice = deliveries.some(
        (delivery) =>
          delivery.attemptId === attempt.attemptId &&
          delivery.targetBindingId === work.origin.bindingId &&
          (delivery.kind === "waiting_notice" || delivery.kind === "cancelled_notice"),
      );
      const published = deliveries.find(
        (delivery) =>
          delivery.attemptId === attempt.attemptId &&
          delivery.targetBindingId === work.origin.bindingId &&
          delivery.kind === "result_published" &&
          delivery.result?.sourceId === attempt.result?.sourceId &&
          delivery.result?.revision === attempt.result?.revision,
      );
      const [result] =
        published?.result == null || admission.runId === null
          ? []
          : yield* sql<{ runId: RunId }>`
        ${workerRunLineage(sql, attempt.childThreadId, { snapshotId: attempt.executionSnapshotId, runId: admission.runId })}
        SELECT message.run_id AS runId FROM exodus_source_refs source
        JOIN exodus_messages message ON source.native_id = message.message_id
          AND source.native_scope_id = message.thread_id
        JOIN owned ON owned.run_id = message.run_id
        WHERE source.source_id = ${published.result.sourceId} AND source.revision = ${published.result.revision}
          AND source.native_kind = 'thread_message' AND message.thread_id = ${attempt.childThreadId}
      `;
      return {
        kind: "worker",
        attempt,
        modelSelection: snapshot.modelSelection,
        run,
        workStatus: work.status,
        hasPendingQuestion: runs[0]?.pending === 1,
        notice,
        resultRunId: result?.runId,
      } as const;
    },
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  const read = Effect.fn("WorkerTaskQuery.read")(
    function* (taskId: NodeId, credential: Credential) {
      let identity = yield* readIdentity(taskId, credential);
      if (identity.kind !== "worker") return identity;
      // observe owns settlement, published-source authorization and the idempotent
      // delivery receipt. Never read assistant messages or write legacy delivery here.
      if (
        identity.resultRunId === undefined &&
        !identity.notice &&
        (identity.hasPendingQuestion ||
          identity.run === undefined ||
          !["completed", "failed", "interrupted", "cancelled"].includes(identity.run.status))
      ) {
        return { ...identity, summary: null };
      }
      const resultRunId = identity.resultRunId ?? identity.run?.id ?? null;
      const summary =
        resultRunId === null && !identity.notice
          ? null
          : yield* reconciler.observe(
              {
                taskId,
                resultRunId,
                credential,
              },
              authorization,
            );
      identity = yield* readIdentity(taskId, credential);
      if (identity.kind !== "worker") return identity;
      return { ...identity, summary };
    },
    Effect.mapError((cause) => new Error("Unable to read product Worker task", { cause })),
  );
  const observePage = (taskId: NodeId, resultRunId: RunId, credential: Credential) =>
    reconciler.observe({ taskId, resultRunId, credential }, authorization);
  return { read, observePage };
});

export type WorkerTaskView = Extract<
  Effect.Success<ReturnType<Effect.Success<typeof makeWorkerTaskQuery>["read"]>>,
  { kind: "worker" }
>;

export class WorkerTaskQuery extends Context.Service<
  WorkerTaskQuery,
  Effect.Success<typeof makeWorkerTaskQuery>
>()("@exodus/server/work/item/workerTaskQuery") {}

export const layer = Layer.effect(WorkerTaskQuery, makeWorkerTaskQuery);

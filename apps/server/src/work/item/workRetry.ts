import {
  BindingId,
  type IsoDateTime,
  ThreadId,
  WorkAttemptId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { ToolId } from "@exodus/contracts/execution";
import {
  LOCAL_TARGET_ENVIRONMENT,
  RetryWorkPayload,
  StartWorkerPayload,
  WorkRetryCommand,
  completionWakeForInitiator,
  hostGrantAllows,
  isRemotePlacement,
  resolveWorkPlacement,
  type WorkAttempt,
  type WorkItem,
} from "@exodus/contracts/work";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import {
  CommandAdmission,
  type PreconditionError,
} from "../../execution/binding/CommandAdmission.ts";
import {
  requireActiveBot,
  requireExpectedVersion,
} from "../../protocol/command/CommandPreconditions.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { workerDispatchId } from "../../access/external-mcp/dispatch.ts";
import { hasExternalMcpGrant } from "../../access/external-mcp/grants.ts";
import { readInternalReceipt } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { readFrozenWorkerPrompt } from "../result/workCompletion.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import { resolveWorkerCeiling } from "../../execution/context/frozenToolAdmission.ts";
import { allowsAutonomousWorkerInTx } from "../../workspace/location/workLocationPolicy.ts";
import {
  admitWorkerAttempt,
  type PreparedWorkerAttempt,
  type WorkerActor,
} from "../attempt/workAdmission.ts";
import { RemoteDispatchCapability, driveRemoteAttempt } from "../remote/remoteWorkerDriver.ts";
import { environmentIsRegistered, readGrants } from "../remote/remoteWorkerAuthorization.ts";
import { appendRetryAttempt } from "./workState.ts";
import {
  listWorkAttemptsForItemInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
  workAttemptChange,
} from "./workStore.ts";

const encodeRemoteAllowedToolIdsJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(ToolId)),
);
const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const internalFault = { _tag: "internal_fault" } as const;

const decodeRetryWorkPayloadSchema = Schema.decodeEffect(RetryWorkPayload);
const decodeRetryPayload = (envelope: CommandEnvelope<typeof WorkRetryCommand>) =>
  decodeRetryWorkPayloadSchema(envelope.payload).pipe(Effect.mapError(() => unavailable));

const isRemoteAttempt = (attempt: WorkAttempt) =>
  isRemotePlacement({
    targetEnvironmentId: attempt.targetEnvironmentId ?? LOCAL_TARGET_ENVIRONMENT,
  });

const isWaitingForGrantApproval = (item: WorkItem) =>
  item.status === "waiting" &&
  (item.waitingReason === "project_grant_approval" || item.waitingReason === "host_grant_approval");

type RetryPreparedState =
  | { readonly kind: "ready"; readonly attempt: PreparedWorkerAttempt }
  | { readonly kind: "grant_required" }
  | { readonly kind: "pending_grant" };

export interface WorkRetryDeps {
  readonly sql: SqlClient.SqlClient;
  readonly admission: CommandAdmission["Service"];
  readonly authorization: SourceAuthorization["Service"];
  readonly resolveReceipt: <K extends typeof WorkRetryCommand>(
    envelope: CommandEnvelope<K>,
  ) => Effect.Effect<CommandReceipt<K> | undefined, CommandError>;
  readonly prepareLocalRetry: (
    payload: StartWorkerPayload,
    actor: WorkerActor,
    workItemId: WorkItemId,
  ) => Effect.Effect<
    Result.Result<RetryPreparedState, PreconditionError | SqlError>,
    PreconditionError,
    Scope.Scope
  >;
}

const persistRemoteRetryAttemptInTx = Effect.fn("WorkRetry.persistRemoteInTx")(function* (input: {
  readonly currentItem: WorkItem;
  readonly expectedVersion: RetryWorkPayload["expectedVersion"];
  readonly targetEnvironmentId: NonNullable<WorkAttempt["targetEnvironmentId"]>;
  readonly remoteProjectId: ReturnType<typeof resolveWorkPlacement>["remoteProjectId"];
  readonly workspaceStrategy: ReturnType<typeof resolveWorkPlacement>["workspaceStrategy"];
  readonly allowedToolIds: ReadonlyArray<ToolId>;
  readonly prompt: string;
}) {
  const {
    currentItem,
    expectedVersion,
    targetEnvironmentId,
    remoteProjectId,
    workspaceStrategy,
    allowedToolIds,
    prompt,
  } = input;
  const now = DateTime.formatIso(yield* DateTime.now) as IsoDateTime;
  const attemptId = WorkAttemptId.make(uuidV4Unsafe());
  const bindingId = BindingId.make(`remote-bind:${attemptId}`);
  const threadId = ThreadId.make(`remote:${attemptId}`);
  const dispatchReceiptKey = `remote-worker:${attemptId}`;
  const wake = completionWakeForInitiator(
    currentItem.origin.initiator.kind === "bot"
      ? "bot"
      : currentItem.origin.initiator.kind === "workflow_step"
        ? "workflow_step"
        : "automation",
  );
  const txSql = yield* SqlClient.SqlClient;
  yield* txSql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at, environment_id
    ) VALUES (
      ${bindingId}, NULL, ${currentItem.responsibleBotId}, 'ephemeral_worker', 1, ${remoteProjectId},
      ${`remote://${targetEnvironmentId}`}, ${threadId}, 'valid', 1, ${now}, ${now},
      ${targetEnvironmentId}
    )
  `;
  const existingAttempts = yield* listWorkAttemptsForItemInTx(currentItem.workItemId);
  const retried = yield* appendRetryAttempt({
    workItem: currentItem,
    existingAttempts,
    expectedVersion: expectedVersion ?? null,
    attemptId,
    bindingId,
    childThreadId: threadId,
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
    workspaceStrategy,
    now,
  });
  const remoteAllowedToolIdsJson = yield* encodeRemoteAllowedToolIdsJson(allowedToolIds);
  const nextAttempt = retried.attempt;
  yield* txSql`
    INSERT INTO exodus_work_attempts (
      attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
      parent_run_id, delegated_task_id, run_id, execution_snapshot_id, phase, terminal_outcome,
      result_source_id, result_source_revision, failure_reason, is_archived_late_result,
      target_environment_id, remote_project_id, workspace_strategy, dispatch_receipt_key,
      remote_run_json, completion_wake, remote_allowed_tool_ids_json, remote_dispatch_prompt,
      version, created_at, updated_at
    ) VALUES (
      ${nextAttempt.attemptId}, ${nextAttempt.workItemId}, ${nextAttempt.attemptOrdinal},
      ${nextAttempt.bindingId}, ${nextAttempt.childThreadId}, ${nextAttempt.launchMode},
      ${nextAttempt.parentRunId}, ${nextAttempt.delegatedTaskId}, ${nextAttempt.runId},
      ${nextAttempt.executionSnapshotId}, ${nextAttempt.phase}, ${nextAttempt.terminalOutcome},
      ${nextAttempt.result?.sourceId ?? null}, ${nextAttempt.result?.revision ?? null},
      ${nextAttempt.failureReason}, ${nextAttempt.isArchivedLateResult ? 1 : 0},
      ${targetEnvironmentId}, ${remoteProjectId}, ${workspaceStrategy},
      ${dispatchReceiptKey}, NULL, ${wake}, ${remoteAllowedToolIdsJson}, ${prompt},
      ${nextAttempt.version}, ${nextAttempt.createdAt}, ${nextAttempt.updatedAt}
    )
  `;
  const [updatedItem] = yield* txSql<{ readonly workItemId: string }>`
    UPDATE exodus_work_items
    SET status = ${retried.workItem.status},
        waiting_reason = NULL,
        rejection_reason = NULL,
        current_attempt_id = ${retried.workItem.currentAttemptId},
        version = ${retried.workItem.version},
        updated_at = ${retried.workItem.updatedAt}
    WHERE work_item_id = ${retried.workItem.workItemId} AND version = ${currentItem.version}
    RETURNING work_item_id AS workItemId
  `;
  if (updatedItem === undefined) return yield* Effect.fail(invalidated);
  const persistedAttempt = yield* readWorkAttemptInTx(attemptId);
  if (persistedAttempt === undefined) return yield* Effect.fail(internalFault);
  return {
    value: {
      workItem: retried.workItem,
      attempt: persistedAttempt,
      workerBindingId: bindingId,
      childThreadId: threadId,
    },
    changes: [
      {
        kind: "upsert" as const,
        entity: { entity: "work_item" as const, value: retried.workItem },
      },
      workAttemptChange(persistedAttempt),
    ],
    effects: [] as const,
  };
});

const admitRemoteRetryAttemptInTx = Effect.fn("WorkRetry.admitRemoteInTx")(function* (input: {
  readonly payload: RetryWorkPayload;
  readonly previousAttemptId: WorkAttempt["attemptId"];
  readonly retryStartPayload: StartWorkerPayload;
  readonly targetEnvironmentId: NonNullable<WorkAttempt["targetEnvironmentId"]>;
  readonly remoteProjectId: ReturnType<typeof resolveWorkPlacement>["remoteProjectId"];
  readonly workspaceStrategy: ReturnType<typeof resolveWorkPlacement>["workspaceStrategy"];
  readonly prompt: string;
}) {
  const {
    payload,
    previousAttemptId,
    retryStartPayload,
    targetEnvironmentId,
    remoteProjectId,
    workspaceStrategy,
    prompt,
  } = input;
  const currentItem = yield* readWorkItemInTx(payload.workItemId);
  if (
    currentItem === undefined ||
    currentItem.currentAttemptId !== previousAttemptId ||
    isWaitingForGrantApproval(currentItem)
  ) {
    return yield* Effect.fail(invalidated);
  }
  yield* requireExpectedVersion(payload.expectedVersion, currentItem.version);
  if (
    currentItem.origin.conversationId === null ||
    !(yield* allowsAutonomousWorkerInTx(currentItem.origin.conversationId))
  ) {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  yield* requireActiveBot(currentItem.responsibleBotId, null);
  if (!(yield* environmentIsRegistered(targetEnvironmentId))) {
    return yield* Effect.fail(invalidated);
  }
  const grants = yield* readGrants(currentItem.responsibleBotId);
  if (
    !hostGrantAllows(
      grants,
      currentItem.responsibleBotId,
      targetEnvironmentId,
      remoteProjectId,
      "dispatch",
    )
  ) {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  const execution = yield* RemoteDispatchCapability;
  if (!execution.allows(targetEnvironmentId)) return yield* Effect.fail(unavailable);
  const { allowedToolIds } = yield* resolveWorkerCeiling(retryStartPayload);
  return yield* persistRemoteRetryAttemptInTx({
    currentItem,
    expectedVersion: payload.expectedVersion,
    targetEnvironmentId,
    remoteProjectId,
    workspaceStrategy,
    allowedToolIds,
    prompt,
  });
});

const retryRemoteWork = Effect.fn("WorkRetry.retryRemote")(function* (
  deps: WorkRetryDeps,
  envelope: CommandEnvelope<typeof WorkRetryCommand>,
  payload: RetryWorkPayload,
  item: WorkItem,
  previous: WorkAttempt,
  placement: ReturnType<typeof resolveWorkPlacement>,
) {
  const { targetEnvironmentId, remoteProjectId, workspaceStrategy } = placement;
  const storedPrompt = yield* deps.sql<{ readonly prompt: string | null }>`
    SELECT COALESCE(
      (SELECT remote_dispatch_prompt FROM exodus_work_attempts WHERE attempt_id = ${previous.attemptId}),
      (SELECT remote_dispatch_prompt FROM exodus_work_attempts
       WHERE work_item_id = ${item.workItemId} AND remote_dispatch_prompt IS NOT NULL
       ORDER BY attempt_ordinal DESC LIMIT 1)
    ) AS prompt
  `.pipe(
    Effect.map((rows) => rows[0]?.prompt ?? undefined),
    Effect.mapError(() => internalFault),
  );
  const prompt = payload.prompt ?? storedPrompt;
  if (!prompt) return yield* Effect.fail(unavailable);
  const retryStartPayload: StartWorkerPayload = {
    origin: item.origin,
    responsibleBotId: item.responsibleBotId,
    projectId: item.projectId,
    targetEnvironmentId,
    remoteProjectId,
    workspaceStrategy,
    title: item.title,
    goal: item.goal,
    completionCondition: item.completionCondition,
    prompt,
    ...(payload.modelSelection === undefined ? {} : { modelSelection: payload.modelSelection }),
    ...(previous.remoteAllowedToolIds === undefined
      ? {}
      : { allowedToolIds: previous.remoteAllowedToolIds }),
  };
  const receipt = yield* deps.admission.admit(
    envelope,
    admitRemoteRetryAttemptInTx({
      payload,
      previousAttemptId: previous.attemptId,
      retryStartPayload,
      targetEnvironmentId,
      remoteProjectId,
      workspaceStrategy,
      prompt,
    }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) })),
  );
  if (receipt.outcome.kind === "success" && isRemoteAttempt(receipt.outcome.value.attempt)) {
    yield* driveRemoteAttempt(receipt.outcome.value.attempt.attemptId).pipe(
      Effect.provideService(SqlClient.SqlClient, deps.sql),
      Effect.catch((cause) =>
        Effect.logWarning("Remote worker retry dispatch will be retried by reconciliation", cause),
      ),
    );
    const events = yield* Effect.serviceOption(OrchestrationEventStore);
    if (Option.isSome(events)) {
      yield* events.value.notifyExodusCommitted;
    }
  }
  return receipt;
});

const retryLocalWork = Effect.fn("WorkRetry.retryLocal")(function* (
  deps: WorkRetryDeps,
  envelope: CommandEnvelope<typeof WorkRetryCommand>,
  payload: RetryWorkPayload,
  item: WorkItem,
  previous: WorkAttempt,
) {
  const frozen =
    previous.executionSnapshotId == null
      ? undefined
      : yield* readExecutionSnapshot({ snapshotId: previous.executionSnapshotId }).pipe(
          Effect.provideService(SqlClient.SqlClient, deps.sql),
          Effect.mapError(() => internalFault),
        );
  if (previous.executionSnapshotId && !frozen) return yield* Effect.fail(invalidated);
  const retryActor: WorkerActor = { kind: "retry", versions: frozen?.managedSkillVersions ?? {} };
  const task = frozen?.externalMcp;
  const modelSelection = payload.modelSelection ?? frozen?.modelSelection;
  const prompt =
    payload.prompt ??
    (yield* readFrozenWorkerPrompt(previous, item, frozen?.workerRequiredArtifacts).pipe(
      Effect.provideService(SqlClient.SqlClient, deps.sql),
      Effect.mapError(() => internalFault),
    ));
  if (!prompt) return yield* Effect.fail(unavailable);
  const retryStartPayload: StartWorkerPayload = {
    origin: item.origin,
    responsibleBotId: item.responsibleBotId,
    projectId: item.projectId,
    title: item.title,
    goal: item.goal,
    completionCondition: item.completionCondition,
    prompt,
    ...(modelSelection === undefined ? {} : { modelSelection }),
    ...(frozen === undefined
      ? {}
      : {
          allowedToolIds: frozen.allowedToolIds,
          allowedSkillIds: frozen.allowedSkillIds,
          ...(task ? { externalMcp: task } : {}),
          ...(frozen.explicitSources === undefined
            ? {}
            : { explicitSources: frozen.explicitSources }),
          ...(frozen.workerRequiredArtifacts === undefined
            ? {}
            : { requiredArtifacts: frozen.workerRequiredArtifacts }),
        }),
  };
  const prepared = yield* deps.prepareLocalRetry(retryStartPayload, retryActor, item.workItemId);
  return yield* deps.admission.admit(
    envelope,
    Effect.gen(function* () {
      if (Result.isFailure(prepared)) return yield* Effect.fail(prepared.failure);
      const currentItem = yield* readWorkItemInTx(payload.workItemId);
      if (
        currentItem === undefined ||
        currentItem.currentAttemptId !== previous.attemptId ||
        (currentItem.status === "waiting" && currentItem.waitingReason === "project_grant_approval")
      ) {
        return yield* Effect.fail(invalidated);
      }
      yield* requireExpectedVersion(payload.expectedVersion, currentItem.version);
      const { responsibleBotId, workItemId, projectId } = currentItem;
      // A claimed action may have succeeded even if its response was lost.
      if (
        task &&
        (currentItem.origin.initiator.kind !== "bot" ||
          currentItem.origin.initiator.botId !== responsibleBotId ||
          (yield* readInternalReceipt(deps.sql, workerDispatchId(responsibleBotId, workItemId))) ||
          !(yield* hasExternalMcpGrant(
            deps.sql,
            responsibleBotId,
            { mode: "delegated", task },
            projectId,
          )))
      ) {
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      }
      return yield* admitWorkerAttempt(
        retryStartPayload,
        retryActor,
        prepared.success.kind === "ready" ? prepared.success.attempt : undefined,
        deps.authorization,
        currentItem,
      );
    }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) })),
  );
}, Effect.scoped);

export const makeRetryWork = (deps: WorkRetryDeps) =>
  Effect.fn("WorkService.retry")(function* (
    envelope: CommandEnvelope<typeof WorkRetryCommand>,
  ): Effect.fn.Return<CommandReceipt<typeof WorkRetryCommand>, CommandError> {
    const replay = yield* deps.resolveReceipt(envelope);
    if (replay !== undefined) return replay;
    const payload = yield* decodeRetryPayload(envelope);
    const item = yield* readWorkItemInTx(payload.workItemId).pipe(
      Effect.provideService(SqlClient.SqlClient, deps.sql),
      Effect.mapError(() => internalFault),
    );
    if (item === undefined || item.currentAttemptId === null || isWaitingForGrantApproval(item)) {
      return yield* Effect.fail(invalidated);
    }
    if (item.origin.conversationId === null) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    const previous = yield* readWorkAttemptInTx(item.currentAttemptId).pipe(
      Effect.provideService(SqlClient.SqlClient, deps.sql),
      Effect.mapError(() => internalFault),
    );
    if (previous === undefined) return yield* Effect.fail(invalidated);
    const placement = resolveWorkPlacement({
      targetEnvironmentId: previous.targetEnvironmentId ?? item.targetEnvironmentId,
      remoteProjectId: previous.remoteProjectId ?? item.remoteProjectId,
      workspaceStrategy: previous.workspaceStrategy ?? item.workspaceStrategy,
    });
    if (isRemotePlacement({ targetEnvironmentId: placement.targetEnvironmentId })) {
      return yield* retryRemoteWork(deps, envelope, payload, item, previous, placement);
    }
    return yield* retryLocalWork(deps, envelope, payload, item, previous);
  });

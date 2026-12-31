import { readAttemptDispatchInTx } from "./attemptDispatch.ts";
import { wakeRemoteReservationSettlementInTx } from "../../execution/usage/workReservations.ts";
import {
  recordTerminalOriginObligationsInTx,
  wakeSettledObservationWorkInTx,
} from "./workTerminalOriginObligation.ts";
import {
  DeliveryId,
  EntityVersion,
  WorkAttemptId,
  WorkItemId,
  type IsoDateTime,
  type NodeId,
  type ProjectId,
  type RunId,
  type ThreadId,
  type BindingId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { ToolId } from "@exodus/contracts/execution";
import type { ExecutionSnapshotId } from "@exodus/contracts/execution";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import {
  resolveWorkPlacement,
  type RemoteRunLocator,
  type WorkAttempt,
  type WorkCompletionWake,
  type WorkDeliveryProjection,
  type WorkItem,
  type WorkAttemptTerminalOutcome,
  type WorkLaunchMode,
  type WorkOrigin,
  type WorkTargetEnvironmentId,
  type WorkWaitingReason,
  type WorkWorkspaceStrategy,
} from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import {
  type WorkStateError,
  appendRetryAttempt,
  attachAttemptRunId,
  cancelWorkItem,
  commitAttemptTerminalOutcome,
  createInitialWorkState,
  createWaitingWorkItemState,
  markAttemptDispatchUnknown,
  markDeliveryUiDelivered,
  markDeliveryUserViewed,
  markWorkItemWaitingUserDecision,
  recordDeliveryParentRunObservation,
  rejectWorkItemForProjectGrant,
  resumeWaitingWorkItemForProjectGrant,
  waitForUnknownDispatch,
  isTerminalWorkItemStatus,
} from "./workState.ts";
import { cancelPendingProjectGrantRequestsForWorkItemInTx } from "../../access/project-grants/projectGrantRequestStore.ts";
import {
  encodeArtifactsJson,
  encodeAudienceJson,
  encodeRemoteRunJson,
  projectWorkAttempt,
} from "./workRowCodec.ts";
import {
  listWorkAttemptsForItemInTx,
  readWorkAttemptInTx,
  readWorkDeliveryInTx,
  readWorkItemInTx,
} from "./workReads.ts";

export {
  listWorkAttemptsForItemInTx,
  listWorkDeliveriesForItemInTx,
  listWorkSnapshotInTx,
  readWorkAttemptByChildThreadInTx,
  readWorkAttemptByDelegatedTaskInTx,
  readWorkAttemptInTx,
  readWorkDeliveryInTx,
  readWorkItemInTx,
} from "./workReads.ts";

export const workItemChange = (value: WorkItem): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "work_item", value },
});

export const workAttemptChange = (value: WorkAttempt): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "work_attempt", value: projectWorkAttempt(value) },
});

const workDeliveryChange = (value: WorkDeliveryProjection): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "work_delivery", value },
});

const resolveNow = (now?: IsoDateTime): Effect.Effect<IsoDateTime> =>
  now === undefined ? Effect.map(DateTime.now, DateTime.formatIso) : Effect.succeed(now);

const requireEntity = <A>(value: A | undefined): Effect.Effect<A, WorkStateError> =>
  value === undefined
    ? Effect.fail({ _tag: "target_invalidated" as const })
    : Effect.succeed(value);

const requireAttemptAndItem = Effect.fnUntraced(function* (attemptId: WorkAttemptId) {
  const attempt = yield* requireEntity(yield* readWorkAttemptInTx(attemptId));
  const workItem = yield* requireEntity(yield* readWorkItemInTx(attempt.workItemId));
  return { attempt, workItem };
});

const RemoteAllowedToolIdsJson = Schema.fromJsonString(Schema.Array(ToolId));
const encodeRemoteAllowedToolIdsJson = Schema.encodeEffect(RemoteAllowedToolIdsJson);

const insertWorkAttemptRow = Effect.fn("ExodusWorkStore.insertAttempt")(function* (
  attempt: WorkAttempt,
) {
  const sql = yield* SqlClient.SqlClient;
  const placement = resolveWorkPlacement(attempt);
  const remoteRunJson =
    attempt.remoteRun === undefined || attempt.remoteRun === null
      ? null
      : yield* encodeRemoteRunJson(attempt.remoteRun);
  const remoteAllowedToolIdsJson =
    attempt.remoteAllowedToolIds === undefined
      ? null
      : yield* encodeRemoteAllowedToolIdsJson(attempt.remoteAllowedToolIds);
  yield* sql`
    INSERT INTO exodus_work_attempts (
      attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
      parent_run_id, delegated_task_id, run_id, execution_snapshot_id, phase, terminal_outcome,
      result_source_id, result_source_revision, failure_reason, is_archived_late_result,
      target_environment_id, remote_project_id, workspace_strategy, dispatch_receipt_key,
      remote_run_json, completion_wake, remote_allowed_tool_ids_json,
      version, created_at, updated_at
    ) VALUES (
      ${attempt.attemptId}, ${attempt.workItemId}, ${attempt.attemptOrdinal}, ${attempt.bindingId},
      ${attempt.childThreadId}, ${attempt.launchMode}, ${attempt.parentRunId},
      ${attempt.delegatedTaskId}, ${attempt.runId}, ${attempt.executionSnapshotId}, ${attempt.phase},
      ${attempt.terminalOutcome}, ${attempt.result?.sourceId ?? null},
      ${attempt.result?.revision ?? null}, ${attempt.failureReason},
      ${attempt.isArchivedLateResult ? 1 : 0}, ${placement.targetEnvironmentId},
      ${placement.remoteProjectId}, ${placement.workspaceStrategy},
      ${attempt.dispatchReceiptKey ?? null}, ${remoteRunJson}, ${attempt.completionWake ?? "origin"},
      ${remoteAllowedToolIdsJson},
      ${attempt.version}, ${attempt.createdAt}, ${attempt.updatedAt}
    )
  `;
});

const insertWorkDeliveryRow = Effect.fn("ExodusWorkStore.insertDelivery")(function* (
  delivery: WorkDeliveryProjection,
) {
  const sql = yield* SqlClient.SqlClient;
  const conflict = delivery.kind === "waiting_notice" ? sql`OR IGNORE` : sql``;
  const [inserted] = yield* sql<{ readonly deliveryId: string }>`
    INSERT ${conflict} INTO exodus_work_deliveries (
      delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id, kind,
      result_source_id, result_source_revision, published_at, ui_delivered_at, user_viewed_at,
      observed_by_run_id, observed_at, version
    ) VALUES (
      ${delivery.deliveryId}, ${delivery.workItemId}, ${delivery.attemptId},
      ${delivery.targetConversationId}, ${delivery.targetBindingId}, ${delivery.kind},
      ${delivery.result?.sourceId ?? null}, ${delivery.result?.revision ?? null},
      ${delivery.publishedAt}, ${delivery.uiDeliveredAt}, ${delivery.userViewedAt},
      ${delivery.observedByRunId}, ${delivery.observedAt}, ${delivery.version}
    ) RETURNING delivery_id AS deliveryId
  `;
  return inserted !== undefined;
});

const updateWorkItemRow = Effect.fn("ExodusWorkStore.updateWorkItem")(function* (
  workItem: WorkItem,
  expectedVersion: EntityVersion,
) {
  const sql = yield* SqlClient.SqlClient;
  const artifactsJson = yield* encodeArtifactsJson(workItem.artifacts).pipe(Effect.orDie);
  const waitingReason = workItem.status === "waiting" ? workItem.waitingReason : null;
  const rejectionReason =
    workItem.status === "rejected" ? (workItem.rejectionReason ?? null) : null;
  const [updated] = yield* sql<{ readonly workItemId: string }>`
    UPDATE exodus_work_items
    SET status = ${workItem.status}, waiting_reason = ${waitingReason},
        rejection_reason = ${rejectionReason},
        current_attempt_id = ${workItem.currentAttemptId},
        result_source_id = ${workItem.result?.sourceId ?? null},
        result_source_revision = ${workItem.result?.revision ?? null},
        artifacts_json = ${artifactsJson}, version = ${workItem.version}, updated_at = ${workItem.updatedAt}
    WHERE work_item_id = ${workItem.workItemId} AND version = ${expectedVersion}
    RETURNING work_item_id AS workItemId
  `;
  yield* requireEntity(updated);
  if (workItem.origin.initiator.kind === "automation" && isTerminalWorkItemStatus(workItem.status))
    yield* wakeSettledObservationWorkInTx(workItem.workItemId);
});

const updateWorkAttemptRow = Effect.fn("ExodusWorkStore.updateAttempt")(function* (
  attempt: WorkAttempt,
  expectedVersion: EntityVersion,
) {
  const sql = yield* SqlClient.SqlClient;
  const remoteRunJson =
    attempt.remoteRun === undefined || attempt.remoteRun === null
      ? null
      : yield* encodeRemoteRunJson(attempt.remoteRun);
  const remoteAllowedToolIdsJson =
    attempt.remoteAllowedToolIds === undefined
      ? null
      : yield* encodeRemoteAllowedToolIdsJson(attempt.remoteAllowedToolIds);
  const [updated] = yield* sql<{ readonly attemptId: string }>`
    UPDATE exodus_work_attempts
    SET run_id = ${attempt.runId}, delegated_task_id = ${attempt.delegatedTaskId},
        execution_snapshot_id = ${attempt.executionSnapshotId},
        phase = ${attempt.phase}, terminal_outcome = ${attempt.terminalOutcome},
        result_source_id = ${attempt.result?.sourceId ?? null},
        result_source_revision = ${attempt.result?.revision ?? null},
        failure_reason = ${attempt.failureReason},
        is_archived_late_result = ${attempt.isArchivedLateResult ? 1 : 0},
        remote_run_json = ${remoteRunJson},
        remote_allowed_tool_ids_json = ${remoteAllowedToolIdsJson},
        version = ${attempt.version}, updated_at = ${attempt.updatedAt}
    WHERE attempt_id = ${attempt.attemptId} AND version = ${expectedVersion}
    RETURNING attempt_id AS attemptId
  `;
  yield* requireEntity(updated);
  if (attempt.phase === "result_committed" && attempt.terminalOutcome !== "unknown")
    yield* wakeSettledObservationWorkInTx(attempt.workItemId);
});

const persistDeliveryUpdateInTx = Effect.fn("ExodusWorkStore.persistDeliveryUpdate")(function* (
  delivery: WorkDeliveryProjection,
  expectedVersion: EntityVersion,
) {
  const sql = yield* SqlClient.SqlClient;
  const [updated] = yield* sql<{ readonly deliveryId: string }>`
    UPDATE exodus_work_deliveries
    SET ui_delivered_at = ${delivery.uiDeliveredAt}, user_viewed_at = ${delivery.userViewedAt},
        observed_by_run_id = ${delivery.observedByRunId}, observed_at = ${delivery.observedAt},
        version = ${delivery.version}
    WHERE delivery_id = ${delivery.deliveryId} AND version = ${expectedVersion}
    RETURNING delivery_id AS deliveryId
  `;
  yield* requireEntity(updated);
});

const insertWorkItemRow = Effect.fn("ExodusWorkStore.insertWorkItem")(function* (
  workItem: WorkItem,
  initialCurrentAttemptId: WorkAttemptId | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const audienceJson = yield* encodeAudienceJson(workItem.origin.audience).pipe(Effect.orDie);
  const artifactsJson = yield* encodeArtifactsJson(workItem.artifacts).pipe(Effect.orDie);
  const { initiator } = workItem.origin;
  const waitingReason = workItem.status === "waiting" ? workItem.waitingReason : null;
  const rejectionReason =
    workItem.status === "rejected" ? (workItem.rejectionReason ?? null) : null;
  const placement = resolveWorkPlacement(workItem);
  yield* sql`
    INSERT INTO exodus_work_items (
      work_item_id, title, goal, completion_condition, origin_conversation_id,
      origin_binding_id, origin_message_id, origin_initiator_kind, origin_initiator_bot_id,
      origin_delivery_id, workflow_run_id, workflow_step_name,
      origin_audience_json, responsible_bot_id, project_id, target_environment_id,
      remote_project_id, workspace_strategy, status, waiting_reason,
      rejection_reason, causal_root_id, causal_depth,
      current_attempt_id, result_source_id, result_source_revision, artifacts_json,
      version, created_at, updated_at
    ) VALUES (
      ${workItem.workItemId}, ${workItem.title}, ${workItem.goal},
      ${workItem.completionCondition}, ${workItem.origin.conversationId},
      ${workItem.origin.bindingId}, ${workItem.origin.messageId},
      ${initiator.kind}, ${initiator.kind === "bot" ? initiator.botId : null},
      ${initiator.kind === "automation" ? initiator.deliveryId : null},
      ${initiator.kind === "workflow_step" ? initiator.runId : null},
      ${initiator.kind === "workflow_step" ? initiator.stepName : null}, ${audienceJson},
      ${workItem.responsibleBotId}, ${workItem.projectId}, ${placement.targetEnvironmentId},
      ${placement.remoteProjectId}, ${placement.workspaceStrategy}, ${workItem.status},
      ${waitingReason}, ${rejectionReason}, ${workItem.causalRootId ?? null}, ${workItem.causalDepth ?? 0},
      ${initialCurrentAttemptId}, NULL, NULL, ${artifactsJson},
      ${workItem.version}, ${workItem.createdAt}, ${workItem.updatedAt}
    )
  `;
});

interface WorkItemCreateInput {
  readonly workItemId?: WorkItemId;
  readonly title?: string | null;
  readonly goal: string;
  readonly completionCondition: string;
  readonly origin: WorkOrigin;
  readonly responsibleBotId: BotId;
  readonly projectId: ProjectId | null;
  readonly causalRootId?: string | null;
  readonly causalDepth?: number;
  readonly targetEnvironmentId?: WorkTargetEnvironmentId;
  readonly remoteProjectId?: ProjectId | null;
  readonly workspaceStrategy?: WorkWorkspaceStrategy;
  readonly now?: IsoDateTime;
}

interface WorkAttemptCreateInput {
  readonly attemptId?: WorkAttemptId;
  readonly bindingId: BindingId;
  readonly childThreadId: ThreadId;
  readonly launchMode: WorkLaunchMode;
  readonly parentRunId: RunId | null;
  readonly delegatedTaskId: NodeId | null;
  readonly executionSnapshotId?: ExecutionSnapshotId | null;
  readonly targetEnvironmentId?: WorkTargetEnvironmentId;
  readonly remoteProjectId?: ProjectId | null;
  readonly workspaceStrategy?: WorkWorkspaceStrategy;
  readonly dispatchReceiptKey?: string | null;
  readonly remoteRun?: RemoteRunLocator | null;
  readonly remoteAllowedToolIds?: ReadonlyArray<ToolId>;
  readonly completionWake?: WorkCompletionWake;
  readonly now?: IsoDateTime;
}

export const createWorkItemWithInitialAttemptInTx = Effect.fn("ExodusWorkStore.createWithAttempt")(
  function* (input: WorkItemCreateInput & WorkAttemptCreateInput) {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* resolveNow(input.now);
    const workItemId = input.workItemId ?? WorkItemId.make(uuidV4Unsafe());
    const attemptId = input.attemptId ?? WorkAttemptId.make(uuidV4Unsafe());
    const { workItem, attempt } = yield* createInitialWorkState({
      ...input,
      workItemId,
      attemptId,
      now,
    });

    yield* sql.withTransaction(
      Effect.gen(function* () {
        // Insert with NULL current_attempt_id first so non-deferred callers also satisfy the FK.
        yield* insertWorkItemRow(workItem, null);
        yield* insertWorkAttemptRow(attempt);
        yield* sql`UPDATE exodus_work_items SET current_attempt_id = ${attempt.attemptId} WHERE work_item_id = ${workItem.workItemId}`;
      }),
    );

    const changes: ReadonlyArray<DomainProjectionChange> = [
      workItemChange(workItem),
      workAttemptChange(attempt),
    ];
    return { workItem, attempt, changes };
  },
);

export const createWaitingWorkItemForProjectGrantInTx = Effect.fn(
  "ExodusWorkStore.createWaitingForProjectGrant",
)(function* (input: WorkItemCreateInput) {
  return yield* createWaitingWorkItemInTx({ ...input, waitingReason: "project_grant_approval" });
});

export const createWaitingWorkItemInTx = Effect.fn("ExodusWorkStore.createWaiting")(function* (
  input: WorkItemCreateInput & { readonly waitingReason: WorkWaitingReason },
) {
  const now = yield* resolveNow(input.now);
  const workItemId = input.workItemId ?? WorkItemId.make(uuidV4Unsafe());
  const workItem = createWaitingWorkItemState({
    ...input,
    workItemId,
    waitingReason: input.waitingReason,
    now,
  });
  yield* insertWorkItemRow(workItem, null);
  return { workItem, changes: [workItemChange(workItem)] as const };
});

export const resumeWaitingWorkItemWithInitialAttemptInTx = Effect.fn(
  "ExodusWorkStore.resumeWaitingWithInitialAttempt",
)(function* (
  input: WorkAttemptCreateInput & {
    readonly workItemId: WorkItemId;
    readonly waitingReason?: WorkWaitingReason;
  },
) {
  const existing = yield* requireEntity(yield* readWorkItemInTx(input.workItemId));
  const existingAttempts = yield* listWorkAttemptsForItemInTx(input.workItemId);
  const now = yield* resolveNow(input.now);
  const attemptId = input.attemptId ?? WorkAttemptId.make(uuidV4Unsafe());
  const next = yield* resumeWaitingWorkItemForProjectGrant({
    ...input,
    workItem: existing,
    existingAttempts,
    attemptId,
    now,
  });
  yield* insertWorkAttemptRow(next.attempt);
  yield* updateWorkItemRow(next.workItem, existing.version);
  return {
    ...next,
    changes: [workItemChange(next.workItem), workAttemptChange(next.attempt)] as const,
  };
});

export const rejectWorkItemForProjectGrantInTx = Effect.fn("ExodusWorkStore.rejectForProjectGrant")(
  function* (input: {
    readonly workItemId: WorkItemId;
    readonly reason?: string | null;
    readonly now?: IsoDateTime;
  }) {
    const existing = yield* requireEntity(yield* readWorkItemInTx(input.workItemId));
    const now = yield* resolveNow(input.now);
    const { workItem } = yield* rejectWorkItemForProjectGrant({
      workItem: existing,
      reason: input.reason ?? null,
      now,
    });
    yield* updateWorkItemRow(workItem, existing.version);
    return { workItem, changes: [workItemChange(workItem)] as const };
  },
);

export const markAttemptDispatchUnknownInTx = Effect.fn("ExodusWorkStore.markDispatchUnknown")(
  function* (input: {
    readonly attemptId: WorkAttemptId;
    readonly now?: IsoDateTime;
    readonly wait?: boolean;
  }) {
    const existing = yield* requireEntity(yield* readWorkAttemptInTx(input.attemptId));
    const now = yield* resolveNow(input.now);
    const { attempt, changed } = yield* markAttemptDispatchUnknown(existing, now);
    if (changed) yield* updateWorkAttemptRow(attempt, existing.version);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO exodus_work_origin_confirmations (attempt_id, kind, owed_at) VALUES (${input.attemptId}, 'unconfirmed', ${now}) ON CONFLICT (attempt_id) DO NOTHING`;
    const changes: DomainProjectionChange[] = changed ? [workAttemptChange(attempt)] : [];
    if (input.wait === true) {
      const work = yield* requireEntity(yield* readWorkItemInTx(existing.workItemId));
      const held = waitForUnknownDispatch(
        work,
        existing.attemptId,
        now,
        DeliveryId.make(uuidV4Unsafe()),
      );
      if (held.delivery !== null) {
        yield* updateWorkItemRow(held.workItem, work.version);
        yield* insertWorkDeliveryRow(held.delivery);
        changes.push(workItemChange(held.workItem), workDeliveryChange(held.delivery));
      }
    }
    return { attempt, changed, changes };
  },
);
export const attachAttemptRunIdInTx = Effect.fn("ExodusWorkStore.attachRunId")(function* (input: {
  readonly attemptId: WorkAttemptId;
  readonly runId: RunId;
  readonly delegatedTaskId?: NodeId;
  readonly executionSnapshotId?: ExecutionSnapshotId | null;
  readonly now?: IsoDateTime;
}) {
  const { attempt: existingAttempt, workItem: existingWorkItem } = yield* requireAttemptAndItem(
    input.attemptId,
  );
  const now = yield* resolveNow(input.now);
  const transition = yield* attachAttemptRunId({
    workItem: existingWorkItem,
    attempt: existingAttempt,
    runId: input.runId,
    ...(input.delegatedTaskId === undefined ? {} : { delegatedTaskId: input.delegatedTaskId }),
    ...(input.executionSnapshotId === undefined
      ? {}
      : { executionSnapshotId: input.executionSnapshotId }),
    now,
  });

  if (transition.attemptChanged)
    yield* updateWorkAttemptRow(transition.attempt, existingAttempt.version);
  if (transition.workItemChanged)
    yield* updateWorkItemRow(transition.workItem, existingWorkItem.version);
  const changes: ReadonlyArray<DomainProjectionChange> = [
    ...(transition.attemptChanged ? [workAttemptChange(transition.attempt)] : []),
    ...(transition.workItemChanged ? [workItemChange(transition.workItem)] : []),
  ];
  return { ...transition, changes };
});

export const recordAttemptTerminalInTx = Effect.fn("ExodusWorkStore.recordAttemptTerminal")(
  function* (input: {
    readonly attemptId: WorkAttemptId;
    readonly outcome: WorkAttemptTerminalOutcome;
    readonly result: SourceRevisionRef | null;
    readonly artifacts?: ReadonlyArray<SourceRevisionRef>;
    readonly failureReason?: string | null;
    readonly deliveryId?: DeliveryId;
    readonly now?: IsoDateTime;
  }) {
    const { attempt: existingAttempt, workItem: existingWorkItem } = yield* requireAttemptAndItem(
      input.attemptId,
    );
    const otherAttempts = yield* listWorkAttemptsForItemInTx(existingWorkItem.workItemId);
    const now = yield* resolveNow(input.now);
    const deliveryId = input.deliveryId ?? DeliveryId.make(uuidV4Unsafe());
    const transition = yield* commitAttemptTerminalOutcome({
      workItem: existingWorkItem,
      attempt: existingAttempt,
      otherAttempts,
      outcome: input.outcome,
      result: input.result,
      ...(input.artifacts === undefined ? {} : { artifacts: input.artifacts }),
      ...(input.failureReason === undefined ? {} : { failureReason: input.failureReason }),
      deliveryId,
      now,
    });

    yield* updateWorkAttemptRow(transition.attempt, existingAttempt.version);
    if (transition.workItemChanged)
      yield* updateWorkItemRow(transition.workItem, existingWorkItem.version);
    const delivery = transition.delivery;
    const insertedDelivery = delivery !== null && (yield* insertWorkDeliveryRow(delivery));
    const changes: ReadonlyArray<DomainProjectionChange> = [
      workAttemptChange(transition.attempt),
      ...(transition.workItemChanged ? [workItemChange(transition.workItem)] : []),
      ...(delivery !== null && insertedDelivery ? [workDeliveryChange(delivery)] : []),
    ];
    yield* recordTerminalOriginObligationsInTx({ attemptId: input.attemptId }, now);
    return { ...transition, changes };
  },
);

export const markWorkItemWaitingUserDecisionInTx = Effect.fn("ExodusWorkStore.waitUserDecision")(
  function* (input: {
    readonly workItemId: WorkItemId;
    readonly expectedVersion?: EntityVersion | null;
    readonly pending?: boolean;
    readonly now?: IsoDateTime;
  }) {
    const existing = yield* requireEntity(yield* readWorkItemInTx(input.workItemId));
    const now = yield* resolveNow(input.now);
    const { workItem, changed } = yield* markWorkItemWaitingUserDecision({
      workItem: existing,
      expectedVersion: input.expectedVersion ?? null,
      ...(input.pending === undefined ? {} : { pending: input.pending }),
      now,
    });
    if (changed) yield* updateWorkItemRow(workItem, existing.version);
    const changes: ReadonlyArray<DomainProjectionChange> = changed
      ? [workItemChange(workItem)]
      : [];
    return { workItem, changed, changes };
  },
);

export const settleUnstartedCancellationInTx = Effect.fn(
  "ExodusWorkStore.settleUnstartedCancellation",
)(function* (attemptId: WorkAttemptId, now: IsoDateTime) {
  const { attempt, workItem } = yield* requireAttemptAndItem(attemptId);
  if (
    workItem.status !== "cancelled" ||
    attempt.runId !== null ||
    attempt.phase === "result_committed"
  ) {
    return null;
  }
  const sql = yield* SqlClient.SqlClient;
  const [started] = yield* sql`
    SELECT 1 FROM exodus_execution_snapshots
    WHERE snapshot_id = ${attempt.executionSnapshotId} AND run_id IS NOT NULL
  `;
  if (started !== undefined) return null;
  const dispatch = yield* readAttemptDispatchInTx(attempt);
  if (dispatch?.mayHaveStarted || (attempt.phase !== "accepted" && !dispatch?.rejected))
    return null;
  const settled: WorkAttempt = {
    ...attempt,
    phase: "result_committed",
    terminalOutcome: "cancelled",
    version: EntityVersion.make(attempt.version + 1),
    updatedAt: now,
  };
  yield* updateWorkAttemptRow(settled, attempt.version);
  yield* wakeRemoteReservationSettlementInTx(attempt.targetEnvironmentId);
  yield* recordTerminalOriginObligationsInTx({ attemptId }, now);
  return settled;
});

export const cancelWorkItemInTx = Effect.fn("ExodusWorkStore.cancelWorkItem")(function* (input: {
  readonly workItemId: WorkItemId;
  readonly expectedVersion: EntityVersion | null;
  readonly deliveryId?: DeliveryId | null;
  readonly now?: IsoDateTime;
}) {
  const existing = yield* requireEntity(yield* readWorkItemInTx(input.workItemId));
  const currentAttempt =
    existing.currentAttemptId === null
      ? null
      : ((yield* readWorkAttemptInTx(existing.currentAttemptId)) ?? null);
  const now = yield* resolveNow(input.now);
  const deliveryId =
    input.deliveryId === undefined
      ? currentAttempt === null
        ? null
        : DeliveryId.make(uuidV4Unsafe())
      : input.deliveryId;

  const cancelled = yield* cancelWorkItem({
    workItem: existing,
    currentAttempt,
    expectedVersion: input.expectedVersion,
    deliveryId,
    now,
  });

  yield* updateWorkItemRow(cancelled.workItem, existing.version);
  if (currentAttempt?.phase === "result_committed") {
    yield* recordTerminalOriginObligationsInTx({ attemptId: currentAttempt.attemptId }, now);
  }
  const cancelledGrantRequests = yield* cancelPendingProjectGrantRequestsForWorkItemInTx(
    existing.workItemId,
    "WorkItem cancelled by user",
    now,
  );
  const attempts = yield* listWorkAttemptsForItemInTx(existing.workItemId);
  const stopped = yield* Effect.forEach(
    attempts.filter((attempt) => attempt.runId === null && attempt.phase !== "result_committed"),
    (attempt) => settleUnstartedCancellationInTx(attempt.attemptId, now),
  );
  const unstartedAttempts = stopped.filter((attempt) => attempt !== null);
  if (cancelled.delivery !== null) yield* insertWorkDeliveryRow(cancelled.delivery);
  const changes: ReadonlyArray<DomainProjectionChange> = [
    workItemChange(cancelled.workItem),
    ...cancelledGrantRequests.changes,
    ...unstartedAttempts.map(workAttemptChange),
    ...(cancelled.delivery === null ? [] : [workDeliveryChange(cancelled.delivery)]),
  ];
  return {
    ...cancelled,
    cancelledAttempt:
      unstartedAttempts.find((attempt) => attempt.attemptId === existing.currentAttemptId) ??
      cancelled.cancelledAttempt,
    unstartedAttempts,
    changes,
  };
});

export const appendRetryAttemptInTx = Effect.fn("ExodusWorkStore.appendRetryAttempt")(function* (
  input: WorkAttemptCreateInput & {
    readonly workItemId: WorkItemId;
    readonly expectedVersion: EntityVersion | null;
  },
) {
  const existing = yield* requireEntity(yield* readWorkItemInTx(input.workItemId));
  const existingAttempts = yield* listWorkAttemptsForItemInTx(input.workItemId);
  const now = yield* resolveNow(input.now);
  const attemptId = input.attemptId ?? WorkAttemptId.make(uuidV4Unsafe());
  const next = yield* appendRetryAttempt({
    ...input,
    workItem: existing,
    existingAttempts,
    attemptId,
    now,
  });

  yield* insertWorkAttemptRow(next.attempt);
  yield* updateWorkItemRow(next.workItem, existing.version);
  const changes: ReadonlyArray<DomainProjectionChange> = [
    workItemChange(next.workItem),
    workAttemptChange(next.attempt),
  ];
  return { ...next, changes };
});

const applyDeliveryUpdateInTx = Effect.fnUntraced(function* (
  deliveryId: DeliveryId,
  timestamp: IsoDateTime | undefined,
  transition: (
    existing: WorkDeliveryProjection,
    now: IsoDateTime,
  ) => Effect.Effect<
    { readonly delivery: WorkDeliveryProjection; readonly changed: boolean },
    WorkStateError
  >,
) {
  const existing = yield* requireEntity(yield* readWorkDeliveryInTx(deliveryId));
  const now = yield* resolveNow(timestamp);
  const { delivery, changed } = yield* transition(existing, now);
  if (changed) yield* persistDeliveryUpdateInTx(delivery, existing.version);
  const changes: ReadonlyArray<DomainProjectionChange> = changed
    ? [workDeliveryChange(delivery)]
    : [];
  return { delivery, changed, changes };
});

interface DeliveryCommandInput {
  readonly deliveryId: DeliveryId;
  readonly expectedVersion?: EntityVersion | null;
}

export const markDeliveryUiDeliveredInTx = Effect.fn("ExodusWorkStore.markUiDelivered")(function* (
  input: DeliveryCommandInput & { readonly deliveredAt?: IsoDateTime },
) {
  return yield* applyDeliveryUpdateInTx(
    input.deliveryId,
    input.deliveredAt,
    (existing, deliveredAt) =>
      markDeliveryUiDelivered(existing, {
        expectedVersion: input.expectedVersion ?? null,
        deliveredAt,
      }),
  );
});

export const markDeliveryUserViewedInTx = Effect.fn("ExodusWorkStore.markUserViewed")(function* (
  input: DeliveryCommandInput & { readonly viewedAt?: IsoDateTime },
) {
  return yield* applyDeliveryUpdateInTx(input.deliveryId, input.viewedAt, (existing, viewedAt) =>
    markDeliveryUserViewed(existing, { expectedVersion: input.expectedVersion ?? null, viewedAt }),
  );
});

export const recordDeliveryObservedByRunInTx = Effect.fn("ExodusWorkStore.recordObservedByRun")(
  function* (
    input: DeliveryCommandInput & { readonly runId: RunId; readonly observedAt?: IsoDateTime },
  ) {
    return yield* applyDeliveryUpdateInTx(
      input.deliveryId,
      input.observedAt,
      (existing, observedAt) =>
        recordDeliveryParentRunObservation(existing, {
          expectedVersion: input.expectedVersion ?? null,
          runId: input.runId,
          observedAt,
        }),
    );
  },
);

type CancelUnstartedBotEffects = (
  sql: SqlClient.SqlClient,
  botId: BotId,
  now: IsoDateTime,
) => Effect.Effect<void, SqlError>;

export const cancelBotDeletionWorkInTx = Effect.fn("ExodusWorkStore.cancelDeletionWork")(function* (
  botId: BotId,
  now: IsoDateTime,
  cancelUnstartedEffectsInTx: CancelUnstartedBotEffects,
) {
  const sql = yield* SqlClient.SqlClient;
  const items = yield* sql<{ workItemId: WorkItemId }>`
      UPDATE exodus_work_items
      SET status = 'cancelled', waiting_reason = NULL, updated_at = ${now}, version = version + 1
      WHERE responsible_bot_id = ${botId} AND status IN ('open', 'running', 'waiting')
      RETURNING work_item_id AS workItemId
    `;
  yield* cancelUnstartedEffectsInTx(sql, botId, now);
  const changes: Array<DomainProjectionChange> = [];
  for (const { workItemId } of items) {
    const item = yield* readWorkItemInTx(workItemId).pipe(
      Effect.catchIf((error) => error._tag !== "SqlError", Effect.die),
    );
    if (item === undefined) return yield* Effect.die("Cancelled WorkItem is missing");
    if (item.currentAttemptId !== null) {
      yield* recordTerminalOriginObligationsInTx({ attemptId: item.currentAttemptId }, now);
    }
    changes.push({ kind: "upsert", entity: { entity: "work_item", value: item } });
    const cancelledGrants = yield* cancelPendingProjectGrantRequestsForWorkItemInTx(
      workItemId,
      "Bot deleted",
      now,
    );
    changes.push(...cancelledGrants.changes);
  }
  const attempts = yield* sql<{ attemptId: WorkAttemptId; possiblyStarted: 0 | 1 }>`
      SELECT attempt.attempt_id AS attemptId, (
        EXISTS (
          SELECT 1 FROM exodus_execution_snapshots snapshot
          WHERE snapshot.snapshot_id = attempt.execution_snapshot_id AND snapshot.run_id IS NOT NULL
        ) OR EXISTS (
          SELECT 1 FROM exodus_effect_outbox effect
          WHERE effect.thread_id = attempt.child_thread_id AND effect.effect_type = 'exodus.native.dispatch'
            AND json_extract(effect.payload_json, '$.message.worker.attemptId') = attempt.attempt_id
            AND (effect.attempt_count > 0 OR effect.status IN ('running', 'succeeded'))
        )
      ) AS possiblyStarted
      FROM exodus_work_attempts attempt
      JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
      WHERE work.responsible_bot_id = ${botId} AND work.status = 'cancelled'
        AND attempt.phase = 'accepted'
    `;
  for (const { attemptId, possiblyStarted } of attempts) {
    if (possiblyStarted === 1) {
      const result = yield* markAttemptDispatchUnknownInTx({ attemptId, now }).pipe(
        Effect.catchIf((error) => error._tag !== "SqlError", Effect.die),
      );
      changes.push(...result.changes);
    } else {
      const attempt = yield* settleUnstartedCancellationInTx(attemptId, now).pipe(
        Effect.catchIf((error) => error._tag !== "SqlError", Effect.die),
      );
      if (attempt !== null) changes.push(workAttemptChange(attempt));
    }
  }
  return changes as ReadonlyArray<DomainProjectionChange>;
});

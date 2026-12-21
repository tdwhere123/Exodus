import { allowsAutonomousWorkerInTx } from "../../workspace/location/workLocationPolicy.ts";
import { resolveWorkerCeiling } from "../../execution/context/frozenToolAdmission.ts";
import {
  BindingId,
  BotId,
  EnvironmentId,
  ProjectId,
  Revision,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
  type IsoDateTime,
} from "@exodus/contracts/protocol/identity";
import {
  HostGrantRequest,
  LOCAL_TARGET_ENVIRONMENT,
  completionWakeForInitiator,
  hostGrantAllows,
  isRemotePlacement,
  resolveWorkPlacement,
  visibleHostProfiles,
  type StartWorkerPayload,
  type WorkOrigin,
  type WorkPlacement,
} from "@exodus/contracts/work";
import { ExecutionHostRegistry } from "../../host/connection/peer/ExecutionHostRegistry.ts";
import type { ToolId } from "@exodus/contracts/execution";
import { PeerMcpClient } from "../../host/connection/peer/PeerMcpClient.ts";
import { BotHostGrants } from "../../access/project-grants/BotHostGrants.ts";
import {
  FrozenWorkerDispatchActor,
  PendingWorkerDispatchPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import type { WorkerActor } from "../attempt/workAdmission.ts";
import {
  createWaitingWorkItemInTx,
  createWorkItemWithInitialAttemptInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
  resumeWaitingWorkItemWithInitialAttemptInTx,
} from "../item/workStore.ts";
import * as Context from "effect/Context";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  RemoteLeaseView,
  RemoteWorkerAcceptInput,
  completionWakeOf,
  type RemoteLeaseView as RemoteLease,
} from "./remoteLease.ts";
import {
  applyLease,
  settleRemoteAttempt,
  writeDispatchUnknown,
  reserveRemoteDispatch,
} from "./remoteAttemptSettlement.ts";

import { environmentIsRegistered, readGrants } from "./remoteWorkerAuthorization.ts";

const invalidated = { _tag: "target_invalidated" } as const;
const denied = { _tag: "permission_denied" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;

type PeerCallFailure = "unreachable" | "unavailable" | "denied";

export interface RemoteWorkerPeerShape {
  readonly accept: (
    environmentId: string,
    input: RemoteWorkerAcceptInput,
  ) => Effect.Effect<RemoteLease, PeerCallFailure>;
  readonly status: (
    environmentId: string,
    receiptKey: string,
  ) => Effect.Effect<RemoteLease, PeerCallFailure>;
  readonly stop: (
    environmentId: string,
    receiptKey: string,
  ) => Effect.Effect<RemoteLease, PeerCallFailure>;
  readonly inspect: (
    environmentId: string,
    input: {
      readonly kind: "file" | "diff" | "git_status" | "preview";
      readonly projectId: string | null;
      readonly path: string | null;
      readonly port: number | null;
    },
  ) => Effect.Effect<{ readonly text: string }, PeerCallFailure>;
}

/**
 * This reports configured execution support, not current reachability. A
 * target without support cannot request a grant or start an attempt. The
 * default denies every host so an unwired executor is not retried.
 */
export const RemoteDispatchCapability = Context.Reference<{
  readonly allows: (environmentId: string) => boolean;
}>("@exodus/server/work/remote/RemoteDispatchCapability", {
  defaultValue: () => ({ allows: () => false }),
});

const classifyPeerFailure = (error: { readonly code: string }): PeerCallFailure =>
  error.code === "provider_unavailable"
    ? "unavailable"
    : error.code === "capability_denied"
      ? "denied"
      : "unreachable";

const callPeer = Effect.fn("RemoteWorker.callPeer")(function* <S extends Schema.Decoder<unknown>>(
  environmentId: string,
  tool: string,
  args: Record<string, unknown>,
  success: S,
) {
  const client = yield* Effect.serviceOption(PeerMcpClient);
  if (Option.isNone(client)) return yield* Effect.fail("unreachable" as const);
  return yield* client.value
    .call({
      environmentId: environmentId as EnvironmentId,
      tool,
      arguments: args,
      limits: { runtimeMode: "full-access", interactionMode: "default" },
      success,
    })
    .pipe(Effect.mapError(classifyPeerFailure));
});

const RemoteWorkspaceText = Schema.Struct({ text: Schema.String });

const defaultPeer: RemoteWorkerPeerShape = {
  accept: (environmentId, input) =>
    callPeer(environmentId, "exodus_remote_worker_accept", { ...input }, RemoteLeaseView),
  status: (environmentId, receiptKey) =>
    callPeer(environmentId, "exodus_remote_worker_status", { receiptKey }, RemoteLeaseView),
  stop: (environmentId, receiptKey) =>
    callPeer(environmentId, "exodus_remote_worker_stop", { receiptKey }, RemoteLeaseView),
  inspect: (environmentId, input) =>
    callPeer(environmentId, "exodus_remote_workspace_inspect", { ...input }, RemoteWorkspaceText),
};

export const RemoteWorkerPeer = Context.Reference<RemoteWorkerPeerShape>(
  "@exodus/server/work/remote/RemoteWorkerPeer",
  { defaultValue: () => defaultPeer },
);

const nowIso = Effect.gen(function* () {
  return DateTime.formatIso(yield* DateTime.now) as IsoDateTime;
});

const encodePending = Schema.encodeSync(Schema.fromJsonString(PendingWorkerDispatchPayload));
const decodePending = Schema.decodeEffect(Schema.fromJsonString(PendingWorkerDispatchPayload));
const decodeHostGrantRequest = Schema.decodeUnknownEffect(HostGrantRequest);

const readForkFocus = Effect.fn("RemoteWorker.readForkFocus")(function* (bindingId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly binding_id: string;
    readonly default_target_environment_id: string;
    readonly default_remote_project_id: string | null;
    readonly updated_at: string;
  }>`
    SELECT binding_id, default_target_environment_id, default_remote_project_id, updated_at
    FROM exodus_fork_remote_focus
    WHERE binding_id = ${bindingId}
  `;
  if (row === undefined) return null;
  return {
    bindingId: row.binding_id as BindingId,
    defaultTargetEnvironmentId: row.default_target_environment_id as EnvironmentId,
    defaultRemoteProjectId: row.default_remote_project_id as ProjectId | null,
    updatedAt: row.updated_at as IsoDateTime,
  };
});

const freezeActor = (actor: WorkerActor): FrozenWorkerDispatchActor | null => {
  if (actor.kind === "bot") return { kind: "bot", caller: actor.caller, runId: actor.runId };
  if (actor.kind === "workflow_step") {
    return {
      kind: "workflow_step",
      runId: actor.runId,
      stepName: actor.stepName,
      ...(actor.ancestorBotIds === undefined ? {} : { ancestorBotIds: actor.ancestorBotIds }),
    };
  }
  return null;
};

const insertRemoteBinding = Effect.fn("RemoteWorker.insertBinding")(function* (input: {
  readonly bindingId: BindingId;
  readonly botId: BotId;
  readonly environmentId: string;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId;
  readonly now: IsoDateTime;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at, environment_id
    ) VALUES (
      ${input.bindingId}, NULL, ${input.botId}, 'ephemeral_worker', 1, ${input.projectId},
      ${`remote://${input.environmentId}`}, ${input.threadId}, 'valid', 1, ${input.now}, ${input.now},
      ${input.environmentId}
    )
  `;
});

export const resolveStartPlacement = Effect.fn("RemoteWorker.resolvePlacement")(function* (
  payload: StartWorkerPayload,
) {
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql<{ readonly kind: string }>`
    SELECT kind FROM exodus_execution_bindings WHERE binding_id = ${payload.origin.bindingId}
  `;
  const focus =
    binding?.kind === "bot_fork" &&
    payload.targetEnvironmentId === undefined &&
    payload.origin.bindingId !== null
      ? yield* readForkFocus(payload.origin.bindingId)
      : null;
  return resolveWorkPlacement({
    targetEnvironmentId: payload.targetEnvironmentId,
    remoteProjectId: payload.remoteProjectId,
    workspaceStrategy: payload.workspaceStrategy,
    forkFocus: focus,
  });
});

interface RemoteWorkerAdmission {
  readonly actor: WorkerActor;
  readonly payload: StartWorkerPayload;
  readonly origin: WorkOrigin;
  readonly responsibleBotId: BotId;
}

const createPendingRemoteHostGrant = Effect.fn("RemoteWorker.createPendingHostGrant")(function* (
  input: RemoteWorkerAdmission,
  placement: WorkPlacement,
  frozen: FrozenWorkerDispatchActor,
  allowedToolIds: ReadonlyArray<ToolId>,
) {
  const now = yield* nowIso;
  const workItemId = WorkItemId.make(uuidV4Unsafe());
  const requestId = `host-grant:${workItemId}`;
  const created = yield* createWaitingWorkItemInTx({
    workItemId,
    goal: input.payload.goal,
    completionCondition: input.payload.completionCondition,
    origin: input.origin,
    responsibleBotId: input.responsibleBotId,
    projectId: null,
    targetEnvironmentId: placement.targetEnvironmentId,
    remoteProjectId: placement.remoteProjectId,
    workspaceStrategy: placement.workspaceStrategy,
    waitingReason: "host_grant_approval",
    now,
  });
  const sql = yield* SqlClient.SqlClient;
  const pendingJson = encodePending({
    kind: "worker_dispatch",
    payload: {
      ...input.payload,
      targetEnvironmentId: placement.targetEnvironmentId,
      remoteProjectId: placement.remoteProjectId,
      workspaceStrategy: placement.workspaceStrategy,
    },
    actor: frozen,
    senderAllowedToolIds: allowedToolIds,
  });
  yield* sql`
    INSERT INTO exodus_host_grant_requests (
      request_id, bot_id, environment_id, project_id, work_item_id, status,
      pending_payload_json, created_at, updated_at
    ) VALUES (
      ${requestId}, ${input.responsibleBotId}, ${placement.targetEnvironmentId},
      ${placement.remoteProjectId}, ${workItemId}, 'pending', ${pendingJson}, ${now}, ${now}
    )
  `;
  const request = yield* decodeHostGrantRequest({
    requestId,
    botId: input.responsibleBotId,
    environmentId: placement.targetEnvironmentId,
    projectId: placement.remoteProjectId,
    workItemId,
    status: "pending",
    createdAt: now,
    updatedAt: now,
  }).pipe(Effect.orDie);
  return { request, workItem: created.workItem, changes: created.changes };
});

const freezeRemoteWorkerPrompt = Effect.fn("RemoteWorker.freezePrompt")(function* (
  attemptId: WorkAttemptId,
  prompt: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_work_attempts SET remote_dispatch_prompt = ${prompt}
    WHERE attempt_id = ${attemptId} AND remote_dispatch_prompt IS NULL
  `;
});

const readRemoteWorkerPrompt = Effect.fn("RemoteWorker.readPrompt")(function* (
  attemptId: WorkAttemptId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly remote_dispatch_prompt: string | null }>`
    SELECT remote_dispatch_prompt FROM exodus_work_attempts WHERE attempt_id = ${attemptId}
  `;
  return row?.remote_dispatch_prompt ?? null;
});

export const admitRemoteStartWorker = Effect.fn("RemoteWorker.admit")(function* (
  input: RemoteWorkerAdmission,
) {
  if (!(yield* allowsAutonomousWorkerInTx(input.origin.conversationId)))
    return yield* Effect.fail(denied);
  const placement = yield* resolveStartPlacement(input.payload);
  if (!isRemotePlacement(placement)) {
    return yield* Effect.fail(invalidated);
  }
  if (!(yield* environmentIsRegistered(placement.targetEnvironmentId))) {
    return yield* Effect.fail(invalidated);
  }
  const { allowedToolIds } = yield* resolveWorkerCeiling(
    input.payload,
    input.actor.kind === "bot" ? input.actor : undefined,
  );
  const grants = yield* readGrants(input.responsibleBotId);
  const allowed = hostGrantAllows(
    grants,
    input.responsibleBotId,
    placement.targetEnvironmentId,
    placement.remoteProjectId,
    "dispatch",
  );
  const frozen = allowed ? undefined : freezeActor(input.actor);
  if (frozen === null) return yield* Effect.fail(denied);
  const execution = yield* RemoteDispatchCapability;
  if (!execution.allows(placement.targetEnvironmentId)) return yield* Effect.fail(unavailable);
  const wake = completionWakeForInitiator(
    input.origin.initiator.kind === "bot"
      ? "bot"
      : input.origin.initiator.kind === "workflow_step"
        ? "workflow_step"
        : "automation",
  );
  if (frozen !== undefined) {
    const { request, workItem, changes } = yield* createPendingRemoteHostGrant(
      input,
      placement,
      frozen,
      allowedToolIds,
    );
    return { value: { kind: "host_grant_pending" as const, request, workItem }, changes };
  }
  const now = yield* nowIso;
  const attemptId = WorkAttemptId.make(uuidV4Unsafe());
  const bindingId = BindingId.make(`remote-bind:${attemptId}`);
  const threadId = ThreadId.make(`remote:${attemptId}`);
  yield* insertRemoteBinding({
    bindingId,
    botId: input.responsibleBotId,
    environmentId: placement.targetEnvironmentId,
    projectId: placement.remoteProjectId,
    threadId,
    now,
  });
  const created = yield* createWorkItemWithInitialAttemptInTx({
    goal: input.payload.goal,
    completionCondition: input.payload.completionCondition,
    origin: input.origin,
    responsibleBotId: input.responsibleBotId,
    projectId: null,
    targetEnvironmentId: placement.targetEnvironmentId,
    remoteProjectId: placement.remoteProjectId,
    workspaceStrategy: placement.workspaceStrategy,
    attemptId,
    bindingId,
    childThreadId: threadId,
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
    dispatchReceiptKey: `remote-worker:${attemptId}`,
    completionWake: wake,
    remoteAllowedToolIds: allowedToolIds,
    now,
  });
  yield* freezeRemoteWorkerPrompt(attemptId, input.payload.prompt);
  return {
    value: {
      workItem: created.workItem,
      attempt: created.attempt,
      workerBindingId: bindingId,
      childThreadId: threadId,
    },
    changes: created.changes,
  };
});

/** Only an initial accept refusal proves non-execution; a refusal after unknown cannot. */
const closedDispatchFailure = (phase: string, failure: PeerCallFailure): string | null => {
  if (phase !== "accepted") return null;
  if (failure === "unavailable") return "remote_execution_unavailable";
  if (failure === "denied") return "remote_worker_denied";
  return null;
};

export const driveRemoteAttempt = Effect.fn("RemoteWorker.drive")(function* (
  attemptId: WorkAttemptId,
) {
  const attempt = yield* readWorkAttemptInTx(attemptId);
  if (attempt === undefined || attempt.phase === "result_committed") return;
  if (attempt.dispatchReceiptKey === null || attempt.dispatchReceiptKey === undefined) return;
  const workItem = yield* readWorkItemInTx(attempt.workItemId);
  if (workItem === undefined) return;
  const environmentId = attempt.targetEnvironmentId ?? workItem.targetEnvironmentId;
  if (environmentId === undefined || environmentId === LOCAL_TARGET_ENVIRONMENT) return;
  const peer = yield* RemoteWorkerPeer;
  const now = yield* nowIso;
  const dispatchGrants = readGrants(workItem.responsibleBotId).pipe(
    Effect.map((grants) =>
      grants.filter((grant) =>
        hostGrantAllows(
          [grant],
          workItem.responsibleBotId,
          environmentId,
          attempt.remoteProjectId ?? null,
          "dispatch",
        ),
      ),
    ),
  );
  const authorized = yield* dispatchGrants;
  const registered = yield* environmentIsRegistered(environmentId);
  // A reissued grant cannot authorize a response to an earlier peer call.
  const canPublish = Effect.gen(function* () {
    if (!registered || !(yield* environmentIsRegistered(environmentId))) return false;
    const sql = yield* SqlClient.SqlClient;
    const [worker] = yield* sql`
      SELECT 1 FROM exodus_execution_bindings
      WHERE binding_id = ${attempt.bindingId} AND bot_id = ${workItem.responsibleBotId}
        AND environment_id = ${environmentId} AND project_id IS ${attempt.remoteProjectId ?? null}
        AND kind = 'ephemeral_worker' AND status = 'valid'
    `;
    if (!worker) return false;
    const current = yield* dispatchGrants;
    return current.some((grant) =>
      authorized.some(
        (prior) => prior.projectId === grant.projectId && prior.revision === grant.revision,
      ),
    );
  });
  const receiptKey = attempt.dispatchReceiptKey;
  if (
    workItem.status === "cancelled" ||
    workItem.currentAttemptId !== attemptId ||
    authorized.length === 0 ||
    !registered
  ) {
    // A failed or still-running stop is not a terminal receipt. Leave the attempt
    // unconfirmed and do not accept another dispatch of this receipt.
    const stopped = yield* peer.stop(environmentId, receiptKey).pipe(Effect.result);
    if (Result.isFailure(stopped)) {
      if (attempt.phase === "accepted") yield* writeDispatchUnknown(attempt.attemptId, now);
      return;
    }
    if (stopped.success.phase === "unknown" || stopped.success.phase === "running") {
      if (attempt.phase === "accepted") yield* writeDispatchUnknown(attempt.attemptId, now);
      return;
    }
    yield* applyLease({
      attempt,
      workItem,
      canPublish,
      noticeGrants: authorized,
      lease: stopped.success,
      now,
    });
    return;
  }
  const prompt =
    attempt.phase === "result_pending" ? null : yield* readRemoteWorkerPrompt(attemptId);
  const reserved =
    attempt.phase === "result_pending" ? attempt : yield* reserveRemoteDispatch(attempt, now);
  if (!reserved) return;
  const probed =
    attempt.phase === "result_pending"
      ? yield* peer.status(environmentId, receiptKey).pipe(Effect.result)
      : yield* peer
          .accept(environmentId, {
            receiptKey,
            delegatedBotId: workItem.responsibleBotId,
            workspaceStrategy:
              attempt.workspaceStrategy === "worktree" ||
              attempt.workspaceStrategy === "isolated_scratch"
                ? attempt.workspaceStrategy
                : "project_root",
            projectId: attempt.remoteProjectId ?? null,
            prompt: prompt ?? workItem.goal,
            allowedToolIds: attempt.remoteAllowedToolIds ?? [],
            completionWake: completionWakeOf(attempt.completionWake),
          })
          .pipe(Effect.result);
  if (Result.isFailure(probed)) {
    const reason = closedDispatchFailure(attempt.phase, probed.failure);
    if (reason !== null) {
      yield* settleRemoteAttempt({
        attempt: reserved,
        canPublish,
        noticeGrants: authorized,
        outcome: "failed",
        failureReason: reason,
        now,
      });
      return;
    }
    return;
  }
  yield* applyLease({
    attempt: reserved,
    workItem,
    canPublish,
    noticeGrants: authorized,
    lease: probed.success,
    now,
  });
});

interface OpenRemoteAttempt {
  readonly attempt_id: string;
}

export const reconcileRemoteWorkers = Effect.fn("RemoteWorker.reconcile")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<OpenRemoteAttempt>`
    SELECT attempt_id FROM exodus_work_attempts
    WHERE target_environment_id <> 'local' AND phase <> 'result_committed'
  `;
  if (rows.length === 0) return false;
  for (const row of rows) {
    yield* driveRemoteAttempt(WorkAttemptId.make(row.attempt_id)).pipe(Effect.ignore);
  }
  const remaining = yield* sql<{ readonly open: number }>`
    SELECT 1 AS open FROM exodus_work_attempts
    WHERE target_environment_id <> 'local' AND phase <> 'result_committed'
    LIMIT 1
  `;
  return remaining.length > 0;
});

export const setForkRemoteFocus = Effect.fn("RemoteWorker.setForkFocus")(function* (input: {
  readonly bindingId: BindingId;
  readonly defaultTargetEnvironmentId: string;
  readonly defaultRemoteProjectId: ProjectId | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql<{ readonly kind: string }>`
    SELECT kind FROM exodus_execution_bindings WHERE binding_id = ${input.bindingId}
  `;
  if (binding === undefined || binding.kind !== "bot_fork") return yield* Effect.fail(invalidated);
  const now = yield* nowIso;
  if (input.defaultTargetEnvironmentId === LOCAL_TARGET_ENVIRONMENT) {
    yield* sql`DELETE FROM exodus_fork_remote_focus WHERE binding_id = ${input.bindingId}`;
    return { focus: null };
  }
  yield* sql`
    INSERT INTO exodus_fork_remote_focus (
      binding_id, default_target_environment_id, default_remote_project_id, updated_at
    ) VALUES (
      ${input.bindingId}, ${input.defaultTargetEnvironmentId}, ${input.defaultRemoteProjectId}, ${now}
    )
    ON CONFLICT(binding_id) DO UPDATE SET
      default_target_environment_id = excluded.default_target_environment_id,
      default_remote_project_id = excluded.default_remote_project_id,
      updated_at = excluded.updated_at
  `;
  return {
    focus: {
      bindingId: input.bindingId,
      defaultTargetEnvironmentId: input.defaultTargetEnvironmentId as EnvironmentId,
      defaultRemoteProjectId: input.defaultRemoteProjectId,
      updatedAt: now,
    },
  };
});

interface HostGrantRequestRow {
  readonly request_id: string;
  readonly bot_id: string;
  readonly environment_id: string;
  readonly project_id: string | null;
  readonly work_item_id: string;
  readonly status: string;
  readonly pending_payload_json: string;
  readonly created_at: string;
}

const rejectHostGrantRequest = Effect.fn("RemoteWorker.rejectHostGrant")(function* (
  requestId: string,
  row: HostGrantRequestRow,
  now: IsoDateTime,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_host_grant_requests
    SET status = 'rejected', updated_at = ${now}
    WHERE request_id = ${requestId} AND status = 'pending'
  `;
  yield* sql`
    UPDATE exodus_work_items
    SET status = 'rejected', waiting_reason = NULL, rejection_reason = 'host_grant_rejected',
        version = version + 1, updated_at = ${now}
    WHERE work_item_id = ${row.work_item_id}
      AND status = 'waiting'
      AND waiting_reason = 'host_grant_approval'
  `;
  const workItem = yield* readWorkItemInTx(WorkItemId.make(row.work_item_id));
  if (workItem === undefined) return yield* Effect.fail(unavailable);
  const request = yield* decodeHostGrantRequest({
    requestId: row.request_id,
    botId: row.bot_id,
    environmentId: row.environment_id,
    projectId: row.project_id,
    workItemId: row.work_item_id,
    status: "rejected",
    createdAt: row.created_at,
    updatedAt: now,
  }).pipe(Effect.mapError(() => unavailable));
  return { request, workItem, attemptId: null };
});

export const decideHostGrant = Effect.fn("RemoteWorker.decideHostGrant")(function* (input: {
  readonly requestId: string;
  readonly decision: "approve" | "reject";
}) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<HostGrantRequestRow>`
    SELECT request_id, bot_id, environment_id, project_id, work_item_id, status,
           pending_payload_json, created_at
    FROM exodus_host_grant_requests
    WHERE request_id = ${input.requestId}
  `;
  if (row === undefined || row.status !== "pending") return yield* Effect.fail(invalidated);
  const now = yield* nowIso;
  if (input.decision === "reject") return yield* rejectHostGrantRequest(input.requestId, row, now);
  const workItemId = WorkItemId.make(row.work_item_id);
  const existingItem = yield* readWorkItemInTx(workItemId);
  if (existingItem === undefined) return yield* Effect.fail(unavailable);
  if (!(yield* allowsAutonomousWorkerInTx(existingItem.origin.conversationId)))
    return yield* Effect.fail(denied);
  const execution = yield* RemoteDispatchCapability;
  if (!execution.allows(row.environment_id)) return yield* Effect.fail(unavailable);
  const grants = yield* Effect.serviceOption(BotHostGrants);
  if (Option.isNone(grants)) return yield* Effect.fail(unavailable);
  const listed = yield* grants.value.list({ botId: BotId.make(row.bot_id) });
  const existing = listed.grants.find(
    (grant) => grant.environmentId === row.environment_id && grant.projectId === row.project_id,
  );
  yield* grants.value
    .grant({
      botId: BotId.make(row.bot_id),
      environmentId: EnvironmentId.make(row.environment_id),
      projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
      capabilityCeiling: ["read", "dispatch"],
      expectedRevision: existing === undefined ? null : Revision.make(existing.revision),
    })
    .pipe(Effect.mapError(() => unavailable));
  const pending = yield* decodePending(row.pending_payload_json).pipe(
    Effect.mapError(() => unavailable),
  );
  const wake = completionWakeForInitiator(
    existingItem.origin.initiator.kind === "bot"
      ? "bot"
      : existingItem.origin.initiator.kind === "workflow_step"
        ? "workflow_step"
        : "automation",
  );
  const attemptId = WorkAttemptId.make(uuidV4Unsafe());
  const bindingId = BindingId.make(`remote-bind:${attemptId}`);
  const threadId = ThreadId.make(`remote:${attemptId}`);
  const placement = resolveWorkPlacement(pending.payload);
  yield* insertRemoteBinding({
    bindingId,
    botId: BotId.make(row.bot_id),
    environmentId: placement.targetEnvironmentId,
    projectId: placement.remoteProjectId,
    threadId,
    now,
  });
  const resumed = yield* resumeWaitingWorkItemWithInitialAttemptInTx({
    workItemId,
    waitingReason: "host_grant_approval",
    attemptId,
    bindingId,
    childThreadId: threadId,
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
    targetEnvironmentId: placement.targetEnvironmentId,
    remoteProjectId: placement.remoteProjectId,
    workspaceStrategy: placement.workspaceStrategy,
    dispatchReceiptKey: `remote-worker:${attemptId}`,
    completionWake: wake,
    ...(pending.senderAllowedToolIds === undefined
      ? {}
      : { remoteAllowedToolIds: pending.senderAllowedToolIds }),
    now,
  });
  yield* freezeRemoteWorkerPrompt(resumed.attempt.attemptId, pending.payload.prompt);
  yield* sql`
    UPDATE exodus_host_grant_requests
    SET status = 'approved', updated_at = ${now}
    WHERE request_id = ${input.requestId}
  `;
  const request = yield* decodeHostGrantRequest({
    requestId: row.request_id,
    botId: row.bot_id,
    environmentId: row.environment_id,
    projectId: row.project_id,
    workItemId: row.work_item_id,
    status: "approved",
    createdAt: row.created_at,
    updatedAt: now,
  }).pipe(Effect.mapError(() => unavailable));
  return { request, workItem: resumed.workItem, attemptId: resumed.attempt.attemptId };
});

export const listHostsForBot = Effect.fn("RemoteWorker.listHosts")(function* (botId: BotId) {
  const registry = yield* Effect.serviceOption(ExecutionHostRegistry);
  if (Option.isNone(registry)) return yield* Effect.fail(unavailable);
  const listed = yield* registry.value.list().pipe(Effect.mapError(() => unavailable));
  const grants = yield* readGrants(botId);
  return visibleHostProfiles(listed.hosts, grants, botId);
});

export const readRemoteWorkspace = Effect.fn("RemoteWorker.readWorkspace")(function* (input: {
  readonly botId: BotId;
  readonly environmentId: string;
  readonly projectId: ProjectId | null;
  readonly kind: "file" | "diff" | "git_status" | "preview";
  readonly path: string | null;
  readonly port: number | null;
}) {
  if (input.environmentId === LOCAL_TARGET_ENVIRONMENT) return yield* Effect.fail(invalidated);
  if (!(yield* environmentIsRegistered(input.environmentId)))
    return yield* Effect.fail(invalidated);
  const grants = yield* readGrants(input.botId);
  if (!hostGrantAllows(grants, input.botId, input.environmentId, input.projectId, "read")) {
    return yield* Effect.fail(denied);
  }
  const peer = yield* RemoteWorkerPeer;
  return yield* peer
    .inspect(input.environmentId, {
      kind: input.kind,
      projectId: input.projectId,
      path: input.path,
      port: input.port,
    })
    .pipe(Effect.mapError((reason) => (reason === "denied" ? denied : unavailable)));
});

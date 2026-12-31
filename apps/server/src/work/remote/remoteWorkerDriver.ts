import { allowsAutonomousWorkerInTx } from "../../workspace/location/workLocationPolicy.ts";
import { resolveRemoteWorkerCeiling } from "../../execution/context/frozenToolAdmission.ts";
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
  type AnswerWorkRuntimeRequestPayload,
  type StartWorkerPayload,
  type WorkOrigin,
  type WorkPlacement,
} from "@exodus/contracts/work";
import { ExecutionHostRegistry } from "../../host/connection/peer/ExecutionHostRegistry.ts";
import { ServerEnvironment } from "../../platform/identity/ServerEnvironmentTag.ts";
import type { ToolId } from "@exodus/contracts/execution";
import { PeerMcpClient } from "../../host/connection/peer/PeerMcpClient.ts";
import { BotHostGrants } from "../../access/project-grants/BotHostGrants.ts";
import {
  FrozenWorkerDispatchActor,
  PendingWorkerDispatchPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import {
  readWorkerOrigin,
  requireWorkflowAncestorBotsInTx,
  verifyWorkflowStepRunningInTx,
  type WorkerActor,
} from "../attempt/workAdmission.ts";
import { requireActiveBot } from "../../protocol/command/CommandPreconditions.ts";
import {
  createWaitingWorkItemInTx,
  createWorkItemWithInitialAttemptInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
  resumeWaitingWorkItemWithInitialAttemptInTx,
  workItemChange,
} from "../item/workStore.ts";
import * as Context from "effect/Context";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  answerRemoteAttempt,
  dispatchRemoteAttempt,
  stopRemoteAttempt,
  type PeerCallFailure,
  type RemoteWorkerPeerShape,
} from "./remoteWorkerDispatch.ts";
import { RemoteLeaseView, RemoteWorkerAnswerResult } from "./remoteLease.ts";
import {
  authorizeReviewedWorkflowRemoteInTx,
  bindReviewedRemoteAttemptInTx,
  readBoundReviewedRemoteScopeInTx,
  reviewedRemoteLinkIsCurrentInTx,
  reviewedWorkflowRemoteMayDispatchInTx,
} from "./reviewedRemoteScope.ts";

import {
  hasFrozenRemoteWorkerGrant,
  environmentIsRegistered,
  readGrants,
  readRemoteWorkerGrants,
} from "./remoteWorkerAuthorization.ts";

const invalidated = { _tag: "target_invalidated" } as const;
const denied = { _tag: "permission_denied" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;

export type { RemoteWorkerPeerShape } from "./remoteWorkerDispatch.ts";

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

const ReviewedRemoteLinkPin = Context.Reference<string | undefined>(
  "@exodus/server/work/remote/ReviewedRemoteLinkPin",
  { defaultValue: () => undefined },
);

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
  const expectedLinkDigest = yield* ReviewedRemoteLinkPin;
  return yield* client.value
    .call({
      environmentId: environmentId as EnvironmentId,
      ...(expectedLinkDigest === undefined ? {} : { expectedLinkDigest }),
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
  answer: (environmentId, input) =>
    callPeer(environmentId, "exodus_remote_worker_answer", { ...input }, RemoteWorkerAnswerResult),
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
  const workItem = { ...created.workItem, hostGrantRequest: request };
  return { request, workItem, changes: [workItemChange(workItem)] };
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
  if (input.actor.kind === "bot") yield* readWorkerOrigin(input.origin, input.actor);
  const allowedToolIds = yield* resolveRemoteWorkerCeiling(
    input.payload,
    placement.remoteProjectId,
    input.actor.kind === "bot" ? input.actor : undefined,
  );
  const reviewedCausality =
    input.actor.kind === "workflow_step"
      ? yield* authorizeReviewedWorkflowRemoteInTx({
          payload: input.payload,
          placement,
          runId: input.actor.runId,
          stepName: input.actor.stepName,
          ancestorBotIds: input.actor.ancestorBotIds,
          allowedToolIds,
        })
      : undefined;
  const grants = yield* readGrants(input.responsibleBotId);
  const allowed = hostGrantAllows(
    grants,
    input.responsibleBotId,
    placement.targetEnvironmentId,
    placement.remoteProjectId,
    "dispatch",
  );
  const frozen = allowed ? undefined : freezeActor(input.actor);
  if (frozen === null || (reviewedCausality !== undefined && !allowed))
    return yield* Effect.fail(denied);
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
    ...(reviewedCausality === undefined ? {} : reviewedCausality),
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
  if (reviewedCausality !== undefined && input.actor.kind === "workflow_step")
    yield* bindReviewedRemoteAttemptInTx(input.actor.runId, input.actor.stepName, attemptId);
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
  const formal = workItem.origin.initiator.kind === "workflow_step";
  const reviewedScope = formal
    ? yield* readBoundReviewedRemoteScopeInTx(attempt, workItem)
    : undefined;
  // A different paired credential cannot reconcile an earlier reviewed operation.
  if (formal && (!reviewedScope || !(yield* reviewedRemoteLinkIsCurrentInTx(reviewedScope))))
    return;
  const reviewedMayDispatch =
    !formal || (yield* reviewedWorkflowRemoteMayDispatchInTx(attempt, workItem));
  const peer = yield* RemoteWorkerPeer;
  const now = yield* nowIso;
  const authorized = yield* readRemoteWorkerGrants(
    attempt,
    workItem.responsibleBotId,
    environmentId,
    "dispatch",
  );
  const currentHostGrant = hasFrozenRemoteWorkerGrant(
    attempt,
    workItem.responsibleBotId,
    environmentId,
    "dispatch",
    authorized,
  );
  const canPublish = formal
    ? currentHostGrant.pipe(
        Effect.flatMap((allowed) =>
          allowed
            ? reviewedWorkflowRemoteMayDispatchInTx(attempt, workItem)
            : Effect.succeed(false),
        ),
      )
    : currentHostGrant;
  const receiptKey = attempt.dispatchReceiptKey;
  if (
    workItem.status === "cancelled" ||
    workItem.currentAttemptId !== attemptId ||
    authorized.length === 0 ||
    !reviewedMayDispatch
  ) {
    yield* stopRemoteAttempt({
      attempt,
      workItem,
      peer,
      environmentId,
      receiptKey,
      now,
      authorized,
      canPublish,
    }).pipe(Effect.provideService(ReviewedRemoteLinkPin, reviewedScope?.peerLinkDigest));
    return;
  }
  yield* dispatchRemoteAttempt({
    attempt,
    workItem,
    peer,
    environmentId,
    receiptKey,
    now,
    authorized,
    canPublish,
    readPrompt: readRemoteWorkerPrompt,
  }).pipe(Effect.provideService(ReviewedRemoteLinkPin, reviewedScope?.peerLinkDigest));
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

const rejectHostGrantRequest = Effect.fn("RemoteWorker.rejectHostGrant")(function* (
  request: HostGrantRequest,
  now: IsoDateTime,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_host_grant_requests
    SET status = 'rejected', updated_at = ${now}
    WHERE request_id = ${request.requestId} AND status = 'pending'
  `;
  yield* sql`
    UPDATE exodus_work_items
    SET status = 'rejected', waiting_reason = NULL, rejection_reason = 'host_grant_rejected',
        version = version + 1, updated_at = ${now}
    WHERE work_item_id = ${request.workItemId}
      AND status = 'waiting'
      AND waiting_reason = 'host_grant_approval'
  `;
  const workItem = yield* readWorkItemInTx(request.workItemId);
  if (workItem?.status !== "rejected" || workItem.hostGrantRequest?.status !== "rejected")
    return yield* Effect.fail(invalidated);
  return {
    request: workItem.hostGrantRequest,
    workItem,
    attemptId: null,
    changes: [workItemChange(workItem)],
  };
});

export const decideHostGrant = Effect.fn("RemoteWorker.decideHostGrant")(function* (input: {
  readonly requestId: string;
  readonly decision: "approve" | "reject";
}) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ workItemId: WorkItemId; pending: string }>`
    SELECT work_item_id AS workItemId, pending_payload_json AS pending
    FROM exodus_host_grant_requests
    WHERE request_id = ${input.requestId} AND status = 'pending'
  `;
  if (!row) return yield* Effect.fail(invalidated);
  const { workItemId } = row;
  const existingItem = yield* readWorkItemInTx(workItemId);
  const request = existingItem?.hostGrantRequest;
  if (
    existingItem?.status !== "waiting" ||
    existingItem.waitingReason !== "host_grant_approval" ||
    existingItem.currentAttemptId !== null ||
    request?.requestId !== input.requestId ||
    request.botId !== existingItem.responsibleBotId ||
    request.environmentId !== existingItem.targetEnvironmentId ||
    request.projectId !== (existingItem.remoteProjectId ?? null)
  )
    return yield* Effect.fail(invalidated);
  const now = yield* nowIso;
  if (input.decision === "reject") return yield* rejectHostGrantRequest(request, now);
  const pending = yield* decodePending(row.pending).pipe(Effect.mapError(() => unavailable));
  const placement = resolveWorkPlacement(pending.payload);
  if (
    placement.targetEnvironmentId !== request.environmentId ||
    placement.remoteProjectId !== request.projectId ||
    pending.payload.responsibleBotId !== request.botId ||
    !(yield* environmentIsRegistered(request.environmentId))
  )
    return yield* Effect.fail(invalidated);
  if (!(yield* allowsAutonomousWorkerInTx(existingItem.origin.conversationId)))
    return yield* Effect.fail(denied);
  if (pending.actor.kind === "bot") {
    if (pending.actor.caller.botId !== request.botId) return yield* Effect.fail(denied);
    yield* readWorkerOrigin(existingItem.origin, pending.actor);
  } else {
    yield* requireActiveBot(request.botId, null);
    yield* requireWorkflowAncestorBotsInTx(pending.actor, null);
    yield* verifyWorkflowStepRunningInTx(pending.actor);
  }
  const execution = yield* RemoteDispatchCapability;
  if (!execution.allows(request.environmentId)) return yield* Effect.fail(unavailable);
  const grants = yield* Effect.serviceOption(BotHostGrants);
  if (Option.isNone(grants)) return yield* Effect.fail(unavailable);
  const listed = yield* grants.value.list({ botId: request.botId });
  const existing = listed.grants.find(
    (grant) =>
      grant.environmentId === request.environmentId && grant.projectId === request.projectId,
  );
  if (
    !hostGrantAllows(
      listed.grants,
      request.botId,
      request.environmentId,
      request.projectId,
      "dispatch",
    )
  )
    yield* grants.value
      .grant({
        botId: request.botId,
        environmentId: request.environmentId,
        projectId: request.projectId,
        capabilityCeiling: ["read", "dispatch"],
        expectedRevision: existing === undefined ? null : Revision.make(existing.revision),
      })
      .pipe(Effect.mapError(() => unavailable));
  yield* sql`
    UPDATE exodus_host_grant_requests SET status = 'approved', updated_at = ${now}
    WHERE request_id = ${input.requestId} AND status = 'pending'
  `;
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
  yield* insertRemoteBinding({
    bindingId,
    botId: request.botId,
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
  const approved = resumed.workItem.hostGrantRequest;
  if (approved?.status !== "approved") return yield* Effect.fail(invalidated);
  return { request: approved, workItem: resumed.workItem, attemptId, changes: resumed.changes };
});

export const listHostsForBot = Effect.fn("RemoteWorker.listHosts")(function* (botId: BotId) {
  const registry = yield* Effect.serviceOption(ExecutionHostRegistry);
  if (Option.isNone(registry)) return yield* Effect.fail(unavailable);
  const listed = yield* registry.value.list().pipe(Effect.mapError(() => unavailable));
  const localId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const grants = yield* readGrants(botId);
  // The registry identifies the installation. Worker placement addresses this host as "local".
  const targets = listed.hosts.flatMap<(typeof listed.hosts)[number]>((host) => {
    if (host.environmentId === localId && host.access === "local") {
      return [{ ...host, environmentId: LOCAL_TARGET_ENVIRONMENT }];
    }
    return host.environmentId === LOCAL_TARGET_ENVIRONMENT ? [] : [host];
  });
  return visibleHostProfiles(targets, grants, botId);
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

export const answerRemoteWorkerAttempt = Effect.fn("RemoteWorker.answerAttempt")(function* (
  payload: AnswerWorkRuntimeRequestPayload,
) {
  return yield* answerRemoteAttempt({
    payload,
    peer: yield* RemoteWorkerPeer,
    now: yield* nowIso,
  });
});

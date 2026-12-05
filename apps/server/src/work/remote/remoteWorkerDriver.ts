import {
  BindingId,
  BotId,
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  Revision,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
  type IsoDateTime,
} from "@exodus/contracts/protocol/identity";
import type { CommandError } from "@exodus/contracts/protocol/command";
import {
  HostGrantRequest,
  LOCAL_TARGET_ENVIRONMENT,
  completionWakeForInitiator,
  hostGrantAllows,
  isRemotePlacement,
  resolveWorkPlacement,
  visibleHostProfiles,
  type HostGrantCoverage,
  type RemoteRunLocator,
  type StartWorkerPayload,
  type WorkAttempt,
  type WorkCompletionWake,
  type WorkItem,
  type WorkOrigin,
} from "@exodus/contracts/work";
import { ExecutionHostRegistry } from "../../host/connection/peer/ExecutionHostRegistry.ts";
import { PeerMcpClient } from "../../host/connection/peer/PeerMcpClient.ts";
import { BotHostGrants } from "../../access/project-grants/BotHostGrants.ts";
import {
  FrozenWorkerDispatchActor,
  PendingWorkerDispatchPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { recordUsageCostInTx } from "../../execution/usage/usageBudget.ts";
import {
  confirmedWorkerFollowUpText,
  deliverWorkerOriginNotice,
  recordConfirmedOriginObligationInTx,
} from "../attempt/originConfirmation.ts";
import type { WorkerActor } from "../attempt/workAdmission.ts";
import { ThreadManagementService } from "../../execution/engine/threads/ThreadManagementService.ts";
import { encodeRemoteRunJson } from "../item/workRowCodec.ts";
import {
  createWaitingWorkItemInTx,
  createWorkItemWithInitialAttemptInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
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
  locatorFromLease,
  type RemoteLeaseView as RemoteLease,
  type RemoteWorkerReturn,
} from "./remoteLease.ts";

const invalidated = { _tag: "target_invalidated" } as const;
const denied = { _tag: "permission_denied" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;

type DriverError = Extract<
  CommandError,
  { readonly _tag: "target_invalidated" | "permission_denied" | "configuration_unavailable" }
>;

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
 * A target may receive a remote attempt only when this says that host can
 * execute one. The default denies every host, so an unwired executor never
 * enters the unknown-result retry path.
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

interface GrantRow {
  readonly bot_id: string;
  readonly environment_id: string;
  readonly project_id: string | null;
  readonly capability_ceiling_json: string;
  readonly status: string;
  readonly revision: number;
}

const readGrants = Effect.fn("RemoteWorker.readGrants")(function* (botId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<GrantRow>`
    SELECT bot_id, environment_id, project_id, capability_ceiling_json, status, revision
    FROM exodus_bot_host_grants
    WHERE bot_id = ${botId}
  `;
  const grants: HostGrantCoverage[] = [];
  const decodeCeiling = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
  for (const row of rows) {
    const decoded = yield* decodeCeiling(row.capability_ceiling_json).pipe(Effect.option);
    if (Option.isNone(decoded) || !Array.isArray(decoded.value)) continue;
    const ceiling = decoded.value;
    grants.push({
      botId: row.bot_id as BotId,
      environmentId: row.environment_id,
      projectId: row.project_id as ProjectId | null,
      capabilityCeiling: ceiling.filter(
        (item): item is "read" | "dispatch" => item === "read" || item === "dispatch",
      ),
      status: row.status === "revoked" ? "revoked" : "active",
    });
  }
  return grants;
});

export const environmentIsRegistered = Effect.fn("RemoteWorker.environmentRegistered")(function* (
  environmentId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [ssh] = yield* sql<{ readonly ok: number }>`
    SELECT 1 AS ok FROM exodus_ssh_managed_peers
    WHERE environment_id = ${environmentId} AND enabled = 1
  `;
  if (ssh !== undefined) return true;
  const [peer] = yield* sql<{ readonly ok: number }>`
    SELECT 1 AS ok FROM peer_environment_links WHERE environment_id = ${environmentId}
  `;
  return peer !== undefined;
});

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

export const admitRemoteStartWorker = Effect.fn("RemoteWorker.admit")(function* (input: {
  readonly actor: WorkerActor;
  readonly payload: StartWorkerPayload;
  readonly origin: WorkOrigin;
  readonly responsibleBotId: BotId;
}) {
  const placement = yield* resolveStartPlacement(input.payload);
  if (!isRemotePlacement(placement)) {
    return yield* Effect.fail(invalidated);
  }
  if (!(yield* environmentIsRegistered(placement.targetEnvironmentId))) {
    return yield* Effect.fail(invalidated);
  }
  const grants = yield* readGrants(input.responsibleBotId);
  const allowed = hostGrantAllows(
    grants,
    input.responsibleBotId,
    placement.targetEnvironmentId,
    placement.remoteProjectId,
    "dispatch",
  );
  const wake = completionWakeForInitiator(
    input.origin.initiator.kind === "bot"
      ? "bot"
      : input.origin.initiator.kind === "workflow_step"
        ? "workflow_step"
        : "automation",
  );
  if (!allowed) {
    const frozen = freezeActor(input.actor);
    if (frozen === null) return yield* Effect.fail(denied);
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
    return {
      value: { kind: "host_grant_pending" as const, request, workItem: created.workItem },
      changes: created.changes,
    };
  }
  const execution = yield* RemoteDispatchCapability;
  if (!execution.allows(placement.targetEnvironmentId)) return yield* Effect.fail(unavailable);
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
    now,
  });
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

const writeRemoteProgress = Effect.fn("RemoteWorker.writeProgress")(function* (input: {
  readonly attemptId: string;
  readonly lease: RemoteLease;
  readonly environmentId: string;
  readonly now: IsoDateTime;
}) {
  const locator = locatorFromLease(input.environmentId, input.lease);
  const remoteRunJson =
    locator === null ? null : yield* encodeRemoteRunJson(locator).pipe(Effect.orDie);
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_work_attempts
    SET phase = 'result_pending',
        run_id = COALESCE(run_id, ${input.lease.runId}),
        remote_run_json = ${remoteRunJson},
        version = version + 1,
        updated_at = ${input.now}
    WHERE attempt_id = ${input.attemptId} AND phase <> 'result_committed'
  `;
  yield* sql`
    UPDATE exodus_work_items
    SET status = 'running', waiting_reason = NULL, version = version + 1, updated_at = ${input.now}
    WHERE current_attempt_id = ${input.attemptId} AND status = 'open'
  `;
});

const writeDispatchUnknown = Effect.fn("RemoteWorker.writeUnknown")(function* (
  attemptId: string,
  now: IsoDateTime,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_work_attempts
    SET phase = 'dispatch_unknown', version = version + 1, updated_at = ${now}
    WHERE attempt_id = ${attemptId} AND phase = 'accepted'
  `;
});

const usageFacts = (usage: RemoteRunLocator["usage"] | null) => {
  if (usage === null) {
    return {
      inputTokens: null,
      outputTokens: null,
      costUnits: null,
      tokenState: "unknown" as const,
      costState: "unknown" as const,
    };
  }
  const inputTokens = usage.inputTokens;
  const outputTokens = usage.outputTokens;
  const costUnits = usage.costUnits;
  const tokenState =
    inputTokens !== null && outputTokens !== null
      ? ("known" as const)
      : inputTokens === null && outputTokens === null
        ? ("unknown" as const)
        : ("partial" as const);
  return {
    inputTokens: tokenState === "unknown" ? null : inputTokens,
    outputTokens: tokenState === "unknown" ? null : outputTokens,
    costUnits,
    tokenState,
    costState: costUnits === null ? ("unknown" as const) : ("known" as const),
  };
};

const recordRemoteUsage = Effect.fn("RemoteWorker.recordUsage")(function* (input: {
  readonly attempt: WorkAttempt;
  readonly botId: string;
  readonly environmentId: string;
  readonly now: IsoDateTime;
}) {
  const facts = usageFacts(input.attempt.remoteRun?.usage ?? null);
  const receipt = input.attempt.dispatchReceiptKey ?? input.attempt.attemptId;
  yield* recordUsageCostInTx({
    runId: `remote:${receipt}`,
    attemptId: input.attempt.attemptId,
    botId: input.botId,
    providerInstanceId: `remote:${input.environmentId}`,
    occurredAt: input.now,
    ...facts,
  });
});

const recordReturns = Effect.fn("RemoteWorker.recordReturns")(function* (input: {
  readonly attemptId: string;
  readonly initiatorKind: WorkOrigin["initiator"]["kind"];
  readonly completionWake: WorkCompletionWake;
  readonly originThreadId: string | null;
  readonly returns: ReadonlyArray<RemoteWorkerReturn>;
  readonly now: IsoDateTime;
}) {
  const sql = yield* SqlClient.SqlClient;
  for (const item of input.returns) {
    const audience =
      item.kind === "approval" ? "user" : input.initiatorKind === "bot" ? "bot" : "user";
    yield* sql`
      INSERT INTO exodus_remote_worker_returns (
        return_id, attempt_id, kind, audience, prompt, created_at
      ) VALUES (
        ${item.returnId}, ${input.attemptId}, ${item.kind}, ${audience}, ${item.prompt}, ${input.now}
      )
      ON CONFLICT(return_id) DO NOTHING
    `;
  }
  if (input.completionWake === "never" || input.originThreadId === null) return;
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threads)) return;
  for (const item of input.returns) {
    yield* threads.value
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:remote-return:${item.returnId}`),
        threadId: ThreadId.make(input.originThreadId),
        messageId: MessageId.make(`remote-return:${item.returnId}`),
        text: item.prompt,
        notification: {
          source: { kind: "command" as const },
          outcome: "unknown" as const,
          summary: item.kind === "approval" ? "Remote worker approval" : "Remote worker question",
          detail: item.prompt,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" as const },
        createdBy: "agent" as const,
        creationSource: "server" as const,
      })
      .pipe(Effect.ignore);
  }
});

const finishLocalAttempt = Effect.fn("RemoteWorker.finishLocal")(function* (input: {
  readonly attemptId: WorkAttemptId;
  readonly outcome: "completed" | "failed" | "cancelled" | "interrupted";
  readonly failureReason?: string;
  readonly now: IsoDateTime;
}) {
  const committed = yield* recordAttemptTerminalInTx({
    attemptId: input.attemptId,
    outcome: input.outcome,
    result: null,
    failureReason:
      input.failureReason !== undefined
        ? input.failureReason
        : input.outcome === "completed"
          ? null
          : input.outcome,
    now: input.now,
  });
  const attempt = committed.attempt;
  const workItem = committed.workItem;
  const wake = completionWakeOf(attempt.completionWake);
  const sql = yield* SqlClient.SqlClient;
  if (wake === "never") {
    yield* sql`DELETE FROM exodus_work_origin_confirmations WHERE attempt_id = ${attempt.attemptId}`;
    return committed;
  }
  if (workItem.origin.initiator.kind === "bot") {
    yield* recordConfirmedOriginObligationInTx(attempt.attemptId);
    const threads = yield* Effect.serviceOption(ThreadManagementService);
    if (Option.isSome(threads) && workItem.origin.conversationId !== null) {
      const [originThread] = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM exodus_execution_bindings
        WHERE binding_id = ${workItem.origin.bindingId}
      `;
      if (originThread !== undefined) {
        yield* deliverWorkerOriginNotice(threads.value.dispatch, {
          threadId: originThread.thread_id as ThreadId,
          attemptId: attempt.attemptId,
          kind: "confirmed",
          workerOutcome: input.outcome,
          text: confirmedWorkerFollowUpText({
            outcome: input.outcome,
            failureReason: attempt.failureReason,
            resultText: attempt.remoteRun?.resultText ?? null,
            cancelled: workItem.status === "cancelled",
          }),
        }).pipe(Effect.ignore);
      }
    }
  }
  return committed;
});

const applyLease = Effect.fn("RemoteWorker.applyLease")(function* (input: {
  readonly attempt: WorkAttempt;
  readonly workItem: WorkItem;
  readonly lease: RemoteLease;
  readonly now: IsoDateTime;
}) {
  const environmentId =
    input.attempt.targetEnvironmentId ?? input.workItem.targetEnvironmentId ?? "";
  if (input.lease.phase === "unknown") {
    if (input.attempt.phase === "accepted")
      yield* writeDispatchUnknown(input.attempt.attemptId, input.now);
    return;
  }
  if (input.lease.phase === "running") {
    yield* writeRemoteProgress({
      attemptId: input.attempt.attemptId,
      lease: input.lease,
      environmentId,
      now: input.now,
    });
    yield* recordReturns({
      attemptId: input.attempt.attemptId,
      initiatorKind: input.workItem.origin.initiator.kind,
      completionWake: completionWakeOf(input.attempt.completionWake),
      originThreadId: null,
      returns: input.lease.returns,
      now: input.now,
    });
    return;
  }
  yield* writeRemoteProgress({
    attemptId: input.attempt.attemptId,
    lease: input.lease,
    environmentId,
    now: input.now,
  });
  const outcome =
    input.lease.phase === "completed"
      ? "completed"
      : input.lease.phase === "failed"
        ? "failed"
        : "cancelled";
  const finished = yield* finishLocalAttempt({
    attemptId: input.attempt.attemptId,
    outcome,
    now: input.now,
  });
  yield* recordRemoteUsage({
    attempt: finished.attempt,
    botId: input.workItem.responsibleBotId,
    environmentId,
    now: input.now,
  });
  yield* recordReturns({
    attemptId: input.attempt.attemptId,
    initiatorKind: input.workItem.origin.initiator.kind,
    completionWake: completionWakeOf(input.attempt.completionWake),
    originThreadId: null,
    returns: input.lease.returns,
    now: input.now,
  });
});

/** A known refusal is terminal. Only a missing answer stays on the unknown retry path. */
const closedDispatchFailure = (phase: string, failure: PeerCallFailure): string | null => {
  if (phase === "result_pending") return null;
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
  const grants = yield* readGrants(workItem.responsibleBotId);
  const allowed = hostGrantAllows(
    grants,
    workItem.responsibleBotId,
    environmentId,
    attempt.remoteProjectId ?? null,
    "dispatch",
  );
  const registered = yield* environmentIsRegistered(environmentId);
  const receiptKey = attempt.dispatchReceiptKey;
  if (!allowed || !registered) {
    // A failed or still-running stop is not a terminal receipt. Leave the attempt
    // unconfirmed and do not accept another dispatch of this receipt.
    const stopped = yield* peer.stop(environmentId, receiptKey).pipe(Effect.result);
    if (Result.isFailure(stopped)) {
      const reason = closedDispatchFailure(attempt.phase, stopped.failure);
      if (reason !== null) {
        yield* finishLocalAttempt({
          attemptId: attempt.attemptId,
          outcome: "failed",
          failureReason: reason,
          now,
        });
        return;
      }
      if (attempt.phase === "accepted") yield* writeDispatchUnknown(attempt.attemptId, now);
      return;
    }
    if (stopped.success.phase === "unknown" || stopped.success.phase === "running") {
      if (attempt.phase === "accepted") yield* writeDispatchUnknown(attempt.attemptId, now);
      return;
    }
    yield* applyLease({ attempt, workItem, lease: stopped.success, now });
    return;
  }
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
            prompt: workItem.goal,
            completionWake: completionWakeOf(attempt.completionWake),
          })
          .pipe(Effect.result);
  if (Result.isFailure(probed)) {
    const reason = closedDispatchFailure(attempt.phase, probed.failure);
    if (reason !== null) {
      yield* finishLocalAttempt({
        attemptId: attempt.attemptId,
        outcome: "failed",
        failureReason: reason,
        now,
      });
      return;
    }
    yield* writeDispatchUnknown(attempt.attemptId, now);
    return;
  }
  yield* applyLease({ attempt, workItem, lease: probed.success, now });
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
  for (const row of rows) {
    yield* driveRemoteAttempt(WorkAttemptId.make(row.attempt_id)).pipe(Effect.ignore);
  }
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

export const decideHostGrant = Effect.fn("RemoteWorker.decideHostGrant")(function* (input: {
  readonly requestId: string;
  readonly decision: "approve" | "reject";
}) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly request_id: string;
    readonly bot_id: string;
    readonly environment_id: string;
    readonly project_id: string | null;
    readonly work_item_id: string;
    readonly status: string;
    readonly pending_payload_json: string;
    readonly created_at: string;
  }>`
    SELECT request_id, bot_id, environment_id, project_id, work_item_id, status,
           pending_payload_json, created_at
    FROM exodus_host_grant_requests
    WHERE request_id = ${input.requestId}
  `;
  if (row === undefined || row.status !== "pending") return yield* Effect.fail(invalidated);
  const now = yield* nowIso;
  if (input.decision === "reject") {
    yield* sql`
      UPDATE exodus_host_grant_requests
      SET status = 'rejected', updated_at = ${now}
      WHERE request_id = ${input.requestId} AND status = 'pending'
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
  }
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
  const workItemId = WorkItemId.make(row.work_item_id);
  const existingItem = yield* readWorkItemInTx(workItemId);
  if (existingItem === undefined) return yield* Effect.fail(unavailable);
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
    now,
  });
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

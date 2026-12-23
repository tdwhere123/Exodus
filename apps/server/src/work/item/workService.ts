import { stopCancelledWorker } from "./attemptDispatch.ts";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import {
  BindingId,
  type BotId,
  type IsoDateTime,
  type ReceiptId,
  type RequestId,
  ThreadId,
  WorkAttemptId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { ToolId } from "@exodus/contracts/execution";
import {
  CancelWorkPayload,
  MarkWorkDeliveryUiDeliveredPayload,
  MarkWorkDeliveryUserViewedPayload,
  RetryWorkPayload,
  DecideHostGrantPayload,
  DecideHostGrantResult,
  SetForkRemoteFocusPayload,
  StartWorkerCommandResult,
  LOCAL_TARGET_ENVIRONMENT,
  StartWorkerPayload,
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
  WorkDecideHostGrantCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkRetryCommand,
  WorkSetForkRemoteFocusCommand,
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
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as Context from "effect/Context";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  type FrozenWorkerDispatchActor,
  type PendingWorkerDispatchPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { BindingExecution } from "../../execution/kernel/BindingExecution.ts";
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
import {
  fingerprintRequest,
  isCommandReceiptFor,
  readInternalReceipt,
  readReceipt,
} from "../../protocol/command/CommandReceipts.ts";
import { readFrozenWorkerPrompt } from "../result/workCompletion.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import { resolveWorkerCeiling } from "../../execution/context/frozenToolAdmission.ts";
import { allowsAutonomousWorkerInTx } from "../../workspace/location/workLocationPolicy.ts";
import {
  WorkBotParticipant,
  admitResumedWorkerAttemptInTx,
  admitWorkerAttempt,
  hasWorkerGrant,
  invalidateWorkerBindingInTx,
  prepareWorkerAttempt,
  prepareWorkerAttemptForGrantResume,
  workerGrantChanged,
  type PreparedWorkerAttempt,
  type WorkerActor,
} from "../attempt/workAdmission.ts";
import {
  admitPendingGrantWorkerInTx,
  preparePendingGrantWorkerPreflight,
  type PendingGrantWorkerPreflight,
} from "./workPendingGrant.ts";
import { answerWorkRuntimeRequest } from "./workRuntimeRequestAnswer.ts";
import {
  RemoteDispatchCapability,
  admitRemoteStartWorker,
  decideHostGrant,
  driveRemoteAttempt,
  resolveStartPlacement,
  setForkRemoteFocus,
} from "../remote/remoteWorkerDriver.ts";
import { environmentIsRegistered, readGrants } from "../remote/remoteWorkerAuthorization.ts";
import { appendRetryAttempt } from "./workState.ts";
import {
  cancelWorkItemInTx,
  listWorkAttemptsForItemInTx,
  markDeliveryUiDeliveredInTx,
  markDeliveryUserViewedInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
  workAttemptChange,
} from "./workStore.ts";

export { rejectWorkItemForProjectGrantInTx } from "./workStore.ts";

const encodeRemoteAllowedToolIdsJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(ToolId)),
);
const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const internalFault = { _tag: "internal_fault" } as const;

const commandErrorOf = (error: unknown): SqlError | PreconditionError => {
  if (typeof error === "object" && error !== null && "_tag" in error) {
    if (error._tag === "SqlError") return error as SqlError;
    switch (error._tag) {
      case "target_invalidated":
      case "permission_denied":
      case "request_conflict":
      case "version_conflict":
      case "internal_fault":
      case "configuration_unavailable":
        return error as PreconditionError;
    }
  }
  return internalFault;
};

export const InternalStartWorkerCommand = "internal.work.startWorker" as const;

export interface StartWorkerRequest {
  readonly requestId: RequestId;
  readonly payload: StartWorkerPayload;
}

export type StartWorkerReceipt = {
  readonly requestId: RequestId;
  readonly receiptId: ReceiptId;
  readonly command: typeof InternalStartWorkerCommand;
  readonly outcome:
    | { readonly kind: "success"; readonly value: StartWorkerCommandResult }
    | { readonly kind: "error"; readonly error: CommandError };
  readonly createdAt: IsoDateTime;
};

const encodeStartWorkerResultSchema = Schema.encodeEffect(StartWorkerCommandResult);
const decodeStartWorkerResultSchema = Schema.decodeUnknownEffect(StartWorkerCommandResult);
const decodeJsonValue = Schema.decodeUnknownEffect(Schema.Json);

const encodeStartWorkerResultJson = (
  value: StartWorkerCommandResult,
): Effect.Effect<Schema.Json, Schema.SchemaError> =>
  encodeStartWorkerResultSchema(value).pipe(Effect.flatMap((encoded) => decodeJsonValue(encoded)));

const decodePayload = <S extends Schema.ConstraintDecoder<unknown, never>>(
  schema: S,
  payload: unknown,
) => Schema.decodeEffect(schema)(payload).pipe(Effect.mapError(() => unavailable));

const decode = <S extends Schema.ConstraintDecoder<unknown, never>>(
  schema: S,
  envelope: CommandEnvelope,
) => decodePayload(schema, envelope.payload);

const remoteAttempt = (attempt: WorkAttempt) =>
  isRemotePlacement({
    targetEnvironmentId: attempt.targetEnvironmentId ?? LOCAL_TARGET_ENVIRONMENT,
  });

export type WorkCommandTag =
  | typeof WorkCancelCommand
  | typeof WorkRetryCommand
  | typeof WorkMarkUiDeliveredCommand
  | typeof WorkMarkUserViewedCommand
  | typeof WorkAnswerRuntimeRequestCommand
  | typeof WorkSetForkRemoteFocusCommand
  | typeof WorkDecideHostGrantCommand;

export type StartWorkerActor = Exclude<WorkerActor, { readonly kind: "retry" }>;

export interface StartWorkerOptions {
  readonly ancestorBotIds?: ReadonlyArray<BotId> | undefined;
}

const withWorkflowAncestorBots = (
  actor: StartWorkerActor,
  options?: StartWorkerOptions,
): StartWorkerActor => {
  if (actor.kind !== "workflow_step") return actor;
  const merged = [
    ...new Set([...(actor.ancestorBotIds ?? []), ...(options?.ancestorBotIds ?? [])]),
  ];
  return merged.length === 0
    ? { kind: actor.kind, runId: actor.runId, stepName: actor.stepName }
    : { kind: actor.kind, runId: actor.runId, stepName: actor.stepName, ancestorBotIds: merged };
};

export interface PreparedWorkItemApprovalResume {
  readonly workItemId: WorkItemId;
  readonly payload: StartWorkerPayload;
  readonly actor: FrozenWorkerDispatchActor;
  readonly prepared: PreparedWorkerAttempt;
}

export class WorkService extends Context.Service<
  WorkService,
  {
    readonly startWorker: (
      request: StartWorkerRequest,
      actor: StartWorkerActor,
      options?: StartWorkerOptions,
    ) => Effect.Effect<StartWorkerReceipt, CommandError>;
    readonly dispatch: <K extends WorkCommandTag>(
      envelope: CommandEnvelope<K>,
    ) => Effect.Effect<CommandReceipt<K>, CommandError>;
    readonly prepareWorkItemApprovalResume: (
      request: ProjectGrantRequest,
      pendingPayload: PendingWorkerDispatchPayload,
    ) => Effect.Effect<PreparedWorkItemApprovalResume, PreconditionError>;
    readonly admitResumedWorkerInTx: (resume: PreparedWorkItemApprovalResume) => Effect.Effect<
      {
        readonly attemptId: WorkAttempt["attemptId"];
        readonly value: {
          readonly workItem: WorkItem;
          readonly attempt: WorkAttempt;
          readonly workerBindingId: WorkAttempt["bindingId"];
          readonly childThreadId: WorkAttempt["childThreadId"];
        };
        readonly changes: ReadonlyArray<DomainProjectionChange>;
        readonly effects: Effect.Success<
          ReturnType<typeof admitResumedWorkerAttemptInTx>
        >["effects"];
      },
      PreconditionError | SqlError,
      SqlClient.SqlClient
    >;
  }
>()("@exodus/server/work/item/workService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* CommandAdmission;
  const threads = yield* BindingExecution;
  const authorization = yield* SourceAuthorization;
  const workBotParticipant = yield* WorkBotParticipant;
  const locationFs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const locationPath = yield* Effect.serviceOption(Path.Path);
  const provideWorkLocation = <A, E, R>(effect: Effect.Effect<A, E, R>) => {
    if (Option.isSome(locationFs))
      effect = Effect.provideService(effect, FileSystem.FileSystem, locationFs.value);
    if (Option.isSome(locationPath))
      effect = Effect.provideService(effect, Path.Path, locationPath.value);
    return effect;
  };
  const provideBotParticipant = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, WorkBotParticipant, workBotParticipant);

  type PreparedWorkerState =
    | { readonly kind: "ready"; readonly attempt: PreparedWorkerAttempt }
    | { readonly kind: "grant_required" }
    | {
        readonly kind: "pending_grant";
        readonly actor: FrozenWorkerDispatchActor;
        readonly preflight: PendingGrantWorkerPreflight;
      };

  const prepareWorkerState = Effect.fn("WorkService.prepareState")(function* (
    ready: boolean,
    payload: StartWorkerPayload,
    actor: WorkerActor,
    retry: boolean,
  ) {
    if (ready) {
      const state: PreparedWorkerState = {
        kind: "ready",
        attempt: yield* prepareWorkerAttempt(payload, actor, retry),
      };
      return state;
    }
    if (actor.kind === "automation" || actor.kind === "retry" || retry) {
      const state: PreparedWorkerState = { kind: "grant_required" };
      return state;
    }
    const frozenActor: FrozenWorkerDispatchActor = actor;
    const state: PreparedWorkerState = {
      kind: "pending_grant",
      actor: frozenActor,
      preflight: yield* preparePendingGrantWorkerPreflight(payload, frozenActor),
    };
    return state;
  });

  const prepareWorkerExecution = Effect.fn("WorkService.prepare")(function* (
    payload: StartWorkerPayload,
    actor: WorkerActor,
    retry: boolean,
  ) {
    const ready =
      payload.projectId === null ||
      (yield* hasWorkerGrant(payload.responsibleBotId, payload.projectId));
    return yield* Effect.result(prepareWorkerState(ready, payload, actor, retry));
  });

  type PrepareContext = Effect.Services<ReturnType<typeof prepareWorkerExecution>>;
  const runtime = yield* Effect.context<PrepareContext>();

  const toStartWorkerReceipt = Effect.fn("WorkService.decodeReceipt")(function* (
    receipt: Awaited<Effect.Success<ReturnType<CommandAdmission["Service"]["admitInternal"]>>>,
  ): Effect.fn.Return<StartWorkerReceipt, CommandError> {
    if (receipt.outcome.kind === "error") {
      return {
        requestId: receipt.requestId,
        receiptId: receipt.receiptId,
        command: InternalStartWorkerCommand,
        createdAt: receipt.createdAt as IsoDateTime,
        outcome: receipt.outcome,
      };
    }
    const decoded = yield* decodeStartWorkerResultSchema(receipt.outcome.value).pipe(
      Effect.mapError(() => internalFault),
    );
    return {
      requestId: receipt.requestId,
      receiptId: receipt.receiptId,
      command: InternalStartWorkerCommand,
      createdAt: receipt.createdAt as IsoDateTime,
      outcome: { kind: "success", value: decoded },
    };
  });

  const resolveStartWorkerReplay = Effect.fn("WorkService.resolveStartReplay")(function* (
    request: StartWorkerRequest,
    payload: StartWorkerPayload,
  ): Effect.fn.Return<StartWorkerReceipt | undefined, CommandError> {
    const stored = yield* readInternalReceipt(sql, request.requestId).pipe(
      Effect.mapError(() => internalFault),
    );
    if (stored === undefined) return undefined;
    const fingerprint = fingerprintRequest({
      command: InternalStartWorkerCommand,
      payload,
    });
    if (
      stored.requestDigest !== fingerprint.requestDigest ||
      stored.payloadHash !== fingerprint.payloadHash ||
      stored.command !== InternalStartWorkerCommand
    ) {
      return yield* Effect.fail({
        _tag: "request_conflict",
        requestId: request.requestId,
      } as const);
    }
    return yield* toStartWorkerReceipt(stored.receipt);
  });

  const resolveCommandReplayImpl = Effect.fn("WorkService.resolveReceipt")(function* (
    envelope: CommandEnvelope<WorkCommandTag>,
  ): Effect.fn.Return<CommandReceipt<WorkCommandTag> | undefined, CommandError> {
    const stored = yield* readReceipt(sql, envelope.requestId).pipe(
      Effect.mapError(() => internalFault),
    );
    if (stored === undefined) return undefined;
    const fingerprint = fingerprintRequest(envelope);
    if (
      stored.requestDigest !== fingerprint.requestDigest ||
      stored.payloadHash !== fingerprint.payloadHash ||
      !isCommandReceiptFor(stored.receipt, envelope.command)
    ) {
      return yield* Effect.fail({
        _tag: "request_conflict",
        requestId: envelope.requestId,
      } as const);
    }
    return stored.receipt;
  });
  function resolveReceipt<E extends CommandEnvelope<WorkCommandTag>>(
    envelope: E,
  ): Effect.Effect<CommandReceipt<E["command"]> | undefined, CommandError>;
  function resolveReceipt(envelope: CommandEnvelope<WorkCommandTag>) {
    return resolveCommandReplayImpl(envelope);
  }

  const admitStartWorker = Effect.fn("WorkService.admitStart")(function* (
    requestId: RequestId,
    payload: StartWorkerPayload,
    actor: WorkerActor,
  ) {
    const placement = yield* resolveStartPlacement(payload).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(() => internalFault),
    );
    if (isRemotePlacement(placement)) {
      if (payload.externalMcp) return yield* Effect.fail({ _tag: "permission_denied" } as const);
      return yield* admission.admitInternal(
        {
          requestId,
          command: InternalStartWorkerCommand,
          payload,
          encodeValue: encodeStartWorkerResultJson,
        },
        Effect.gen(function* () {
          const admitted = yield* admitRemoteStartWorker({
            actor,
            payload,
            origin: payload.origin,
            responsibleBotId: payload.responsibleBotId,
          }).pipe(Effect.mapError((error) => commandErrorOf(error)));
          return {
            value: admitted.value as StartWorkerCommandResult,
            changes: [...admitted.changes],
            effects: [] as const,
          };
        }),
      );
    }
    const prepared = yield* prepareWorkerExecution(payload, actor, false).pipe(
      Effect.provide(runtime),
      provideBotParticipant,
      Effect.catchTags({ SqlError: () => Effect.fail(internalFault) }),
    );
    return yield* admission.admitInternal(
      {
        requestId,
        command: InternalStartWorkerCommand,
        payload,
        encodeValue: encodeStartWorkerResultJson,
      },
      Effect.gen(function* () {
        if (Result.isFailure(prepared)) return yield* Effect.fail(prepared.failure);
        const plan = prepared.success;
        if (plan.kind === "pending_grant") {
          return yield* admitPendingGrantWorkerInTx(payload, plan.actor, plan.preflight);
        }
        return yield* admitWorkerAttempt(
          payload,
          actor,
          plan.kind === "ready" ? plan.attempt : undefined,
          authorization,
        );
      }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) })),
    );
  });

  const startWorker: WorkService["Service"]["startWorker"] = Effect.fn("WorkService.startWorker")(
    function* (request, rawActor, options) {
      const actor = withWorkflowAncestorBots(rawActor, options);
      const payload = yield* decodePayload(StartWorkerPayload, request.payload);
      if (
        (actor.kind === "bot" &&
          (payload.origin.initiator.kind !== "bot" ||
            payload.origin.initiator.botId !== actor.caller.botId ||
            payload.responsibleBotId !== actor.caller.botId)) ||
        (actor.kind === "automation" &&
          (payload.origin.initiator.kind !== "automation" ||
            payload.origin.initiator.deliveryId !== actor.deliveryId)) ||
        (actor.kind === "workflow_step" &&
          (payload.origin.initiator.kind !== "workflow_step" ||
            payload.origin.initiator.runId !== actor.runId ||
            payload.origin.initiator.stepName !== actor.stepName))
      ) {
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      }
      const replay = yield* resolveStartWorkerReplay(request, payload);
      if (replay !== undefined) return replay;

      const receipt = yield* admitStartWorker(request.requestId, payload, actor).pipe(
        Effect.catchDefect((defect) =>
          defect === workerGrantChanged
            ? admitStartWorker(request.requestId, payload, actor)
            : Effect.die(defect),
        ),
        Effect.catchDefect((defect) =>
          defect === workerGrantChanged ? Effect.fail(invalidated) : Effect.die(defect),
        ),
      );
      const decoded = yield* toStartWorkerReceipt(receipt);
      if (
        decoded.outcome.kind === "success" &&
        "attempt" in decoded.outcome.value &&
        remoteAttempt(decoded.outcome.value.attempt)
      ) {
        yield* driveRemoteAttempt(decoded.outcome.value.attempt.attemptId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.catch((cause) =>
            Effect.logWarning("Remote worker dispatch will be retried by reconciliation", cause),
          ),
        );
        const events = yield* Effect.serviceOption(OrchestrationEventStore);
        if (Option.isSome(events)) {
          yield* events.value.notifyExodusCommitted;
        }
      }
      return decoded;
    },
    provideWorkLocation,
  );

  const answer = (envelope: CommandEnvelope<typeof WorkAnswerRuntimeRequestCommand>) =>
    answerWorkRuntimeRequest(admission, envelope);

  const retryWork = Effect.fn("WorkService.retry")(function* (
    envelope: CommandEnvelope<typeof WorkRetryCommand>,
  ): Effect.fn.Return<CommandReceipt<typeof WorkRetryCommand>, CommandError> {
    const replay = yield* resolveReceipt(envelope);
    if (replay !== undefined) return replay;
    const payload = yield* decode(RetryWorkPayload, envelope);
    const item = yield* readWorkItemInTx(payload.workItemId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(() => internalFault),
    );
    if (
      item === undefined ||
      item.currentAttemptId === null ||
      (item.status === "waiting" &&
        (item.waitingReason === "project_grant_approval" ||
          item.waitingReason === "host_grant_approval"))
    ) {
      return yield* Effect.fail(invalidated);
    }
    if (item.origin.conversationId === null) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    const previous = yield* readWorkAttemptInTx(item.currentAttemptId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(() => internalFault),
    );
    if (previous === undefined) return yield* Effect.fail(invalidated);
    const placement = resolveWorkPlacement({
      targetEnvironmentId: previous.targetEnvironmentId ?? item.targetEnvironmentId,
      remoteProjectId: previous.remoteProjectId ?? item.remoteProjectId,
      workspaceStrategy: previous.workspaceStrategy ?? item.workspaceStrategy,
    });
    const { targetEnvironmentId, remoteProjectId, workspaceStrategy } = placement;
    if (isRemotePlacement({ targetEnvironmentId })) {
      const storedPrompt = yield* sql<{ readonly prompt: string | null }>`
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
      const receipt = yield* admission.admit(
        envelope,
        Effect.gen(function* () {
          const currentItem = yield* readWorkItemInTx(payload.workItemId);
          if (
            currentItem === undefined ||
            currentItem.currentAttemptId !== previous.attemptId ||
            (currentItem.status === "waiting" &&
              (currentItem.waitingReason === "project_grant_approval" ||
                currentItem.waitingReason === "host_grant_approval"))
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
            expectedVersion: payload.expectedVersion ?? null,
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
        }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) })),
      );
      if (receipt.outcome.kind === "success" && remoteAttempt(receipt.outcome.value.attempt)) {
        yield* driveRemoteAttempt(receipt.outcome.value.attempt.attemptId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.catch((cause) =>
            Effect.logWarning(
              "Remote worker retry dispatch will be retried by reconciliation",
              cause,
            ),
          ),
        );
        const events = yield* Effect.serviceOption(OrchestrationEventStore);
        if (Option.isSome(events)) {
          yield* events.value.notifyExodusCommitted;
        }
      }
      return receipt;
    }
    const frozen =
      previous.executionSnapshotId == null
        ? undefined
        : yield* readExecutionSnapshot({ snapshotId: previous.executionSnapshotId }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.mapError(() => internalFault),
          );
    if (previous.executionSnapshotId && !frozen) return yield* Effect.fail(invalidated);
    const retryActor: WorkerActor = { kind: "retry", versions: frozen?.managedSkillVersions ?? {} };
    const task = frozen?.externalMcp;
    const modelSelection = payload.modelSelection ?? frozen?.modelSelection;
    const prompt =
      payload.prompt ??
      (yield* readFrozenWorkerPrompt(previous, item, frozen?.workerRequiredArtifacts).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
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
    const prepared = yield* prepareWorkerExecution(retryStartPayload, retryActor, true).pipe(
      Effect.provide(runtime),
      provideBotParticipant,
      Effect.catchTags({ SqlError: () => Effect.fail(internalFault) }),
    );
    return yield* admission.admit(
      envelope,
      Effect.gen(function* () {
        if (Result.isFailure(prepared)) return yield* Effect.fail(prepared.failure);
        const currentItem = yield* readWorkItemInTx(payload.workItemId);
        if (
          currentItem === undefined ||
          currentItem.currentAttemptId !== previous.attemptId ||
          (currentItem.status === "waiting" &&
            currentItem.waitingReason === "project_grant_approval")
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
            (yield* readInternalReceipt(sql, workerDispatchId(responsibleBotId, workItemId))) ||
            !(yield* hasExternalMcpGrant(
              sql,
              responsibleBotId,
              { mode: "delegated", task },
              projectId,
            )))
        )
          return yield* Effect.fail({ _tag: "permission_denied" } as const);
        return yield* admitWorkerAttempt(
          retryStartPayload,
          retryActor,
          prepared.success.kind === "ready" ? prepared.success.attempt : undefined,
          authorization,
          currentItem,
        );
      }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) })),
    );
  });

  const dispatchImpl = Effect.fn("WorkService.dispatch")(function* (
    envelope: CommandEnvelope<WorkCommandTag>,
  ): Effect.fn.Return<CommandReceipt<WorkCommandTag>, CommandError> {
    switch (envelope.command) {
      case WorkCancelCommand: {
        const payload = yield* decode(CancelWorkPayload, envelope);
        const receipt = yield* admission.admit(
          envelope,
          Effect.gen(function* () {
            const result = yield* cancelWorkItemInTx(payload).pipe(
              Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) }),
            );
            const { changes, unstartedAttempts, ...value } = result;
            const bindingIds = new Set(unstartedAttempts.map((attempt) => attempt.bindingId));
            if (value.cancelledAttempt !== null) bindingIds.add(value.cancelledAttempt.bindingId);
            const bindings = yield* Effect.forEach(bindingIds, invalidateWorkerBindingInTx);
            return { value, changes: [...changes, ...bindings.flat()], effects: [] as const };
          }),
        );
        if (receipt.outcome.kind === "success") {
          const attempt = yield* readWorkItemInTx(payload.workItemId).pipe(
            Effect.flatMap((item) =>
              item?.currentAttemptId == null
                ? Effect.undefined
                : readWorkAttemptInTx(item.currentAttemptId),
            ),
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.mapError(() => internalFault),
          );
          if (
            attempt?.runId != null &&
            attempt.phase !== "result_committed" &&
            !remoteAttempt(attempt)
          ) {
            yield* stopCancelledWorker(threads, attempt);
          }
        }
        return receipt;
      }
      case WorkRetryCommand:
        return yield* retryWork(envelope);
      case WorkMarkUiDeliveredCommand:
        return yield* admission.admit(
          envelope,
          decode(MarkWorkDeliveryUiDeliveredPayload, envelope).pipe(
            Effect.flatMap(markDeliveryUiDeliveredInTx),
            Effect.map(({ delivery, changes }) => ({
              value: { delivery },
              changes,
              effects: [] as const,
            })),
          ),
        );
      case WorkMarkUserViewedCommand:
        return yield* admission.admit(
          envelope,
          decode(MarkWorkDeliveryUserViewedPayload, envelope).pipe(
            Effect.flatMap(markDeliveryUserViewedInTx),
            Effect.map(({ delivery, changes }) => ({
              value: { delivery },
              changes,
              effects: [] as const,
            })),
          ),
        );
      case WorkAnswerRuntimeRequestCommand:
        return yield* answer(envelope);
      case WorkSetForkRemoteFocusCommand:
        return yield* admission.admit(
          envelope,
          decode(SetForkRemoteFocusPayload, envelope).pipe(
            Effect.flatMap(setForkRemoteFocus),
            Effect.map((value) => ({ value, changes: [], effects: [] as const })),
          ),
        );
      case WorkDecideHostGrantCommand: {
        const payload = yield* decode(DecideHostGrantPayload, envelope);
        const receipt = yield* admission.admit(
          envelope,
          Effect.gen(function* () {
            const decided = yield* decideHostGrant(payload).pipe(
              Effect.mapError((error) => commandErrorOf(error)),
            );
            return {
              value: {
                request: decided.request,
                workItem: decided.workItem,
              } as DecideHostGrantResult,
              changes: [],
              effects: [] as const,
            };
          }),
        );
        if (receipt.outcome.kind === "success" && payload.decision === "approve") {
          const current = receipt.outcome.value.workItem.currentAttemptId;
          if (current !== null) {
            yield* driveRemoteAttempt(current).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.ignore,
            );
            const events = yield* Effect.serviceOption(OrchestrationEventStore);
            if (Option.isSome(events)) {
              yield* events.value.notifyExodusCommitted;
            }
          }
        }
        return receipt;
      }
    }
  });

  const prepareWorkItemApprovalResume: WorkService["Service"]["prepareWorkItemApprovalResume"] =
    Effect.fn("WorkService.prepareApprovalResume")(function* (request, pendingPayload) {
      if (
        request.targetKind !== "worker_dispatch" ||
        request.workItemId === null ||
        pendingPayload.payload.projectId !== request.projectId ||
        pendingPayload.payload.responsibleBotId !== request.botId
      ) {
        return yield* Effect.fail(invalidated);
      }
      const workItem = yield* readWorkItemInTx(request.workItemId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => internalFault),
      );
      if (
        workItem === undefined ||
        workItem.status !== "waiting" ||
        workItem.waitingReason !== "project_grant_approval" ||
        workItem.currentAttemptId !== null
      ) {
        return yield* Effect.fail(invalidated);
      }
      const prepared = yield* prepareWorkerAttemptForGrantResume(
        pendingPayload.payload,
        pendingPayload.actor,
      ).pipe(
        Effect.provide(runtime),
        provideBotParticipant,
        Effect.catchTags({ SqlError: () => Effect.fail(internalFault) }),
      );
      return {
        workItemId: workItem.workItemId,
        payload: pendingPayload.payload,
        actor: pendingPayload.actor,
        prepared,
      };
    }, provideWorkLocation);

  const admitResumedWorkerInTx: WorkService["Service"]["admitResumedWorkerInTx"] = Effect.fn(
    "WorkService.admitResumedWorkerInTx",
  )(function* (resume) {
    const workItem = yield* readWorkItemInTx(resume.workItemId).pipe(
      Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) }),
    );
    if (
      workItem === undefined ||
      workItem.status !== "waiting" ||
      workItem.waitingReason !== "project_grant_approval" ||
      workItem.currentAttemptId !== null
    ) {
      return yield* Effect.fail(invalidated);
    }
    return yield* admitResumedWorkerAttemptInTx(
      workItem,
      resume.payload,
      resume.actor,
      resume.prepared,
      authorization,
    ).pipe(
      provideBotParticipant,
      Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) }),
    );
  }, provideWorkLocation);

  function dispatch<K extends WorkCommandTag>(
    envelope: CommandEnvelope<K>,
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatch(envelope: CommandEnvelope<WorkCommandTag>) {
    return dispatchImpl(envelope).pipe(provideBotParticipant, provideWorkLocation);
  }

  return WorkService.of({
    startWorker,
    dispatch,
    prepareWorkItemApprovalResume,
    admitResumedWorkerInTx,
  });
});

export const layer = Layer.effect(WorkService, make);

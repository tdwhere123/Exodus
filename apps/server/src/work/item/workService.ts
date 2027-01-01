import { stopCancelledWorker } from "./attemptDispatch.ts";
import { claimMatterWorkInTx, workflowMatterIdInTx } from "../matter/matterWork.ts";
import { hasReviewedRemoteRunInTx } from "../remote/reviewedRemoteScope.ts";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import {
  type BotId,
  type IsoDateTime,
  type ReceiptId,
  type RequestId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  CancelWorkPayload,
  MarkWorkDeliveryUiDeliveredPayload,
  MarkWorkDeliveryUserViewedPayload,
  DecideHostGrantPayload,
  StartWorkerCommandResult,
  LOCAL_TARGET_ENVIRONMENT,
  StartWorkerPayload,
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
  WorkDecideHostGrantCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkRetryCommand,
  isRemotePlacement,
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
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  type FrozenWorkerDispatchActor,
  type PendingWorkerDispatchPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { BindingExecution } from "../../execution/kernel/BindingExecution.ts";
import { ServerSettingsService } from "../../host/settings/serverSettings.ts";
import { BotHostGrants } from "../../access/project-grants/BotHostGrants.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import {
  CommandAdmission,
  type PreconditionError,
} from "../../execution/binding/CommandAdmission.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { hasActiveProjectGrantInTx } from "../../access/project-grants/ProjectGrants.ts";
import {
  fingerprintRequest,
  isCommandReceiptFor,
  readInternalReceipt,
  readReceipt,
} from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  WorkBotParticipant,
  admitResumedWorkerAttemptInTx,
  admitWorkerAttempt,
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
import { makeRetryWork } from "./workRetry.ts";
import {
  admitRemoteStartWorker,
  decideHostGrant,
  driveRemoteAttempt,
  resolveStartPlacement,
} from "../remote/remoteWorkerDriver.ts";
import {
  cancelWorkItemInTx,
  markDeliveryUiDeliveredInTx,
  markDeliveryUserViewedInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
} from "./workStore.ts";

export { rejectWorkItemForProjectGrantInTx } from "./workStore.ts";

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
  const hostGrants = yield* Effect.serviceOption(BotHostGrants);
  const locationFs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const locationPath = yield* Effect.serviceOption(Path.Path);
  const settings = yield* Effect.serviceOption(ServerSettingsService);
  const provideWorkContext = <A, E, R>(effect: Effect.Effect<A, E, R>) => {
    if (Option.isSome(settings))
      effect = Effect.provideService(effect, ServerSettingsService, settings.value);
    if (Option.isSome(locationFs))
      effect = Effect.provideService(effect, FileSystem.FileSystem, locationFs.value);
    if (Option.isSome(locationPath))
      effect = Effect.provideService(effect, Path.Path, locationPath.value);
    return effect;
  };
  const provideBotParticipant = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, WorkBotParticipant, workBotParticipant);

  type PreparedWorkerState =
    | { readonly kind: "ready"; readonly attempt: PreparedWorkerAttempt; readonly prior?: WorkItem }
    | { readonly kind: "grant_required" }
    | {
        readonly kind: "pending_grant";
        readonly actor: FrozenWorkerDispatchActor;
        readonly preflight: PendingGrantWorkerPreflight;
      };

  // A resumed step keeps its WorkItem. Only the engine's new round after a known
  // failure may append an attempt, never another key for the same round.
  const resumedStepWork = Effect.fn("WorkService.resumedStepWork")(function* (
    actor: Extract<WorkerActor, { kind: "workflow_step" }>,
    payload: StartWorkerPayload,
  ) {
    const [previous] = yield* sql<{ id: WorkItemId; version: number }>`
      SELECT work.work_item_id AS id, work.version FROM exodus_work_items AS work
      JOIN workflow_steps AS step ON step.run_id = work.workflow_run_id AND step.name = work.workflow_step_name
      JOIN exodus_work_attempts AS attempt ON attempt.attempt_id = work.current_attempt_id
      WHERE step.run_id = ${actor.runId} AND step.name = ${actor.stepName}
        AND step.attempts > attempt.attempt_ordinal AND work.status = 'waiting'
        AND work.waiting_reason = 'failed' AND attempt.phase = 'result_committed'
        AND attempt.terminal_outcome = 'failed' AND attempt.is_archived_late_result = 0
    `;
    if (!previous) return;
    const prior = yield* readWorkItemInTx(previous.id).pipe(
      Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) }),
    );
    if (
      !prior ||
      prior.version !== previous.version ||
      prior.status !== "waiting" ||
      prior.waitingReason !== "failed" ||
      prior.responsibleBotId !== payload.responsibleBotId ||
      prior.projectId !== payload.projectId ||
      prior.goal !== payload.goal ||
      prior.completionCondition !== payload.completionCondition
    ) {
      return yield* Effect.fail(invalidated);
    }
    return prior;
  });

  const prepareWorkerState = Effect.fn("WorkService.prepareState")(function* (
    ready: boolean,
    payload: StartWorkerPayload,
    actor: WorkerActor,
    retry: boolean,
    assignedWorkItemId?: WorkItemId,
  ) {
    if (
      actor.kind === "workflow_step" &&
      (payload.causalRootId !== undefined || payload.causalDepth !== undefined)
    ) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    if (ready) {
      const prior =
        actor.kind === "workflow_step" ? yield* resumedStepWork(actor, payload) : undefined;
      const state: PreparedWorkerState = {
        kind: "ready",
        ...(prior ? { prior } : {}),
        attempt: yield* prepareWorkerAttempt(
          payload,
          actor,
          retry || !!prior,
          prior?.workItemId ?? assignedWorkItemId,
        ),
      };
      return state;
    }
    if (
      actor.kind === "automation" ||
      actor.kind === "retry" ||
      retry ||
      (actor.kind === "workflow_step" && (yield* workflowMatterIdInTx(actor.runId)) !== undefined)
    ) {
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
    assignedWorkItemId?: WorkItemId,
  ) {
    const ready =
      payload.projectId === null ||
      (yield* hasActiveProjectGrantInTx(payload.responsibleBotId, payload.projectId));
    return yield* Effect.result(
      prepareWorkerState(ready, payload, actor, retry, assignedWorkItemId),
    );
  });

  type PrepareContext = Effect.Services<ReturnType<typeof prepareWorkerExecution>>;
  // Preparation resources belong to each admission, never the service layer's scope.
  const runtime = (yield* Effect.context<PrepareContext>()).pipe(Context.omit(Scope.Scope));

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
      if (payload.externalMcp || payload.outputSchema !== undefined)
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      return yield* admission.admitInternal(
        {
          requestId,
          command: InternalStartWorkerCommand,
          payload,
          encodeValue: encodeStartWorkerResultJson,
        },
        Effect.gen(function* () {
          if (actor.kind === "bot") yield* claimMatterWorkInTx(actor, null);
          if (
            (actor.kind === "workflow_step" &&
              (yield* workflowMatterIdInTx(actor.runId)) !== undefined) ||
            (actor.kind === "automation" && actor.matterId !== undefined)
          )
            return yield* Effect.fail({ _tag: "permission_denied" } as const);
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
    if (
      actor.kind === "workflow_step" &&
      (yield* hasReviewedRemoteRunInTx(actor.runId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => internalFault),
      ))
    )
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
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
          plan.kind === "ready" ? plan.prior : undefined,
        );
      }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) })),
    );
  }, Effect.scoped);

  const startWorker: WorkService["Service"]["startWorker"] = Effect.fn("WorkService.startWorker")(
    function* (request, rawActor, options) {
      const actor = withWorkflowAncestorBots(rawActor, options);
      const payload = yield* decodePayload(StartWorkerPayload, request.payload);
      // Structured results are an internal local workflow contract, not a new Bot or remote capability.
      if (
        payload.outputSchema !== undefined &&
        (actor.kind !== "workflow_step" ||
          payload.parentRunId != null ||
          payload.externalMcp !== undefined ||
          payload.remoteProjectId != null ||
          (payload.targetEnvironmentId !== undefined &&
            payload.targetEnvironmentId !== LOCAL_TARGET_ENVIRONMENT))
      )
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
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
    provideWorkContext,
  );

  const answer = (envelope: CommandEnvelope<typeof WorkAnswerRuntimeRequestCommand>) =>
    answerWorkRuntimeRequest(admission, envelope).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );

  const retryWork = makeRetryWork({
    sql,
    admission,
    authorization,
    resolveReceipt,
    prepareLocalRetry: (retryStartPayload, retryActor, workItemId) =>
      prepareWorkerExecution(retryStartPayload, retryActor, true, workItemId).pipe(
        Effect.provide(runtime),
        provideBotParticipant,
        Effect.catchTags({ SqlError: () => Effect.fail(internalFault) }),
      ),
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
      case WorkDecideHostGrantCommand: {
        const payload = yield* decode(DecideHostGrantPayload, envelope);
        // Admission skips the write on receipt replay. Only the new commit drives a dispatch.
        let resumed = false;
        const receipt = yield* admission.admit(
          envelope,
          Effect.gen(function* () {
            const decision = decideHostGrant(payload);
            const decided = yield* (
              Option.isSome(hostGrants)
                ? Effect.provideService(decision, BotHostGrants, hostGrants.value)
                : decision
            ).pipe(Effect.mapError(commandErrorOf));
            resumed = decided.attemptId !== null;
            return {
              value: {
                request: decided.request,
                workItem: decided.workItem,
              },
              changes: [...decided.changes],
              effects: [] as const,
            };
          }),
        );
        if (receipt.outcome.kind === "success" && resumed) {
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
        workItem.workItemId,
      ).pipe(
        Effect.provide(runtime),
        provideBotParticipant,
        Effect.scoped,
        Effect.catchTags({ SqlError: () => Effect.fail(internalFault) }),
      );
      return {
        workItemId: workItem.workItemId,
        payload: pendingPayload.payload,
        actor: pendingPayload.actor,
        prepared,
      };
    }, provideWorkContext);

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
  }, provideWorkContext);

  function dispatch<K extends WorkCommandTag>(
    envelope: CommandEnvelope<K>,
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatch(envelope: CommandEnvelope<WorkCommandTag>) {
    return dispatchImpl(envelope).pipe(provideBotParticipant, provideWorkContext);
  }

  return WorkService.of({
    startWorker,
    dispatch,
    prepareWorkItemApprovalResume,
    admitResumedWorkerInTx,
  });
});

export const layer = Layer.effect(WorkService, make);

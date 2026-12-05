import type { ProjectGrantRequest } from "@exodus/contracts/access";
import {
  CommandId,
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
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  createProjectGrantRequestInTx,
  type FrozenWorkerDispatchActor,
  type PendingWorkerDispatchPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { ThreadManagementService } from "../../execution/engine/threads/ThreadManagementService.ts";
import {
  CommandAdmission,
  type PreconditionError,
} from "../../execution/binding/CommandAdmission.ts";
import {
  requireActiveBot,
  requireExpectedVersion,
} from "../../protocol/command/CommandPreconditions.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  fingerprintRequest,
  isCommandReceiptFor,
  readInternalReceipt,
  readReceipt,
} from "../../protocol/command/CommandReceipts.ts";
import { readFrozenWorkerPrompt } from "../result/workCompletion.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import {
  WorkBotParticipant,
  admitResumedWorkerAttemptInTx,
  admitWorkerAttempt,
  hasWorkerGrant,
  invalidateWorkerBindingInTx,
  prepareWorkerAttempt,
  prepareWorkerAttemptForGrantResume,
  readWorkerOrigin,
  requireWorkflowAncestorBotsInTx,
  resolveOriginWorkOrigin,
  resolveParent,
  resolveWorkerAudience,
  revalidateWorkerTarget,
  verifyWorkerExplicitSources,
  verifyWorkflowStepRunningInTx,
  workerGrantChanged,
  type PreparedWorkerAttempt,
  type WorkerActor,
} from "../attempt/workAdmission.ts";
import { requireActiveNonScratchProject } from "../attempt/workerWorkspacePreparation.ts";
import { answerWorkRuntimeRequest } from "./workRuntimeRequestAnswer.ts";
import {
  admitRemoteStartWorker,
  decideHostGrant,
  driveRemoteAttempt,
  resolveStartPlacement,
  setForkRemoteFocus,
} from "../remote/remoteWorkerDriver.ts";
import {
  cancelWorkItemInTx,
  createWaitingWorkItemForProjectGrantInTx,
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

export const workerStopCommand = (attempt: Pick<WorkAttempt, "attemptId" | "childThreadId">) => ({
  type: "thread.stop" as const,
  commandId: CommandId.make(`server:exodus:worker-stop:${attempt.attemptId}`),
  threadId: attempt.childThreadId,
  reason: "Worker cancelled by user.",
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
  const threads = yield* ThreadManagementService;
  const authorization = yield* SourceAuthorization;
  const workBotParticipant = yield* WorkBotParticipant;
  const provideBotParticipant = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, WorkBotParticipant, workBotParticipant);
  const retryActor: WorkerActor = { kind: "retry" };

  const preparePendingGrantWorkerPreflight = Effect.fn("WorkService.preparePendingGrantPreflight")(
    function* (payload: StartWorkerPayload, actor: FrozenWorkerDispatchActor) {
      if (payload.projectId === null) return yield* Effect.fail(invalidated);
      const origin =
        payload.origin.conversationId === null
          ? null
          : yield* readWorkerOrigin(payload.origin, actor);
      const parent = yield* resolveParent(origin, actor, payload.parentRunId, false);
      yield* verifyWorkerExplicitSources(resolveWorkerAudience(origin, payload), payload);
      const botParticipant = yield* WorkBotParticipant;
      const bot = yield* botParticipant.readBotById(
        yield* SqlClient.SqlClient,
        payload.responsibleBotId,
      );
      if (bot?.lifecycle !== "active") return yield* Effect.fail(invalidated);
      const project = yield* requireActiveNonScratchProject(payload.projectId);
      return {
        origin,
        parent,
        botVersion: bot.version,
        projectId: payload.projectId,
        projectRoot: project.workspaceRoot as string | null,
      };
    },
  );

  type PendingGrantWorkerPreflight = Effect.Success<
    ReturnType<typeof preparePendingGrantWorkerPreflight>
  >;

  const admitPendingGrantWorkerInTx = Effect.fn("WorkService.admitPendingGrant")(function* (
    payload: StartWorkerPayload,
    actor: FrozenWorkerDispatchActor,
    preflight: PendingGrantWorkerPreflight,
  ) {
    if (payload.projectId === null) return yield* Effect.fail(invalidated);
    const origin =
      payload.origin.conversationId === null
        ? null
        : yield* readWorkerOrigin(payload.origin, actor);
    yield* requireActiveBot(payload.responsibleBotId, preflight.botVersion);
    yield* requireWorkflowAncestorBotsInTx(actor, payload.projectId);
    const parent = yield* resolveParent(origin, actor, preflight.parent?.runId ?? null, false);
    if (yield* hasWorkerGrant(payload.responsibleBotId, payload.projectId)) {
      return yield* Effect.die(workerGrantChanged);
    }
    yield* verifyWorkflowStepRunningInTx(actor);
    yield* revalidateWorkerTarget(
      { projectId: preflight.projectId, projectRoot: preflight.projectRoot },
      origin?.threadId,
      payload.origin.messageId,
    );
    const resolvedAudience = resolveWorkerAudience(origin, payload);
    yield* verifyWorkerExplicitSources(resolvedAudience, payload);
    const resolvedOrigin = yield* resolveOriginWorkOrigin(
      payload,
      actor,
      origin,
      parent?.messageId,
      resolvedAudience,
    );
    const created = yield* createWaitingWorkItemForProjectGrantInTx({
      goal: payload.goal,
      completionCondition: payload.completionCondition,
      title: payload.title ?? null,
      origin: resolvedOrigin,
      responsibleBotId: payload.responsibleBotId,
      projectId: payload.projectId,
      ...(payload.causalRootId !== undefined ? { causalRootId: payload.causalRootId } : {}),
      ...(payload.causalDepth !== undefined ? { causalDepth: payload.causalDepth } : {}),
    });
    const grantRequest = yield* createProjectGrantRequestInTx({
      targetKind: "worker_dispatch",
      botId: payload.responsibleBotId,
      projectId: payload.projectId,
      conversationId: resolvedOrigin.conversationId,
      workItemId: created.workItem.workItemId,
      pendingPayload: { kind: "worker_dispatch", payload, actor },
    });
    return {
      value: {
        kind: "project_grant_pending" as const,
        request: grantRequest.request,
        workItem: created.workItem,
      },
      changes: [...created.changes, ...grantRequest.changes],
      effects: [] as const,
    };
  });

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
        decoded.outcome.value.attempt.targetEnvironmentId !== undefined &&
        decoded.outcome.value.attempt.targetEnvironmentId !== LOCAL_TARGET_ENVIRONMENT
      ) {
        yield* driveRemoteAttempt(decoded.outcome.value.attempt.attemptId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.catch((cause) =>
            Effect.logWarning("Remote worker dispatch will be retried by reconciliation", cause),
          ),
        );
      }
      return decoded;
    },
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
      (item.status === "waiting" && item.waitingReason === "project_grant_approval")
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
    const frozen =
      previous.executionSnapshotId == null
        ? undefined
        : yield* readExecutionSnapshot({ snapshotId: previous.executionSnapshotId }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.mapError(() => internalFault),
          );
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
          const item = yield* readWorkItemInTx(payload.workItemId).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.mapError(() => internalFault),
          );
          if (item?.currentAttemptId != null) {
            const attempt = yield* readWorkAttemptInTx(item.currentAttemptId).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.mapError(() => internalFault),
            );
            if (attempt?.runId != null && attempt.phase !== "result_committed") {
              // The receipt is already committed. A failed stop is retried by the reconciler
              // while the attempt stays non-terminal, including when the run emits nothing else.
              yield* threads
                .dispatch(workerStopCommand(attempt))
                .pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning(
                      "Cancelled worker stop will be retried by reconciliation",
                      cause,
                    ),
                  ),
                );
            }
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
    });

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
  });

  function dispatch<K extends WorkCommandTag>(
    envelope: CommandEnvelope<K>,
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatch(envelope: CommandEnvelope<WorkCommandTag>) {
    return dispatchImpl(envelope).pipe(provideBotParticipant);
  }

  return WorkService.of({
    startWorker,
    dispatch,
    prepareWorkItemApprovalResume,
    admitResumedWorkerInTx,
  });
});

export const layer = Layer.effect(WorkService, make);

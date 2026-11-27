import { CommandId } from "@exodus/contracts/protocol/identity";
import {
  AnswerWorkRuntimeRequestPayload,
  CancelWorkPayload,
  MarkWorkDeliveryUiDeliveredPayload,
  MarkWorkDeliveryUserViewedPayload,
  RetryWorkPayload,
  StartWorkerPayload,
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkRetryCommand,
  WorkStartWorkerCommand,
  type WorkAttempt,
} from "@exodus/contracts/work";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isIdenticalResolvedReplay } from "../../execution/engine/commands/thread/runtimeRequests.ts";
import {
  decodeRuntimeRequestPayload,
  decodeTurnItemPayload,
} from "../../execution/engine/projection/codecs.ts";
import { ThreadManagementService } from "../../execution/engine/threads/ThreadManagementService.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { requireExpectedVersion } from "../../protocol/command/CommandPreconditions.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { fingerprintRequest, isCommandReceiptFor, readReceipt } from "../../protocol/command/CommandReceipts.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import {
  WorkBotParticipant,
  admitWorkerAttempt,
  hasWorkerGrant,
  invalidateWorkerBindingInTx,
  prepareWorkerAttempt,
  type WorkerActor,
} from "../attempt/workAdmission.ts";
import {
  cancelWorkItemInTx,
  markDeliveryUiDeliveredInTx,
  markDeliveryUserViewedInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
} from "./workStore.ts";

const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const internalFault = { _tag: "internal_fault" } as const;

const decode = <S extends Schema.ConstraintDecoder<unknown, never>>(
  schema: S,
  envelope: CommandEnvelope,
) => Schema.decodeEffect(schema)(envelope.payload).pipe(Effect.mapError(() => unavailable));

export const workerStopCommand = (attempt: Pick<WorkAttempt, "attemptId" | "childThreadId">) => ({
  type: "thread.stop" as const,
  commandId: CommandId.make(`server:exodus:worker-stop:${attempt.attemptId}`),
  threadId: attempt.childThreadId,
  reason: "Worker cancelled by user.",
});

export type WorkCommandTag =
  | typeof WorkStartWorkerCommand
  | typeof WorkCancelCommand
  | typeof WorkRetryCommand
  | typeof WorkMarkUiDeliveredCommand
  | typeof WorkMarkUserViewedCommand
  | typeof WorkAnswerRuntimeRequestCommand;

export class WorkService extends Context.Service<
  WorkService,
  {
    readonly startWorker: (
      envelope: CommandEnvelope<typeof WorkStartWorkerCommand>,
      actor: WorkerActor,
    ) => Effect.Effect<CommandReceipt<typeof WorkStartWorkerCommand>, CommandError>;
    readonly dispatch: <K extends WorkCommandTag>(
      envelope: CommandEnvelope<K>,
    ) => Effect.Effect<CommandReceipt<K>, CommandError>;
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
  const user = { kind: "user" } as const;

  const runPreflightImpl = Effect.fn("WorkService.prepare")(function* (
    envelope: CommandEnvelope<typeof WorkStartWorkerCommand | typeof WorkRetryCommand>,
    payload: StartWorkerPayload,
    actor: WorkerActor,
    retry?: RetryWorkPayload,
  ) {
    const ready =
      payload.projectId === null ||
      (actor.kind === "user" && payload.grantProjectAccessOnConfirm === true) ||
      (yield* hasWorkerGrant(payload.responsibleBotId, payload.projectId));
    const prepared = ready
      ? yield* Effect.result(prepareWorkerAttempt(payload, actor, retry !== undefined))
      : Result.succeed(undefined);

    if (envelope.command === WorkRetryCommand) {
      if (retry === undefined) return yield* Effect.fail(internalFault);
      return yield* admission.admit(
        envelope,
        Effect.gen(function* () {
          if (Result.isFailure(prepared)) return yield* Effect.fail(prepared.failure);
          const item = yield* readWorkItemInTx(retry.workItemId);
          if (item === undefined) return yield* Effect.fail(invalidated);
          yield* requireExpectedVersion(retry.expectedVersion, item.version);
          const admitted = yield* admitWorkerAttempt(
            envelope,
            payload,
            actor,
            prepared.success,
            authorization,
            item,
          );
          if ("kind" in admitted.value) {
            return yield* Effect.fail({ _tag: "permission_denied" } as const);
          }
          const { projectGrantGranted: _ignored, ...retryValue } = admitted.value;
          return {
            ...admitted,
            value: retryValue,
          };
        }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) })),
      );
    }

    return yield* admission.admit(
      envelope,
      Effect.gen(function* () {
        if (Result.isFailure(prepared)) return yield* Effect.fail(prepared.failure);
        return yield* admitWorkerAttempt(
          envelope,
          payload,
          actor,
          prepared.success,
          authorization,
        );
      }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) })),
    );
  });
  type RunPreflightError = Effect.Error<ReturnType<typeof runPreflightImpl>>;
  type RunPreflightContext = Effect.Services<ReturnType<typeof runPreflightImpl>>;
  function runPreflight(
    envelope: CommandEnvelope<typeof WorkStartWorkerCommand>,
    payload: StartWorkerPayload,
    actor: WorkerActor,
  ): Effect.Effect<
    CommandReceipt<typeof WorkStartWorkerCommand>,
    RunPreflightError,
    RunPreflightContext
  >;
  function runPreflight(
    envelope: CommandEnvelope<typeof WorkRetryCommand>,
    payload: StartWorkerPayload,
    actor: WorkerActor,
    retry: RetryWorkPayload,
  ): Effect.Effect<CommandReceipt<typeof WorkRetryCommand>, RunPreflightError, RunPreflightContext>;
  function runPreflight(
    envelope: CommandEnvelope<typeof WorkStartWorkerCommand | typeof WorkRetryCommand>,
    payload: StartWorkerPayload,
    actor: WorkerActor,
    retry?: RetryWorkPayload,
  ) {
    return runPreflightImpl(envelope, payload, actor, retry);
  }
  const runtime = yield* Effect.context<RunPreflightContext>();
  const resolveReceiptImpl = Effect.fn("WorkService.resolveReceipt")(function* (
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
    return resolveReceiptImpl(envelope);
  }
  const startWorker: WorkService["Service"]["startWorker"] = Effect.fn("WorkService.startWorker")(
    function* (envelope, actor) {
      const payload = yield* decode(StartWorkerPayload, envelope);
      if (
        envelope.command !== WorkStartWorkerCommand ||
        (actor.kind === "user" && payload.origin.initiator.kind !== "user") ||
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
      )
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      const replay = yield* resolveReceipt(envelope);
      if (replay !== undefined) return replay;
      return yield* runPreflight(envelope, payload, actor).pipe(
        Effect.provide(runtime),
        provideBotParticipant,
        Effect.catchTags({ SqlError: () => Effect.fail(internalFault) }),
      );
    },
  );

  const answer = Effect.fn("WorkService.answerRuntimeRequest")(function* (
    envelope: CommandEnvelope<typeof WorkAnswerRuntimeRequestCommand>,
  ) {
    const payload = yield* decode(AnswerWorkRuntimeRequestPayload, envelope);
    return yield* admission.admit(
      envelope,
      Effect.gen(function* () {
        const tx = yield* SqlClient.SqlClient;
        const [request] = yield* tx<{
          readonly status: string;
          readonly payload: string;
          readonly nodeId: string;
        }>`
          SELECT request.status, request.payload_json AS payload, request.node_id AS nodeId
          FROM orchestration_v2_projection_runtime_requests AS request
          JOIN exodus_work_attempts AS attempt ON attempt.child_thread_id = request.thread_id
          JOIN exodus_work_items AS work ON work.work_item_id = attempt.work_item_id
          JOIN exodus_execution_bindings AS binding ON binding.binding_id = attempt.binding_id
          WHERE request.runtime_request_id = ${payload.runtimeRequestId}
            AND request.thread_id = ${payload.childThreadId}
            AND attempt.attempt_id = ${payload.attemptId}
            AND attempt.work_item_id = ${payload.workItemId}
            AND (request.status = 'resolved' OR (
              request.status = 'pending' AND work.current_attempt_id = attempt.attempt_id
              AND attempt.phase <> 'result_committed'
              AND work.status IN ('open', 'running', 'waiting') AND binding.status = 'valid'
            ))
            AND ${
              payload.response.kind === "user_input"
                ? tx`request.kind = 'user_input'`
                : tx`request.kind NOT IN ('user_input', 'dynamic_tool_call', 'auth_refresh')`
            }
        `;
        if (request === undefined) return yield* Effect.fail(invalidated);
        const alreadyResolved = request.status === "resolved";
        if (alreadyResolved) {
          const resolved = yield* decodeRuntimeRequestPayload(request.payload).pipe(
            Effect.mapError(() => internalFault),
          );
          const [row] = yield* tx<{ readonly payload: string }>`
            SELECT payload_json AS payload FROM orchestration_v2_projection_turn_items
            WHERE thread_id = ${payload.childThreadId} AND node_id = ${request.nodeId}
              AND type = 'user_input_request'
              AND json_extract(payload_json, '$.requestId') = ${payload.runtimeRequestId}
            ORDER BY ordinal LIMIT 1
          `;
          const item =
            row === undefined
              ? undefined
              : yield* decodeTurnItemPayload(row.payload).pipe(
                  Effect.mapError(() => internalFault),
                );
          const { kind: _kind, ...response } = payload.response;
          if (!(yield* isIdenticalResolvedReplay(resolved, item, response)))
            return yield* Effect.fail(invalidated);
        }
        return {
          value: {
            workItemId: payload.workItemId,
            attemptId: payload.attemptId,
            childThreadId: payload.childThreadId,
            runtimeRequestId: payload.runtimeRequestId,
            alreadyResolved,
          },
          changes: [],
          effects: alreadyResolved
            ? []
            : [
                {
                  threadId: payload.childThreadId,
                  request: {
                    type: "exodus.worker.answer" as const,
                    requestId: payload.runtimeRequestId,
                    response: payload.response,
                  },
                },
              ],
        };
      }),
    );
  });

  const retryWork = Effect.fn("WorkService.retry")(function* (
    envelope: CommandEnvelope<typeof WorkRetryCommand>,
  ) {
    const replay = yield* resolveReceipt(envelope);
    if (replay !== undefined) return replay;
    const payload = yield* decode(RetryWorkPayload, envelope);
    const item = yield* readWorkItemInTx(payload.workItemId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(() => internalFault),
    );
    if (item === undefined) return yield* Effect.fail(invalidated);
    if (item.origin.conversationId === null) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    const previous =
      item.currentAttemptId === null
        ? undefined
        : yield* readWorkAttemptInTx(item.currentAttemptId).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.mapError(() => internalFault),
          );
    const frozen =
      previous?.executionSnapshotId == null
        ? undefined
        : yield* readExecutionSnapshot({ snapshotId: previous.executionSnapshotId }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.mapError(() => internalFault),
          );
    const modelSelection = payload.modelSelection ?? frozen?.modelSelection;
    return yield* runPreflight(
      envelope,
      {
        origin: item.origin,
        responsibleBotId: item.responsibleBotId,
        projectId: item.projectId,
        title: item.title,
        goal: item.goal,
        completionCondition: item.completionCondition,
        prompt: payload.prompt ?? item.goal,
        ...(modelSelection === undefined ? {} : { modelSelection }),
        ...(frozen === undefined
          ? {}
          : {
              allowedToolIds: frozen.allowedToolIds,
              allowedSkillIds: frozen.allowedSkillIds,
              ...(frozen.explicitSources === undefined
                ? {}
                : { explicitSources: frozen.explicitSources }),
            }),
      },
      user,
      payload,
    ).pipe(
      Effect.provide(runtime),
      Effect.catchTags({ SqlError: () => Effect.fail(internalFault) }),
    );
  });

  const dispatchImpl = Effect.fn("WorkService.dispatch")(function* (
    envelope: CommandEnvelope<WorkCommandTag>,
  ): Effect.fn.Return<CommandReceipt<WorkCommandTag>, CommandError> {
    switch (envelope.command) {
      case WorkStartWorkerCommand:
        return yield* startWorker(envelope, user);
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
              yield* threads
                .dispatch(workerStopCommand(attempt))
                .pipe(Effect.mapError(() => internalFault));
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
    }
  });

  function dispatch<K extends WorkCommandTag>(
    envelope: CommandEnvelope<K>,
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatch(envelope: CommandEnvelope<WorkCommandTag>) {
    return dispatchImpl(envelope).pipe(provideBotParticipant);
  }

  return WorkService.of({ startWorker, dispatch });
});

export const layer = Layer.effect(WorkService, make);

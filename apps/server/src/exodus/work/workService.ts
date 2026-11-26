import { CommandId } from "@exodus/contracts";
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
  type CommandEnvelope,
  type CommandError,
  type CommandReceipt,
  type WorkAttempt,
} from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isIdenticalResolvedReplay } from "../../orchestration-v2/commands/thread/runtimeRequests.ts";
import {
  decodeRuntimeRequestPayload,
  decodeTurnItemPayload,
} from "../../orchestration-v2/projection/codecs.ts";
import { ThreadManagementService } from "../../orchestration-v2/threads/ThreadManagementService.ts";
import { CommandAdmission } from "../admission/CommandAdmission.ts";
import { requireExpectedVersion } from "../admission/CommandPreconditions.ts";
import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { fingerprintRequest, readReceipt } from "../persistence/CommandReceipts.ts";
import { readExecutionSnapshot } from "../runtime/executionSnapshots.ts";
import {
  admitWorkerAttempt,
  hasWorkerGrant,
  invalidateWorkerBindingInTx,
  prepareWorkerAttempt,
  type WorkerActor,
} from "./workAdmission.ts";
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

export class WorkService extends Context.Service<
  WorkService,
  {
    readonly startWorker: (
      envelope: CommandEnvelope,
      actor: WorkerActor,
    ) => Effect.Effect<CommandReceipt, CommandError>;
    readonly dispatch: (envelope: CommandEnvelope) => Effect.Effect<CommandReceipt, CommandError>;
  }
>()("@exodus/server/exodus/work/workService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* CommandAdmission;
  const threads = yield* ThreadManagementService;
  const authorization = yield* SourceAuthorization;
  const user = { kind: "user" } as const;

  const runPreflight = Effect.fn("WorkService.prepare")(function* (
    envelope: CommandEnvelope,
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

    return yield* admission.admit(
      envelope,
      Effect.gen(function* () {
        if (Result.isFailure(prepared)) return yield* Effect.fail(prepared.failure);
        if (retry === undefined) {
          return yield* admitWorkerAttempt(
            envelope,
            payload,
            actor,
            prepared.success,
            authorization,
          );
        }
        const item = yield* readWorkItemInTx(retry.workItemId);
        if (item === undefined) return yield* Effect.fail(invalidated);
        yield* requireExpectedVersion(retry.expectedVersion, item.version);
        return yield* admitWorkerAttempt(
          envelope,
          payload,
          actor,
          prepared.success,
          authorization,
          item,
        );
      }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) })),
    );
  });
  const runtime = yield* Effect.context<Effect.Services<ReturnType<typeof runPreflight>>>();
  const resolveReceipt = Effect.fn("WorkService.resolveReceipt")(function* (
    envelope: CommandEnvelope,
  ) {
    const receipt = yield* readReceipt(sql, envelope.requestId).pipe(
      Effect.mapError(() => internalFault),
    );
    if (receipt === undefined) return undefined;
    const { requestDigest, payloadHash, ...previous } = receipt;
    const fingerprint = fingerprintRequest(envelope);
    if (requestDigest !== fingerprint.requestDigest || payloadHash !== fingerprint.payloadHash) {
      return yield* Effect.fail({
        _tag: "request_conflict",
        requestId: envelope.requestId,
      } as const);
    }
    return previous;
  });
  const startWorker: WorkService["Service"]["startWorker"] = Effect.fn("WorkService.startWorker")(
    function* (envelope, actor) {
      const payload = yield* decode(StartWorkerPayload, envelope);
      if (
        envelope.command !== WorkStartWorkerCommand ||
        envelope.expectedVersion !== null ||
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
        Effect.catchTags({ SqlError: () => Effect.fail(internalFault) }),
      );
    },
  );

  const answer = Effect.fn("WorkService.answerRuntimeRequest")(function* (
    envelope: CommandEnvelope,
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

  const dispatch: WorkService["Service"]["dispatch"] = Effect.fn("WorkService.dispatch")(
    function* (envelope) {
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
              return { value, changes: [...changes, ...bindings.flat()], effects: [] };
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
        case WorkRetryCommand: {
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
        }
        case WorkMarkUiDeliveredCommand:
        case WorkMarkUserViewedCommand: {
          const write =
            envelope.command === WorkMarkUiDeliveredCommand
              ? decode(MarkWorkDeliveryUiDeliveredPayload, envelope).pipe(
                  Effect.flatMap(markDeliveryUiDeliveredInTx),
                )
              : decode(MarkWorkDeliveryUserViewedPayload, envelope).pipe(
                  Effect.flatMap(markDeliveryUserViewedInTx),
                );
          return yield* admission.admit(
            envelope,
            write.pipe(
              Effect.map(({ delivery, changes }) => ({
                value: { delivery },
                changes,
                effects: [],
              })),
            ),
          );
        }
        case WorkAnswerRuntimeRequestCommand:
          return yield* answer(envelope);
        default:
          return yield* Effect.fail(unavailable);
      }
    },
  );

  return WorkService.of({ startWorker, dispatch });
});

export const layer = Layer.effect(WorkService, make);

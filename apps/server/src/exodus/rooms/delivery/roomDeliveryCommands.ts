import {
  CommandId,
  NonNegativeInt,
  PositiveInt,
  type RunAttemptId,
  type RunId,
  ThreadId,
} from "@exodus/contracts";
import {
  CancelRoomDeliveryPayload,
  type CommandEnvelope,
  type DeliveryId,
  type EntityVersion,
  ExplicitPiModelSelection,
  RetryRoomDeliveryPayload,
  RoomCancelDeliveryCommand,
  type RoomId,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomStopMemberRunCommand,
  StopRoomMemberRunPayload,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadManagementService } from "../../../orchestration-v2/threads/ThreadManagementService.ts";
import { CommandAdmission } from "../../admission/CommandAdmission.ts";
import {
  admitRoomMessage,
  discardUnboundRoomScratch,
  encodeRoomDeliveryInput,
  prepareRoomDeliveryWrite,
  readRoomCommandReplay,
  revalidateRoomMember,
  roomDeliveryCommandId,
  roomNativeMessageId,
} from "../admission/roomAdmission.ts";
import {
  type PreparedRoomMember,
  establishRoomMemberBinding,
  invalidRoomTarget,
  prepareRoomMemberExecution,
  readActiveRoomBotIds,
  readRoomMemberTarget,
} from "../admission/roomMemberBindings.ts";
import { readRoomByIdInTx } from "../crud/roomStore.ts";
import {
  type StoredRoomDelivery,
  projectRoomDelivery,
  readRoomDelivery,
  reconcileRoomNativeDelivery,
  updateRoomDeliveryStatus,
} from "./roomDeliveryControl.ts";

const decodeRetry = Schema.decodeUnknownEffect(RetryRoomDeliveryPayload);
const decodeCancel = Schema.decodeUnknownEffect(CancelRoomDeliveryPayload);
const decodeStop = Schema.decodeUnknownEffect(StopRoomMemberRunPayload);
const decodeModelSelection = Schema.decodeUnknownEffect(ExplicitPiModelSelection);

const requireDelivery = Effect.fn("RoomDeliveryCommands.requireDelivery")(function* (
  envelope: CommandEnvelope,
  payload: { roomId: RoomId; deliveryId: DeliveryId; expectedVersion?: EntityVersion },
) {
  const delivery = yield* readRoomDelivery(payload);
  if (delivery === undefined) return yield* Effect.fail(invalidRoomTarget);
  const requested = [envelope.expectedVersion, payload.expectedVersion].find(
    (version) => version != null && version !== delivery.version,
  );
  if (requested != null) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: requested,
      actualVersion: PositiveInt.make(delivery.version),
    } as const);
  }
  return delivery;
});

const requireRetryTarget = Effect.fn("RoomDeliveryCommands.requireRetryTarget")(function* (
  delivery: StoredRoomDelivery,
) {
  if (delivery.sourceIsCurrent !== 1) return yield* Effect.fail(invalidRoomTarget);
  const room = yield* readRoomByIdInTx(delivery.roomId).pipe(
    Effect.mapError((error) => (error._tag === "SqlError" ? error : invalidRoomTarget)),
  );
  if (room === undefined || !(yield* readActiveRoomBotIds(room)).has(delivery.recipientBotId)) {
    return yield* Effect.fail(invalidRoomTarget);
  }
  const target = yield* readRoomMemberTarget(room, delivery.recipientBotId, delivery.projectId);
  if (target.projectId !== delivery.projectId) {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  return { room, target };
});

const readRetryDisposition = Effect.fn("RoomDeliveryCommands.retryDisposition")(function* (
  delivery: StoredRoomDelivery,
) {
  if (delivery.status === "rejected") return { kind: "retry" } as const;
  if (delivery.status !== "unknown") return yield* Effect.fail(invalidRoomTarget);
  const native = yield* reconcileRoomNativeDelivery(delivery);
  if (native.kind === "accepted") return native;
  if (native.kind === "rejected") return { kind: "retry" } as const;
  if (native.kind === "absent") {
    const sql = yield* SqlClient.SqlClient;
    const [settled] = yield* sql`
      SELECT 1 FROM orchestration_v2_effect_outbox
      WHERE effect_type = 'exodus.native.dispatch' AND thread_id = ${delivery.threadId}
        AND json_extract(payload_json, '$.message.messageId') = ${roomNativeMessageId(delivery.commandId)}
        AND status IN ('succeeded', 'failed', 'cancelled') AND lease_owner IS NULL
    `;
    if (settled !== undefined) return { kind: "retry" } as const;
  }
  return { kind: "unknown" } as const;
});

function deliveryWrite(updated: StoredRoomDelivery) {
  const delivery = projectRoomDelivery(updated);
  return {
    value: delivery,
    changes: [{ kind: "upsert", entity: { entity: "recipient_delivery", value: delivery } }],
    effects: [],
  } as const;
}

const commitRetry = Effect.fn("RoomDeliveryCommands.commitRetry")(function* (
  envelope: CommandEnvelope,
  payload: RetryRoomDeliveryPayload,
  original: StoredRoomDelivery,
  prepared: PreparedRoomMember | undefined,
) {
  const delivery = yield* requireDelivery(envelope, payload);
  if (delivery.commandId !== original.commandId) return yield* Effect.fail(invalidRoomTarget);
  const disposition = yield* readRetryDisposition(delivery);
  if (disposition.kind === "accepted") {
    const updated = yield* updateRoomDeliveryStatus(delivery, "native_accepted", {
      runId: disposition.runId,
    });
    if (updated === undefined) return yield* Effect.fail(invalidRoomTarget);
    return deliveryWrite(updated);
  }
  if (prepared === undefined || disposition.kind !== "retry")
    return yield* Effect.fail(invalidRoomTarget);
  const { room } = yield* requireRetryTarget(delivery);
  yield* revalidateRoomMember(room, prepared, delivery.projectId);
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const changes = yield* establishRoomMemberBinding(room, prepared.target, prepared.cwd, now);
  const retryCount = delivery.retryCount + 1;
  const commandId = roomDeliveryCommandId(delivery.deliveryId, retryCount);
  const { frozenInput, effect } = yield* prepareRoomDeliveryWrite({
    room,
    prepared,
    commandId,
    now,
    requestId: envelope.requestId,
    inputs: delivery.frozenInput.inputs,
    message: {
      sourceId: delivery.sourceId,
      revision: delivery.messageRevision,
      bodyText: delivery.bodyText,
    },
  });
  const frozenJson = yield* encodeRoomDeliveryInput(frozenInput);
  yield* sql`
    UPDATE exodus_recipient_deliveries SET status = 'accepted', binding_id = ${prepared.target.bindingId},
      binding_generation = ${prepared.target.generation}, command_id = ${commandId},
      frozen_input_json = ${frozenJson}, retry_count = ${retryCount},
      native_thread_id = NULL, native_run_id = NULL, error_code = NULL, error_message = NULL,
      version = version + 1, updated_at = ${now}
    WHERE delivery_id = ${delivery.deliveryId}
  `;
  const updated = yield* readRoomDelivery(payload);
  if (updated === undefined) return yield* Effect.fail(invalidRoomTarget);
  const write = deliveryWrite(updated);
  return { ...write, changes: [...changes, ...write.changes], effects: [effect] };
});

const retryRoomDelivery = Effect.fn("RoomDeliveryCommands.retry")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodeRetry(envelope.payload).pipe(
    Effect.mapError(() => invalidRoomTarget),
  );
  const delivery = yield* requireDelivery(envelope, payload);
  const disposition = yield* readRetryDisposition(delivery);
  if (disposition.kind === "unknown") {
    return yield* Effect.fail({ _tag: "unknown_outcome", requestId: envelope.requestId } as const);
  }
  const admission = yield* CommandAdmission;
  if (disposition.kind === "accepted") {
    return yield* admission.admit(envelope, commitRetry(envelope, payload, delivery, undefined));
  }
  const { room, target } = yield* requireRetryTarget(delivery);
  const modelSelection = yield* decodeModelSelection(delivery.frozenInput.modelSelection).pipe(
    Effect.mapError(() => invalidRoomTarget),
  );
  const live = yield* prepareRoomMemberExecution(room, target, delivery.bodyText, modelSelection);
  const frozenSkills = new Set(delivery.frozenInput.allowedSkillIds ?? []);
  const prepared = {
    ...live,
    allowedSkillIds: live.allowedSkillIds.filter((skill) => frozenSkills.has(skill)),
  };
  return yield* admission
    .admit(envelope, commitRetry(envelope, payload, delivery, prepared))
    .pipe(Effect.ensuring(discardUnboundRoomScratch(prepared)));
});

const cancelPendingRoomEffect = Effect.fn("RoomDeliveryCommands.cancelPending")(function* (
  delivery: StoredRoomDelivery,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const [cancelled] = yield* sql`
    UPDATE orchestration_v2_effect_outbox SET status = 'cancelled', completed_at = ${now},
      updated_at = ${now}, last_error = 'Room recipient delivery cancelled before dispatch.'
    WHERE status = 'pending' AND effect_type = 'exodus.native.dispatch' AND thread_id = ${delivery.threadId}
      AND json_extract(payload_json, '$.message.messageId') = ${roomNativeMessageId(delivery.commandId)}
    RETURNING effect_id
  `;
  if (cancelled === undefined) return yield* Effect.fail(invalidRoomTarget);
});

const nativeControlWasCommitted = Effect.fn("RoomDeliveryCommands.controlWasCommitted")(function* (
  commandId: CommandId,
  commandType: "queued-run.cancel" | "run.interrupt",
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [receipt] = yield* sql<{ matches: number }>`
    SELECT (
      receipt.aggregate_kind = 'thread' AND receipt.aggregate_id = ${threadId}
      AND receipt.command_type = ${commandType} AND receipt.status = 'accepted'
      AND EXISTS (
        SELECT 1 FROM orchestration_events AS event
        WHERE event.command_id = receipt.command_id AND event.aggregate_kind = 'thread'
          AND event.stream_id = ${threadId} AND event.application_event_version = 2
          AND json_extract(event.metadata_json, '$.runId') = ${runId}
      )
    ) AS matches FROM orchestration_command_receipts AS receipt WHERE receipt.command_id = ${commandId}
  `;
  if (receipt === undefined) return false;
  if (receipt.matches !== 1) return yield* Effect.fail(invalidRoomTarget);
  return true;
});

const cancelNativeRoomRun = Effect.fn("RoomDeliveryCommands.cancelNative")(function* (
  envelope: CommandEnvelope,
  delivery: StoredRoomDelivery,
) {
  const { nativeRunId: runId, nativeThreadId: threadId } = delivery;
  if (runId === null || threadId === null) return yield* Effect.fail(invalidRoomTarget);
  const commandId = CommandId.make(`room-control:${envelope.requestId}`);
  if (yield* nativeControlWasCommitted(commandId, "queued-run.cancel", threadId, runId)) return;
  const sql = yield* SqlClient.SqlClient;
  const [queued] = yield* sql<{ revision: number }>`
    SELECT COALESCE(json_extract(payload_json, '$.queueRevision'), 0) AS revision
    FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId} AND run_id = ${runId}
      AND status = 'queued' AND json_type(payload_json, '$.startedAt') = 'null'
  `;
  if (queued === undefined) return yield* Effect.fail(invalidRoomTarget);
  const threads = yield* ThreadManagementService;
  yield* threads
    .dispatch({
      type: "queued-run.cancel",
      commandId,
      threadId,
      runId,
      expectedRevision: NonNegativeInt.make(queued.revision),
    })
    .pipe(Effect.mapError(() => invalidRoomTarget));
  if (!(yield* nativeControlWasCommitted(commandId, "queued-run.cancel", threadId, runId))) {
    return yield* Effect.fail(invalidRoomTarget);
  }
});

const cancelRoomDelivery = Effect.fn("RoomDeliveryCommands.cancel")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodeCancel(envelope.payload).pipe(
    Effect.mapError(() => invalidRoomTarget),
  );
  const initial = yield* requireDelivery(envelope, payload);
  if (initial.status === "native_accepted") yield* cancelNativeRoomRun(envelope, initial);
  const admission = yield* CommandAdmission;
  return yield* admission.admit(
    envelope,
    Effect.gen(function* () {
      const delivery = yield* requireDelivery(envelope, payload);
      if (delivery.commandId !== initial.commandId || delivery.status !== initial.status) {
        return yield* Effect.fail(invalidRoomTarget);
      }
      if (delivery.status === "accepted") yield* cancelPendingRoomEffect(delivery);
      else if (delivery.status !== "native_accepted") return yield* Effect.fail(invalidRoomTarget);
      const updated = yield* updateRoomDeliveryStatus(delivery, "cancelled");
      if (updated === undefined) return yield* Effect.fail(invalidRoomTarget);
      return deliveryWrite(updated);
    }),
  );
});

const stopRoomMemberRun = Effect.fn("RoomDeliveryCommands.stop")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodeStop(envelope.payload).pipe(
    Effect.mapError(() => invalidRoomTarget),
  );
  if (envelope.expectedVersion !== null) return yield* Effect.fail(invalidRoomTarget);
  const sql = yield* SqlClient.SqlClient;
  const [target] = yield* sql<{
    threadId: ThreadId;
    activeAttemptId: RunAttemptId | null;
    status: string;
  }>`
    SELECT run.thread_id AS threadId, run.status,
           json_extract(run.payload_json, '$.activeAttemptId') AS activeAttemptId
    FROM orchestration_v2_projection_runs AS run
    JOIN exodus_execution_bindings AS binding ON binding.thread_id = run.thread_id
    JOIN exodus_rooms AS room ON room.conversation_id = binding.conversation_id
    WHERE run.run_id = ${payload.runId} AND room.room_id = ${payload.roomId}
      AND binding.kind = 'room_member' AND binding.bot_id = ${payload.botId}
  `;
  if (target === undefined) return yield* Effect.fail(invalidRoomTarget);
  const commandId = CommandId.make(`room-control:${envelope.requestId}`);
  const { threadId, activeAttemptId } = target;
  const { runId, expectedVersion, reason } = payload;
  if (!(yield* nativeControlWasCommitted(commandId, "run.interrupt", threadId, runId))) {
    if (
      !["preparing", "starting", "running", "waiting"].includes(target.status) ||
      activeAttemptId === null ||
      (expectedVersion !== undefined && expectedVersion !== activeAttemptId)
    ) {
      return yield* Effect.fail(invalidRoomTarget);
    }
    const threads = yield* ThreadManagementService;
    yield* threads
      .dispatch({
        type: "run.interrupt",
        commandId,
        threadId,
        runId,
        expectedVersion: activeAttemptId,
        ...(reason === undefined ? {} : { reason }),
      })
      .pipe(Effect.mapError(() => invalidRoomTarget));
    if (!(yield* nativeControlWasCommitted(commandId, "run.interrupt", threadId, runId))) {
      return yield* Effect.fail(invalidRoomTarget);
    }
  }
  const admission = yield* CommandAdmission;
  return yield* admission.admit(
    envelope,
    Effect.succeed({
      value: { roomId: payload.roomId, botId: payload.botId, threadId, runId },
      changes: [],
      effects: [],
    }),
  );
});

const resumePausedRoomThreads = Effect.fn("RoomDeliveryCommands.resumePausedThreads")(function* (
  envelope: CommandEnvelope,
) {
  const rawRoomId =
    typeof envelope.payload === "object" &&
    envelope.payload !== null &&
    "roomId" in envelope.payload &&
    typeof envelope.payload.roomId === "string"
      ? envelope.payload.roomId
      : undefined;
  if (rawRoomId === undefined) return;
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService;
  const paused = yield* sql<{ readonly threadId: string }>`
    SELECT b.thread_id AS threadId
    FROM exodus_execution_bindings AS b
    JOIN exodus_rooms AS r ON r.conversation_id = b.conversation_id
    JOIN orchestration_v2_projection_threads AS t ON t.thread_id = b.thread_id
    WHERE r.room_id = ${rawRoomId}
      AND b.kind = 'room_member'
      AND b.status = 'valid'
      AND json_type(t.payload_json, '$.queuePause.hold') = 'object'
      AND COALESCE(json_extract(t.payload_json, '$.queuePause.hold.steerClear.status'), 'none')
          NOT IN ('pending', 'returning')
  `.pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const));
  for (const row of paused) {
    yield* threads
      .dispatch({
        type: "queue.resume",
        commandId: CommandId.make(`room-resume:${envelope.requestId}:${row.threadId}`),
        threadId: ThreadId.make(row.threadId),
      })
      .pipe(Effect.ignore);
  }
});

type RoomCommandHandler =
  | typeof admitRoomMessage
  | typeof retryRoomDelivery
  | typeof cancelRoomDelivery
  | typeof stopRoomMemberRun;
const handlers = new Map<string, RoomCommandHandler>([
  [RoomSendMessageCommand, admitRoomMessage],
  [RoomRetryDeliveryCommand, retryRoomDelivery],
  [RoomCancelDeliveryCommand, cancelRoomDelivery],
  [RoomStopMemberRunCommand, stopRoomMemberRun],
]);
export const roomDeliveryCommandHandlers = new Map(
  [...handlers].map(([command, handler]) => [
    command,
    Effect.fn("RoomDeliveryCommands.dispatch")(function* (envelope: CommandEnvelope) {
      const replay = yield* readRoomCommandReplay(envelope);
      if (replay !== undefined) return replay;
      if (command === RoomSendMessageCommand || command === RoomRetryDeliveryCommand) {
        yield* resumePausedRoomThreads(envelope);
      }
      return yield* handler(envelope);
    }),
  ]),
);

import {
  CommandId,
  NonNegativeInt,
  PositiveInt,
  type RunAttemptId,
  type ThreadId,
  type DeliveryId,
  type EntityVersion,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionCommand, ExplicitPiModelSelection } from "@exodus/contracts/execution";
import {
  CancelRoomDeliveryPayload,
  ReconcileRoomDeliveryPayload,
  RoomReconcileDeliveryCommand,
  RetryRoomDeliveryPayload,
  RoomCancelDeliveryCommand,
  RoomClearMemberQueueCommand,
  RoomResumeMemberQueueCommand,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomStopMemberRunCommand,
  StopRoomMemberRunPayload,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { isRoomInvitationDeliveryLiveInTx } from "../../../access/disclosure/roomInvitationAuthority.ts";
import {
  BindingExecution,
  isBindingControlCommand,
  type BindingControlCommand,
} from "../../../execution/kernel/BindingExecution.ts";
import { cancelPendingDispatchInTx } from "../../../execution/outbox/EffectOutbox.ts";
import { CommandAdmission } from "../../../execution/binding/CommandAdmission.ts";
import {
  admitRoomMessage,
  discardUnboundRoomScratch,
  encodeRoomDeliveryInput,
  prepareRoomDeliveryWrite,
  roomDeliveryPrompt,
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
  settleRoomDeliveryFromReceipt,
  updateRoomDeliveryStatus,
} from "./roomDeliveryControl.ts";
import {
  dispatchRoomMemberQueueControl,
  type RoomMemberQueueCommandTag,
} from "./roomMemberQueueControl.ts";

const decodeRetry = Schema.decodeUnknownEffect(RetryRoomDeliveryPayload);
const decodeReconcile = Schema.decodeUnknownEffect(ReconcileRoomDeliveryPayload);
const decodeCancel = Schema.decodeUnknownEffect(CancelRoomDeliveryPayload);
const decodeStop = Schema.decodeUnknownEffect(StopRoomMemberRunPayload);
const decodeModelSelection = Schema.decodeUnknownEffect(ExplicitPiModelSelection);

const requireDelivery = Effect.fn("RoomDeliveryCommands.requireDelivery")(function* (payload: {
  roomId: RoomId;
  deliveryId: DeliveryId;
  expectedVersion?: EntityVersion;
}) {
  const delivery = yield* readRoomDelivery(payload);
  if (delivery === undefined) return yield* Effect.fail(invalidRoomTarget);
  if (payload.expectedVersion !== undefined && payload.expectedVersion !== delivery.version) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: payload.expectedVersion,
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
  if (
    delivery.frozenInput.invitationOrigin !== undefined &&
    (target.bindingId !== delivery.bindingId ||
      !(yield* isRoomInvitationDeliveryLiveInTx(delivery.commandId)))
  ) {
    return yield* Effect.fail(invalidRoomTarget);
  }
  if (target.projectId !== delivery.projectId) {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  return { room, target };
});

const readRetryDisposition = Effect.fn("RoomDeliveryCommands.retryDisposition")(function* (
  delivery: StoredRoomDelivery,
) {
  if (delivery.status !== "rejected") {
    return yield* Effect.fail(invalidRoomTarget);
  }
  const native = yield* reconcileRoomNativeDelivery(delivery);
  if (native.kind === "accepted") return native;
  if (native.kind === "failed" || native.kind === "rejected") return { kind: "retry" } as const;
  if (native.kind === "absent") {
    const sql = yield* SqlClient.SqlClient;
    const [settled] = yield* sql`
      SELECT 1 FROM exodus_effect_outbox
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

const reconcileDelivery = Effect.fn("RoomDeliveryCommands.reconcile")(function* (
  envelope: CommandEnvelope<typeof RoomReconcileDeliveryCommand>,
) {
  const payload = yield* decodeReconcile(envelope.payload).pipe(
    Effect.mapError(() => invalidRoomTarget),
  );
  const admission = yield* CommandAdmission;
  return yield* admission.admit(
    envelope,
    Effect.gen(function* () {
      const delivery = yield* requireDelivery(payload);
      if (delivery.status !== "unknown") return yield* Effect.fail(invalidRoomTarget);
      const updated = yield* settleRoomDeliveryFromReceipt(delivery);
      if (updated !== undefined) return deliveryWrite(updated);
      return { value: projectRoomDelivery(delivery), changes: [], effects: [] };
    }),
  );
});

const commitRetry = Effect.fn("RoomDeliveryCommands.commitRetry")(function* (
  envelope: CommandEnvelope,
  payload: RetryRoomDeliveryPayload,
  original: StoredRoomDelivery,
  prepared: PreparedRoomMember | undefined,
) {
  const delivery = yield* requireDelivery(payload);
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
  yield* revalidateRoomMember(room, prepared, delivery.projectId, delivery.deliveryId);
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
    invitationOrigin: delivery.frozenInput.invitationOrigin,
    queueControl: { kind: "retry", frozen: delivery.frozenInput.queueControl },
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
  const replay = yield* readRoomCommandReplay(envelope);
  if (replay !== undefined) return replay;
  const payload = yield* decodeRetry(envelope.payload).pipe(
    Effect.mapError(() => invalidRoomTarget),
  );
  const delivery = yield* requireDelivery(payload);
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
  const live = yield* prepareRoomMemberExecution(
    room,
    target,
    roomDeliveryPrompt(delivery.bodyText, delivery.frozenInput.invitationOrigin),
    modelSelection,
  );
  const frozenSkills = new Set(delivery.frozenInput.allowedSkillIds ?? []);
  const prepared = {
    ...live,
    allowedSkillIds: live.allowedSkillIds.filter((skill) => frozenSkills.has(skill)),
  };
  return yield* admission
    .admit(envelope, commitRetry(envelope, payload, delivery, prepared))
    .pipe(Effect.ensuring(discardUnboundRoomScratch(prepared)));
});

type NativeRoomControl = Extract<
  BindingControlCommand,
  { readonly type: "queued-run.cancel" | "run.interrupt" }
>;
const decodeControl = Schema.decodeUnknownEffect(ExecutionCommand);

const nativeControlOutcome = Effect.fn("RoomDeliveryCommands.nativeControlOutcome")(function* ({
  commandId,
  type,
  threadId,
  runId,
}: NativeRoomControl) {
  const sql = yield* SqlClient.SqlClient;
  const [receipt] = yield* sql<{ outcome: "accepted" | "rejected" | "unknown" }>`
    SELECT CASE
      WHEN receipt.aggregate_kind <> 'thread' OR receipt.aggregate_id <> ${threadId}
        OR receipt.command_type <> ${type} OR receipt.status <> 'accepted'
        THEN 'rejected'
      WHEN EXISTS (
        SELECT 1 FROM exodus_domain_events AS event
        WHERE event.command_id = receipt.command_id AND event.aggregate_kind = 'thread'
          AND event.stream_id = ${threadId} AND event.application_event_version = 2
          AND json_extract(event.metadata_json, '$.runId') = ${runId}
      ) THEN 'accepted'
      WHEN receipt.result_sequence <= (
        SELECT pruned_through FROM exodus_event_progress WHERE singleton = 1
      ) THEN 'unknown'
      ELSE 'rejected'
    END AS outcome FROM exodus_command_receipts AS receipt WHERE receipt.command_id = ${commandId}
  `;
  return receipt?.outcome;
});

const dispatchReservedControl = Effect.fn("RoomDeliveryCommands.dispatchReserved")(function* (
  threads: BindingExecution["Service"],
  command: NativeRoomControl,
) {
  const recorded = yield* nativeControlOutcome(command);
  if (recorded !== undefined) return recorded;
  yield* threads.dispatchBindingControl(command).pipe(Effect.ignore);
  return yield* nativeControlOutcome(command);
});

function reserveControl(intent: NativeRoomControl & Schema.JsonObject) {
  return { intent, nativeCommands: [{ commandId: intent.commandId, messageId: null }] };
}

const prepareNativeCancel = Effect.fn("RoomDeliveryCommands.prepareNativeCancel")(function* (
  envelope: CommandEnvelope,
  payload: CancelRoomDeliveryPayload,
) {
  const delivery = yield* requireDelivery(payload);
  const { nativeRunId: runId, nativeThreadId: threadId } = delivery;
  if (delivery.status !== "native_accepted" || runId === null || threadId === null) {
    return yield* Effect.fail(invalidRoomTarget);
  }
  const sql = yield* SqlClient.SqlClient;
  const [queued] = yield* sql<{ revision: number }>`
    SELECT COALESCE(json_extract(payload_json, '$.queueRevision'), 0) AS revision
    FROM exodus_runs WHERE thread_id = ${threadId} AND run_id = ${runId}
      AND status = 'queued' AND json_type(payload_json, '$.startedAt') = 'null'
  `;
  if (queued === undefined) return yield* Effect.fail(invalidRoomTarget);
  return reserveControl({
    type: "queued-run.cancel",
    commandId: CommandId.make(`server:exodus:room-control:${envelope.requestId}`),
    threadId,
    runId,
    expectedRevision: NonNegativeInt.make(queued.revision),
  });
});

const commitNativeCancel = Effect.fn("RoomDeliveryCommands.commitNativeCancel")(function* (
  payload: CancelRoomDeliveryPayload,
  command: Extract<NativeRoomControl, { type: "queued-run.cancel" }>,
) {
  const delivery = yield* readRoomDelivery(payload);
  if (
    delivery === undefined ||
    delivery.nativeThreadId !== command.threadId ||
    delivery.nativeRunId !== command.runId
  ) {
    return yield* Effect.fail(invalidRoomTarget);
  }
  if (delivery.status === "cancelled") return { ...deliveryWrite(delivery), changes: [] };
  if (delivery.status !== "native_accepted") return yield* Effect.fail(invalidRoomTarget);
  const updated = yield* updateRoomDeliveryStatus(delivery, "cancelled");
  if (updated === undefined) return yield* Effect.fail(invalidRoomTarget);
  return deliveryWrite(updated);
});

const commitPendingCancel = Effect.fn("RoomDeliveryCommands.commitPendingCancel")(function* (
  envelope: CommandEnvelope,
  payload: CancelRoomDeliveryPayload,
) {
  const delivery = yield* requireDelivery(payload);
  if (delivery.status !== "accepted") return yield* Effect.fail(invalidRoomTarget);
  const cancelled = yield* cancelPendingDispatchInTx({
    threadId: delivery.threadId,
    messageId: roomNativeMessageId(delivery.commandId),
    reason: "Room recipient delivery cancelled before dispatch.",
  });
  if (!cancelled) return yield* Effect.fail(invalidRoomTarget);
  const updated = yield* updateRoomDeliveryStatus(delivery, "cancelled");
  if (updated === undefined) return yield* Effect.fail(invalidRoomTarget);
  return deliveryWrite(updated);
});

const cancelRoomDelivery = Effect.fn("RoomDeliveryCommands.cancel")(function* (
  envelope: CommandEnvelope,
) {
  const replay = yield* readRoomCommandReplay(envelope);
  if (
    replay !== undefined &&
    (replay.outcome.kind !== "error" || replay.outcome.error._tag !== "unknown_outcome")
  ) {
    return replay;
  }
  const payload = yield* decodeCancel(envelope.payload).pipe(
    Effect.mapError(() => invalidRoomTarget),
  );
  const admission = yield* CommandAdmission;
  if (replay === undefined) {
    const delivery = yield* requireDelivery(payload);
    if (delivery.status !== "native_accepted") {
      return yield* admission.admit(envelope, commitPendingCancel(envelope, payload));
    }
  }
  const { admitWithNativeControl } = admission;
  if (admitWithNativeControl === undefined) {
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  }
  const threads = Option.getOrUndefined(yield* Effect.serviceOption(BindingExecution));
  if (threads === undefined) {
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  }
  return yield* admitWithNativeControl(
    envelope,
    prepareNativeCancel(envelope, payload),
    Effect.fn("RoomDeliveryCommands.executeCancel")(function* (intent) {
      const command = yield* decodeControl(intent).pipe(
        Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
      if (command.type !== "queued-run.cancel")
        return yield* Effect.fail({ _tag: "internal_fault" } as const);
      const outcome = yield* dispatchReservedControl(threads, command);
      if (outcome === undefined || outcome === "unknown") return undefined;
      return outcome === "accepted"
        ? commitNativeCancel(payload, command)
        : Effect.fail(invalidRoomTarget);
    }),
  );
});

const prepareNativeStop = Effect.fn("RoomDeliveryCommands.prepareNativeStop")(function* (
  envelope: CommandEnvelope,
  payload: StopRoomMemberRunPayload,
) {
  const sql = yield* SqlClient.SqlClient;
  const [target] = yield* sql<{
    threadId: ThreadId;
    activeAttemptId: RunAttemptId | null;
    status: string;
  }>`
    SELECT run.thread_id AS threadId, run.status,
           json_extract(run.payload_json, '$.activeAttemptId') AS activeAttemptId
    FROM exodus_runs AS run
    JOIN exodus_execution_bindings AS binding ON binding.thread_id = run.thread_id
    JOIN exodus_rooms AS room ON room.conversation_id = binding.conversation_id
    WHERE run.run_id = ${payload.runId} AND room.room_id = ${payload.roomId}
      AND binding.kind = 'room_member' AND binding.bot_id = ${payload.botId}
  `;
  if (target === undefined) return yield* Effect.fail(invalidRoomTarget);
  const { threadId, activeAttemptId } = target;
  const { runId, expectedVersion, reason } = payload;
  if (
    !["preparing", "starting", "running", "waiting"].includes(target.status) ||
    activeAttemptId === null ||
    (expectedVersion !== undefined && expectedVersion !== activeAttemptId)
  ) {
    return yield* Effect.fail(invalidRoomTarget);
  }
  return reserveControl({
    type: "run.interrupt",
    commandId: CommandId.make(`server:exodus:room-control:${envelope.requestId}`),
    threadId,
    runId,
    expectedVersion: activeAttemptId,
    ...(reason === undefined ? {} : { reason }),
  });
});

const stopRoomMemberRun = Effect.fn("RoomDeliveryCommands.stop")(function* (
  envelope: CommandEnvelope<typeof RoomStopMemberRunCommand>,
) {
  const replay = yield* readRoomCommandReplay(envelope);
  if (
    replay !== undefined &&
    (replay.outcome.kind !== "error" || replay.outcome.error._tag !== "unknown_outcome")
  ) {
    return replay;
  }
  const payload = yield* decodeStop(envelope.payload).pipe(
    Effect.mapError(() => invalidRoomTarget),
  );
  const { admitWithNativeControl } = yield* CommandAdmission;
  if (admitWithNativeControl === undefined) {
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  }
  const threads = Option.getOrUndefined(yield* Effect.serviceOption(BindingExecution));
  if (threads === undefined) {
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  }
  return yield* admitWithNativeControl(
    envelope,
    prepareNativeStop(envelope, payload),
    Effect.fn("RoomDeliveryCommands.executeStop")(function* (intent) {
      const command = yield* decodeControl(intent).pipe(
        Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
      if (command.type !== "run.interrupt" || !isBindingControlCommand(command))
        return yield* Effect.fail({ _tag: "internal_fault" } as const);
      const outcome = yield* dispatchReservedControl(threads, command);
      if (outcome === undefined || outcome === "unknown") return undefined;
      if (outcome === "rejected") return Effect.fail(invalidRoomTarget);
      return Effect.succeed({
        value: {
          roomId: payload.roomId,
          botId: payload.botId,
          threadId: command.threadId,
          runId: command.runId,
        },
        changes: [],
      });
    }),
  );
});

export type RoomDeliveryCommandTag =
  | typeof RoomSendMessageCommand
  | typeof RoomReconcileDeliveryCommand
  | typeof RoomRetryDeliveryCommand
  | typeof RoomCancelDeliveryCommand
  | typeof RoomStopMemberRunCommand
  | RoomMemberQueueCommandTag;

const dispatchRoomDeliveryCommandImpl = Effect.fn("RoomDeliveryCommands.dispatch")(function* (
  envelope: CommandEnvelope<RoomDeliveryCommandTag>,
) {
  switch (envelope.command) {
    case RoomSendMessageCommand:
      return yield* admitRoomMessage(envelope);
    case RoomReconcileDeliveryCommand:
      return yield* reconcileDelivery(envelope);
    case RoomRetryDeliveryCommand:
      return yield* retryRoomDelivery(envelope);
    case RoomCancelDeliveryCommand:
      return yield* cancelRoomDelivery(envelope);
    case RoomStopMemberRunCommand:
      return yield* stopRoomMemberRun(envelope);
    case RoomResumeMemberQueueCommand:
    case RoomClearMemberQueueCommand:
      return yield* dispatchRoomMemberQueueControl(envelope);
  }
});

type RoomDeliveryDispatchError = Effect.Error<ReturnType<typeof dispatchRoomDeliveryCommandImpl>>;
type RoomDeliveryDispatchContext = Effect.Services<
  ReturnType<typeof dispatchRoomDeliveryCommandImpl>
>;

export function dispatchRoomDeliveryCommand<K extends RoomDeliveryCommandTag>(
  envelope: CommandEnvelope<K> & { readonly command: K },
): Effect.Effect<CommandReceipt<K>, RoomDeliveryDispatchError, RoomDeliveryDispatchContext>;
export function dispatchRoomDeliveryCommand(envelope: CommandEnvelope<RoomDeliveryCommandTag>) {
  return dispatchRoomDeliveryCommandImpl(envelope);
}

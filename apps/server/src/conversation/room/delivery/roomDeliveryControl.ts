import { projectGrantAllows } from "../../../access/project-grants/ProjectGrants.ts";
import {
  CommandId,
  EventId,
  RunId,
  EntityVersion,
  type MessageId as NativeMessageId,
  type ThreadId,
  type BindingId,
  type BotId,
  type DeliveryId,
  type Revision,
  type RoomId,
  type SourceId,
} from "@exodus/contracts/protocol/identity";
import type { MessageId, RecipientDelivery } from "@exodus/contracts/conversation";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { ObservationExecutionDueHint } from "../../../platform/clock/SchedulerDueHints.ts";
import { hasRoomReservationInTx } from "../../../execution/usage/roomReservations.ts";
import {
  type BindingDelivery,
  type BindingSender,
  isRoomDeliveryMessage,
  nativeCommandReferences,
} from "../../../execution/binding/DispatchEffect.ts";
import { isRoomInvitationDeliveryLiveInTx } from "../../../access/disclosure/roomInvitationAuthority.ts";
import {
  StoredRoomDeliveryInput,
  publicRoomDeliveryInput,
  roomNativeMessageId,
} from "../admission/roomAdmission.ts";

type DeliveryRow = {
  deliveryId: DeliveryId;
  roomId: RoomId;
  messageId: MessageId;
  messageRevision: Revision;
  recipientBotId: BotId;
  bindingId: BindingId;
  threadId: ThreadId;
  commandId: CommandId;
  status: RecipientDelivery["status"];
  frozenJson: string;
  nativeThreadId: ThreadId | null;
  nativeRunId: RunId | null;
  errorCode: string | null;
  errorMessage: string | null;
  retryCount: number;
  version: EntityVersion;
  createdAt: string;
  updatedAt: string;
  bodyText: string;
  sourceId: SourceId;
  sourceIsCurrent: number;
  projectId: import("@exodus/contracts/protocol/identity").ProjectId | null;
};

const decodeFrozen = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredRoomDeliveryInput));

export const readRoomDelivery = Effect.fn("RoomDelivery.read")(function* (
  key: { roomId: RoomId; deliveryId: DeliveryId } | { commandId: CommandId },
) {
  const sql = yield* SqlClient.SqlClient;
  const filter =
    "commandId" in key
      ? sql`delivery.command_id = ${key.commandId}`
      : sql`delivery.room_id = ${key.roomId} AND delivery.delivery_id = ${key.deliveryId}`;
  const [row] = yield* sql<DeliveryRow>`
    SELECT delivery.delivery_id AS deliveryId, delivery.room_id AS roomId,
      delivery.message_id AS messageId, delivery.message_revision AS messageRevision,
      delivery.recipient_bot_id AS recipientBotId, delivery.binding_id AS bindingId,
      binding.thread_id AS threadId, binding.project_id AS projectId,
      delivery.command_id AS commandId, delivery.status, delivery.frozen_input_json AS frozenJson,
      delivery.native_thread_id AS nativeThreadId, delivery.native_run_id AS nativeRunId,
      delivery.error_code AS errorCode, delivery.error_message AS errorMessage,
      delivery.retry_count AS retryCount, delivery.version, delivery.created_at AS createdAt,
      delivery.updated_at AS updatedAt, message.body_text AS bodyText, message.source_id AS sourceId,
      (message.revision = delivery.message_revision AND message.publication_status = 'committed'
        AND source.deleted_at IS NULL AND source.revision = delivery.message_revision) AS sourceIsCurrent
    FROM exodus_recipient_deliveries AS delivery
    JOIN exodus_room_messages AS message ON message.message_id = delivery.message_id
    JOIN exodus_source_refs AS source ON source.source_id = message.source_id
    JOIN exodus_execution_bindings AS binding ON binding.binding_id = delivery.binding_id
      AND binding.generation = delivery.binding_generation
    WHERE ${filter}
  `;
  if (row === undefined) return undefined;
  const frozenInput = yield* decodeFrozen(row.frozenJson).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  return { ...row, frozenInput };
});

export type StoredRoomDelivery = NonNullable<Effect.Success<ReturnType<typeof readRoomDelivery>>>;

export function projectRoomDelivery(row: StoredRoomDelivery): RecipientDelivery {
  const {
    deliveryId,
    roomId,
    messageId,
    messageRevision,
    recipientBotId,
    bindingId,
    commandId,
    status,
    nativeThreadId,
    nativeRunId,
    errorCode,
    errorMessage,
    version,
    retryCount,
    createdAt,
    updatedAt,
  } = row;
  const fields = {
    deliveryId,
    roomId,
    messageId,
    messageRevision,
    recipientBotId,
    bindingId,
    commandId,
    errorCode,
    errorMessage,
    version,
    retryCount,
    createdAt,
    updatedAt,
    frozenInput: publicRoomDeliveryInput(row.frozenInput),
  };
  const nativeAcceptance =
    nativeThreadId === null ? null : { threadId: nativeThreadId, runId: nativeRunId };
  if (status === "native_accepted") {
    return {
      ...fields,
      status,
      nativeAcceptance: { threadId: nativeThreadId!, runId: nativeRunId },
    };
  }
  if (status === "cancelled") return { ...fields, status, nativeAcceptance };
  return { ...fields, status, nativeAcceptance: null };
}

type NativeOutcome =
  | { kind: "accepted"; runId: RunId }
  | { kind: "failed"; runId: RunId; error: string | null }
  | { kind: "rejected"; error: string | null }
  | { kind: "absent" }
  | { kind: "unknown" };

export const readRunErrorDetail = Effect.fn("RoomDelivery.readRunErrorDetail")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [item] = yield* sql<{ readonly detail: string | null }>`
    SELECT COALESCE(
      json_extract(payload_json, '$.detail'),
      json_extract(payload_json, '$.failure.message'),
      json_extract(payload_json, '$.title'),
      json_extract(payload_json, '$.message')
    ) AS detail
    FROM exodus_timeline_items
    WHERE thread_id = ${threadId} AND run_id = ${runId} AND type = 'error'
    ORDER BY ordinal DESC, updated_at DESC
    LIMIT 1
  `;
  const text = item?.detail?.trim();
  return text === undefined || text.length === 0 ? null : text;
});

const reconcileNativeRunOutcome = Effect.fn("RoomDelivery.reconcileNativeRunOutcome")(function* (
  delivery: StoredRoomDelivery,
  runId: RunId,
): Effect.fn.Return<
  Extract<NativeOutcome, { kind: "accepted" | "failed" }>,
  import("effect/sql/SqlError").SqlError,
  SqlClient.SqlClient
> {
  const sql = yield* SqlClient.SqlClient;
  const [run] = yield* sql<{ readonly status: string }>`
    SELECT status FROM exodus_runs
    WHERE thread_id = ${delivery.threadId}
      AND run_id = ${runId}
      AND json_valid(payload_json) = 1
      AND json_extract(payload_json, '$.userMessageId') = ${roomNativeMessageId(delivery.commandId)}
  `;
  if (run?.status === "failed") {
    const error = yield* readRunErrorDetail(delivery.threadId, runId);
    return { kind: "failed", runId, error };
  }
  return { kind: "accepted", runId };
});

// CommandAdmission owns native IDs. Match the stable Room attempt to its native ID using
// the durable receipt's unique per-attempt native message ID, including after outbox pruning.
const readRoomNativeCommandId = Effect.fn("RoomDelivery.readNativeCommandId")(function* (
  delivery: StoredRoomDelivery,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ commandId: CommandId }>`
    SELECT json_extract(native.value, '$.commandId') AS commandId
    FROM exodus_command_receipts AS receipt, json_each(receipt.native_commands_json) AS native
    WHERE receipt.request_id = ${delivery.frozenInput.dispatchRequestId}
      AND json_extract(native.value, '$.messageId') = ${roomNativeMessageId(delivery.commandId)}
  `;
  return row?.commandId;
});

export const reconcileRoomNativeDelivery = Effect.fn("RoomDelivery.reconcileNative")(function* (
  delivery: StoredRoomDelivery,
): Effect.fn.Return<NativeOutcome, import("effect/sql/SqlError").SqlError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const commandId = yield* readRoomNativeCommandId(delivery);
  if (commandId === undefined) return { kind: "unknown" };
  const [receipt] = yield* sql<{ status: string; error: string | null; matches: number }>`
    SELECT status, error, (aggregate_kind = 'thread'
      AND aggregate_id = ${delivery.threadId} AND command_type = 'message.dispatch') AS matches
    FROM exodus_command_receipts WHERE command_id = ${commandId}
  `;
  if (receipt !== undefined && receipt.matches !== 1) return { kind: "unknown" };
  const [event] = yield* sql<{ runId: RunId }>`
    SELECT json_extract(payload_json, '$.id') AS runId FROM exodus_domain_events
    WHERE command_id = ${commandId} AND aggregate_kind = 'thread'
      AND stream_id = ${delivery.threadId} AND application_event_version = 2
      AND event_type = 'run.created'
      AND json_extract(payload_json, '$.userMessageId') = ${roomNativeMessageId(delivery.commandId)}
  `;
  if (event?.runId != null && receipt?.status !== "rejected") {
    return yield* reconcileNativeRunOutcome(delivery, RunId.make(event.runId));
  }
  if (event !== undefined) return { kind: "unknown" };
  if (receipt?.status === "rejected") return { kind: "rejected", error: receipt.error };
  if (receipt?.status === "accepted") {
    // Projection maintenance can prune the original run.created event.
    const [projected] = yield* sql<{ runId: RunId }>`
      SELECT run_id AS runId FROM exodus_runs
      WHERE thread_id = ${delivery.threadId}
        AND json_extract(payload_json, '$.userMessageId') = ${roomNativeMessageId(delivery.commandId)}
    `;
    if (projected !== undefined) return yield* reconcileNativeRunOutcome(delivery, projected.runId);
  }
  return receipt === undefined ? { kind: "absent" } : { kind: "unknown" };
});

export const updateRoomDeliveryStatus = Effect.fn("RoomDelivery.updateStatus")(function* (
  delivery: StoredRoomDelivery,
  status: RecipientDelivery["status"],
  options: { runId?: RunId; errorCode?: string; errorMessage?: string } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const nativeRunId = options.runId ?? delivery.nativeRunId;
  const dueHint = yield* ObservationExecutionDueHint;
  const reservation = {
    botId: delivery.recipientBotId,
    global: false,
    reconciledRetry: undefined,
    deliveryId: delivery.deliveryId,
  };
  const reservedBefore =
    dueHint !== undefined &&
    (status === "native_accepted" || status === "rejected" || status === "cancelled") &&
    (yield* hasRoomReservationInTx(reservation));
  const nativeThreadId =
    status === "native_accepted" || options.runId !== undefined
      ? delivery.threadId
      : delivery.nativeThreadId;
  const [updated] = yield* sql`
    UPDATE exodus_recipient_deliveries SET
      status = ${status}, native_thread_id = ${nativeThreadId}, native_run_id = ${nativeRunId},
      error_code = ${options.errorCode ?? null}, error_message = ${options.errorMessage ?? null},
      updated_at = ${now}, version = version + 1
    WHERE delivery_id = ${delivery.deliveryId} AND command_id = ${delivery.commandId}
      AND version = ${delivery.version}
    RETURNING delivery_id
  `;
  if (updated === undefined) return undefined;
  if (reservedBefore && dueHint !== undefined && !(yield* hasRoomReservationInTx(reservation)))
    yield* sql.afterCommit(dueHint.invalidate);
  return {
    ...delivery,
    status,
    nativeThreadId,
    nativeRunId,
    updatedAt: now,
    errorCode: options.errorCode ?? null,
    errorMessage: options.errorMessage ?? null,
    version: EntityVersion.make(delivery.version + 1),
  };
});

export const markRoomDeliveryAcceptedByNativeRun = Effect.fn(
  "RoomDelivery.markAcceptedByNativeRun",
)(function* (input: {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const updatedDelivery = yield* sql.withTransaction(
    Effect.gen(function* () {
      const delivery = yield* readRoomDelivery({ commandId: input.commandId });
      if (
        delivery === undefined ||
        delivery.threadId !== input.threadId ||
        (delivery.status !== "accepted" &&
          delivery.status !== "dispatching" &&
          delivery.status !== "unknown")
      ) {
        return undefined;
      }
      const updated = yield* updateRoomDeliveryStatus(delivery, "native_accepted", {
        runId: input.runId,
      });
      if (updated === undefined) return undefined;
      yield* appendDeliveryProjection(events, updated);
      return updated;
    }),
  );
  if (updatedDelivery !== undefined) yield* events.notifyExodusCommitted;
  return updatedDelivery;
});

export const markRoomDeliveryRejectedByRun = Effect.fn("RoomDelivery.markRejectedByRun")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly userMessageId?: NativeMessageId | null;
    readonly errorCode?: string;
    readonly errorMessage?: string | null;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const events = yield* OrchestrationEventStore;
    const updatedCount = yield* sql.withTransaction(
      Effect.gen(function* () {
        const byRun = yield* sql<{ readonly commandId: CommandId }>`
          SELECT command_id AS commandId FROM exodus_recipient_deliveries
          WHERE native_run_id = ${input.runId}
            AND (native_thread_id IS NULL OR native_thread_id = ${input.threadId})
            AND status = 'native_accepted'
        `;
        const candidates =
          byRun.length > 0 ||
          input.userMessageId == null ||
          !isRoomDeliveryMessage(input.userMessageId)
            ? byRun
            : yield* sql<{ readonly commandId: CommandId }>`
                SELECT command_id AS commandId FROM exodus_recipient_deliveries
                WHERE command_id = ${CommandId.make(input.userMessageId)}
                  AND status IN ('accepted', 'dispatching', 'unknown', 'native_accepted')
              `;
        let count = 0;
        for (const row of candidates) {
          const delivery = yield* readRoomDelivery({ commandId: row.commandId });
          if (
            delivery === undefined ||
            delivery.threadId !== input.threadId ||
            (delivery.nativeThreadId !== null && delivery.nativeThreadId !== input.threadId) ||
            (delivery.nativeRunId !== null && delivery.nativeRunId !== input.runId) ||
            (delivery.status !== "native_accepted" &&
              delivery.status !== "accepted" &&
              delivery.status !== "dispatching" &&
              delivery.status !== "unknown")
          ) {
            continue;
          }
          const updated = yield* updateRoomDeliveryStatus(delivery, "rejected", {
            errorCode: input.errorCode ?? "native_rejected",
            ...(input.errorMessage == null ? {} : { errorMessage: input.errorMessage }),
          });
          if (updated === undefined) continue;
          yield* appendDeliveryProjection(events, updated);
          count += 1;
        }
        return count;
      }),
    );
    if (updatedCount > 0) yield* events.notifyExodusCommitted;
    return updatedCount;
  },
);

export const settleRoomDeliveryFromReceipt = Effect.fn("RoomDelivery.settleFromReceipt")(function* (
  delivery: StoredRoomDelivery,
) {
  const outcome = yield* reconcileRoomNativeDelivery(delivery);
  switch (outcome.kind) {
    case "accepted":
      return yield* updateRoomDeliveryStatus(delivery, "native_accepted", { runId: outcome.runId });
    case "failed":
    case "rejected":
      return yield* updateRoomDeliveryStatus(delivery, "rejected", {
        ...(outcome.kind === "failed" ? { runId: outcome.runId } : {}),
        errorCode: "native_rejected",
        ...(outcome.error === null ? {} : { errorMessage: outcome.error }),
      });
    case "absent":
    case "unknown":
      if (delivery.status === "unknown") return undefined;
      return yield* updateRoomDeliveryStatus(delivery, "unknown", {
        errorCode: "native_outcome_unknown",
      });
  }
});

const recordDispatchStatus = Effect.fn("RoomDelivery.recordDispatchStatus")(function* (
  commandId: CommandId,
  phase: "claim" | "settle",
) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const result = yield* sql.withTransaction(
    Effect.gen(function* () {
      const delivery = yield* readRoomDelivery({ commandId });
      if (delivery === undefined) return "ignore";
      if (phase === "claim" && delivery.status === "accepted") {
        const [authorized] = yield* sql`
        SELECT 1 FROM exodus_execution_bindings AS binding
        JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id AND bot.lifecycle = 'active'
        JOIN exodus_room_members AS member ON member.bot_id = bot.bot_id AND member.status = 'active'
        WHERE member.room_id = ${delivery.roomId} AND binding.binding_id = ${delivery.bindingId}
          AND binding.status = 'valid' AND (
            binding.project_id IS NULL OR ${projectGrantAllows(sql, sql`bot.bot_id`, sql`binding.project_id`, "read")}
          )
      `;
        if (
          authorized !== undefined &&
          delivery.sourceIsCurrent === 1 &&
          (yield* isRoomInvitationDeliveryLiveInTx(delivery.commandId))
        ) {
          const updated = yield* updateRoomDeliveryStatus(delivery, "dispatching");
          if (updated === undefined) return "ignore";
          yield* appendDeliveryProjection(events, updated);
          return "dispatch";
        }
        const updated = yield* updateRoomDeliveryStatus(delivery, "rejected", {
          errorCode: "target_invalidated",
        });
        if (updated !== undefined) yield* appendDeliveryProjection(events, updated);
        return "settled";
      }
      if (delivery.status !== "dispatching" && delivery.status !== "unknown") return "ignore";
      const updated = yield* settleRoomDeliveryFromReceipt(delivery);
      if (updated === undefined) return "ignore";
      yield* appendDeliveryProjection(events, updated);
      return "settled";
    }),
  );
  if (result !== "ignore") yield* events.notifyExodusCommitted;
  return result;
});

const appendDeliveryProjection = Effect.fn("RoomDelivery.appendProjection")(function* (
  events: OrchestrationEventStore["Service"],
  row: StoredRoomDelivery,
) {
  yield* events.appendExodusEvents([
    {
      eventId: EventId.make(uuidV4Unsafe()),
      requestId: row.frozenInput.dispatchRequestId,
      occurredAt: row.updatedAt,
      change: {
        kind: "upsert",
        entity: { entity: "recipient_delivery", value: projectRoomDelivery(row) },
      },
    },
  ]);
});

export const dispatchRoomDelivery = Effect.fn("RoomDelivery.dispatch")(function* <E, R>(
  effect: BindingDelivery,
  send: BindingSender<E, R>,
  timeout: Duration.Input,
) {
  const commandId = CommandId.make(effect.request.message.messageId);
  const delivery = yield* readRoomDelivery({ commandId });
  if (
    delivery === undefined ||
    delivery.threadId !== effect.threadId ||
    delivery.frozenInput.executionSnapshotId !== effect.request.snapshotId
  )
    return;
  const references = nativeCommandReferences(effect);
  const actual = yield* readRoomNativeCommandId(delivery);
  if (actual === undefined || actual !== references.at(-1)?.commandId) return;
  // Native receipts determine the outcome even when a response was lost. Never let the
  // generic dispatch retry loop re-submit an uncertain Room attempt.
  yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      if ((yield* recordDispatchStatus(commandId, "claim")) !== "dispatch") return;
      yield* restore(send(effect).pipe(Effect.timeout(timeout), Effect.result)).pipe(
        Effect.ensuring(recordDispatchStatus(commandId, "settle").pipe(Effect.orDie)),
      );
    }),
  );
});

export const makeRoomDeliveryDispatcher = Effect.fn("RoomDelivery.makeDispatcher")(function* (
  timeout: Duration.Input,
) {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const events = Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore));
  return Effect.fn("RoomDelivery.dispatchClaimed")(function* (
    effect: BindingDelivery,
    send: BindingSender,
  ) {
    if (sql === undefined || events === undefined) {
      return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
    }
    yield* dispatchRoomDelivery(effect, send, timeout).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(OrchestrationEventStore, events),
    );
  });
});

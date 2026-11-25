import {
  type ApplicationStoredEvent,
  CommandId,
  type MessageId as NativeMessageId,
  type OrchestrationV2DomainEvent,
  PositiveInt,
  type RunId,
  type ThreadId,
} from "@exodus/contracts";
import {
  BindingId,
  type BotId,
  type DomainProjectionChange,
  MessageId,
  type RoomId,
} from "@exodus/contracts/exodus";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { forkParked } from "../../../host/startup/serverActivation.ts";
import { OrchestrationEventStore } from "../../../persistence/OrchestrationEventStore.ts";
import {
  isRoomDeliveryMessage,
  markRoomDeliveryAcceptedByNativeRun,
  markRoomDeliveryRejectedByRun,
} from "../delivery/roomDeliveryControl.ts";
import { interruptFailedRoomReply } from "../timeline/roomMemberInterrupt.ts";
import {
  beginRoomReply,
  commitRoomReply,
  updatePublishingRoomReply,
} from "../timeline/roomReplyPublisher.ts";
import { discloseRoomWorkerResult } from "../worker/roomWorkerDisclosure.ts";

type PositiveIntValue = typeof PositiveInt.Type;

interface RoomMemberBindingRow {
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly bindingGeneration: PositiveIntValue;
}

const lookupRoomMemberBinding = Effect.fn("RoomEventObserver.lookupBinding")(function* (
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly roomId: RoomId;
    readonly botId: BotId;
    readonly bindingId: BindingId;
    readonly bindingGeneration: number;
  }>`
    SELECT c.room_id AS roomId, b.bot_id AS botId, b.binding_id AS bindingId,
           b.generation AS bindingGeneration
    FROM exodus_execution_bindings AS b
    JOIN exodus_conversations AS c ON c.conversation_id = b.conversation_id
    WHERE b.thread_id = ${threadId}
      AND b.kind = 'room_member'
      AND c.room_id IS NOT NULL
    ORDER BY b.status = 'valid' DESC, b.generation DESC, b.updated_at DESC
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) return undefined;
  return {
    roomId: row.roomId,
    botId: row.botId,
    bindingId: row.bindingId,
    bindingGeneration: PositiveInt.make(row.bindingGeneration),
  } satisfies RoomMemberBindingRow;
});

const lookupReplyTargetForRun = Effect.fn("RoomEventObserver.lookupReplyTarget")(function* (
  roomId: RoomId,
  botId: BotId,
  nativeRunId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [delivery] = yield* sql<{ readonly messageId: MessageId }>`
    SELECT message_id AS messageId
    FROM exodus_recipient_deliveries
    WHERE room_id = ${roomId} AND recipient_bot_id = ${botId} AND native_run_id = ${nativeRunId}
    ORDER BY updated_at DESC
    LIMIT 1
  `;
  return delivery?.messageId ?? null;
});

const readRunErrorDetail = Effect.fn("RoomEventObserver.readRunErrorDetail")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [item] = yield* sql<{ readonly detail: string | null }>`
    SELECT COALESCE(
      json_extract(payload_json, '$.detail'),
      json_extract(payload_json, '$.title'),
      json_extract(payload_json, '$.message')
    ) AS detail
    FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ${threadId} AND run_id = ${runId} AND type = 'error'
    ORDER BY ordinal DESC, updated_at DESC
    LIMIT 1
  `;
  const text = item?.detail?.trim();
  return text === undefined || text.length === 0 ? null : text;
});

const commitPendingPublishingReply = Effect.fn("RoomEventObserver.commitPendingPublishing")(
  function* (binding: RoomMemberBindingRow, threadId: ThreadId, runId: RunId) {
    const sql = yield* SqlClient.SqlClient;
    const [publishing] = yield* sql<{
      readonly messageId: MessageId;
      readonly bodyText: string;
      readonly nativeMessageId: NativeMessageId | null;
    }>`
      SELECT message_id AS messageId, body_text AS bodyText, native_message_id AS nativeMessageId
      FROM exodus_room_messages
      WHERE room_id = ${binding.roomId}
        AND author_kind = 'bot'
        AND author_bot_id = ${binding.botId}
        AND native_run_id = ${runId}
        AND publication_status = 'publishing'
      ORDER BY seq DESC
      LIMIT 1
    `;
    if (publishing === undefined) return;
    const [assistant] = yield* sql<{
      readonly messageId: NativeMessageId;
      readonly text: string | null;
    }>`
      SELECT message_id AS messageId, json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId}
        AND run_id = ${runId}
        AND role = 'assistant'
        AND streaming = 0
      ORDER BY updated_at DESC, message_id DESC
      LIMIT 1
    `;
    const assistantText = assistant?.text?.trim();
    const publishingText = publishing.bodyText.trim();
    const bodyText =
      assistantText !== undefined && assistantText.length > 0 ? assistantText : publishingText;
    if (bodyText.length === 0) return;
    yield* commitRoomReply({
      roomId: binding.roomId,
      messageId: publishing.messageId,
      botId: binding.botId,
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
      bodyText,
      nativeMessageId: publishing.nativeMessageId ?? assistant?.messageId ?? null,
    });
  },
);

const runHasFinishedCleanly = Effect.fn("RoomEventObserver.runHasFinishedCleanly")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [run] = yield* sql<{ readonly status: string }>`
    SELECT status FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId} AND run_id = ${runId}
    LIMIT 1
  `;
  return run?.status === "waiting" || run?.status === "completed";
});

const handleMessageUpdated = Effect.fn("RoomEventObserver.handleMessageUpdated")(function* (
  binding: RoomMemberBindingRow,
  event: Extract<OrchestrationV2DomainEvent, { readonly type: "message.updated" }>,
) {
  const message = event.payload;
  if (message.role !== "assistant" || message.runId === null) return;
  const replyToMessageId = yield* lookupReplyTargetForRun(
    binding.roomId,
    binding.botId,
    message.runId,
  );
  const begun = yield* beginRoomReply({
    roomId: binding.roomId,
    botId: binding.botId,
    bindingId: binding.bindingId,
    bindingGeneration: binding.bindingGeneration,
    nativeThreadId: message.threadId,
    nativeRunId: message.runId,
    nativeMessageId: message.id,
    bodyText: message.text,
    replyToMessageId,
  });
  if (begun.kind !== "published" || begun.message.publicationStatus !== "publishing") return;
  if (!begun.created && begun.message.bodyText !== message.text) {
    yield* updatePublishingRoomReply({
      roomId: binding.roomId,
      messageId: begun.message.messageId,
      botId: binding.botId,
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
      bodyText: message.text,
      nativeMessageId: message.id,
    });
  }
  if (!message.streaming && (yield* runHasFinishedCleanly(message.threadId, message.runId))) {
    yield* commitRoomReply({
      roomId: binding.roomId,
      messageId: begun.message.messageId,
      botId: binding.botId,
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
      bodyText: message.text,
      nativeMessageId: message.id,
    });
  }
});

const handleRunUpdated = Effect.fn("RoomEventObserver.handleRunUpdated")(function* (
  binding: RoomMemberBindingRow,
  event: Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>,
) {
  const run = event.payload;
  if (run.status === "failed") {
    yield* interruptFailedRoomReply({
      roomId: binding.roomId,
      nativeThreadId: run.threadId,
      nativeRunId: run.id,
      botId: binding.botId,
    });
    const errorMessage = yield* readRunErrorDetail(run.threadId, run.id);
    yield* markRoomDeliveryRejectedByRun({
      threadId: run.threadId,
      runId: run.id,
      userMessageId: run.userMessageId,
      errorCode: "native_rejected",
      errorMessage,
    });
    return;
  }
  if (run.status === "interrupted" || run.status === "cancelled") {
    yield* interruptFailedRoomReply({
      roomId: binding.roomId,
      nativeThreadId: run.threadId,
      nativeRunId: run.id,
      botId: binding.botId,
    });
    return;
  }
  if (run.status === "waiting" || run.status === "completed") {
    yield* commitPendingPublishingReply(binding, run.threadId, run.id);
  }
});

const handleRoomApplicationEvent = Effect.fn("RoomEventObserver.handleApplicationEvent")(function* (
  stored: ApplicationStoredEvent,
) {
  if (!("event" in stored)) return;
  const event = stored.event;
  if (
    event.type !== "run.created" &&
    event.type !== "run.updated" &&
    event.type !== "message.updated"
  ) {
    return;
  }
  const threadId = event.threadId;
  const binding = yield* lookupRoomMemberBinding(threadId);
  if (binding === undefined) return;
  if (event.type === "run.created") {
    const { userMessageId, id: runId } = event.payload;
    if (userMessageId !== null && isRoomDeliveryMessage(userMessageId)) {
      yield* markRoomDeliveryAcceptedByNativeRun({
        commandId: CommandId.make(userMessageId),
        threadId,
        runId,
      });
    }
    return;
  }
  if (event.type === "message.updated") {
    yield* handleMessageUpdated(binding, event);
    return;
  }
  yield* handleRunUpdated(binding, event);
});

const handleExodusProjectionChange = Effect.fn("RoomEventObserver.handleExodusChange")(function* (
  change: DomainProjectionChange,
) {
  if (change.kind !== "upsert" || change.entity.entity !== "work_item") return;
  const workItem = change.entity.value;
  if (
    workItem.origin.audience.kind !== "room" ||
    workItem.status !== "completed" ||
    workItem.result === null
  ) {
    return;
  }
  yield* discloseRoomWorkerResult({ workItemId: workItem.workItemId });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const events = yield* OrchestrationEventStore;
    const provideDeps = <A, E>(
      effect: Effect.Effect<A, E, SqlClient.SqlClient | OrchestrationEventStore>,
    ) =>
      effect.pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(OrchestrationEventStore, events),
      );

    const initialAppSeq = yield* events.latestApplicationSequence;
    let exodusCursor = yield* events.latestExodusSequence;

    yield* forkParked(
      Stream.runForEach(
        events.streamApplicationEvents({ afterSequence: initialAppSeq }),
        (stored) =>
          provideDeps(handleRoomApplicationEvent(stored)).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Room event observer failed to handle orchestration event", {
                eventType: "event" in stored ? stored.event.type : stored.type,
                sequence: stored.sequence,
                cause: Cause.pretty(cause),
              }),
            ),
          ),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Room orchestration event stream stopped", { cause }),
        ),
      ),
    );

    const subscription = yield* events.subscribeExodusCommits;
    const drainExodusWorkCompletions = Effect.fn("RoomEventObserver.drainExodusCommits")(
      function* () {
        const latestSeq = yield* events.latestExodusSequence;
        while (exodusCursor < latestSeq) {
          const page = yield* events.readExodusEventsPage({
            afterSequence: exodusCursor,
            throughSequence: latestSeq,
            limit: 200,
          });
          if (page.length === 0) return;
          for (const entry of page) {
            exodusCursor = entry.sequence;
            yield* provideDeps(handleExodusProjectionChange(entry.event.change));
          }
          if (page.length < 200) return;
        }
      },
    );

    yield* forkParked(
      Effect.forever(
        PubSub.take(subscription.commits).pipe(
          Effect.andThen(drainExodusWorkCompletions()),
          Effect.catchCause((cause) =>
            Effect.logWarning("Room worker disclosure watcher encountered an error", { cause }),
          ),
        ),
      ),
    );
  }),
);

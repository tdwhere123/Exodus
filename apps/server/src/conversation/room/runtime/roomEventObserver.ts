import type { ApplicationStoredEvent } from "@exodus/contracts/protocol/projection";
import {
  CommandId,
  PositiveInt,
  BindingId,
  type MessageId as NativeMessageId,
  type RunId,
  type ThreadId,
  type BotId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionDomainEvent } from "@exodus/contracts/execution";
import { MessageId } from "@exodus/contracts/conversation";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { forkParked } from "../../../platform/lifecycle/serverActivation.ts";
import { ServerConfig } from "../../../platform/config/ServerConfig.ts";
import {
  readRoomNativeAttachments,
  releaseUnusedRoomUploads,
} from "../timeline/roomAttachmentSources.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { isRoomDeliveryMessage } from "../../../execution/binding/DispatchEffect.ts";
import {
  markRoomDeliveryAcceptedByNativeRun,
  markRoomDeliveryRejectedByRun,
  readRunErrorDetail,
} from "../delivery/roomDeliveryControl.ts";
import {
  beginRoomReply,
  interruptFailedRoomReply,
  commitRoomReply,
  updatePublishingRoomReply,
} from "../timeline/roomReplyPublisher.ts";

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

const runHasFinishedCleanly = Effect.fn("RoomEventObserver.runHasFinishedCleanly")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [run] = yield* sql<{ readonly status: string }>`
    SELECT status FROM exodus_runs
    WHERE thread_id = ${threadId} AND run_id = ${runId}
    LIMIT 1
  `;
  return run?.status === "waiting" || run?.status === "completed";
});

interface AssistantReply {
  readonly attachmentsJson?: string | null;
  readonly id: NativeMessageId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly text: string;
}

const publishRoomReply = Effect.fn("RoomEventObserver.publishRoomReply")(function* (
  binding: RoomMemberBindingRow,
  message: AssistantReply,
  finished: boolean,
) {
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
  if (finished) {
    const reply = {
      roomId: binding.roomId,
      messageId: begun.message.messageId,
      botId: binding.botId,
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
      bodyText: message.text,
      nativeMessageId: message.id,
    };
    if (message.attachmentsJson == null) {
      yield* commitRoomReply(reply);
      return;
    }
    const staged = new Map<string, string>();
    yield* readRoomNativeAttachments(
      Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig))?.attachmentsDir,
      binding.roomId,
      message.threadId,
      message.attachmentsJson,
      staged,
    ).pipe(
      Effect.orDie,
      Effect.flatMap((attachments) => commitRoomReply({ ...reply, attachments })),
      Effect.ensuring(releaseUnusedRoomUploads(staged)),
      Effect.provide(NodeServices.layer),
    );
  } else if (!begun.created && begun.message.bodyText !== message.text) {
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
});

// Native messages are durable before this observer runs. Match each assistant block
// by its native message ID so replay preserves its own Room sequence and body.
export const reconcileFinishedRoomReplies = Effect.fn("RoomEventObserver.reconcileFinishedReplies")(
  function* (filter: { roomId?: RoomId; run?: { threadId: ThreadId; runId: RunId } } = {}) {
    const sql = yield* SqlClient.SqlClient;
    const replies = yield* sql<AssistantReply & RoomMemberBindingRow>`
      SELECT m.message_id AS id, m.thread_id AS threadId, m.run_id AS runId,
             json_extract(m.payload_json, '$.attachments') AS attachmentsJson,
             json_extract(m.payload_json, '$.text') AS text, c.room_id AS roomId,
             binding.bot_id AS botId, binding.binding_id AS bindingId,
             binding.generation AS bindingGeneration
      FROM exodus_messages AS m
      JOIN exodus_runs AS run ON run.run_id = m.run_id AND run.thread_id = m.thread_id
      JOIN exodus_execution_bindings AS binding ON binding.thread_id = m.thread_id
      JOIN exodus_conversations AS c ON c.conversation_id = binding.conversation_id
      WHERE m.role = 'assistant' AND m.streaming = 0 AND run.status IN ('waiting', 'completed')
        AND binding.kind = 'room_member' AND binding.status = 'valid' AND c.room_id IS NOT NULL
        ${filter.roomId === undefined ? sql`` : sql`AND c.room_id = ${filter.roomId}`}
        ${filter.run === undefined ? sql`` : sql`AND m.thread_id = ${filter.run.threadId} AND m.run_id = ${filter.run.runId}`}
        AND NOT EXISTS (
          SELECT 1 FROM exodus_room_messages AS official
          WHERE official.room_id = c.room_id AND official.native_thread_id = m.thread_id
            AND official.native_run_id = m.run_id AND official.native_message_id = m.message_id
            AND official.publication_status <> 'publishing'
        )
      ORDER BY m.rowid
    `;
    for (const reply of replies) {
      yield* publishRoomReply(reply, reply, true);
    }
  },
);

const handleRunUpdated = Effect.fn("RoomEventObserver.handleRunUpdated")(function* (
  binding: RoomMemberBindingRow,
  event: Extract<ExecutionDomainEvent, { readonly type: "run.updated" }>,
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
    yield* reconcileFinishedRoomReplies({ run: { threadId: run.threadId, runId: run.id } });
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
    const { role, runId, threadId, streaming } = event.payload;
    if (role === "assistant" && runId !== null) {
      if (!streaming && (yield* runHasFinishedCleanly(threadId, runId))) {
        yield* reconcileFinishedRoomReplies({ run: { threadId, runId } });
      } else {
        yield* publishRoomReply(binding, { ...event.payload, runId }, false);
      }
    }
    return;
  }
  yield* handleRunUpdated(binding, event);
});

class RoomObservationDefect extends Schema.TaggedError<RoomObservationDefect>()(
  "RoomObservationDefect",
  { cause: Schema.Defect() },
) {}

const retryObservation = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchDefect((cause) => Effect.fail(new RoomObservationDefect({ cause }))),
    Effect.tapError((cause) =>
      Effect.logWarning("Room observation failed and will retry", { cause }),
    ),
    Effect.retry(Schedule.spaced("500 millis")),
  );

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const events = yield* OrchestrationEventStore;
    yield* forkParked(
      Effect.gen(function* () {
        let cursor = yield* retryObservation(events.latestApplicationSequence);
        yield* retryObservation(reconcileFinishedRoomReplies());
        yield* retryObservation(
          Effect.suspend(() =>
            Stream.runForEach(
              events.streamApplicationEvents({ afterSequence: cursor }),
              Effect.fn("RoomEventObserver.consumeApplicationEvent")(function* (stored) {
                yield* handleRoomApplicationEvent(stored);
                cursor = stored.sequence;
              }),
            ),
          ),
        );
      }),
    );
  }),
);

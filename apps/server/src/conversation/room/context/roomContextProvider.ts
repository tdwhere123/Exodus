import {
  SourceId,
  type MessageId as NativeMessageId,
  type ThreadId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionSnapshot } from "@exodus/contracts/execution";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import { RoomMention, type MessageId } from "@exodus/contracts/conversation";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../access/disclosure/SourceAuthorization.ts";
import type { ContextReferenceMaterial } from "../../../execution/context/contextMaterial.ts";
import {
  type OfficialRoomHistoryReference,
  selectOfficialRoomHistoryForContextInTx,
} from "../timeline/roomHistoryQuery.ts";

export interface ReadRoomTurnReferencesInput {
  readonly snapshot: ExecutionSnapshot;
  readonly threadId: ThreadId;
  readonly userMessageId: NativeMessageId;
}

interface TriggerDeliveryRow {
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly seq: number;
  readonly sourceId: SourceId;
  readonly replyToMessageId: MessageId | null;
  readonly mentionsJson: string;
  readonly replyNeedsSource: number;
}

const decodeMentions = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(RoomMention)));

const readRoomHistoryReferencesForTurn = Effect.fn("RoomContextProvider.readHistoryReferences")(
  function* (input: ReadRoomTurnReferencesInput, authorization: SourceAuthorization["Service"]) {
    const caller = yield* authorization.readLiveCallerByThread(input.threadId);
    if (
      caller === undefined ||
      caller.kind !== "room_member" ||
      caller.bindingId !== input.snapshot.bindingId ||
      caller.generation !== input.snapshot.bindingGeneration
    ) {
      return [];
    }

    const sql = yield* SqlClient.SqlClient;
    const triggerRows = yield* sql<TriggerDeliveryRow>`
    SELECT m.room_id AS roomId, m.message_id AS messageId, m.seq, m.source_id AS sourceId,
           m.reply_to_message_id AS replyToMessageId, m.mentions_json AS mentionsJson,
           json_type(d.frozen_input_json, '$.invitationOrigin.parentDeliveryId') = 'text' AS replyNeedsSource
    FROM exodus_recipient_deliveries AS d
    JOIN exodus_room_messages AS m
      ON m.room_id = d.room_id AND m.message_id = d.message_id
    WHERE d.command_id = ${input.userMessageId}
      AND d.binding_id = ${caller.bindingId}
    LIMIT 1
  `;

    const trigger = triggerRows[0];
    if (trigger === undefined) return [];

    const mentions = yield* decodeMentions(trigger.mentionsJson);
    const citedSources: ReadonlyArray<SourceRevisionRef> = mentions.flatMap((mention) =>
      mention.kind === "resource" && mention.sourceRef !== undefined ? [mention.sourceRef] : [],
    );
    const citedMessageIds = mentions.flatMap((mention) =>
      mention.kind === "resource" && mention.messageRef?.roomId === trigger.roomId
        ? [mention.messageRef.messageId]
        : [],
    );
    const history = yield* selectOfficialRoomHistoryForContextInTx({
      roomId: trigger.roomId,
      beforeSeq: trigger.seq,
      replyToMessageId: trigger.replyToMessageId,
      citedSources,
      citedMessageIds: [
        ...citedMessageIds,
        ...(trigger.replyNeedsSource === 1 ? [trigger.messageId] : []),
      ],
      // A bounded reply uses a fixed native prompt. Unlike ordinary delivery,
      // its exact committed trigger is required as attributed Room data.
      ...(trigger.replyNeedsSource === 1
        ? {}
        : { excludeMessageId: trigger.messageId, excludeSourceId: trigger.sourceId }),
    });

    const priorSources = new Set(
      history.items
        .filter(
          ({ message }) =>
            message.seq < trigger.seq ||
            (trigger.replyNeedsSource === 1 && message.messageId === trigger.messageId),
        )
        .map(({ source }) => source.sourceId),
    );
    return yield* Effect.filter(history.references, (reference) =>
      priorSources.has(reference.source.sourceId)
        ? authorization
            .authorizeHistorySourceReadOnly(caller, reference.source)
            .pipe(Effect.map((decision) => decision.decision === "allow"))
        : Effect.succeed(false),
    );
  },
);

export class RoomContextProvider extends Context.Service<
  RoomContextProvider,
  {
    readonly readTurnReferences: (
      input: ReadRoomTurnReferencesInput,
    ) => Effect.Effect<ReadonlyArray<OfficialRoomHistoryReference>, InternalFault>;
  }
>()("@exodus/server/conversation/room/context/roomContextProvider") {
  static readonly layer = Layer.effect(
    RoomContextProvider,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const authorization = yield* SourceAuthorization;

      return RoomContextProvider.of({
        readTurnReferences: Effect.fn("RoomContextProvider.readTurnReferences")(function* (input) {
          return yield* sql
            .withTransaction(readRoomHistoryReferencesForTurn(input, authorization))
            .pipe(
              NodeSqliteClient.readOnly,
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
            );
        }),
      });
    }),
  );
}

export const mergeRoomRefs = (
  roomContext: RoomContextProvider["Service"] | undefined,
  snapshot: ExecutionSnapshot | undefined,
  compact: boolean,
  turnInput: {
    readonly threadId: ThreadId;
    readonly message: { readonly messageId: NativeMessageId };
  },
  existing: ReadonlyArray<ContextReferenceMaterial>,
): Effect.Effect<ReadonlyArray<ContextReferenceMaterial>, InternalFault> =>
  roomContext === undefined || snapshot === undefined || compact
    ? Effect.succeed(existing)
    : roomContext
        .readTurnReferences({
          snapshot,
          threadId: turnInput.threadId,
          userMessageId: turnInput.message.messageId,
        })
        .pipe(Effect.map((refs) => (refs.length === 0 ? existing : [...existing, ...refs])));

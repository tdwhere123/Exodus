import type { MessageId as NativeMessageId, ThreadId } from "@exodus/contracts";
import {
  type ExecutionSnapshot,
  type MessageId,
  RoomMention,
  type RoomId,
  SourceId,
} from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../authorization/SourceAuthorization.ts";
import type { ContextReferenceMaterial } from "../../context/contextMaterial.ts";
import {
  type OfficialRoomHistoryReference,
  selectOfficialRoomHistoryForContext,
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
}

const decodeMentions = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(RoomMention)));

function extractCitedSourceIds(mentionsJson: string): ReadonlyArray<SourceId> {
  const parsed = decodeMentions(mentionsJson);
  if (Option.isNone(parsed)) return [];
  const cited: Array<SourceId> = [];
  for (const mention of parsed.value) {
    if (mention.kind === "resource" && mention.sourceRef !== undefined) {
      cited.push(mention.sourceRef.sourceId);
    }
  }
  return cited;
}

const readRoomHistoryReferencesForTurn = Effect.fn("RoomContextProvider.readHistoryReferences")(
  function* (
    input: ReadRoomTurnReferencesInput,
    authorization: SourceAuthorization["Service"],
  ): Effect.fn.Return<ReadonlyArray<OfficialRoomHistoryReference>, never, SqlClient.SqlClient> {
    const caller = yield* authorization
      .readLiveCallerByThread(input.threadId)
      .pipe(Effect.catchCause(() => Effect.undefined));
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
           m.reply_to_message_id AS replyToMessageId, m.mentions_json AS mentionsJson
    FROM exodus_recipient_deliveries AS d
    JOIN exodus_room_messages AS m
      ON m.room_id = d.room_id AND m.message_id = d.message_id
    WHERE d.command_id = ${input.userMessageId}
      AND d.binding_id = ${caller.bindingId}
    LIMIT 1
  `.pipe(Effect.catchCause(() => Effect.succeed([] as ReadonlyArray<TriggerDeliveryRow>)));

    const trigger = triggerRows[0];
    if (trigger === undefined) return [];

    const citedSourceIds = extractCitedSourceIds(trigger.mentionsJson);
    const history = yield* selectOfficialRoomHistoryForContext({
      roomId: trigger.roomId,
      beforeSeq: trigger.seq,
      replyToMessageId: trigger.replyToMessageId,
      ...(citedSourceIds.length === 0 ? {} : { citedSourceIds }),
      excludeMessageId: trigger.messageId,
      excludeSourceId: trigger.sourceId,
    }).pipe(Effect.catchCause(() => Effect.succeed({ items: [], references: [] })));

    return history.references;
  },
);

export class RoomContextProvider extends Context.Service<
  RoomContextProvider,
  {
    readonly readTurnReferences: (
      input: ReadRoomTurnReferencesInput,
    ) => Effect.Effect<ReadonlyArray<OfficialRoomHistoryReference>>;
  }
>()("@exodus/server/exodus/rooms/context/roomContextProvider") {
  static readonly layer = Layer.effect(
    RoomContextProvider,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const authorization = yield* SourceAuthorization;

      return RoomContextProvider.of({
        readTurnReferences: Effect.fn("RoomContextProvider.readTurnReferences")(function* (input) {
          return yield* readRoomHistoryReferencesForTurn(input, authorization).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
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
): Effect.Effect<ReadonlyArray<ContextReferenceMaterial>> =>
  roomContext === undefined || snapshot === undefined || compact
    ? Effect.succeed(existing)
    : roomContext
        .readTurnReferences({
          snapshot,
          threadId: turnInput.threadId,
          userMessageId: turnInput.message.messageId,
        })
        .pipe(Effect.map((refs) => (refs.length === 0 ? existing : [...existing, ...refs])));

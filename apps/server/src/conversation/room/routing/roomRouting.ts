import type { BotId } from "@exodus/contracts/protocol/identity";
import { extractMentionedBotIds, type RoomMention } from "@exodus/contracts/conversation";
import * as Result from "effect/Result";

export type RoomRoutingError =
  | {
      readonly _tag: "room_coordinator_unavailable";
      readonly botId: BotId;
      readonly reason: "coordinator_not_active";
    }
  | { readonly _tag: "room_recipient_unavailable"; readonly botId: BotId };

export function routeRoomMessage(input: {
  readonly coordinatorBotId: BotId;
  readonly activeBotIds: ReadonlySet<BotId>;
  readonly mentions: ReadonlyArray<RoomMention>;
}): Result.Result<ReadonlyArray<BotId>, RoomRoutingError> {
  const { coordinatorBotId, activeBotIds, mentions } = input;
  const mentioned = extractMentionedBotIds(mentions);
  if (mentioned.length === 0) {
    return activeBotIds.has(coordinatorBotId)
      ? Result.succeed([coordinatorBotId])
      : Result.fail({
          _tag: "room_coordinator_unavailable",
          botId: coordinatorBotId,
          reason: "coordinator_not_active",
        });
  }
  const unavailable = mentioned.find((botId) => !activeBotIds.has(botId));
  return unavailable === undefined
    ? Result.succeed(mentioned)
    : Result.fail({ _tag: "room_recipient_unavailable", botId: unavailable });
}

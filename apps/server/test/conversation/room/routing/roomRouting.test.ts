import { expect, it } from "@effect/vitest";
import { BotId } from "@exodus/contracts/protocol/identity";
import type { RoomMention } from "@exodus/contracts/conversation";
import * as Result from "effect/Result";
import { routeRoomMessage } from "../../../../src/conversation/room/routing/roomRouting.ts";

const coordinatorBotId = BotId.make("coordinator");
const first = BotId.make("first");
const second = BotId.make("second");
const unavailable = BotId.make("removed");
const active = new Set([coordinatorBotId, first, second]);
const mention = (botId: BotId): RoomMention => ({ kind: "bot", botId });
const resource: RoomMention = { kind: "resource", resourceKind: "file", path: "@first" };
const route = (mentions: ReadonlyArray<RoomMention>, activeBotIds = active) =>
  routeRoomMessage({ coordinatorBotId, activeBotIds, mentions });

it("routes an unmentioned message only to the coordinator", () => {
  expect(route([])).toEqual(Result.succeed([coordinatorBotId]));
});

it("routes resource-only mentions only to the coordinator", () => {
  expect(route([resource])).toEqual(Result.succeed([coordinatorBotId]));
});

it("routes only to the distinct mentioned Bots in first-mention order", () => {
  expect(route([mention(second), resource, mention(first), mention(second)])).toEqual(
    Result.succeed([second, first]),
  );
});

it("requires an active coordinator only when there are no Bot mentions", () => {
  const members = new Set([first, second]);
  expect(route([], members)).toEqual(
    Result.fail({
      _tag: "room_coordinator_unavailable",
      botId: coordinatorBotId,
      reason: "coordinator_not_active",
    }),
  );
  expect(route([mention(first)], members)).toEqual(Result.succeed([first]));
});

it("rejects the entire fanout when any mentioned Bot is unavailable", () => {
  expect(route([mention(first), mention(unavailable)])).toEqual(
    Result.fail({ _tag: "room_recipient_unavailable", botId: unavailable }),
  );
});

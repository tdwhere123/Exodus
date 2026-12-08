import { BotId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";
import { buildComposerTriggerCandidates } from "~/domains/interaction/composer/composerTriggers";
import { resolveEffectiveRoomRecipients } from "~/domains/interaction/composer/composerRoomRecipients";
import { serializeBotMention } from "~/domains/interaction/editor/doc/botMention";
import { BOT_ALPHA, BOT_BETA } from "./composer.test-fixtures";

const bots = [BOT_ALPHA, BOT_BETA].map((botId) => ({
  botId,
  name: botId,
  lifecycle: "active" as const,
  isMain: false,
}));
const allCandidates = (activeRoomMemberBotIds?: readonly BotId[], query = "all") =>
  buildComposerTriggerCandidates({
    bots,
    paths: [],
    projectId: null,
    trigger: { kind: "path", query, rangeStart: 0, rangeEnd: query.length + 1 },
    activeRoomMemberBotIds,
  }).filter((r) => r.kind === "room-all");

it("offers the complete distinct roster only in a populated Room, without partial or unbounded audiences", () => {
  expect(allCandidates()).toEqual([]);
  expect(allCandidates([])).toEqual([]);
  expect(allCandidates([BOT_ALPHA, BotId.make("missing")])).toEqual([]);
  expect(allCandidates(Array.from({ length: 33 }, (_, i) => BotId.make("bot-" + i)))).toEqual([]);
  expect(allCandidates([BOT_BETA, BOT_BETA], "所有人")[0]?.members.map((b) => b.botId)).toEqual([
    BOT_BETA,
  ]);
  const foreign = allCandidates([BOT_ALPHA])[0];
  expect(foreign?.members.map((b) => b.botId)).toEqual([BOT_ALPHA]);
});
it("does not route ordinary @all text or widen a selected roster after membership changes", () => {
  const other = BotId.make("new-member");
  const room = {
    activeMemberBotIds: [BOT_ALPHA, BOT_BETA, other],
    explicitRecipientBotIds: [],
    coordinatorBotId: other,
  };
  expect(resolveEffectiveRoomRecipients(room, "quote @all @所有人").recipientBotIds).toEqual([
    other,
  ]);
  const text = bots.map((b) => serializeBotMention({ botId: b.botId, label: b.name })).join(" ");
  expect(resolveEffectiveRoomRecipients(room, text).recipientBotIds).toEqual([BOT_ALPHA, BOT_BETA]);
  const removed = resolveEffectiveRoomRecipients({ ...room, activeMemberBotIds: [other] }, text);
  expect(removed.recipientBotIds).toEqual([]);
  expect(removed.blockedReason).toBe("blocked_removed_recipient");
});

import { BindingId, BotId, RoomId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";

import { resolveRoomQueueGate } from "~/domains/interaction/composer/queued-send/sendQueueGate";
import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import type {
  RoomRecipientChoice,
  RoomRecipientQueue,
} from "~/domains/interaction/composer/composerTypes";
import { ROOM_TARGET, BOT_ALPHA, BOT_BETA, BINDING_ALPHA } from "./composer.test-fixtures";

const betaBinding = BindingId.make("beta-binding");
const C = BotId.make("non-recipient-coordinator");
const target = {
  ...ROOM_TARGET,
  coordinatorBotId: C,
  activeMemberBotIds: [BOT_ALPHA, BOT_BETA, C],
  recipientBindings: [
    { botId: BOT_ALPHA, bindingId: BINDING_ALPHA },
    { botId: BOT_BETA, bindingId: betaBinding },
  ],
};
const slots: RoomRecipientQueue[] = target.recipientBindings.map(({ botId, bindingId }) => ({
  botId,
  bindingId,
  queueState: {
    ...createDefaultQueueState({ ...target, recipientBotIds: [botId] }),
    pausedQueue: { isPaused: botId === BOT_BETA, pauseVersion: 7, heldCount: 0 },
  },
}));
const choice: RoomRecipientChoice = {
  botId: BOT_BETA,
  bindingId: betaBinding,
  expectedPauseVersion: 7,
  kind: "resume_then_send",
};
function gate(
  queues: readonly RoomRecipientQueue[] | undefined,
  choices: readonly RoomRecipientChoice[] = [],
) {
  return resolveRoomQueueGate(target, target.recipientBotIds, {
    queueState: slots[0]!.queueState,
    roomRecipientQueues: queues,
    roomRecipientChoices: choices,
  });
}
it("gates a hold even with zero waiting items, and only addresses that member", () => {
  expect(gate(slots)).toMatchObject({
    kind: "disposition_required",
    heldCount: 0,
    pauseVersion: 7,
  });
  expect(gate(slots, [choice])).toMatchObject({
    kind: "ready",
    dispositions: [
      {
        botId: BOT_BETA,
        bindingId: betaBinding,
        action: "resume_then_send",
        expectedPauseVersion: 7,
      },
    ],
  });
});
it.each([
  ["old version", [{ ...choice, expectedPauseVersion: 6 }]],
  ["regenerated binding", [{ ...choice, bindingId: BINDING_ALPHA }]],
  ["duplicate decisions", [choice, choice]],
  ["excluded coordinator", [choice, { ...choice, botId: C }]],
  ["no longer paused", [choice, { ...choice, botId: BOT_ALPHA, bindingId: BINDING_ALPHA }]],
] as const)("rejects %s without producing a send envelope", (_name, choices) => {
  expect(gate(slots, choices).kind).toBe("stale_pause_version");
});
it("never trusts an absent, misordered or cross-Room queue snapshot", () => {
  expect(gate(undefined)).toMatchObject({ kind: "error" });
  expect(gate([slots[0]!])).toMatchObject({ kind: "error" });
  expect(gate([...slots].reverse())).toMatchObject({ kind: "error" });
  const beta = slots[1]!;
  expect(
    gate([
      slots[0]!,
      {
        ...beta,
        queueState: {
          ...beta.queueState,
          scope: { kind: "room_member", botId: BOT_BETA, roomId: RoomId.make("another-room") },
        },
      },
    ]),
  ).toMatchObject({ kind: "error" });
});
it.each([
  ["loading", "thread_loading"],
  ["error", "thread_unavailable"],
] as const)("does not send when secondary member is %s", (status, reason) => {
  const beta = slots[1]!;
  expect(
    gate(
      [slots[0]!, { ...beta, queueState: { ...beta.queueState, loadState: { status } } }],
      [choice],
    ),
  ).toMatchObject({ kind: "error", reason });
});

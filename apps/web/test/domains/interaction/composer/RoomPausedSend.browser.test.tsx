import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { BindingId, BotId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import type { RoomRecipientQueue } from "~/domains/interaction/composer/composerTypes";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { render } from "../../../render";
import {
  CONV_ROOM,
  ROOM_TARGET,
  BOT_ALPHA,
  BOT_BETA,
  BINDING_ALPHA,
} from "./composer.test-fixtures";

const BINDING_BETA = BindingId.make("binding-beta");
const botC = BotId.make("coordinator-not-mentioned");
const target = {
  ...ROOM_TARGET,
  coordinatorBotId: botC,
  activeMemberBotIds: [BOT_ALPHA, BOT_BETA, botC],
  recipientBindings: [
    { botId: BOT_ALPHA, bindingId: BINDING_ALPHA },
    { botId: BOT_BETA, bindingId: BINDING_BETA },
  ],
};
function queue(botId: BotId, isPaused: boolean, pauseVersion: number): RoomRecipientQueue {
  return {
    botId,
    bindingId: botId === BOT_ALPHA ? BINDING_ALPHA : BINDING_BETA,
    queueState: {
      ...createDefaultQueueState({ ...target, recipientBotIds: [botId] }, null, {
        status: "ready",
      }),
      pausedQueue: { isPaused, pauseVersion, heldCount: 1 },
    },
  };
}
function fixture(a: boolean, b: boolean) {
  const store = createInteractionTargetStore({ storage: null });
  store.setDraftRoomRecipientBotIds(CONV_ROOM, [BOT_ALPHA, BOT_BETA]);
  store.setDraftText(CONV_ROOM, "Please both review");
  const dispatch = vi.fn(async (_envelope: CommandEnvelope) => ({
    kind: "unknown" as const,
    accepted: false as const,
  }));
  const renderProps = (secondVersion = 7) => {
    const queues = [queue(BOT_ALPHA, a, 3), queue(BOT_BETA, b, secondVersion)];
    return (
      <ExodusComposer
        target={target}
        store={store}
        queueState={queues[0]!.queueState}
        roomRecipientQueues={queues}
        onDispatchEnvelope={dispatch}
      />
    );
  };
  return { store, dispatch, renderProps };
}

async function chooseAction(
  panel: ReturnType<typeof page.getByRole>,
  botId: BotId,
  optionName: "Resume" | "Clear",
) {
  const trigger = panel.getByRole("combobox", { name: new RegExp(botId) });
  await trigger.click();
  await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
  const listId = trigger.element().getAttribute("aria-controls");
  const listEl = listId ? document.getElementById(listId) : null;
  const option = listEl
    ? page.elementLocator(listEl).getByRole("option", { name: optionName, exact: true })
    : page.getByRole("option", { name: optionName, exact: true });
  await option.click();
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
}

it.each([
  [true, false],
  [false, true],
  [true, true],
])("asks only paused recipients (A %s, B %s), then sends one Room message", async (a, b) => {
  const { dispatch, renderProps } = fixture(a, b);
  await using screen = await render(renderProps(), { router: false });
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  const panel = screen.getByRole("group", {
    name: [a ? BOT_ALPHA : null, b ? BOT_BETA : null].filter(Boolean).join(" · "),
    exact: true,
  });
  await expect.element(panel).toBeVisible();
  const confirm = panel.getByRole("button", { name: "Send", exact: true });
  await expect.element(confirm).toBeDisabled();
  if (a) {
    await chooseAction(panel, BOT_ALPHA, "Clear");
  } else {
    await expect
      .element(panel.getByRole("combobox", { name: new RegExp(BOT_ALPHA) }))
      .not.toBeInTheDocument();
  }
  if (b) {
    if (a) await expect.element(confirm).toBeDisabled();
    await chooseAction(panel, BOT_BETA, "Resume");
  } else {
    await expect
      .element(panel.getByRole("combobox", { name: new RegExp(BOT_BETA) }))
      .not.toBeInTheDocument();
  }
  expect(dispatch).not.toHaveBeenCalled();
  await confirm.click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  const cmd = dispatch.mock.calls[0]![0];
  expect(cmd.command).toBe("room.sendMessage");
  if (cmd.command !== "room.sendMessage") throw Error("not Room");
  expect(cmd.payload.mentions?.map((m) => (m.kind === "bot" ? m.botId : null))).toEqual([
    BOT_ALPHA,
    BOT_BETA,
  ]);
  expect(cmd.payload.heldQueueDispositions).toEqual([
    ...(a
      ? [
          {
            botId: BOT_ALPHA,
            bindingId: BINDING_ALPHA,
            action: "clear_and_send",
            expectedPauseVersion: 3,
          },
        ]
      : []),
    ...(b
      ? [
          {
            botId: BOT_BETA,
            bindingId: BINDING_BETA,
            action: "resume_then_send",
            expectedPauseVersion: 7,
          },
        ]
      : []),
  ]);
});

it("abandons an unsubmitted choice when another recipient's hold revision changes", async () => {
  const { dispatch, renderProps, store } = fixture(true, true);
  await using screen = await render(renderProps(), { router: false });
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  const panel = screen.getByRole("group", { name: BOT_ALPHA + " · " + BOT_BETA, exact: true });
  await chooseAction(panel, BOT_ALPHA, "Clear");
  await screen.rerender(renderProps(8));
  await expect.element(panel).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await expect.element(panel.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await panel.getByRole("button", { name: "Cancel" }).click();
  await expect.element(panel).not.toBeInTheDocument();
  expect(dispatch).not.toHaveBeenCalled();
  expect(store.getDraft(CONV_ROOM)?.text).toBe("Please both review");
});

it("focuses each recipient in turn and returns an untouched draft to the editor on Escape", async () => {
  const { dispatch, renderProps, store } = fixture(true, true);
  await using screen = await render(renderProps(), { router: false });
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  const panel = screen.getByRole("group", { name: BOT_ALPHA + " · " + BOT_BETA, exact: true });
  await expect.element(panel.getByRole("combobox", { name: new RegExp(BOT_ALPHA) })).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(panel.getByRole("combobox", { name: new RegExp(BOT_BETA) })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();
  await expect.element(screen.getByRole("textbox", { name: "Message composer" })).toHaveFocus();
  expect(store.getDraft(CONV_ROOM)?.text).toBe("Please both review");
  expect(dispatch).not.toHaveBeenCalled();
});

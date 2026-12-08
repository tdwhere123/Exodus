import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { expect, it, vi } from "vite-plus/test";

import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { serializeBotMention } from "~/domains/interaction/editor/doc/botMention";
import { render } from "../../../render";
import { CONV_ROOM, ROOM_TARGET, BOT_ALPHA, BOT_BETA } from "./composer.test-fixtures";

it("selects Everyone from @所有人, shows the frozen names once and submits only their IDs", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const token = serializeBotMention({ botId: BOT_ALPHA, label: "云" });
  store.setDraftText(CONV_ROOM, `${token} 请看看 @所有人`);
  const dispatch = vi.fn(async (_envelope: CommandEnvelope) => ({
    kind: "unknown" as const,
    accepted: false as const,
  }));
  const target = { ...ROOM_TARGET, explicitRecipientBotIds: [] };
  await using screen = await render(
    <ExodusComposer
      target={target}
      store={store}
      mentionBots={[
        { botId: BOT_ALPHA, name: "云", lifecycle: "active", isMain: true },
        { botId: BOT_BETA, name: "水", lifecycle: "active", isMain: false },
      ]}
      queueState={createDefaultQueueState(target, null, { status: "ready" })}
      onDispatchEnvelope={dispatch}
    />,
    { router: false },
  );
  await screen.getByRole("option", { name: "Everyone 2" }).click();
  const editor = screen.getByRole("textbox", { name: "Message composer" });
  await expect.element(editor).toHaveTextContent("@云 请看看 @水");
  expect(dispatch).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  const command = dispatch.mock.calls[0]![0];
  expect(command.command).toBe("room.sendMessage");
  if (command.command !== "room.sendMessage") throw Error("not Room");
  expect(command.payload.mentions).toEqual([
    { kind: "bot", botId: BOT_ALPHA, label: "云" },
    { kind: "bot", botId: BOT_BETA, label: "水" },
  ]);
});

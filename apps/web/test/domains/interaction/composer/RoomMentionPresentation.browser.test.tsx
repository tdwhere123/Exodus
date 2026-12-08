import { ComposerPlacementToggle } from "~/domains/interaction/composer/ExodusComposer";
import {
  setComposerMode,
  useComposerMode,
} from "~/domains/interaction/composer/composerProjection";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { serializeBotMention } from "~/domains/interaction/editor/doc/botMention";
import { render } from "../../../render";
import { CONV_ROOM, ROOM_TARGET, BOT_ALPHA } from "./composer.test-fixtures";

it("renders a middle Bot token as a natural name while retaining its routing serialization", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const token = serializeBotMention({ botId: BOT_ALPHA, label: "研究员" });
  store.setDraftText(CONV_ROOM, `请让${token}看看这份文件`);
  const dispatch = vi.fn();
  await using screen = await render(
    <ExodusComposer
      target={ROOM_TARGET}
      store={store}
      queueState={createDefaultQueueState(ROOM_TARGET, null, { status: "ready" })}
      onDispatchEnvelope={dispatch}
    />,
    { router: false },
  );
  const input = screen.getByRole("textbox", { name: "Message composer" });
  await expect.element(input).toHaveTextContent("请让@研究员看看这份文件");
  expect(input.element().textContent).not.toContain("@{bot:");
  expect(store.getDraft(CONV_ROOM)?.text).toBe(`请让${token}看看这份文件`);
  await input.click();
  await userEvent.keyboard("{End}好");
  expect(store.getDraft(CONV_ROOM)?.text).toContain(token);
  expect(dispatch).not.toHaveBeenCalled();
});

it("selects a Room mention from the real popup without inserting a raw protocol token", async () => {
  const store = createInteractionTargetStore({ storage: null });
  store.setDraftText(CONV_ROOM, "你好 @");
  await using screen = await render(
    <ExodusComposer
      target={ROOM_TARGET}
      store={store}
      mentionBots={[
        {
          botId: BOT_ALPHA,
          name: "研究员",
          avatar: "neighbor-01",
          lifecycle: "active",
          isMain: false,
        },
      ]}
      queueState={createDefaultQueueState(ROOM_TARGET, null, { status: "ready" })}
    />,
    { router: false },
  );
  const input = screen.getByRole("textbox", { name: "Message composer" });
  await screen.getByRole("option", { name: "研究员 Bot" }).click();
  await expect.element(input).toHaveTextContent("你好 @研究员");
  expect(store.getDraft(CONV_ROOM)?.text).toContain(
    serializeBotMention({ botId: BOT_ALPHA, label: "研究员" }),
  );
  expect(input.element().textContent).not.toContain("@{bot:");
});

function RoomPlacementProbe() {
  const mode = useComposerMode();
  return (
    <>
      <ComposerPlacementToggle />
      <div
        key={mode}
        data-composer-placement={mode === "floating" ? "float" : "dock"}
        data-composer-conversation={CONV_ROOM}
      >
        <ExodusComposer
          target={ROOM_TARGET}
          store={defaultInteractionTargetStore}
          queueState={createDefaultQueueState(ROOM_TARGET, null, { status: "ready" })}
        />
      </div>
    </>
  );
}

it("preserves Room editor selection and focus across both placement trees", async () => {
  const store = defaultInteractionTargetStore;
  const token = serializeBotMention({ botId: BOT_ALPHA, label: "研究员" });
  store.setExplicitTarget({ conversationId: CONV_ROOM }, "user-select");
  store.setDraftText(CONV_ROOM, `hello ${token} world`);
  setComposerMode("docked");
  try {
    await using screen = await render(<RoomPlacementProbe />, { router: false });
    const input = screen.getByRole("textbox", { name: "Message composer" });
    await input.click();
    const firstText = input.element().querySelector("p")?.firstChild;
    expect(firstText?.textContent).toContain("hello ");
    if (!firstText) throw new Error("Expected the first Room draft text node");
    const selection = window.getSelection();
    selection?.setBaseAndExtent(firstText, 0, firstText, 3);
    document.dispatchEvent(new Event("selectionchange"));
    const selected = "hel";
    expect(selection?.toString()).toBe(selected);
    await screen.getByRole("button", { name: "Float composer" }).click();
    await expect.element(input).toHaveFocus();
    expect(window.getSelection()?.toString()).toBe(selected);
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(screen.getByRole("button", { name: "Dock composer" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveFocus();
    expect(window.getSelection()?.toString()).toBe(selected);
    expect(store.getDraft(CONV_ROOM)?.text).toBe(`hello ${token} world`);
  } finally {
    setComposerMode("docked");
    store.clearDraft(CONV_ROOM);
    store.setExplicitTarget(null, "command");
    store.flushPersistence();
  }
});

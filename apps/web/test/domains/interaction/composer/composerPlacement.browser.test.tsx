import { EnvironmentId, ConversationId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ComposerPlacementToggle } from "~/domains/interaction/composer/ExodusComposer";
import { BotAvatarComposerFab } from "~/domains/interaction/composer/placement/BotAvatarComposerFab";
import { FloatingComposerFrame } from "~/domains/interaction/composer/placement/FloatingComposerFrame";
import { StaggeredRadialBotMenu } from "~/domains/interaction/composer/placement/StaggeredRadialBotMenu";
import {
  setComposerMode,
  useComposerMode,
} from "~/domains/interaction/composer/placement/composerPlacement";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { useConversationDraft } from "~/domains/interaction/target/useInteractionTarget";

import { act, render } from "../../../render";

const conversationId = ConversationId.make("composer-placement-browser-test");
const draftText = "Do not lose this draft";

const session = {
  environmentId: EnvironmentId.make("draft-test"),
  localSubjectId: "owner",
  canSend: true,
};

it("commits only the owning pointer and cancels an in-flight drag across spaces without replacing the editor", async () => {
  const commit = vi.fn();
  const frame = (spaceId: string) => (
    <FloatingComposerFrame
      spaceId={spaceId}
      saved={{ x: 10, y: 20, width: 300, height: 180 }}
      onCommit={commit}
      header="Move"
    >
      <textarea aria-label="Draft" defaultValue={draftText} />
    </FloatingComposerFrame>
  );
  await using screen = await render(frame("notes"), { router: false });
  const header = screen.getByText("Move").element() as HTMLElement;
  const editor = screen.getByRole("textbox", { name: "Draft" }).element();
  const capture = vi.spyOn(header, "setPointerCapture").mockImplementation(() => {});
  const pointer = (type: string, x: number, pointerId = 1) =>
    act(async () => {
      header.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId,
          isPrimary: true,
          clientX: x,
          clientY: 20,
        }),
      );
    });
  await pointer("pointerdown", 10);
  await pointer("pointermove", 55);
  await pointer("pointerup", 58, 2);
  expect(header.parentElement?.style.transform).toBe("translate3d(55px, 20px, 0px)");
  await pointer("pointercancel", 0);
  expect(header.parentElement?.style.transform).toBe("translate3d(10px, 20px, 0px)");
  await pointer("pointerdown", 10);
  await pointer("pointermove", 55);
  await screen.rerender(frame("reading"));
  await pointer("pointerup", 65);
  expect(commit).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "Draft" }).element()).toBe(editor);
  await pointer("pointerdown", 10);
  await pointer("pointerup", 65);
  expect(commit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ x: 65, y: 20 }),
    expect.anything(),
  );
  capture.mockRestore();
});

function DraftProbe() {
  const mode = useComposerMode();
  const draft = useConversationDraft(conversationId);
  return (
    <>
      <ComposerPlacementToggle />
      <div
        key={mode}
        data-composer-placement={mode === "floating" ? "float" : "dock"}
        data-composer-conversation={conversationId}
      >
        <textarea
          aria-label="Draft"
          data-slot="composer-input"
          value={draft?.text ?? ""}
          onChange={(event) =>
            defaultInteractionTargetStore.setDraftText(conversationId, event.currentTarget.value)
          }
        />
      </div>
    </>
  );
}

it("returns the same draft, selection and focus when its editor remounts in either placement", async () => {
  const store = defaultInteractionTargetStore;
  store.setSession(session);
  store.setExplicitTarget({ conversationId }, "user-select");
  setComposerMode("docked");
  try {
    await using screen = await render(<DraftProbe />, { router: false });
    const draft = screen.getByRole("textbox", { name: "Draft" });
    const currentDraft = () => screen.container.querySelector<HTMLTextAreaElement>("textarea")!;
    await draft.fill(draftText);
    currentDraft().setSelectionRange(3, 7, "backward");

    await screen.getByRole("button", { name: "Float composer" }).click();
    await expect.element(draft).toHaveFocus();
    await expect.element(draft).toHaveValue(draftText);
    expect(currentDraft().selectionStart).toBe(3);
    expect(currentDraft().selectionEnd).toBe(7);
    expect(currentDraft().selectionDirection).toBe("backward");

    const dock = screen.getByRole("button", { name: "Dock composer" });
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(dock).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(draft).toHaveFocus();
    await expect.element(draft).toHaveValue(draftText);
    expect(currentDraft().selectionStart).toBe(3);
    expect(currentDraft().selectionEnd).toBe(7);
  } finally {
    setComposerMode("docked");
    store.clearDraft(conversationId);
    store.setExplicitTarget(null, "command");
    store.flushPersistence();
    window.localStorage.removeItem(
      `exodus:interaction:v2:["draft-test","owner"]:exodus:interaction-draft:v1:${conversationId}`,
    );
  }
});

it("renders the fullscreen Bot avatar button and opens the composer on click", async () => {
  const onOpen = vi.fn();
  await using screen = await render(
    <BotAvatarComposerFab
      target={{
        conversationId,
        kind: "main",
        label: "Mira",
        avatar: null,
      }}
      onOpen={onOpen}
    />,
    { router: false },
  );
  const button = screen.getByRole("button", { name: "Ask Mira…" });
  await expect.element(button).toBeVisible();
  await button.click();
  expect(onOpen).toHaveBeenCalledOnce();
});

it("fans out staggered radial Bot targets and selects a Bot cleanly", async () => {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  const mira = { conversationId, kind: "main" as const, label: "Mira", avatar: null };
  const atlas = {
    conversationId: ConversationId.make("atlas-conv"),
    kind: "main" as const,
    label: "Atlas",
    avatar: null,
  };
  await using screen = await render(
    <div style={{ position: "relative", margin: 160 }}>
      <StaggeredRadialBotMenu
        open
        anchorEl={null}
        targets={[mira, atlas]}
        activeConversationId={mira.conversationId}
        onSelect={onSelect}
        onClose={onClose}
      />
    </div>,
    { router: false },
  );
  const atlasOption = screen.getByRole("option", { name: "Atlas" });
  await expect.element(atlasOption).toBeVisible();
  await atlasOption.click();
  expect(onSelect).toHaveBeenCalledWith(atlas);
  expect(onClose).toHaveBeenCalledOnce();
});

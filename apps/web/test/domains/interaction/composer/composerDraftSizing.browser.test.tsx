import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  ConversationEmptyState,
  ConversationTimelineContent,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import "~/domains/conversation/timeline/timeline.css";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { render } from "../../../render";
import { MAIN_TARGET } from "./composer.test-fixtures";

it("grows with a multiline draft, bounds long writing, and collapses without losing focus", async () => {
  const store = createInteractionTargetStore({ storage: null });
  await using screen = await render(<ExodusComposer target={MAIN_TARGET} store={store} />, {
    router: false,
  });
  const editor = screen.getByRole("textbox");
  const textarea = screen.container.querySelector("textarea")!;
  const emptyHeight = textarea.clientHeight;
  await editor.fill("A short note");
  expect(textarea.clientHeight).toBe(emptyHeight);
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}line two");
  await expect.element(editor).toHaveValue("A short note\nline two");

  const sixLines = ["One", "Two", "Three", "Four", "Five", "Six"].join("\n");
  await editor.fill(sixLines);
  expect(textarea.clientHeight).toBeGreaterThan(emptyHeight);
  const full = Array.from({ length: 24 }, () => sixLines).join("\n");
  await editor.fill(full);
  expect(textarea.clientHeight).toBeLessThanOrEqual(Math.ceil(window.innerHeight * 0.31));
  expect(textarea.scrollHeight).toBeGreaterThan(textarea.clientHeight);
  await expect.element(editor).toHaveValue(full);
  await editor.fill("");
  await expect.element(editor).toHaveFocus();
  expect(textarea.clientHeight).toBe(emptyHeight);
});

it.each([440, 480])(
  "keeps greeting fully above a docked six-line draft in a 720×%i window",
  async (height) => {
    const previous = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(720, height);
    try {
      const store = createInteractionTargetStore({ storage: null });
      await using screen = await render(
        <div data-exodus-shell="" style={{ width: 464, height: height - 92 }}>
          <ConversationTimelineContent
            conversationId={MAIN_TARGET.conversationId}
            environmentId={null}
            visible
            source={{ kind: "unbound" }}
            readState={null}
            dispatch={async () => {
              throw new Error("No commands expected from typing");
            }}
            requestId={() => "draft-geometry"}
            emptyState={
              <ConversationEmptyState
                botName="Riley"
                portrait={
                  <NeighborAvatar
                    variant="half-body"
                    size={156}
                    avatar={null}
                    name="Riley"
                    decorative
                  />
                }
              />
            }
            renderComposer={() => <ExodusComposer target={MAIN_TARGET} store={store} />}
          />
        </div>,
        { router: false },
      );
      const geometry = (slot: string) =>
        screen.container
          .querySelector<HTMLElement>(`[data-slot="${slot}"]`)!
          .getBoundingClientRect();
      // Compare against the painted composer, not the transparent positioning dock.
      const surface = screen.container.querySelector<HTMLElement>(
        '[data-slot="composer-host"], [data-slot="composer-surface"]',
      );
      if (!surface) throw new Error("Expected a visible composer surface");
      const editor = screen.getByRole("textbox");
      for (const draft of [
        "One\nTwo\nThree\nFour\nFive\nSix",
        "",
        Array(25).fill("A line").join("\n"),
      ]) {
        await editor.fill(draft);
        await expect
          .poll(
            () =>
              surface.getBoundingClientRect().top - geometry("conversation-empty-subtitle").bottom,
          )
          .toBeGreaterThanOrEqual(8);
        expect(geometry("neighbor-avatar").top).toBeGreaterThanOrEqual(
          geometry("conversation-timeline-stage").top,
        );
        expect(geometry("conversation-empty-title").height).toBeGreaterThan(0);
        await expect.element(editor).toHaveFocus();
      }
    } finally {
      await page.viewport(previous.width, previous.height);
    }
  },
);

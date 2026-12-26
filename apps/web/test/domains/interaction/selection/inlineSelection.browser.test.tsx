import { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { requestComposerFocus } from "~/domains/interaction/composer/placement/composerFocus";
import {
  attachmentInlineSelectionSource,
  fileInlineSelectionSource,
  InlineSelectionRoot,
} from "~/domains/interaction/selection/InlineSelectionRoot";
import { InlineSelectionHost } from "~/domains/interaction/selection/InlineSelectionHost";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  createDefaultSpaceLayout,
  createViewRef,
  DEFAULT_RESOURCES_PANE_ID,
} from "~/space/spaceLayout";
import { createSpaceStore } from "~/space/spaceStore";

import { act, render } from "../../../render";

const conversationId = ConversationId.make("main-browser-selection");
const projectId = ProjectId.make("research");

function memorySpace() {
  const space = createSpaceStore({ storage: null });
  return Object.assign(space, { [Symbol.dispose]: () => space.dispose() });
}

it("puts a real excerpt on the current target and can focus the composer without sending", async () => {
  using space = memorySpace();
  const interaction = createInteractionTargetStore({ storage: null });
  interaction.setExplicitTarget({ conversationId }, "user-select");
  interaction.setDraftText(conversationId, "unsent note");
  await using screen = await render(
    <>
      <InlineSelectionHost space={space} store={interaction} />
      <InlineSelectionRoot
        source={fileInlineSelectionSource({
          path: "src/app.ts",
          projectId,
          getText: () => "export const value = 1;\nreturn value;",
        })}
      >
        <p>export const value = 1;</p>
      </InlineSelectionRoot>
      <div data-composer-placement="dock" data-composer-conversation={conversationId}>
        <textarea data-slot="composer-input" aria-label="Message composer" />
      </div>
    </>,
    { router: false },
  );

  const sample = screen.container.querySelector("p");
  if (!sample) throw new Error("missing sample text");
  await act(async () => {
    const range = document.createRange();
    range.selectNodeContents(sample);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    sample.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 24, clientY: 24 }),
    );
  });

  const bring = screen.getByRole("button", { name: "Bring into conversation" });
  await expect.element(bring).toBeVisible();
  await bring.click();

  expect(interaction.getActiveTarget()).toEqual({ conversationId });
  expect(interaction.getDraft(conversationId)?.text).toBe("unsent note");
  expect(interaction.getDraft(conversationId)?.selection).toMatchObject({
    excerpt: "export const value = 1;",
    range: { startLine: 1, endLine: 1 },
    resource: { kind: "file", path: "src/app.ts" },
  });

  interaction.setDraftText(conversationId, "unsent note");
  await act(async () => {
    const range = document.createRange();
    range.selectNodeContents(sample);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    sample.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 24, clientY: 24 }),
    );
  });
  await screen.getByRole("button", { name: "Quick ask" }).click();
  expect(document.activeElement).toBe(screen.container.querySelector("textarea"));
  expect(space.getSnapshot().activeSpace.saved.composer.mode).toBe("docked");
  expect(interaction.getActiveTarget()).toEqual({ conversationId });
  expect(interaction.getDraft(conversationId)?.text).toBe("unsent note");
  requestComposerFocus(conversationId, space, interaction);
  expect(space.getSnapshot().activeSpace.saved.composer.mode).toBe("docked");
});

it("does not cite an open workspace file when the selection is a same-named attachment", async () => {
  using space = memorySpace();
  const interaction = createInteractionTargetStore({ storage: null });
  interaction.setExplicitTarget({ conversationId }, "user-select");
  interaction.setDraftText(conversationId, "unsent note");
  space.addViewToResources({ kind: "file", projectId, path: "notes.md" });
  await using screen = await render(
    <>
      <InlineSelectionHost space={space} store={interaction} />
      <div data-pane-id={DEFAULT_RESOURCES_PANE_ID}>
        <InlineSelectionRoot
          source={attachmentInlineSelectionSource({
            name: "notes.md",
            getText: () => "from the attachment",
          })}
        >
          <p>from the attachment</p>
        </InlineSelectionRoot>
        <InlineSelectionRoot
          source={fileInlineSelectionSource({
            path: "notes.md",
            getText: () => "from the workspace file",
          })}
        >
          <p>from the workspace file</p>
        </InlineSelectionRoot>
      </div>
    </>,
    { router: false },
  );

  const [attachment, workspace] = screen.container.querySelectorAll("p");
  if (!attachment || !workspace) throw new Error("missing sample text");
  await act(async () => {
    const range = document.createRange();
    range.selectNodeContents(attachment);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    attachment.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 24, clientY: 24 }),
    );
  });
  await expect
    .element(screen.getByRole("button", { name: "Bring into conversation" }))
    .not.toBeInTheDocument();
  expect(interaction.getDraft(conversationId)?.selection?.resource).not.toMatchObject({
    kind: "file",
    path: "notes.md",
  });

  await act(async () => {
    const range = document.createRange();
    range.selectNodeContents(workspace);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    workspace.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 24, clientY: 24 }),
    );
  });
  await screen.getByRole("button", { name: "Bring into conversation" }).click();
  expect(interaction.getDraft(conversationId)?.selection).toMatchObject({
    excerpt: "from the workspace file",
    resource: { kind: "file", projectId, path: "notes.md" },
  });
  expect(interaction.getActiveTarget()).toEqual({ conversationId });
});

it("clears a dismissed selection so the same text can be selected again", async () => {
  using space = memorySpace();
  const interaction = createInteractionTargetStore({ storage: null });
  interaction.setExplicitTarget({ conversationId }, "user-select");
  await using screen = await render(
    <>
      <InlineSelectionHost space={space} store={interaction} />
      <InlineSelectionRoot
        source={fileInlineSelectionSource({
          path: "src/app.ts",
          projectId,
          getText: () => "select me twice",
        })}
      >
        <p>select me twice</p>
      </InlineSelectionRoot>
    </>,
    { router: false },
  );
  const sample = screen.getByText("select me twice").element();
  const select = async () =>
    act(async () => {
      const range = document.createRange();
      range.selectNodeContents(sample);
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      sample.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 24, clientY: 24 }),
      );
    });
  const bring = screen.getByRole("button", { name: "Bring into conversation" });
  await select();
  await expect.element(bring).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(bring).not.toBeInTheDocument();
  expect(document.getSelection()?.toString()).toBe("");
  expect(interaction.getDraft(conversationId)?.selection ?? null).toBeNull();

  await select();
  await bring.click();
  expect(interaction.getDraft(conversationId)?.selection?.excerpt).toBe("select me twice");
});

it("does not offer to quote a CodeMirror search match from its search controls", async () => {
  using space = memorySpace();
  const interaction = createInteractionTargetStore({ storage: null });
  interaction.setExplicitTarget({ conversationId }, "user-select");
  const source = "existing file selection";
  await using screen = await render(
    <>
      <InlineSelectionHost space={space} store={interaction} />
      <InlineSelectionRoot
        source={fileInlineSelectionSource({
          path: "src/search.ts",
          projectId,
          getText: () => source,
          readOffsets: () => ({ start: 0, end: source.length }),
        })}
      >
        <div className="cm-editor">
          <div contentEditable role="textbox" aria-label="File contents">
            {source}
          </div>
          <div className="cm-panels">
            <button type="button">Find next</button>
          </div>
        </div>
      </InlineSelectionRoot>
    </>,
    { router: false },
  );
  const next = screen.getByRole("button", { name: "Find next" });
  const bring = screen.getByRole("button", { name: "Bring into conversation" });
  await next.click();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await expect.element(bring).not.toBeInTheDocument();

  await screen.getByRole("textbox", { name: "File contents" }).click();
  await expect.element(bring).toBeVisible();
});

it("opens quote actions from a focused editor selection and returns focus on Escape", async () => {
  using space = memorySpace();
  const interaction = createInteractionTargetStore({ storage: null });
  interaction.setExplicitTarget({ conversationId }, "user-select");
  const source = "first line\nsecond line";
  await using screen = await render(
    <>
      <InlineSelectionHost space={space} store={interaction} />
      <InlineSelectionRoot
        source={fileInlineSelectionSource({
          path: "src/app.ts",
          projectId,
          getText: () => source,
          readOffsets: () => {
            const input = document.querySelector<HTMLTextAreaElement>("#keyboard-quote-editor");
            return input ? { start: input.selectionStart, end: input.selectionEnd } : null;
          },
        })}
      >
        <textarea id="keyboard-quote-editor" aria-label="Quote editor" defaultValue={source} />
      </InlineSelectionRoot>
    </>,
    { router: false },
  );
  const editor = screen
    .getByRole("textbox", { name: "Quote editor" })
    .element() as HTMLTextAreaElement;
  editor.focus();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  const bring = screen.getByRole("button", { name: "Bring into conversation" });
  await expect.element(bring).not.toBeInTheDocument();

  editor.setSelectionRange(11, 22);
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await expect.element(bring).toBeVisible();
  expect(document.activeElement).toBe(bring.element());
  await userEvent.keyboard("{Escape}");
  await expect.element(bring).not.toBeInTheDocument();
  expect(document.activeElement).toBe(editor);
  expect(interaction.getDraft(conversationId)?.selection ?? null).toBeNull();

  editor.setSelectionRange(11, 22);
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await expect.element(bring).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(interaction.getActiveTarget()).toEqual({ conversationId });
  expect(interaction.getDraft(conversationId)?.selection).toMatchObject({
    excerpt: "second line",
    range: { startLine: 2, endLine: 2 },
    resource: { kind: "file", path: "src/app.ts", projectId },
  });
});

it("does not focus a different conversation when the requested editor is parked", async () => {
  using space = memorySpace();
  const store = createInteractionTargetStore({ storage: null });
  store.setExplicitTarget({ conversationId }, "user-select");
  await using screen = await render(
    <>
      <div data-composer-placement="dock" data-composer-conversation="another">
        <textarea data-slot="composer-input" aria-label="Other" />
      </div>
      <div inert data-composer-placement="dock" data-composer-conversation={conversationId}>
        <textarea data-slot="composer-input" />
      </div>
    </>,
    { router: false },
  );
  requestComposerFocus(conversationId, space, store);
  expect(space.getSnapshot().activeSpace.saved.composer.mode).toBe("floating");
  await expect.element(screen.getByRole("textbox", { name: "Other" })).not.toHaveFocus();
  store.setExplicitTarget(null, "command");
});

it("requires choosing between the input and viewed conversation and rejects a stale choice", async () => {
  using space = memorySpace();
  const interaction = createInteractionTargetStore({ storage: null });
  const forkId = ConversationId.make("fork-browser-selection");
  interaction.setExplicitTarget({ conversationId }, "user-select");
  interaction.setDraftText(conversationId, "origin draft");
  interaction.setDraftText(forkId, "fork draft");
  const base = createDefaultSpaceLayout();
  const view = createViewRef({
    kind: "conversation",
    conversationId: forkId,
    presentation: "timeline",
  });
  const forkLayout = {
    ...base,
    activity: { ...base.activity, extras: { views: [view], activeKey: view.identityKey } },
  };
  space.pushTemporaryLayer(forkLayout);
  const source = "First line\nExact Fork quote";
  await using screen = await render(
    <>
      <InlineSelectionHost space={space} store={interaction} />
      <InlineSelectionRoot
        source={fileInlineSelectionSource({
          projectId,
          path: "notes.txt",
          getText: () => source,
          readOffsets: () => {
            const input = document.querySelector<HTMLTextAreaElement>("#fork-quote-editor");
            return input ? { start: input.selectionStart, end: input.selectionEnd } : null;
          },
        })}
      >
        <textarea id="fork-quote-editor" aria-label="Fork quote editor" defaultValue={source} />
      </InlineSelectionRoot>
      <div hidden data-composer-placement="dock" data-composer-conversation={conversationId}>
        <textarea data-slot="composer-input" aria-label="Origin composer" />
      </div>
      <div data-composer-placement="dock" data-composer-conversation={forkId}>
        <textarea data-slot="composer-input" aria-label="Fork composer" />
      </div>
    </>,
    { router: false },
  );
  const editor = screen.container.querySelector("textarea")!;
  const invoke = async () => {
    editor.focus();
    editor.setSelectionRange(11, source.length);
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  };
  await invoke();
  await act(async () => {
    space.popTemporaryLayer();
  });
  await screen.getByRole("button", { name: `Viewed conversation: ${forkId}` }).click();
  await screen.getByRole("button", { name: "Bring into conversation" }).click();
  expect(interaction.getDraft(conversationId)?.selection).toBeFalsy();
  expect(interaction.getDraft(forkId)?.selection).toBeFalsy();
  await act(async () => {
    space.pushTemporaryLayer(forkLayout);
  });
  await invoke();
  await expect.element(screen.getByRole("button", { name: "Quick ask" })).toBeDisabled();
  await screen.getByRole("button", { name: `Viewed conversation: ${forkId}` }).click();
  await screen.getByRole("button", { name: "Quick ask" }).click();
  expect(interaction.getActiveTarget()).toEqual({ conversationId });
  expect(interaction.getDraft(conversationId)?.selection).toBeFalsy();
  expect(interaction.getDraft(conversationId)?.text).toBe("origin draft");
  expect(interaction.getDraft(forkId)?.text).toBe("fork draft");
  expect(interaction.getDraft(forkId)?.selection).toMatchObject({
    excerpt: "Exact Fork quote",
    range: { startLine: 2, endLine: 2 },
  });
  await expect.element(screen.getByRole("textbox", { name: "Fork composer" })).toHaveFocus();
});

it("keeps quote destinations local to each window while sharing conversation drafts", async () => {
  using space = memorySpace();
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const firstWindow = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
  const secondWindow = createInteractionTargetStore({ storage });
  const otherId = ConversationId.make("second-window-conversation");
  firstWindow.setExplicitTarget({ conversationId }, "user-select");
  secondWindow.setExplicitTarget({ conversationId: otherId }, "user-select");
  secondWindow.setDraftText(otherId, "Other window draft");
  await using screen = await render(
    <>
      <InlineSelectionHost space={space} store={firstWindow} />
      <InlineSelectionRoot
        source={fileInlineSelectionSource({
          projectId,
          path: "window.txt",
          getText: () => "Window quote",
        })}
      >
        <p>Window quote</p>
      </InlineSelectionRoot>
    </>,
    { router: false },
  );
  const sample = screen.getByText("Window quote").element();
  await act(() => {
    const range = document.createRange();
    range.selectNodeContents(sample);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    sample.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    secondWindow.setExplicitTarget(
      { conversationId: ConversationId.make("third-conversation") },
      "user-select",
    );
  });
  await expect.element(screen.getByText(`Quote to: ${conversationId}`)).toBeVisible();
  await screen.getByRole("button", { name: "Bring into conversation" }).click();
  expect(firstWindow.getActiveTarget()?.conversationId).toBe(conversationId);
  expect(secondWindow.getDraft(conversationId)?.selection?.excerpt).toBe("Window quote");
  expect(secondWindow.getDraft(otherId)?.text).toBe("Other window draft");
  expect(secondWindow.getDraft(otherId)?.selection).toBeFalsy();
});

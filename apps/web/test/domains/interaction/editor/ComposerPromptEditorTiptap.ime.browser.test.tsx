import { BotId, ConversationId } from "@exodus/contracts/protocol/identity";
import type { JSONContent, TiptapEditorHTMLElement } from "@tiptap/core";
import { createRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../render";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { serializeEditorDoc } from "~/domains/interaction/editor/doc/composerDocSerialization";
import {
  BOT_MENTION_NODE_NAME,
  serializeBotMention,
} from "~/domains/interaction/editor/doc/botMention";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "~/domains/interaction/editor/ComposerPromptEditorTiptap";

const mention = { botId: BotId.make("assistant:research"), label: "研究 Bot" };

it("commits Chinese once in Chromium, keeps the confirmation key inside IME, and round-trips a Bot mention", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  const submit = vi.fn();
  const parentEnter = vi.fn();

  const conversationId = ConversationId.make("ime-bot-mention");
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });

  function Composer({ initialValue, richDoc }: { initialValue: string; richDoc?: JSONContent }) {
    const [draft, setDraft] = useState({
      value: initialValue,
      cursor: initialValue.length,
      richDoc,
    });
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") parentEnter();
        }}
      >
        <ComposerPromptEditorTiptap
          editorRef={editorRef}
          value={draft.value}
          richDoc={draft.richDoc}
          cursor={draft.cursor}
          richTextEnabled
          skills={[]}
          disabled={false}
          placeholder=""
          onChange={(value, cursor) => setDraft((draft) => ({ ...draft, value, cursor }))}
          onRichDocChange={(_value, richDoc) => setDraft((draft) => ({ ...draft, richDoc }))}
          onCommandKeyDown={(key) => {
            if (key !== "Enter") return false;
            submit();
            return true;
          }}
          onPaste={() => {}}
        />
      </form>
    );
  }

  await using screen = await render(<Composer initialValue="" />, { router: false });
  const editorElement = screen.getByTestId("composer-editor").element() as TiptapEditorHTMLElement;
  const editor = editorElement.editor;
  const snapshot = () => editorRef.current?.readSnapshot().value;
  const compositions: Array<{ type: string; data: string; trusted: boolean }> = [];
  const composingEnters: Array<{ isComposing: boolean; keyCode: number }> = [];

  for (const type of ["compositionstart", "compositionupdate", "compositionend"] as const) {
    editorElement.addEventListener(type, (event) => {
      const { data, isTrusted } = event as CompositionEvent;
      compositions.push({ type, data, trusted: isTrusted });
    });
  }
  editorElement.addEventListener("keydown", (event) => {
    if (event.key === "Enter")
      composingEnters.push({ isComposing: event.isComposing, keyCode: event.keyCode });
  });

  await act(() => editorRef.current?.focus());
  await vi.waitFor(() => expect(document.activeElement).toBe(editorElement));

  const session = cdp();
  for (const text of ["ni", "nihao", "你好"]) {
    await session.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  }
  await session.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 229,
  });
  await session.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 229,
  });
  expect(composingEnters).toEqual([{ isComposing: true, keyCode: 229 }]);
  expect(parentEnter).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  await session.send("Input.insertText", { text: "你好" });

  await vi.waitFor(() => expect(editor?.view.composing).toBe(false));
  expect(snapshot()).toBe("你好");
  expect(compositions.map(({ type, data }) => [type, data])).toEqual([
    ["compositionstart", ""],
    ["compositionupdate", "ni"],
    ["compositionupdate", "nihao"],
    ["compositionupdate", "你好"],
    ["compositionupdate", "你好"],
    ["compositionend", "你好"],
  ]);
  expect(compositions.slice(0, -1).every((entry) => entry.trusted)).toBe(true);
  expect(editorElement.textContent).toBe("你好");
  expect(editorRef.current?.readRichDoc()).toMatchObject({
    content: [{ type: "paragraph", content: [{ type: "text", text: "你好" }] }],
  });

  // An IME can report keyCode 229 after composition state is no longer set.
  await act(() => {
    editorElement.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }),
    );
  });
  expect(parentEnter).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();

  await act(() => expect(editorRef.current?.insertBotMention(mention)).toBe(true));
  const prompt = "你好" + serializeBotMention(mention);
  expect(snapshot()).toBe(prompt);
  const richDoc = editorRef.current?.readRichDoc();
  expect(richDoc).toMatchObject({
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "你好" },
          { type: BOT_MENTION_NODE_NAME, attrs: mention },
        ],
      },
    ],
  });

  expect(serializeEditorDoc(editor!.schema.nodeFromJSON(richDoc)).value).toBe(prompt);

  store.setDraftText(conversationId, prompt, richDoc);
  const reload = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
  const persisted = reload.getDraft(conversationId)!;
  expect(persisted.richDoc).toEqual(richDoc);
  await screen.rerender(
    <Composer
      key="restored"
      initialValue={persisted.text}
      richDoc={persisted.richDoc as JSONContent}
    />,
  );
  expect(editorRef.current?.readRichDoc()).toEqual(richDoc);
  const chip = screen.container.querySelector("[data-bot-id]");
  expect(chip?.textContent).toBe("@研究 Bot");
  const restored = (screen.getByTestId("composer-editor").element() as TiptapEditorHTMLElement)
    .editor;
  expect(restored).not.toBe(editor);

  await act(() => editorRef.current?.focusAtEnd());
  await vi.waitFor(() => expect(document.activeElement).toBe(restored?.view.dom));
  await vi.waitFor(() => expect(restored?.state.selection.from).toBe(4));
  await userEvent.keyboard("{ArrowLeft}");
  expect(restored?.state.selection.from).toBe(3);
  await userEvent.keyboard("{ArrowRight}");
  expect(restored?.state.selection.from).toBe(4);
  await userEvent.keyboard("{Backspace}");
  expect(snapshot()).toBe("你好");
  expect(screen.container.querySelector("[data-bot-id]")).toBeNull();
  reload.setDraftText(conversationId, snapshot()!, editorRef.current?.readRichDoc());
  expect(createInteractionTargetStore({ storage }).getDraft(conversationId)?.richDoc).toMatchObject(
    {
      content: [{ type: "paragraph", content: [{ type: "text", text: "你好" }] }],
    },
  );
  await userEvent.keyboard("{Enter}");
  expect(submit).toHaveBeenCalledTimes(1);
});

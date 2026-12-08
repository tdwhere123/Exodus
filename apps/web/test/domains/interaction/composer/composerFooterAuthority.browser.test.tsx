import { ConversationId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import type { ComposerFooterProps } from "~/domains/interaction/composer/ComposerFooter";
import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import { useComposerLookupTrigger } from "~/domains/interaction/composer/useComposerLookupTrigger";
import type {
  ComposerDispatchHandler,
  ComposerDispatchResult,
} from "~/domains/interaction/composer/composerTypes";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

import { act, render } from "../../../render";
import { BOT_BETA, MAIN_TARGET } from "./composer.test-fixtures";

// Retain the earlier click callback to model a delayed event. The actual
// production footer is mounted, and the current send uses its real button.
const observed = vi.hoisted(() => ({
  onSend: undefined as ComposerFooterProps["onSend"] | undefined,
}));
vi.mock(import("~/domains/interaction/composer/ComposerFooter"), async (load) => {
  const actual = await load();
  return {
    ...actual,
    ComposerFooter: (props: ComposerFooterProps) => {
      observed.onSend = props.onSend;
      return <actual.ComposerFooter {...props} />;
    },
  };
});

it("uses the final IME draft and refuses duplicate Send or Enter before its receipt", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const response = Promise.withResolvers<ComposerDispatchResult>();
  const dispatch = vi.fn<ComposerDispatchHandler>(() => response.promise);
  store.setDraftText(MAIN_TARGET.conversationId, "old draft");
  await using screen = await render(
    <ExodusComposer target={MAIN_TARGET} store={store} onDispatchEnvelope={dispatch} />,
    { router: false },
  );
  const input = screen
    .getByRole("textbox", { name: "Message composer" })
    .element() as HTMLTextAreaElement;
  const firstSend = observed.onSend!;
  const enter = (isComposing: boolean) =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        isComposing,
        bubbles: true,
        cancelable: true,
      }),
    );
  const inputValue = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
  };
  await act(() => {
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    inputValue("zhong");
  });
  await act(() => {
    enter(true);
  });
  expect(dispatch).not.toHaveBeenCalled();
  await act(() => {
    inputValue("最新中文");
    input.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true, data: "最新中文" }),
    );
  });
  expect(store.getDraft(MAIN_TARGET.conversationId)?.text).toBe("最新中文");
  expect(observed.onSend).toBe(firstSend);
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
    command: "main.send",
    payload: { botId: MAIN_TARGET.botId, text: "最新中文" },
  });
  await act(() => {
    firstSend();
    enter(false);
  });
  expect(dispatch).toHaveBeenCalledOnce();
  await act(() => response.resolve({ kind: "accepted_running", accepted: true }));
});

it("does not redirect an earlier footer click across conversations", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const other = {
    ...MAIN_TARGET,
    conversationId: ConversationId.make("second-composer"),
    botId: BOT_BETA,
  };
  const dispatch = vi.fn<ComposerDispatchHandler>(async () => ({
    kind: "accepted_running",
    accepted: true,
  }));
  store.setDraftText(MAIN_TARGET.conversationId, "first draft");
  store.setDraftText(other.conversationId, "second draft");
  const view = (target: typeof MAIN_TARGET) => (
    <ExodusComposer target={target} store={store} onDispatchEnvelope={dispatch} />
  );
  await using screen = await render(view(MAIN_TARGET), { router: false });
  const stale = observed.onSend!;
  await screen.rerender(view(other));
  await act(() => stale());
  expect(dispatch).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  expect(dispatch).toHaveBeenCalledOnce();
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
    command: "main.send",
    payload: { botId: BOT_BETA, text: "second draft" },
  });
  expect(store.getDraft(MAIN_TARGET.conversationId)?.text).toBe("first draft");
});

it("reacts to path and skill lookups at the caret without rerendering on unrelated middle-of-draft edits", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const id = MAIN_TARGET.conversationId;
  const other = ConversationId.make("next-lookup");
  store.setDraftText(id, "pre @alpha $word tail");
  store.setDraftText(other, "@other");
  const renders = vi.fn();
  function Probe({ conversationId }: { readonly conversationId: ConversationId }) {
    const lookup = useComposerLookupTrigger(store, conversationId);
    renders();
    return (
      <>
        <output aria-label="Lookup">
          {lookup.pathTriggerQuery ?? (lookup.skillTriggerOpen ? "skills" : "none")}
        </output>
        <button onClick={() => lookup.onCursorOffsetChange(7)}>Inside path</button>
        <button onClick={() => lookup.onCursorOffsetChange(14)}>Inside skill</button>
        <button onClick={() => lookup.onCursorOffsetChange(2)}>Inside prose</button>
      </>
    );
  }
  await using screen = await render(<Probe conversationId={id} />, { router: false });
  const value = screen.getByRole("status", { name: "Lookup" });
  await expect.element(value).toHaveTextContent("none");
  await screen.getByRole("button", { name: "Inside path" }).click();
  await expect.element(value).toHaveTextContent("al");
  await act(() => store.setDraftText(id, "pre @omega $word tail"));
  await expect.element(value).toHaveTextContent("om");
  await screen.getByRole("button", { name: "Inside skill" }).click();
  await expect.element(value).toHaveTextContent("skills");
  await screen.getByRole("button", { name: "Inside prose" }).click();
  await expect.element(value).toHaveTextContent("none");
  const settled = renders.mock.calls.length;
  await act(() => store.setDraftText(id, "prefix @omega $word tail"));
  expect(renders).toHaveBeenCalledTimes(settled);
  await screen.rerender(<Probe conversationId={other} />);
  await expect.element(value).toHaveTextContent("other");
});

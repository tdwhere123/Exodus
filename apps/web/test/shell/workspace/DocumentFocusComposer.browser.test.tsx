import { currentBindingKey } from "@exodus/client-runtime/protocol/projection";
import { EntityVersion, type ConversationId } from "@exodus/contracts/protocol/identity";
import { useState } from "react";
import "~/shell/shell.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import {
  fileInlineSelectionSource,
  InlineSelectionRoot,
} from "~/domains/interaction/selection/InlineSelectionRoot";
import { defaultInteractionTargetStore as interaction } from "~/domains/interaction/target/interactionTargetStore";
import type { ConnectedInboxHostProps } from "~/domains/work/inbox/ConnectedInboxHost";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { emptyObservation, timestamp } from "../../domains/work/attention/attentionFixtures";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { DocumentFocusComposer } from "~/shell/workspace/focus/DocumentFocusComposer";
import { createViewRef } from "~/space/spaceLayout";
import { defaultSpaceStore as space } from "~/space/spaceStore";
import { act, render } from "../../render";
import {
  botId,
  environmentId,
  forkId,
  mainId,
  makeWorkspaceDomainState,
  projectId,
  roomConversationId,
  sampleForkReply,
} from "../../domains/conversation/conversationWorkspace.test-fixtures";

const model = vi.hoisted(() => ({ dispatch: vi.fn(), pending: 0, running: false }));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<object>()),
  useEnvironment: () => ({ connection: { phase: "connected" } }),
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<object>()),
  useExodusDispatchCommand: () => model.dispatch,
}));
vi.mock("~/environments/threads", async (original) => {
  const { Atom } = await import("effect/reactivity");
  const running = Atom.make({
    activeRun: { id: "active", activeAttemptId: "attempt" },
    isHeld: false,
    queuedRuns: [],
  });
  const unknown = Atom.make(null);
  return {
    ...(await original<object>()),
    environmentThreadDetails: { queueWorkflowAtom: () => (model.running ? running : unknown) },
  };
});
vi.mock("~/domains/work/inbox/ConnectedInboxHost", async (original) => {
  const { ConnectedInboxControllerView } =
    await original<typeof import("~/domains/work/inbox/ConnectedInboxHost")>();
  return {
    ConnectedInboxHost: (props: ConnectedInboxHostProps) => (
      <ConnectedInboxControllerView
        {...props}
        projection={projectAttention({
          domainState: domain,
          observationState: emptyObservation,
          workflowQuestions: model.pending
            ? [
                {
                  runId: "release",
                  name: "approve",
                  request: { title: "Ship the release?", choices: ["Ship", "Hold"] },
                  askedAt: timestamp,
                  thread: null,
                },
              ]
            : [],
        })}
        dispatch={model.dispatch}
        onOpenResource={props.onOpenResource ?? vi.fn()}
        onViewAllActivity={vi.fn()}
      />
    ),
  };
});
vi.mock("~/domains/interaction/composer/ExodusComposer", async (original) => ({
  ...(await original<object>()),
  ConnectedExodusComposer: ({ conversationId }: { conversationId: ConversationId }) => (
    <div data-composer-placement="float" data-composer-conversation={conversationId}>
      <textarea
        data-slot="composer-input"
        aria-label="Draft"
        defaultValue={interaction.getDraft(conversationId)?.text}
        onChange={(event) => interaction.setDraftText(conversationId, event.target.value)}
      />
    </div>
  ),
}));

const state = makeWorkspaceDomainState();
const scope = { kind: "conversation", conversationId: mainId } as const;
const binding = state.bindings[sampleForkReply.bindingId]!;
const domain = {
  ...state,
  currentBindings: {
    [currentBindingKey(scope)]: {
      scope,
      bindingId: binding.bindingId,
      version: EntityVersion.make(1),
      updatedAt: binding.updatedAt,
    },
  },
};
const source = "First line\nExact quote";
function Surface({ conversationId }: { conversationId: ConversationId }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [slot, setSlot] = useState<RightDockSlot>(null);
  return (
    <div data-exodus-shell="" data-ex-reduced-motion="true">
      <div data-ex-shell-topbar-actions="" ref={setHost} />
      <div data-ex-outlet="focus" tabIndex={-1}>
        <InlineSelectionRoot
          source={fileInlineSelectionSource({
            projectId,
            path: "notes.md",
            getText: () => source,
            readOffsets: () => {
              const field = document.querySelector<HTMLTextAreaElement>("#source");
              return field ? { start: field.selectionStart, end: field.selectionEnd } : null;
            },
          })}
        >
          <div data-slot="project-file-editor-source">
            <textarea id="source" rows={1} aria-label="Document" defaultValue={source} />
          </div>
        </InlineSelectionRoot>
      </div>
      <DocumentFocusComposer
        environmentId={environmentId}
        conversationId={conversationId}
        floating={false}
        state={domain}
        islandHost={host}
        activeSlot={slot}
        onActiveSlotChange={setSlot}
        companionContent={<span>Companion body</span>}
        outlet="focus"
        onExit={() => space.popTemporaryLayer()}
      />
    </div>
  );
}
function prepare(conversationId: ConversationId) {
  interaction.setSession({ environmentId, localSubjectId: conversationId, canSend: true });
  interaction.setExplicitTarget({ conversationId: mainId }, "user-select");
  interaction.setDraftText(conversationId, "unfinished");
  if (conversationId !== mainId) {
    const timeline = { kind: "conversation", conversationId, presentation: "timeline" } as const;
    space.openResourceInTemporaryLayer(timeline, {
      container: conversationId === roomConversationId ? "resources" : "activity",
    });
    if (conversationId === roomConversationId)
      space.focusConversationView(createViewRef(timeline).identityKey);
  }
  space.openFocusMode({ kind: "file", projectId, path: "notes.md" });
  return {
    conversationId,
    [Symbol.dispose]() {
      model.pending = 0;
      model.running = false;
      model.dispatch.mockReset();
      space.clearTemporaryLayers();
      interaction.setSession("unknown");
    },
  };
}

it("keeps the same draft and selection, returns focus to the editor and layers Escape", async () => {
  await page.viewport(375, 700);
  using fixture = prepare(mainId);
  const before = space.getSnapshot();
  await using screen = await render(<Surface conversationId={fixture.conversationId} />, {
    router: false,
  });
  const input = screen.getByRole("textbox", { name: "Draft" });
  const field = screen.getByRole("textbox", { name: "Document" }).element() as HTMLTextAreaElement;
  field.focus();
  field.setSelectionRange(1, 5);
  const same = input.element() as HTMLTextAreaElement;
  await input.fill("keep this draft");
  field.scrollTop = field.scrollHeight;
  const scroll = field.scrollTop;
  expect(scroll).toBeGreaterThan(0);
  same.setSelectionRange(2, 6);
  same.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true }),
  );
  await expect.element(input).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(field);
  expect(field.scrollTop).toBe(scroll);
  expect([field.selectionStart, field.selectionEnd]).toEqual([1, 5]);
  await expect.element(screen.getByRole("button", { name: "Stop run" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Inbox" })).not.toBeInTheDocument();
  const summon = screen.getByRole("button", { name: "Open composer" });
  summon.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(input).toHaveFocus();
  expect(input.element()).toBe(same);
  expect([same.selectionStart, same.selectionEnd]).toEqual([2, 6]);
  await expect.element(input).toHaveValue("keep this draft");
  expect(space.getSnapshot()).toBe(before);
  await screen.getByRole("button", { name: "Collapse composer" }).click();
  summon.element().focus();
  await userEvent.keyboard("{Escape}");
  expect(space.getSnapshot().effectivePresentation).toBe("dock");
  expect(space.getSnapshot().activeSpace.saved).toBe(before.activeSpace.saved);
  expect(model.dispatch).not.toHaveBeenCalled();
});

it("shows a live reply, reachable decisions and the companion independently of Stop", async () => {
  using fixture = prepare(mainId);
  await page.viewport(375, 700);
  model.pending = 1;
  model.running = true;
  model.dispatch.mockImplementation(async (_environment, command) => ({
    _tag: "Success",
    value: { ...command, outcome: { kind: "success" } },
  }));
  await using screen = await render(<Surface conversationId={fixture.conversationId} />, {
    router: false,
  });
  await screen.getByRole("button", { name: "Collapse composer" }).click();
  await expect.element(screen.getByRole("img", { name: "Running · Mira" })).toBeVisible();
  const companion = screen.getByRole("button", { name: "Companion Card" });
  await companion.click();
  await expect.element(companion).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("Companion body")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(companion).toHaveAttribute("aria-expanded", "false");
  const pending = screen.getByRole("button", { name: "Inbox, 1 waiting for you" });
  await pending.click();
  await expect.element(pending).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByRole("button", { name: "View question" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(pending).toHaveAttribute("aria-expanded", "false");
  expect(space.getSnapshot().effectivePresentation).toBe("focus");
  await expect.element(screen.getByRole("button", { name: "Open composer" })).toBeVisible();
  expect(model.dispatch).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Stop run" }).click();
  expect(model.dispatch).toHaveBeenCalledExactlyOnceWith(
    environmentId,
    expect.objectContaining({
      command: "main.stopRun",
      payload: expect.objectContaining({ botId, runId: "active", expectedVersion: "attempt" }),
    }),
  );
});

it.each([forkId, roomConversationId])(
  "quotes a selection only into the original %s draft",
  async (conversationId) => {
    using fixture = prepare(conversationId);
    expect(space.getSnapshot().viewConversationId).toBe(conversationId);
    await using screen = await render(<Surface conversationId={fixture.conversationId} />, {
      router: false,
    });
    await screen.getByRole("button", { name: "Collapse composer" }).click();
    const field = screen
      .getByRole("textbox", { name: "Document" })
      .element() as HTMLTextAreaElement;
    await act(() => {
      field.focus();
      field.setSelectionRange(11, source.length);
    });
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    const ask = screen.getByRole("button", { name: "Quick ask" });
    await expect.element(ask).toBeDisabled();
    await screen.getByRole("button", { name: `Viewed conversation: ${conversationId}` }).click();
    await ask.click();
    await expect.element(screen.getByRole("textbox", { name: "Draft" })).toHaveFocus();
    expect(interaction.getDraft(conversationId)).toMatchObject({
      text: "unfinished",
      selection: { excerpt: "Exact quote" },
    });
    expect(interaction.getDraft(mainId)?.selection).toBeFalsy();
    expect(interaction.getActiveTarget()?.conversationId).toBe(mainId);
    expect(space.getSnapshot().activeSpace.saved.composer.mode).toBe("docked");
    expect(model.dispatch).not.toHaveBeenCalled();
  },
);

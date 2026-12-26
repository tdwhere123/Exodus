import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import {
  makeMainSendEnvelope,
  makeMainResumeQueueEnvelope,
} from "@exodus/client-runtime/conversation";
import {
  getComposerControlScope,
  getComposerSendScope,
} from "@exodus/client-runtime/conversation/composer";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../render";
import {
  createInteractionTargetStore,
  defaultInteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { makeMemoryStorage } from "../../interaction/composer/composer.test-fixtures";
import {
  useComposerAttention,
  retryAttentionRequest,
} from "~/domains/work/attention/composerAttention";
import { defaultSpaceStore } from "~/space/spaceStore";
import AttentionResourceView, {
  AttentionWorkspace,
} from "~/domains/work/attention/AttentionResourceView";
import {
  enqueuePendingHistoryJump,
  readPendingHistoryJump,
} from "~/domains/conversation/history/historyNavigation";
import { useAttentionController } from "~/domains/work/attention/useAttentionController";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { attentionThread, bindingFor, emptyObservation, runtimeRequest } from "./attentionFixtures";
import { newExodusRequestId } from "~/environments/exodus";

vi.mock(import("~/environments/exodus"), { spy: true });
vi.mock(import("~/domains/work/attention/useAttentionController"));

vi.mocked(newExodusRequestId).mockReturnValue(RequestId.make("answer-from-attention"));

it("recovers only the current owner's frozen message and queue change with their original IDs", async () => {
  const environmentId = EnvironmentId.make("local");
  const botId = BotId.make("bot");
  const conversationId = ConversationId.make("main");
  const owner = { environmentId, localSubjectId: "owner", canSend: true };
  const storage = makeMemoryStorage();
  const before = createInteractionTargetStore({ storage, session: owner });
  const message = makeMainSendEnvelope({
    botId,
    requestId: "original-send",
    text: "original text",
  });
  const queue = makeMainResumeQueueEnvelope({
    botId,
    requestId: "original-queue",
    expectedPauseVersion: 5,
  });
  const messageScope = getComposerSendScope(environmentId, conversationId);
  const queueScope = getComposerControlScope(environmentId, conversationId, null, botId, "queue");
  const frozen = {
    conversationId,
    submittedDraft: undefined,
    activeRunPresent: false,
    steered: false,
    heldQueueDisposition: undefined,
    pausedQueue: { isPaused: false, heldCount: 0, pauseVersion: 0 },
  };
  before.setFrozenSubmission(messageScope, { ...frozen, envelope: message });
  before.setFrozenSubmission(queueScope, { ...frozen, envelope: queue });
  const store = createInteractionTargetStore({ storage, session: owner });
  store.setDraftText(conversationId, "newer edit");
  const at = "2026-01-02T00:00:00.000Z";
  const domainState = {
    ...emptyDomainProjectionState,
    conversations: {
      main: {
        conversationId,
        kind: "main" as const,
        botId,
        version: EntityVersion.make(1),
        createdAt: at,
        updatedAt: at,
      },
    },
  };
  const dispatch = vi.fn(async () => ({ kind: "accepted_running", accepted: true }) as const);
  function Workspace() {
    const composerRequests = useComposerAttention(store, environmentId, domainState);
    const { card } = projectAttention({
      domainState,
      observationState: emptyObservation,
      composerRequests,
    });
    return (
      <AttentionWorkspace
        pendingItems={card.pendingItems}
        dispatch={async (command) =>
          command.channel === "composer" && retryAttentionRequest(store, command.request, dispatch)
        }
      />
    );
  }
  await using screen = await render(<Workspace />);
  await expect.element(screen.getByText("original-send")).toBeVisible();
  await expect.element(screen.getByText("original-queue")).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();
  store.setSession({ ...owner, localSubjectId: "other" });
  await expect.element(screen.getByText("Nothing waiting for you")).toBeVisible();
  store.setSession(owner);
  await screen
    .getByRole("listitem")
    .filter({ hasText: "original-send" })
    .getByRole("button")
    .click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(message);
  await expect.element(screen.getByText("original-send")).not.toBeInTheDocument();
  expect(store.getDraft(conversationId)?.text).toBe("newer edit");
  await screen.getByRole("button", { name: "Check and retry original request" }).click();
  expect(dispatch).toHaveBeenLastCalledWith(queue);
  await expect.element(screen.getByText("original-queue")).toBeVisible();
});

it("dispatches the offered native answer and keeps the question visible when confirmation fails", async () => {
  const dispatch = vi.fn(async () => false);
  const binding = bindingFor("bot_fork");
  const question = runtimeRequest("user_input");
  const { card } = projectAttention({
    domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
    observationState: emptyObservation,
    threads: [attentionThread("bot_fork", [question])],
  });
  await using screen = await render(
    <AttentionWorkspace dispatch={dispatch} pendingItems={card.pendingItems} />,
  );
  const send = screen.getByRole("button", { name: "Send answer" });
  expect(dispatch).not.toHaveBeenCalled();
  await expect.element(send).toBeDisabled();
  await screen.getByRole("radio", { name: /Make/ }).click();
  await send.click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({
    channel: "orchestration",
    envelope: {
      type: "runtime-request.respond",
      commandId: "answer-from-attention",
      threadId: binding.threadId,
      requestId: question.id,
      answers: { tool: "make" },
      answeredBy: { kind: "user" },
    },
  });
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The response could not be confirmed.");
  await expect.element(screen.getByText("Which build system?")).toBeInTheDocument();
});

it("requests a visible jump to the original request, not just its conversation", async () => {
  const dispatch = vi.fn(async () => false);
  const binding = bindingFor("bot_fork");
  const question = runtimeRequest("user_input");
  const environmentId = EnvironmentId.make("attention-navigation-fixture");
  const turnItemId = "turn-item:older-question";
  const projection = projectAttention({
    domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
    observationState: emptyObservation,
    threads: [
      {
        ...attentionThread("bot_fork", [question]),
        sourceItemIds: new Map([[question.id, turnItemId]]),
      },
    ],
  });
  expect(projection.card.pendingItems[0]?.sourceAnchor).toEqual({
    bindingId: binding.bindingId,
    turnItemId,
  });
  vi.mocked(useAttentionController).mockReturnValue({
    projection,
    status: "ready",
    dispatch,
    environmentId,
  });
  enqueuePendingHistoryJump(null);
  const previousTarget = defaultInteractionTargetStore.getActiveTarget();
  using open = vi
    .spyOn(defaultSpaceStore, "openResourceInTemporaryLayer")
    .mockReturnValueOnce(false);
  try {
    await using screen = await render(
      <AttentionResourceView resource={{ kind: "attention" }} container="resources" visible />,
    );
    const goToSource = screen.getByRole("button", { name: "Go to source" });
    await goToSource.click();
    expect(open).toHaveBeenCalledExactlyOnceWith(projection.card.pendingItems[0]!.item.target, {
      container: "activity",
    });
    expect(defaultInteractionTargetStore.getActiveTarget()).toBe(previousTarget);
    expect(readPendingHistoryJump(environmentId, binding.conversationId!)).toBeNull();
    await goToSource.click();
    expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(
      binding.conversationId,
    );
    expect(readPendingHistoryJump(environmentId, binding.conversationId!)).toMatchObject({
      anchor: { bindingId: binding.bindingId, turnItemId },
      intent: "source-link",
    });
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    enqueuePendingHistoryJump(null);
    defaultInteractionTargetStore.setExplicitTarget(previousTarget, "user-select");
    if (open.mock.results[1]?.value === true) defaultSpaceStore.popTemporaryLayer();
  }
});

it("keeps the full authorization scope and all decisions visible in a narrow approval card", async () => {
  await page.viewport(1100, 730);
  const binding = bindingFor("bot_main");
  const request = runtimeRequest("permission");
  const thread = attentionThread("bot_main", [request]);
  const longScope = "Allow this project action for the rest of the current session";
  const warning = "This would last for the session, not just this action.";
  const dispatch = vi.fn(async () => false);
  const { card } = projectAttention({
    domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
    observationState: emptyObservation,
    threads: [
      {
        ...thread,
        approvals: (thread.approvals ?? []).map((approval) => ({
          ...approval,
          title: "Review project access",
          options: [
            { decision: "decline", label: "Deny" },
            { decision: "accept", label: "Approve once" },
            { decision: "acceptForSession", label: longScope, warning },
          ],
        })),
      },
    ],
  });
  await using screen = await render(
    <div data-exodus-shell="" data-exodus-theme="ember" data-testid="approval-width">
      <AttentionWorkspace pendingItems={card.pendingItems} dispatch={dispatch} />
    </div>,
    { router: false },
  );
  const frame = screen.getByTestId("approval-width").element() as HTMLElement;
  const section = frame.querySelector<HTMLElement>('[data-slot="attention-workspace"]')!;
  const short = screen.getByRole("button", { name: "Approve once" });
  const long = screen.getByRole("button", { name: longScope });
  const deny = screen.getByRole("button", { name: "Deny" });
  for (const width of [280, 345, 420, 620]) {
    frame.style.width = `${width}px`;
    expect(section.scrollWidth, `approval card at ${width}px`).toBeLessThanOrEqual(
      section.clientWidth + 1,
    );
    for (const action of [short, long, deny]) {
      await expect.element(action).toBeVisible();
      const bounds = action.element().getBoundingClientRect();
      expect(bounds.right, `choice at ${width}px`).toBeLessThanOrEqual(
        section.getBoundingClientRect().right,
      );
    }
    if (width === 280)
      expect(long.element().clientHeight).toBeGreaterThan(short.element().clientHeight);
  }
  await expect.element(long).toHaveAccessibleDescription(`${longScope}: ${warning}`);
  expect(dispatch).not.toHaveBeenCalled();
  (deny.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      envelope: expect.objectContaining({
        requestId: request.id,
        threadId: binding.threadId,
        decision: "decline",
      }),
    }),
  );
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The response could not be confirmed.");
});

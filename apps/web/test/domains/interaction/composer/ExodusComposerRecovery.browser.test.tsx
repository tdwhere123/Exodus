import { ChatAttachmentId } from "@exodus/contracts/content";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  ConversationId,
  RequestId,
  RunAttemptId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import type {
  ComposerModelSummary,
  MainComposerTargetBinding,
} from "~/domains/interaction/composer/composerTypes";
import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import type {
  QueueDispatchAction,
  QueueReceiptOutcome,
} from "~/domains/interaction/queue/queueTypes";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { act, render } from "../../../render";
import {
  BOT_BETA,
  CONV_MAIN,
  MAIN_TARGET,
  PROVIDER_MAIN,
  REQ_1,
  RUN_ACTIVE,
} from "./composer.test-fixtures";

it("blocks Send and Enter, retries the frozen request, and permits a new ID after acknowledgement", async () => {
  const store = createInteractionTargetStore({ storage: null });
  store.setDraftText(CONV_MAIN, "Original draft");
  const freshId = RequestId.make("fresh-after-dismissal");
  const createRequestId = vi.fn().mockReturnValueOnce(REQ_1).mockReturnValueOnce(freshId);
  const dispatch = vi.fn(async (_envelope: CommandEnvelope) => ({
    kind: "unknown" as const,
    accepted: false as const,
  }));
  await using screen = await render(
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      createRequestId={createRequestId}
      onDispatchEnvelope={dispatch}
    />,
    { router: false },
  );

  const send = screen.getByRole("button", { name: "Send", exact: true });
  const composer = screen.getByRole("textbox", { name: "Message composer" });
  expect(send.element().querySelector('[data-solar-icon="arrow-up-bold"]')).not.toBeNull();
  await send.click();
  await expect.element(send).toBeDisabled();
  await expect.element(composer).toBeDisabled();
  (send.element() as HTMLButtonElement).click();
  await userEvent.keyboard("{Enter}");
  expect(createRequestId).toHaveBeenCalledTimes(1);

  const retry = screen.getByRole("button", { name: "Check and retry original message" });
  await retry.click();
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls[1]?.[0]).toEqual(dispatch.mock.calls[0]?.[0]);
  expect(dispatch.mock.calls[1]?.[0].requestId).toBe(REQ_1);
  expect(createRequestId).toHaveBeenCalledTimes(1);

  await screen.getByRole("button", { name: "Edit as a new message" }).click();
  await expect.element(composer).toBeEnabled();
  await send.click();
  expect(dispatch.mock.calls[2]?.[0].requestId).toBe(freshId);
  expect(createRequestId).toHaveBeenCalledTimes(2);
});

it("removes a queued send receipt when the authoritative queue drains", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const drained = createDefaultQueueState(MAIN_TARGET, null);
  const queued = {
    ...drained,
    loadState: { status: "ready" as const },
    queuedItems: [
      {
        runId: RunId.make("queued-receipt"),
        revision: 1,
        text: "Queued turn",
        status: "queued" as const,
        hasEditableText: false,
        hasOutputSchema: false,
        canSteer: true,
        attachmentsCount: 1,
      },
    ],
  };
  const receipt = { phase: "accepted_queued" as const, requestId: REQ_1 };
  await using screen = await render(
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      queueState={queued}
      initialSendState={receipt}
    />,
    { router: false },
  );
  const status = screen.getByText("Queued", { exact: true });
  await expect.element(status).toBeVisible();
  const edit = screen.getByRole("button", { name: "Edit", exact: true });
  await expect.element(edit).toBeDisabled();
  await expect
    .element(edit)
    .toHaveAccessibleDescription("Only plain-text messages can be edited before they start.");
  await expect
    .element(screen.getByText("Only plain-text messages can be edited before they start."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Cancel queued item" })).toBeEnabled();
  await screen.rerender(
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      queueState={{ ...queued, pausedQueue: { isPaused: true, pauseVersion: 2, heldCount: 1 } }}
      initialSendState={receipt}
    />,
  );
  await expect.element(status).not.toBeInTheDocument();
  await expect.element(screen.getByText("Queue paused · 1 queued")).toBeVisible();

  await screen.rerender(
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      queueState={drained}
      initialSendState={receipt}
    />,
  );
  await expect.element(status).not.toBeInTheDocument();
});

it("limits queued item failures to the submitted revision and clears them on retry", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const retry = Promise.withResolvers<QueueReceiptOutcome>();
  const dispatch = vi
    .fn<() => Promise<QueueReceiptOutcome>>()
    .mockResolvedValueOnce({ kind: "error" })
    .mockReturnValueOnce(retry.promise)
    .mockResolvedValueOnce({ kind: "unknown" });
  const view = (revision: number) => (
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      onDispatchQueueAction={dispatch}
      queueState={{
        ...createDefaultQueueState(MAIN_TARGET, null, { status: "ready" }),
        queuedItems: [
          {
            runId: RunId.make("queued-item"),
            revision,
            text: "Queued turn",
            status: "queued",
            hasEditableText: true,
            hasOutputSchema: false,
            canSteer: false,
            attachmentsCount: 0,
          },
        ],
      }}
    />
  );
  await using screen = await render(view(1), { router: false });
  const cancel = screen.getByRole("button", { name: "Cancel queued item" });
  const failure = screen.getByRole("alert");
  await cancel.click();
  await expect.element(failure).toBeVisible();
  await cancel.click();
  await expect.element(failure).not.toBeInTheDocument();
  await expect.element(cancel).toBeDisabled();
  await screen.rerender(view(2));
  await cancel.click();
  await act(() => retry.resolve({ kind: "success" }));
  await expect
    .element(failure)
    .toHaveTextContent("Waiting for the host to confirm the queue action.");
  await expect.element(cancel).toBeDisabled();
  await screen.rerender(view(3));
  await expect.element(failure).not.toBeInTheDocument();
  await expect.element(cancel).toBeEnabled();
  expect(dispatch).toHaveBeenCalledTimes(3);
});

it("shows measured context below the surface and removes details when the limit is unknown", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const view = (limitTokens: number | null) => (
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      contextUsage={{ usedTokens: 1200, limitTokens }}
    />
  );
  await using screen = await render(view(4000), { router: false });
  const meter = screen.getByRole("button", { name: /Context window/ });
  expect(meter.element().closest('[data-slot="composer-surface"]')).toBeNull();
  await meter.click();
  const details = page.getByRole("dialog", { name: "Context window" });
  await expect.element(details.getByText("1,200 / 4,000 tokens", { exact: true })).toBeVisible();
  await screen.rerender(view(null));
  await expect.element(meter).not.toBeInTheDocument();
  await expect.element(details).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("img", { name: "Context usage unavailable" }))
    .toBeVisible();
});

it("renders a truthful segmented context view from actual request composition fields", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const usage = {
    usedTokens: 56420,
    limitTokens: 200000,
    autoCompactThreshold: 180000,
    lastRequest: {
      basis: "provider_payload" as const,
      model: "gpt-test",
      estimatedTokens: { messages: 31800, files: 12500, toolDefinitions: 7320, system: 4800 },
      reportedInputTokens: 58317,
      cachedInputTokens: 6400,
    },
  };
  await using screen = await render(
    <ExodusComposer target={MAIN_TARGET} store={store} contextUsage={usage} />,
    { router: false },
  );
  await screen.getByRole("button", { name: /Context window/ }).click();
  const details = page.getByRole("dialog", { name: "Context window" });
  await expect.element(details.getByText("56,420 / 200,000 tokens", { exact: true })).toBeVisible();
  await expect
    .element(details.getByText("58,317 reported input tokens", { exact: true }))
    .toBeVisible();
  const segments = details
    .element()
    .querySelectorAll('[data-slot="composer-context-composition"] > span');
  expect(segments).toHaveLength(4);
  const files = details.getByRole("button", { name: /Files.*12,500/ });
  files.element().focus();
  await expect.element(files).toHaveAttribute("aria-pressed", "true");
  expect(details.element().querySelector('[data-category="files"][data-active]')).not.toBeNull();
  if (import.meta.env.VITE_EXODUS_CONTEXT_CAPTURE === "1") {
    await page.viewport(900, 780);
    await page.screenshot({
      path: ".workbench-previews/context-segments.png",
      animations: "disabled",
    });
  }
});

it("compacts the current Main without sending a draft or treating acceptance as completion", async () => {
  const store = createInteractionTargetStore({ storage: null });
  store.setDraftText(CONV_MAIN, "A draft, not a command");
  store.addDraftAttachment(CONV_MAIN, {
    id: ChatAttachmentId.make("draft-file"),
    name: "note.txt",
    mimeType: "text/plain",
    sizeBytes: 1,
  });
  const draft = store.getDraft(CONV_MAIN);
  const dispatch = vi.fn(async (_envelope: CommandEnvelope) => ({
    kind: "accepted_running" as const,
    accepted: true as const,
    messageId: "compact-message",
  }));
  const view = (busy: boolean, projected: boolean) => (
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      contextUsage={null}
      contextCompaction={{ busy, hasRun: (id) => projected && id === "compact-message" }}
      onDispatchEnvelope={dispatch}
      createRequestId={() => REQ_1}
    />
  );
  await using screen = await render(view(true, false), { router: false });
  await screen.getByRole("button", { name: /Context window/ }).click();
  const details = page.getByRole("dialog", { name: "Context window" });
  await expect.element(details.getByText("Context usage unavailable")).toBeVisible();
  const compact = details.getByRole("button", { name: "Compact context" });
  await expect.element(compact).toBeDisabled();
  await screen.rerender(view(false, false));
  await compact.click();
  await expect
    .element(details.getByRole("button", { name: "Compaction requested" }))
    .toBeDisabled();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({
    command: "main.send",
    requestId: REQ_1,
    expectedVersion: MAIN_TARGET.expectedVersion,
    payload: { botId: MAIN_TARGET.botId, text: "/compact" },
  });
  expect(store.getDraft(CONV_MAIN)).toEqual(draft);
  await screen.rerender(view(true, true));
  await expect.element(compact).toBeDisabled();
  await screen.rerender(view(false, true));
  await expect.element(compact).toBeEnabled();
  expect(dispatch).toHaveBeenCalledTimes(1);
});

const STOP_ATTEMPT = RunAttemptId.make("stop-attempt");

function running(target: MainComposerTargetBinding, attemptVersion = STOP_ATTEMPT) {
  return {
    ...createDefaultQueueState(target, null),
    loadState: { status: "ready" as const },
    activeRun: { runId: RUN_ACTIVE, attemptVersion, canSteer: true },
  };
}

it("keeps the draft, model settings and Stop reachable while new sends await a usable model", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const dispatch = vi.fn(async (_envelope: CommandEnvelope) => ({
    kind: "accepted_running" as const,
    accepted: true as const,
  }));
  const manage = vi.fn();
  const ready = {
    selection: { instanceId: PROVIDER_MAIN, model: "local/reader", effort: "off" },
    modelLabel: "reader",
  };
  const view = (
    modelSummary: ComposerModelSummary,
    active = false,
    behavior: "steer" | "queue" = "queue",
  ) => (
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      modelSummary={modelSummary}
      followUpBehavior={behavior}
      onManageModels={manage}
      onDispatchEnvelope={dispatch}
      queueState={active ? running(MAIN_TARGET) : createDefaultQueueState(MAIN_TARGET, null)}
    />
  );
  await using screen = await render(view({ selection: null, modelLabel: "Choose model" }), {
    router: false,
  });
  const input = screen.getByRole("textbox", { name: "Message composer" });
  const send = screen.getByRole("button", { name: "Send", exact: true });
  await input.fill("配置后再发");
  await expect.element(send).toBeDisabled();
  await userEvent.keyboard("{Enter}{Control>}{Enter}{/Control}{Meta>}{Enter}{/Meta}");
  expect(dispatch).not.toHaveBeenCalled();
  await expect.element(input).toHaveValue("配置后再发");
  await screen.getByRole("button", { name: "Choose model and effort" }).click();
  await page.getByRole("button", { name: "Manage models…" }).click();
  expect(manage).toHaveBeenCalledOnce();

  await screen.rerender(view({ ...ready, blockedReason: "unknown" }, true));
  await expect.element(send).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Stop run" })).toBeEnabled();
  await expect.element(screen.getByText("Checking model availability…")).toBeVisible();
  await screen.rerender(view({ selection: null, modelLabel: "Choose model" }, true, "steer"));
  await expect.element(send).toBeEnabled();
  await screen.rerender(view(ready));
  await expect.element(input).toHaveValue("配置后再发");
  await input.click();
  await userEvent.keyboard("{Enter}");
  expect(dispatch).toHaveBeenCalledOnce();
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
    command: "main.send",
    payload: { text: "配置后再发" },
  });
});

it("uses the configured shortcut and preserves the original steer target on retry", async () => {
  const store = createInteractionTargetStore({ storage: null });
  store.setDraftText(CONV_MAIN, "Follow up");
  const dispatch = vi.fn(async (_envelope: CommandEnvelope) => ({
    kind: "unknown" as const,
    accepted: false as const,
  }));
  const view = (behavior: "steer" | "queue") => (
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      sendShortcut="mod-enter"
      followUpBehavior={behavior}
      queueState={running(MAIN_TARGET)}
      onDispatchEnvelope={dispatch}
    />
  );
  await using screen = await render(view("steer"), { router: false });
  await screen.getByRole("textbox", { name: "Message composer" }).click();
  await userEvent.keyboard("{End}{Enter}");
  expect(dispatch).not.toHaveBeenCalled();
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
    command: "main.send",
    payload: { steerTargetRunId: RUN_ACTIVE },
  });
  await screen.rerender(view("queue"));
  await screen.getByRole("button", { name: "Check and retry original message" }).click();
  expect(dispatch.mock.calls[1]?.[0]).toEqual(dispatch.mock.calls[0]?.[0]);
  await screen.getByRole("button", { name: "Edit as a new message" }).click();
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  expect(dispatch).toHaveBeenCalledTimes(3);
  expect(dispatch.mock.calls[2]![0].payload).not.toHaveProperty("steerTargetRunId");
});

it("requires a held queue choice even with steering enabled and a still-running attempt", async () => {
  const store = createInteractionTargetStore({ storage: null });
  store.setDraftText(CONV_MAIN, "After the stop");
  const dispatch = vi.fn(async (_envelope: CommandEnvelope) => ({
    kind: "unknown" as const,
    accepted: false as const,
  }));
  await using screen = await render(
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      followUpBehavior="steer"
      queueState={{
        ...running(MAIN_TARGET),
        pausedQueue: { isPaused: true, pauseVersion: 3, heldCount: 1 },
      }}
      onDispatchEnvelope={dispatch}
    />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  expect(dispatch).not.toHaveBeenCalled();
  await expect.element(screen.getByRole("button", { name: "Cancel", exact: true })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  const draft = screen.getByRole("textbox", { name: "Message composer" });
  await expect.element(draft).toHaveFocus();
  await expect.element(draft).toHaveValue("After the stop");
  expect(dispatch).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await screen.getByRole("button", { name: "Resume & send" }).click();
  const envelope = dispatch.mock.calls[0]![0];
  expect(envelope.payload).toMatchObject({
    heldQueueDisposition: { action: "resume_then_send", expectedPauseVersion: 3 },
  });
  expect(envelope.payload).not.toHaveProperty("steerTargetRunId");
});

it("keeps pending and unknown actions on their own pause version", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const old = Promise.withResolvers<QueueReceiptOutcome>();
  const latest = Promise.withResolvers<QueueReceiptOutcome>();
  const dispatch = vi
    .fn<() => Promise<QueueReceiptOutcome>>()
    .mockResolvedValueOnce({ kind: "error" })
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(latest.promise);
  const view = (pauseVersion: number) => (
    <ExodusComposer
      store={store}
      target={MAIN_TARGET}
      queueState={{
        ...createDefaultQueueState(MAIN_TARGET, null, { status: "ready" }),
        pausedQueue: { isPaused: true, pauseVersion, heldCount: 0 },
      }}
      onDispatchQueueAction={dispatch}
    />
  );
  await using screen = await render(view(2), { router: false });
  const resume = screen.getByRole("button", { name: "Resume", exact: true });
  const clear = screen.getByRole("button", { name: "Clear", exact: true });
  const waiting = screen.getByText("Waiting for server confirmation…");
  await expect.element(screen.getByText("Queue paused", { exact: true })).toBeVisible();
  await resume.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The queue action could not be completed.");
  await resume.click();
  await expect.element(waiting).toBeVisible();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(clear).toBeDisabled();
  await screen.rerender(view(4));
  await clear.click();
  await act(() => old.resolve({ kind: "unknown" }));
  await expect.element(waiting).toBeVisible();
  await act(() => latest.resolve({ kind: "unknown" }));
  await expect.element(resume).toBeDisabled();
  await expect.element(clear).toBeDisabled();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Waiting for the host to confirm the queue action.");
  await screen.rerender(view(6));
  await expect.element(resume).toBeEnabled();
  await expect.element(clear).toBeEnabled();
  expect(dispatch).toHaveBeenCalledTimes(3);
});

it("shows pending and negative Stop receipts without claiming the run stopped", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const first = Promise.withResolvers<QueueReceiptOutcome>();
  const dispatch = vi
    .fn<(action: QueueDispatchAction) => Promise<QueueReceiptOutcome>>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ kind: "error" })
    .mockResolvedValueOnce({ kind: "success" });
  const createRequestId = vi
    .fn()
    .mockReturnValueOnce(REQ_1)
    .mockReturnValueOnce(RequestId.make("stop-second"))
    .mockReturnValueOnce(RequestId.make("stop-third"));
  const queueState = running(MAIN_TARGET);
  const view = () => (
    <ExodusComposer
      target={MAIN_TARGET}
      queueState={queueState}
      store={store}
      createRequestId={createRequestId}
      onDispatchQueueAction={dispatch}
    />
  );
  await using screen = await render(view(), { router: false });
  const stop = screen.getByRole("button", { name: "Stop run", exact: true });
  expect(stop.element().querySelector('[data-solar-icon="stop-bold"]')).not.toBeNull();
  const pending = screen.getByText("Waiting for server confirmation…", { exact: true });
  const unknown = screen.getByText("Waiting for the host to confirm the queue action.", {
    exact: true,
  });
  const failed = screen.getByText("The queue action could not be completed.", { exact: true });
  const paused = screen.getByText("Queue paused", { exact: true });

  await stop.click();
  await expect.element(pending).toBeVisible();
  await expect.element(stop).toHaveAttribute("aria-disabled", "true");
  (stop.element() as HTMLButtonElement).click();
  expect(createRequestId).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      requestId: REQ_1,
      command: "main.stopRun",
      payload: expect.objectContaining({ runId: RUN_ACTIVE, expectedVersion: STOP_ATTEMPT }),
    }),
  );
  await expect.element(paused).not.toBeInTheDocument();

  await act(() => first.resolve({ kind: "unknown" }));
  await expect.element(unknown).toBeVisible();
  await expect.element(stop).not.toHaveAttribute("aria-disabled");
  await expect.element(failed).not.toBeInTheDocument();

  await stop.click();
  await expect.element(failed).toBeVisible();
  await expect.element(unknown).not.toBeInTheDocument();

  await stop.click();
  await expect.element(failed).not.toBeInTheDocument();
  await expect.element(stop).toBeVisible();
  await expect.element(paused).not.toBeInTheDocument();
  expect(dispatch).toHaveBeenCalledTimes(3);
  await screen.rerender(
    <ExodusComposer
      target={MAIN_TARGET}
      queueState={{
        ...queueState,
        activeRun: null,
        pausedQueue: { isPaused: true, pauseVersion: 2, heldCount: 0 },
      }}
      store={store}
      onDispatchQueueAction={dispatch}
    />,
  );
  await expect.element(paused).toBeVisible();
  await expect.element(stop).not.toBeInTheDocument();
});

it("does not carry Stop status between conversations or between attempts for the same run", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const old = Promise.withResolvers<QueueReceiptOutcome>();
  const current = Promise.withResolvers<QueueReceiptOutcome>();
  const dispatch = vi
    .fn<(action: QueueDispatchAction) => Promise<QueueReceiptOutcome>>()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise);
  const other = {
    ...MAIN_TARGET,
    conversationId: ConversationId.make("other-main"),
    botId: BOT_BETA,
  };
  const view = (target: MainComposerTargetBinding, attempt?: RunAttemptId) => (
    <ExodusComposer
      target={target}
      queueState={running(target, attempt)}
      store={store}
      onDispatchQueueAction={dispatch}
    />
  );
  await using screen = await render(view(MAIN_TARGET), { router: false });
  const stop = screen.getByRole("button", { name: "Stop run", exact: true });
  const pending = screen.getByText("Waiting for server confirmation…", { exact: true });
  const unknown = screen.getByText("Waiting for the host to confirm the queue action.", {
    exact: true,
  });

  await stop.click();
  await expect.element(pending).toBeVisible();
  await screen.rerender(view(other));
  await expect.element(pending).not.toBeInTheDocument();
  await stop.click();
  await expect.element(pending).toBeVisible();
  await act(() => old.resolve({ kind: "error" }));
  await expect.element(pending).toBeVisible();
  await expect
    .element(screen.getByText("The queue action could not be completed.", { exact: true }))
    .not.toBeInTheDocument();

  await act(() => current.resolve({ kind: "unknown" }));
  await expect.element(unknown).toBeVisible();
  await screen.rerender(view(other, RunAttemptId.make("new-stop-attempt")));
  await expect.element(unknown).not.toBeInTheDocument();
  await screen.rerender(view(other));
  await expect.element(unknown).not.toBeInTheDocument();
  await expect.element(stop).not.toHaveAttribute("aria-disabled");
  expect(dispatch).toHaveBeenCalledTimes(2);
});

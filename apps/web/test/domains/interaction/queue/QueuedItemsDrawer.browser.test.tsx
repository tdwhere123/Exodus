import { BotId, RunAttemptId, RunId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import { QueuedItemsDrawer } from "~/domains/interaction/queue/QueuedItemsDrawer";
import type { QueuedConversationItem } from "~/domains/interaction/queue/queueTypes";
import { render } from "../../../render";

it("does not apply an open edit to a newer queued-message revision", async () => {
  const item = {
    runId: RunId.make("queued-run"),
    revision: 3,
    text: "Original queued message",
    status: "queued",
    hasEditableText: true,
    hasOutputSchema: false,
    canSteer: true,
    attachmentsCount: 0,
  } satisfies QueuedConversationItem;
  const onEdit = vi.fn();
  const onCancel = vi.fn();
  const onPromoteToSteer = vi.fn();
  const drawer = (current: QueuedConversationItem) => (
    <QueuedItemsDrawer
      state={{
        scope: { kind: "main", botId: BotId.make("main-bot") },
        queuedItems: [current],
        activeRun: null,
        pausedQueue: { isPaused: false, pauseVersion: 0, heldCount: 0 },
        resourceWait: null,
      }}
      openQuestionCount={0}
      onEdit={onEdit}
      onCancel={onCancel}
      onPromoteToSteer={onPromoteToSteer}
    />
  );
  await using screen = await render(drawer(item));
  await screen.getByRole("button", { name: "Edit", exact: true }).click();
  await screen.getByRole("textbox", { name: "Edit queued message" }).fill("Unsubmitted local edit");
  const save = screen.getByRole("button", { name: "Save edit" });
  await expect.element(save).toBeEnabled();

  await screen.rerender(drawer({ ...item, revision: 4, text: "Changed elsewhere" }));
  await expect.element(save).not.toBeInTheDocument();
  await expect.element(screen.getByText("Changed elsewhere")).toBeVisible();
  expect(onEdit).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Edit", exact: true }).click();
  const draft = screen.getByRole("textbox", { name: "Edit queued message" });
  await expect.element(draft).toHaveValue("Changed elsewhere");
  await draft.fill("Intentional new edit");
  await save.click();
  expect(onEdit).toHaveBeenCalledExactlyOnceWith({
    runId: item.runId,
    expectedRevision: 4,
    text: "Intentional new edit",
    openQuestionCount: 0,
  });
});

it("keeps structured replies as separate turns while ordinary queued text can still steer", async () => {
  const text: QueuedConversationItem = {
    runId: RunId.make("queued-text"),
    revision: 1,
    text: "Ordinary reply",
    status: "queued",
    hasEditableText: true,
    hasOutputSchema: false,
    canSteer: true,
    attachmentsCount: 0,
  };
  const structured = {
    ...text,
    runId: RunId.make("queued-structured"),
    text: "Structured reply",
    hasOutputSchema: true,
    canSteer: false,
  };
  const active = {
    runId: RunId.make("active"),
    attemptVersion: RunAttemptId.make("active-attempt"),
    canSteer: true,
  };
  const onCancel = vi.fn();
  const onReorder = vi.fn();
  const onPromoteToSteer = vi.fn();
  const drawer = (isPaused: boolean) => (
    <QueuedItemsDrawer
      defaultExpanded
      state={{
        scope: { kind: "main", botId: BotId.make("main-bot") },
        queuedItems: [text, structured],
        activeRun: active,
        pausedQueue: { isPaused, pauseVersion: 0, heldCount: isPaused ? 2 : 0 },
        resourceWait: null,
      }}
      openQuestionCount={0}
      onEdit={vi.fn()}
      onCancel={onCancel}
      onReorder={onReorder}
      onPromoteToSteer={onPromoteToSteer}
    />
  );
  await using screen = await render(drawer(false));
  const row = screen.getByRole("listitem").filter({ hasText: structured.text });
  await expect.element(row.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
  await expect
    .element(row.getByRole("button", { name: "Steer", exact: true }))
    .not.toBeInTheDocument();
  const target = { runId: structured.runId, expectedRevision: structured.revision };
  await row.getByRole("button", { name: "Move queued item up" }).click();
  expect(onReorder).toHaveBeenCalledExactlyOnceWith({ ...target, direction: "up" });
  await row.getByRole("button", { name: "Cancel queued item" }).click();
  expect(onCancel).toHaveBeenCalledExactlyOnceWith(target);
  const plain = screen.getByRole("listitem").filter({ hasText: text.text });
  await expect.element(plain.getByRole("button", { name: "Edit", exact: true })).toBeEnabled();
  await plain.getByRole("button", { name: "Steer", exact: true }).click();
  expect(onPromoteToSteer).toHaveBeenCalledExactlyOnceWith({
    runId: text.runId,
    expectedRevision: text.revision,
    targetRunId: active.runId,
  });
  await screen.rerender(drawer(true));
  await expect
    .element(plain.getByRole("button", { name: "Steer", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(plain.getByRole("button", { name: "Cancel queued item" })).toBeEnabled();
});

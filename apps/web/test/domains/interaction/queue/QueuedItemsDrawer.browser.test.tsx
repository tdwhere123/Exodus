import { BotId, RunId } from "@exodus/contracts/protocol/identity";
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

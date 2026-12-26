import { ConversationId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { BringBackConclusionDialog } from "~/domains/conversation/fork/connected/BringBackConclusionDialog";
import { extractForkBringBackCandidates } from "~/domains/conversation/fork/connected/forkController";

import { render } from "../../../../render";
import { timelineItem } from "../../timeline/timeline.test-fixtures";

const replies = extractForkBringBackCandidates([
  timelineItem("First option", 1),
  timelineItem("Second option", 2),
  timelineItem("Third option", 3),
]);

it("keeps separate edits and submits only the chosen reply with its original citation", async () => {
  const dispatch = vi.fn(async () => {
    throw new Error("Could not save");
  });
  const onOpenChange = vi.fn();
  const dialog = (candidates: typeof replies) => (
    <BringBackConclusionDialog
      open
      onOpenChange={onOpenChange}
      forkConversationId={ConversationId.make("book-club-branch")}
      botName="Lin"
      originLabel="Weekend plans"
      candidates={candidates}
      onDispatchEnvelope={dispatch}
    />
  );
  await using screen = await render(dialog(replies.slice(0, 2)), { router: false });
  const editor = page.getByRole("textbox", { name: "Conclusion excerpt" });
  const confirm = page.getByRole("button", { name: "Bring back", exact: true });
  const choose = page.getByRole("button", { name: "Choose a reply" });
  await expect.element(editor).toHaveValue("Second option");
  await editor.fill("Revised second option");
  await screen.rerender(dialog(replies));
  await expect.element(editor).toHaveValue("Revised second option");
  await choose.click();
  await page.getByRole("menuitemradio", { name: "First option" }).click();
  await expect.element(editor).toHaveValue("First option");
  await editor.fill(" ");
  await expect.element(confirm).toBeDisabled();
  await choose.click();
  await page.getByRole("menuitemradio", { name: "Second option" }).click();
  await expect.element(editor).toHaveValue("Revised second option");
  await confirm.click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not save");
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      payload: expect.objectContaining({
        note: "Revised second option",
        citedSource: replies[1]!.citedSource,
      }),
    }),
  );
  expect(onOpenChange).not.toHaveBeenCalled();
  await expect.element(editor).toHaveValue("Revised second option");
  await expect.element(editor).toBeDisabled();
  await expect.element(choose).toBeDisabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await screen.rerender(
    <BringBackConclusionDialog
      open={false}
      onOpenChange={onOpenChange}
      forkConversationId={ConversationId.make("book-club-branch")}
      botName="Lin"
      originLabel="Weekend plans"
      candidates={replies}
      onDispatchEnvelope={dispatch}
    />,
  );
  await screen.rerender(dialog(replies));
  await expect.element(editor).toHaveValue("Revised second option");
  await page.getByRole("button", { name: "Check original request", exact: true }).click();
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls[1]).toEqual(dispatch.mock.calls[0]);
});

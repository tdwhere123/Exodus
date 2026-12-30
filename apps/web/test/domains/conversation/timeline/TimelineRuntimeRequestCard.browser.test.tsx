import { RuntimeRequestId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import { TimelineRuntimeRequestCard } from "~/domains/conversation/timeline/TimelineRuntimeRequestCard";
import { render } from "../../../render";
import { timelineItem, turnItemBase } from "./timeline.test-fixtures";

const row = {
  ...timelineItem("approval", 1),
  item: {
    ...turnItemBase("approval", 1),
    type: "approval_request" as const,
    status: "waiting" as const,
    requestId: RuntimeRequestId.make("approval-request"),
    requestKind: "command" as const,
    title: "Run checks?",
    prompt: "pnpm test",
    options: [
      { decision: "acceptAlways" as const, label: "Always", warning: "Applies to future requests" },
      { decision: "decline" as const, label: "Not now" },
      { decision: "accept" as const, label: "Allow once" },
    ],
  },
};

it.each([
  "PowerShell · DEV-PC · C:\\Users\\alex\\project",
  "Bash · alex-mac.local · /Users/alex/project",
  "Bash · dev-linux · /home/alex/project",
])("preserves the command context in the approval and receipt for %s", async (reason) => {
  const request = { ...row, item: { ...row.item, prompt: "git status", reason } };
  const layout = (status: "pending" | "cancelled") => (
    <TimelineRuntimeRequestCard
      row={request}
      runtimeRequestStatus={status}
      onRespondApproval={vi.fn()}
    />
  );
  // Approval details render without navigation.
  await using screen = await render(layout("pending"), { router: false });
  await expect.element(screen.getByText(reason)).toBeVisible();
  await expect.element(screen.getByText("git status")).toBeVisible();
  await screen.rerender(layout("cancelled"));
  await screen.getByRole("button", { name: "Show details" }).click();
  await expect.element(screen.getByText(reason)).toBeVisible();
  await expect.element(screen.getByText("git status")).toBeVisible();
});

it.each([true, false])(
  "drops pending actions immediately on external settlement; transfer focus only within the card (%s)",
  async (inside) => {
    const onRespondApproval = vi.fn();
    const layout = (status: "pending" | "cancelled") => (
      <>
        <TimelineRuntimeRequestCard
          row={row}
          runtimeRequestStatus={status}
          onRespondApproval={onRespondApproval}
        />
        <textarea aria-label="Draft" />
      </>
    );
    await using screen = await render(layout("pending"), { router: false });
    const permanent = screen.getByRole("button", { name: "Always" });
    const once = screen.getByRole("button", { name: "Allow once" });
    await expect.element(permanent).toHaveAttribute("data-variant", "secondary");
    await expect.element(once).toHaveAttribute("data-variant", "default");
    await expect.element(screen.getByText("Always: Applies to future requests")).toBeVisible();
    const draft = screen.getByRole("textbox");
    const button = once.element() as HTMLButtonElement;
    (inside ? button : (draft.element() as HTMLTextAreaElement)).focus();
    await screen.rerender(layout("cancelled"));
    expect(button.isConnected).toBe(false);
    button.click();
    expect(onRespondApproval).not.toHaveBeenCalled();
    await expect.element(screen.getByText("Cancelled")).toBeVisible();
    await expect
      .element(inside ? screen.getByRole("button", { name: "Show details" }) : draft)
      .toHaveFocus();
  },
);

it("keeps an accepted submission locked until the Host receipt settles the row", async () => {
  const onRespondApproval = vi.fn(() => true);
  await using screen = await render(
    <TimelineRuntimeRequestCard row={row} onRespondApproval={onRespondApproval} />,
    { router: false },
  );
  const button = screen.getByRole("button", { name: "Allow once" });
  await button.click();
  await expect.element(button).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Always" })).toBeDisabled();
  await expect.element(screen.getByText("Resolved")).not.toBeInTheDocument();
  expect(onRespondApproval).toHaveBeenCalledExactlyOnceWith({
    item: row,
    requestId: row.item.requestId,
    decision: "accept",
  });
});

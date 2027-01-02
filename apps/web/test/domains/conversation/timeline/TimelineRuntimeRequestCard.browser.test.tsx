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

it.each([false, true])(
  "only folds a previously open request on authoritative settlement (reduced=%s)",
  async (reduced) => {
    const root = document.documentElement;
    const saved = root.getAttribute("data-ex-reduced-motion");
    root.setAttribute("data-ex-reduced-motion", String(reduced));
    const onRespondApproval = vi.fn();
    const layout = (status: "pending" | "resolved") => (
      <TimelineRuntimeRequestCard
        row={row}
        runtimeRequestStatus={status}
        onRespondApproval={onRespondApproval}
      />
    );
    try {
      await using screen = await render(layout("pending"), { router: false });
      const section = screen.container.querySelector<HTMLElement>(
        '[data-slot="timeline-runtime-request"]',
      )!;
      const before = section.offsetHeight;
      const button = screen
        .getByRole("button", { name: "Allow once" })
        .element() as HTMLButtonElement;
      await screen.rerender(layout("resolved"));
      expect(button.isConnected).toBe(false);
      expect(onRespondApproval).not.toHaveBeenCalled();
      const folds = () => section.getAnimations().filter((a) => a.id === "exodus-request-fold");
      expect(folds()).toHaveLength(reduced ? 0 : 1);
      if (!reduced) {
        const frames = (folds()[0]!.effect as KeyframeEffect).getKeyframes();
        expect(frames[0]!.blockSize).toBe(before + "px");
        expect(Number.parseFloat(String(frames[1]!.blockSize))).toBeLessThan(before);
      }
      await expect.element(screen.getByText("Resolved")).toBeVisible();
      await screen.getByRole("button", { name: "Show details" }).click();
      expect(folds()).toHaveLength(0);
      await expect.element(screen.getByText("pnpm test")).toBeVisible();
      await screen.unmount();
      await using history = await render(layout("resolved"), { router: false });
      expect(
        history.container
          .querySelector<HTMLElement>('[data-slot="timeline-runtime-request"]')!
          .getAnimations(),
      ).toHaveLength(0);
    } finally {
      if (saved === null) root.removeAttribute("data-ex-reduced-motion");
      else root.setAttribute("data-ex-reduced-motion", saved);
    }
  },
);

it("folds a question into its recorded answer, not into a fabricated reply", async () => {
  const requestId = RuntimeRequestId.make("question-fold");
  const questionRow = {
    ...timelineItem("question-fold", 1),
    item: {
      ...turnItemBase("question-fold", 1),
      type: "user_input_request" as const,
      status: "waiting" as const,
      requestId,
      title: "Choose a draft",
      questions: [
        {
          id: "q1",
          header: "Draft",
          question: "Which draft?",
          options: [{ label: "First draft", description: "The first version", value: "first" }],
          multiSelect: false,
          allowCustomAnswer: false,
        },
      ],
    },
  };
  const respond = vi.fn();
  await using screen = await render(
    <TimelineRuntimeRequestCard
      row={questionRow}
      runtimeRequestStatus="pending"
      onRespondUserInput={respond}
    />,
    { router: false },
  );
  const section = screen.container.querySelector<HTMLElement>(
    '[data-slot="timeline-runtime-request"]',
  )!;
  const surface = section.querySelector('[data-slot="timeline-request-surface"]')!;
  await screen.rerender(
    <TimelineRuntimeRequestCard
      row={{
        ...questionRow,
        item: {
          ...questionRow.item,
          status: "completed",
          questionAnswer: { requestId, answers: { q1: "first" }, attachmentsByQuestionId: {} },
        },
      }}
      runtimeRequestStatus="resolved"
      onRespondUserInput={respond}
    />,
  );
  expect(surface.isConnected).toBe(false);
  expect(respond).not.toHaveBeenCalled();
  await expect.element(screen.getByText("Answered")).toBeVisible();
  await expect.element(screen.getByText(/First draft/)).toBeVisible();
});

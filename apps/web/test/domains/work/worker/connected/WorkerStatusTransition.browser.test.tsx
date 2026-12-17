import { RunId, RequestId, WorkItemId } from "@exodus/contracts/protocol/identity";
import type { WorkAttemptProjection, WorkItemProjection } from "@exodus/contracts/work";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { WorkerDelegationStack } from "~/domains/work/worker/WorkerDelegationStack";
import { WorkerDelegationSurface } from "~/domains/work/worker/connected/ConnectedWorkerDelegation";
import { WorkerLayerSurface } from "~/domains/work/worker/connected/ConnectedWorkerLayerView";
import { render } from "../../../../render";
import {
  CONV_MAIN,
  makeWorkerAttempt,
  makeWorkerBaseDomainState,
  makeWorkerItem,
} from "./workerTestFixtures";

it("centers image marks and keeps pending actions in the lane when the pane narrows", async () => {
  const worker = {
    title: "Check the reading list",
    modelLabel: "gemini-2.5-pro",
    dispatchedByName: "Mira",
    responsibleBotName: "Mira",
    elapsedLabel: "12s",
    onOpenWorker: vi.fn(),
  };
  const onQuickAction = vi.fn();
  await using screen = await render(
    <div data-exodus-shell="" style={{ width: 640 }}>
      <WorkerDelegationStack
        defaultExpanded
        workers={[
          { ...worker, id: "running", status: "running" },
          {
            ...worker,
            id: "approval",
            status: "waiting_approval",
            quickActionLabel: "View request",
            onQuickAction,
          },
        ]}
      />
    </div>,
    { router: false },
  );
  const row = screen.container.querySelector('[data-slot="worker-delegation"]')!;
  const bounds = (slot: string) =>
    row.querySelector(`[data-slot="${slot}"]`)!.getBoundingClientRect();
  const center = (slot: string) => {
    const rect = bounds(slot);
    return rect.y + rect.height / 2;
  };
  expect(Math.abs(center("provider-mark") - center("worker-open"))).toBeLessThan(1);
  screen.container.querySelector<HTMLElement>("[data-exodus-shell]")!.style.width = "300px";
  expect(bounds("worker-status").top).toBeGreaterThanOrEqual(bounds("worker-open").bottom);
  expect(bounds("worker-quick-action").right).toBeLessThanOrEqual(
    row.getBoundingClientRect().right,
  );
  expect(bounds("worker-delegation-elapsed").right).toBeLessThanOrEqual(
    bounds("worker-quick-action").left,
  );
  await userEvent.click(screen.getByRole("button", { name: "View request" }));
  expect(onQuickAction).toHaveBeenCalledOnce();
});

it("shows one neutral unconfirmed notice, then replaces it with confirmed status", async () => {
  const workItemId = WorkItemId.make("work-status-transition");
  const dispatchCommand = vi.fn(() => true);
  const base = makeWorkerBaseDomainState();
  const view = (item: Partial<WorkItemProjection>, attempt: Partial<WorkAttemptProjection>) => (
    <div data-exodus-shell="">
      <span data-testid="worker-error-probe" style={{ color: "var(--ex-error)" }} />
      <WorkerLayerSurface
        workItemId={workItemId}
        domainState={{
          ...base,
          workItems: { [workItemId]: makeWorkerItem({ workItemId, ...item }) },
          workAttempts: { [`att-${workItemId}`]: makeWorkerAttempt(workItemId, attempt) },
        }}
        dispatchCommand={dispatchCommand}
        createRequestId={() => RequestId.make("req-worker-status")}
        onBack={() => {}}
      />
    </div>
  );
  await using screen = await render(
    view({ status: "waiting", waitingReason: "unknown_outcome" }, { phase: "dispatch_unknown" }),
    { router: false },
  );
  const notice = screen.getByText(/Reconciling Worker status before allowing retry/);
  const status = "[data-slot='worker-status']";
  await expect.element(notice).toBeVisible();
  const noticePanel = screen.container.querySelector(
    "[data-slot='worker-unknown-outcome-notice']",
  )!;
  expect(noticePanel.getAttribute("data-variant")).toBe("subtle");
  expect(getComputedStyle(noticePanel).color).not.toBe(
    getComputedStyle(screen.getByTestId("worker-error-probe").element()).color,
  );
  expect(
    screen.container.querySelectorAll("[data-slot='worker-unknown-outcome-notice']"),
  ).toHaveLength(1);
  expect(screen.container.querySelector(status)).toBeNull();
  await expect
    .element(screen.getByRole("button", { name: "Retry", exact: true }))
    .not.toBeInTheDocument();

  await screen.rerender(view({ status: "running" }, { phase: "accepted" }));
  await expect.element(notice).not.toBeInTheDocument();
  expect(screen.container.querySelector(status)?.getAttribute("data-status")).toBe("queued");

  await screen.rerender(
    view(
      { status: "running" },
      { phase: "result_pending", runId: RunId.make("confirmed-worker-run") },
    ),
  );
  expect(screen.container.querySelector(status)?.getAttribute("data-status")).toBe("running");

  await screen.rerender(
    view(
      { status: "waiting", waitingReason: "failed" },
      {
        phase: "result_committed",
        terminalOutcome: "failed",
        failureReason: "Confirmed fixture failure",
      },
    ),
  );
  await expect.element(notice).not.toBeInTheDocument();
  const badge = screen.container.querySelector(status)!;
  expect(badge.getAttribute("data-status")).toBe("failed");
  expect(getComputedStyle(badge).color).toBe(
    getComputedStyle(screen.getByTestId("worker-error-probe").element()).color,
  );
  await expect.element(screen.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
});

it("surfaces an unconfirmed timeline retry and suppresses duplicates while pending", async () => {
  const workItemId = WorkItemId.make("work-timeline-retry");
  const first = Promise.withResolvers<boolean>();
  const dispatchCommand = vi
    .fn<() => Promise<boolean>>()
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(true);
  await using screen = await render(
    <div data-exodus-shell="">
      <WorkerDelegationSurface
        conversationId={CONV_MAIN}
        domainState={{
          ...makeWorkerBaseDomainState(),
          workItems: {
            [workItemId]: makeWorkerItem({
              workItemId,
              status: "waiting",
              waitingReason: "failed",
            }),
          },
          workAttempts: {
            [`att-${workItemId}`]: makeWorkerAttempt(workItemId, {
              phase: "result_committed",
              terminalOutcome: "failed",
              failureReason: "Confirmed fixture failure",
            }),
          },
        }}
        dispatchCommand={dispatchCommand}
        createRequestId={() => RequestId.make("req-timeline-retry")}
      />
    </div>,
    { router: false },
  );
  const retry = screen.getByRole("button", { name: "Retry", exact: true });
  const unconfirmed = screen.getByText("Could not confirm the Worker action.");
  await userEvent.click(retry);
  await userEvent.click(retry);
  expect(dispatchCommand).toHaveBeenCalledTimes(1);
  await expect.element(unconfirmed).not.toBeInTheDocument();

  first.resolve(false);
  await expect.element(unconfirmed).toBeVisible();
  await userEvent.click(retry);
  await expect.element(unconfirmed).toBeVisible();
  expect(dispatchCommand).toHaveBeenCalledTimes(2);
  await userEvent.click(retry);
  expect(dispatchCommand).toHaveBeenCalledTimes(3);
  await expect.element(unconfirmed).not.toBeInTheDocument();
});
